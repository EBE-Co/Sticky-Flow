// <TaskDetailPanel> — the expanded detail view of a single Task_Card.
//
//   <TaskDetailPanel> = Creator + created date
//                     + Subtask list (status chips)
//                     + Note list + add-note form
//                     + <ChangeLogList>
//
// Opened when the user activates a card (`onOpenTask`, task 16.1/16.2 wiring).
// Shows, within the same render, the Task's Creator (display name + type), its
// created date, every Subtask with its status, and every Note with author +
// timestamp (Req 13.1). Empty sections render explicit indicators: no Subtasks
// (Req 13.2), no Notes (Req 13.3) and no history (Req 22.4 via <ChangeLogList>).
//
// The panel is READ-ONLY except for adding Notes: closing it (the close button,
// the backdrop, or Escape) never mutates Task data (Req 13.7). The add-note
// form validates a non-empty, ≤2000-char body (Req 13.5), calls
// `api.addNote(task.id, content)` (Req 13.4) and, on success, shows the new Note
// in the list immediately (Req 13.6).

import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import type { Note, Task } from '@kanban/domain';
import { isAppError, isValidNoteContent, NOTE_CONTENT_MAX_LENGTH } from '@kanban/domain';
import type { ApiClient } from '../api/client.js';
import { apiClient } from '../api/client.js';
import { SubtaskChip } from './SubtaskChip.js';
import { ChangeLogList } from './ChangeLogList.js';
import { formatDate, formatDateTime } from './dateFormat.js';

export interface TaskDetailPanelProps {
  /** The Task whose detail is shown. */
  task: Task;
  /** Close the panel and return to the board (Req 13.7) — no data changes. */
  onClose: () => void;
  /** API client override (tests inject a fake); defaults to the real client. */
  client?: ApiClient;
}

/** Vietnamese label for a Creator's type (Req 13.1). */
function creatorTypeLabel(type: Task['creator']['type']): string {
  return type === 'agent' ? 'AI Agent' : 'Người dùng';
}

/** The empty-content validation message (Req 13.5). */
const EMPTY_NOTE_MESSAGE = 'Vui lòng nhập nội dung ghi chú.';

export function TaskDetailPanel({
  task,
  onClose,
  client = apiClient,
}: TaskDetailPanelProps): JSX.Element {
  // Local copy of the Note list so a newly-added Note appears immediately
  // (Req 13.6) without needing a full board reload. Resets when the Task
  // changes (a different card was opened).
  const [notes, setNotes] = useState<Note[]>(task.notes);
  const [draft, setDraft] = useState('');
  const [noteError, setNoteError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setNotes(task.notes);
    setDraft('');
    setNoteError(null);
    setSubmitting(false);
  }, [task]);

  // Escape closes the panel without touching data (Req 13.7).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const handleAddNote = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    // Reject empty / whitespace-only content (Req 13.5) before any request.
    if (!isValidNoteContent(draft)) {
      setNoteError(EMPTY_NOTE_MESSAGE);
      return;
    }

    setSubmitting(true);
    setNoteError(null);
    try {
      const created = await client.addNote(task.id, draft.trim());
      // Show the new Note in the list right away (Req 13.6).
      setNotes((current) => [...current, created]);
      setDraft('');
    } catch (error: unknown) {
      const message = isAppError(error)
        ? error.message
        : 'Không thể thêm ghi chú. Vui lòng thử lại.';
      setNoteError(message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-30 flex justify-end"
      data-testid="task-detail-panel"
      role="presentation"
    >
      {/* Backdrop: clicking it closes the panel without mutating data (Req 13.7). */}
      <div
        className="absolute inset-0 bg-black/40"
        data-testid="task-detail-backdrop"
        aria-hidden="true"
        onClick={onClose}
      />

      <aside
        role="dialog"
        aria-modal="true"
        aria-label={`Chi tiết công việc: ${task.title}`}
        className="relative flex h-full w-full max-w-md flex-col overflow-y-auto bg-surface text-on-surface shadow-xl"
      >
        <header className="flex items-start justify-between gap-4 border-b border-outline/40 px-gutter py-4">
          <h2 className="text-title-md font-semibold" data-testid="detail-title">
            {task.title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng"
            data-testid="detail-close"
            className="rounded-lg p-1 text-on-surface-variant transition-colors hover:bg-on-surface/10"
          >
            <span className="material-symbols-outlined" aria-hidden="true">
              close
            </span>
          </button>
        </header>

        <div className="flex flex-col gap-6 px-gutter py-4">
          {/* Creator + created date (Req 13.1). */}
          <section className="flex flex-col gap-1" data-testid="detail-meta">
            <p className="text-body-sm text-on-surface-variant">
              <span className="font-semibold text-on-surface">Người tạo: </span>
              <span data-testid="detail-creator">
                {task.creator.displayName} ({creatorTypeLabel(task.creator.type)})
              </span>
            </p>
            <p className="text-body-sm text-on-surface-variant">
              <span className="font-semibold text-on-surface">Ngày tạo: </span>
              <time data-testid="detail-created" dateTime={task.createdAt}>
                {formatDate(task.createdAt)}
              </time>
            </p>
          </section>

          {/* Subtask list with per-status indicators (Req 13.1), or empty state (Req 13.2). */}
          <section className="flex flex-col gap-2">
            <h3 className="text-title-sm font-semibold">Công việc con</h3>
            {task.subtasks.length > 0 ? (
              <ul className="flex flex-col gap-1.5" data-testid="detail-subtasks">
                {task.subtasks.map((subtask) => (
                  <li key={subtask.id}>
                    <SubtaskChip subtask={subtask} />
                  </li>
                ))}
              </ul>
            ) : (
              <p
                className="text-body-sm italic text-on-surface-variant"
                data-testid="detail-subtasks-empty"
              >
                Chưa có công việc con
              </p>
            )}
          </section>

          {/* Note list (Req 13.1), or empty state (Req 13.3). */}
          <section className="flex flex-col gap-2">
            <h3 className="text-title-sm font-semibold">Ghi chú</h3>
            {notes.length > 0 ? (
              <ul className="flex flex-col gap-2" data-testid="detail-notes">
                {notes.map((note) => (
                  <li
                    key={note.id}
                    className="rounded-lg border border-outline/40 bg-background px-3 py-2"
                    data-testid="detail-note"
                  >
                    <p className="whitespace-pre-wrap text-body-sm text-on-surface">
                      {note.content}
                    </p>
                    <p className="mt-1 text-[11px] text-on-surface-variant">
                      {note.authorName} · {formatDateTime(note.createdAt)}
                    </p>
                  </li>
                ))}
              </ul>
            ) : (
              <p
                className="text-body-sm italic text-on-surface-variant"
                data-testid="detail-notes-empty"
              >
                Chưa có ghi chú
              </p>
            )}

            {/* Add-note form (Req 13.4, 13.5, 13.6). */}
            <form
              className="flex flex-col gap-2"
              data-testid="add-note-form"
              onSubmit={(event) => void handleAddNote(event)}
            >
              <label htmlFor="add-note-input" className="sr-only">
                Thêm ghi chú
              </label>
              <textarea
                id="add-note-input"
                data-testid="add-note-input"
                value={draft}
                onChange={(event) => {
                  setDraft(event.target.value);
                  if (noteError !== null) setNoteError(null);
                }}
                rows={3}
                maxLength={NOTE_CONTENT_MAX_LENGTH}
                placeholder="Thêm ghi chú…"
                className="w-full rounded-lg border border-outline/60 bg-background px-3 py-2 text-body-sm text-on-surface focus:border-primary focus:outline-none"
              />
              {noteError !== null && (
                <p className="text-body-sm text-error" role="alert" data-testid="add-note-error">
                  {noteError}
                </p>
              )}
              <button
                type="submit"
                disabled={submitting}
                data-testid="add-note-submit"
                className="self-end rounded-lg bg-primary px-4 py-2 text-title-sm text-on-primary transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                {submitting ? 'Đang thêm…' : 'Thêm ghi chú'}
              </button>
            </form>
          </section>

          {/* Change history, newest-first (Req 22.3) + empty state (Req 22.4). */}
          <section className="flex flex-col gap-2">
            <h3 className="text-title-sm font-semibold">Lịch sử thay đổi</h3>
            <ChangeLogList taskId={task.id} client={client} />
          </section>
        </div>
      </aside>
    </div>
  );
}
