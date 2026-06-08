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
import type { Note, Subtask, SubtaskStatus, Task } from '@kanban/domain';
import {
  computeProgress,
  isAppError,
  isValidNoteContent,
  NOTE_CONTENT_MAX_LENGTH,
} from '@kanban/domain';
import type { ApiClient } from '../api/client.js';
import { apiClient } from '../api/client.js';
import { useI18n } from '../i18n/index.js';
import { ProgressBar } from './ProgressBar.js';
import { TagChip } from './TagChip.js';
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

/** Label for a Creator's type (Req 13.1). Uses translation keys. */
function useCreatorTypeLabel(): (type: Task['creator']['type']) => string {
  const { t } = useI18n();
  return (type) => (type === 'agent' ? t('task.detail.creatorTypeAgent') : t('task.detail.creatorTypeUser'));
}

/**
 * Assignee avatar + name, or the unassigned indicator, mirroring the card's
 * `AssigneeSlot` semantics (Req 1.4) but with light-on-dark color tokens so it
 * reads clearly against the panel's dark `bg-surface` background (Defect 2).
 */
function DetailAssignee({ task }: { task: Task }): JSX.Element {
  const { t } = useI18n();
  if (task.assignee === null) {
    return (
      <span
        className="inline-flex items-center gap-1 text-body-sm font-semibold italic text-on-surface-variant"
        data-testid="detail-assignee-unassigned"
      >
        <span className="material-symbols-outlined text-[16px] leading-none" aria-hidden="true">
          person_off
        </span>
        {t('task.unassigned')}
      </span>
    );
  }

  const { displayName, avatarUrl } = task.assignee;
  return (
    <span className="inline-flex items-center gap-1.5" data-testid="detail-assignee">
      {avatarUrl !== undefined && avatarUrl !== '' ? (
        <img
          src={avatarUrl}
          alt={displayName}
          className="h-6 w-6 rounded-full border border-on-surface/20 object-cover"
        />
      ) : (
        <span
          className="flex h-6 w-6 items-center justify-center rounded-full border border-on-surface/20 bg-on-surface/10 text-[10px] font-bold text-on-surface"
          aria-hidden="true"
        >
          {displayName.trim().charAt(0).toUpperCase() || '?'}
        </span>
      )}
      <span className="max-w-[12rem] truncate text-body-sm font-semibold text-on-surface">
        {displayName}
      </span>
    </span>
  );
}

/**
 * Per-status visual treatment for a panel sub-task row (Defects 3 & 4). Unlike
 * the card's `SubtaskChip` (tuned for the light sticky-note surface), these
 * tokens are light-on-dark / accent so each status stays legible AND visually
 * distinct against the panel's dark `bg-surface` background.
 */
const PANEL_SUBTASK_STYLE: Record<SubtaskStatus, { dot: string; text: string }> = {
  'not done': { dot: 'bg-on-surface-variant', text: 'text-on-surface' },
  doing: { dot: 'bg-sky-400', text: 'text-on-surface' },
  'waiting for input': { dot: 'bg-amber-400', text: 'text-on-surface' },
  done: { dot: 'bg-primary', text: 'text-on-surface-variant' },
  disabled: { dot: 'bg-on-surface/30', text: 'text-on-surface-variant' },
};

/**
 * One sub-task rendered as a readable checkbox row on the dark panel (Defects
 * 3 & 4): a labelled checkbox reflecting `status === 'done'`, a status-colored
 * dot, the title (struck through when done), and the human-readable status. The
 * checkbox is read-only — the panel mirrors the card's data without editing it.
 */
function DetailSubtaskRow({ subtask }: { subtask: Subtask }): JSX.Element {
  const { t } = useI18n();
  const style = PANEL_SUBTASK_STYLE[subtask.status];
  const isDone = subtask.status === 'done';
  const statusLabel = t(`task.detail.subtaskStatus.${subtask.status}`);
  return (
    <li
      className="flex items-center gap-2"
      data-testid="detail-subtask-row"
      data-status={subtask.status}
    >
      <input
        type="checkbox"
        checked={isDone}
        readOnly
        aria-label={`${subtask.title} — ${statusLabel}`}
        className="h-4 w-4 flex-shrink-0 accent-primary"
      />
      <span className={`h-2 w-2 flex-shrink-0 rounded-full ${style.dot}`} aria-hidden="true" />
      <span
        className={`flex-1 truncate text-body-sm ${style.text} ${isDone ? 'line-through' : ''}`}
      >
        {subtask.title}
      </span>
      <span className="flex-shrink-0 text-[11px] font-medium text-on-surface-variant">
        {statusLabel}
      </span>
    </li>
  );
}

export function TaskDetailPanel({
  task,
  onClose,
  client = apiClient,
}: TaskDetailPanelProps): JSX.Element {
  const { t } = useI18n();
  const creatorTypeLabel = useCreatorTypeLabel();

  // Local copy of the Note list so a newly-added Note appears immediately
  // (Req 13.6) without needing a full board reload. Resets when the Task
  // changes (a different card was opened).
  const [notes, setNotes] = useState<Note[]>(task.notes);
  const [draft, setDraft] = useState('');
  const [noteError, setNoteError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // Change history is collapsed by default (Bug 5); it expands only when the
  // user clicks the bottom-pinned toggle, at which point <ChangeLogList> mounts
  // and fetches the entries.
  const [historyOpen, setHistoryOpen] = useState(false);

  useEffect(() => {
    setNotes(task.notes);
    setDraft('');
    setNoteError(null);
    setSubmitting(false);
    setHistoryOpen(false);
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

  // Persist the add-line draft as a new Note. Shared by the form's submit
  // (Enter) path and the auto-save-on-blur path. Validation rejects empty /
  // whitespace-only content (Req 13.5); on blur an empty add line simply saves
  // nothing (no error), while an explicit submit surfaces the validation error.
  const submitAddNote = async (showError: boolean): Promise<void> => {
    if (!isValidNoteContent(draft)) {
      if (showError) setNoteError(t('task.detail.emptyNoteError'));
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
        : t('task.detail.addNoteError');
      setNoteError(message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleAddNote = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    await submitAddNote(true);
  };

  // Auto-save an edited Note when its underline line loses focus: only when the
  // content actually changed and is still valid (non-empty, ≤2000 chars). An
  // emptied line is treated as "no change" and is not persisted.
  const handleEditNote = async (note: Note, rawContent: string): Promise<void> => {
    const next = rawContent.trim();
    if (next === note.content || !isValidNoteContent(next) || client.updateNote === undefined) {
      return;
    }
    try {
      const updated = await client.updateNote(task.id, note.id, next);
      setNotes((current) => current.map((n) => (n.id === note.id ? updated : n)));
    } catch {
      // Leave the existing Note in place on failure; the panel stays read-safe.
    }
  };

  // Remove a Note via its trash-can control and drop it from local state.
  const handleDeleteNote = async (note: Note): Promise<void> => {
    if (client.deleteNote === undefined) return;
    try {
      await client.deleteNote(task.id, note.id);
      setNotes((current) => current.filter((n) => n.id !== note.id));
    } catch {
      // Keep the Note if the delete fails.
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
        aria-label={t('task.detail.title', { title: task.title })}
        className="relative flex h-full w-full flex-col overflow-hidden bg-surface text-on-surface shadow-xl sm:w-1/3 sm:min-w-[24rem] sm:max-w-2xl"
      >
        <header className="flex items-start justify-between gap-4 border-b border-outline/40 px-gutter py-4">
          <h2 className="text-title-md font-semibold" data-testid="detail-title">
            {task.title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            data-testid="detail-close"
            className="rounded-lg p-1 text-on-surface-variant transition-colors hover:bg-on-surface/10"
          >
            <span className="material-symbols-outlined" aria-hidden="true">
              close
            </span>
          </button>
        </header>

        <div className="flex flex-1 flex-col gap-6 overflow-y-auto px-gutter py-4">
          {/* Creator + created date (Req 13.1). */}
          <section className="flex flex-col gap-1" data-testid="detail-meta">
            <p className="text-body-sm text-on-surface-variant">
              <span className="font-semibold text-on-surface">{t('task.detail.creator')}</span>
              <span data-testid="detail-creator">
                {task.creator.displayName} ({creatorTypeLabel(task.creator.type)})
              </span>
            </p>
            <p className="text-body-sm text-on-surface-variant">
              <span className="font-semibold text-on-surface">{t('task.detail.createdAt')}</span>
              <time data-testid="detail-created" dateTime={task.createdAt}>
                {formatDate(task.createdAt)}
              </time>
            </p>
          </section>

          {/* Card information (Defect 2): description + the same fields the card
              surfaces — category, assignee, progress, and tags — so the panel is
              not missing data that the card shows. Empty indicators appear only
              where the card itself omits the field (mirroring TaskCard). */}
          {task.description !== '' && (
            <section className="flex flex-col gap-1">
              <h3 className="text-title-sm font-semibold">{t('task.detail.description')}</h3>
              <p className="text-body-sm text-on-surface-variant" data-testid="detail-description">
                {task.description}
              </p>
            </section>
          )}

          <section className="flex flex-col gap-3" data-testid="detail-fields">
            {/* Category — shown only when present, like the card. */}
            {task.category !== '' && (
              <div className="flex items-center gap-2">
                <span className="text-body-sm font-semibold text-on-surface">
                  {t('task.detail.category')}
                </span>
                <span
                  className="rounded bg-on-surface/15 px-2 py-1 text-[10px] font-bold uppercase tracking-wide text-on-surface"
                  data-testid="detail-category"
                >
                  {task.category}
                </span>
              </div>
            )}

            {/* Assignee — always shown (unassigned indicator when null), like the card. */}
            <div className="flex items-center gap-2">
              <span className="text-body-sm font-semibold text-on-surface">
                {t('task.detail.assignee')}
              </span>
              <DetailAssignee task={task} />
            </div>

            {/* Progress — always shown, like the card. */}
            <div className="flex flex-col gap-1" data-testid="detail-progress">
              <span className="text-body-sm font-semibold text-on-surface">
                {t('task.detail.progress')}
              </span>
              <ProgressBar value={computeProgress(task.subtasks)} tone="on-surface" />
            </div>

            {/* Tags — shown only when present, like the card. */}
            {task.tags.length > 0 && (
              <div className="flex flex-col gap-1">
                <span className="text-body-sm font-semibold text-on-surface">
                  {t('task.detail.tags')}
                </span>
                <div className="flex flex-wrap gap-1" data-testid="detail-tags">
                  {task.tags.map((tag) => (
                    <TagChip key={tag.id} tag={tag} />
                  ))}
                </div>
              </div>
            )}
          </section>

          {/* Subtask list with per-status indicators (Req 13.1), or empty state (Req 13.2). */}
          <section className="flex flex-col gap-2">
            <h3 className="text-title-sm font-semibold">{t('task.detail.subtasks')}</h3>
            {task.subtasks.length > 0 ? (
              <ul className="flex flex-col gap-1.5" data-testid="detail-subtasks">
                {task.subtasks.map((subtask) => (
                  <DetailSubtaskRow key={subtask.id} subtask={subtask} />
                ))}
              </ul>
            ) : (
              <p
                className="text-body-sm italic text-on-surface-variant"
                data-testid="detail-subtasks-empty"
              >
                {t('task.detail.noSubtasks')}
              </p>
            )}
          </section>

          {/* Note list (Req 13.1), or empty state (Req 13.3). Each note is an
              editable single-line underline field (Defect 5): bottom border
              only — faint silver at rest, purple on focus — the content clipped
              to one line with a right-edge fade-out, and a trash-can control at
              the far right. Editing auto-saves on blur; the trash-can deletes. */}
          <section className="flex flex-col gap-2">
            <h3 className="text-title-sm font-semibold">{t('task.detail.notes')}</h3>
            {notes.length > 0 ? (
              <ul className="flex flex-col gap-3" data-testid="detail-notes">
                {notes.map((note) => (
                  <li key={note.id} className="flex flex-col gap-0.5" data-testid="detail-note">
                    <div className="flex items-center gap-2">
                      <div
                        role="textbox"
                        aria-label={t('task.detail.editNote')}
                        contentEditable
                        suppressContentEditableWarning
                        data-testid="detail-note-content"
                        onBlur={(event) =>
                          void handleEditNote(note, event.currentTarget.textContent ?? '')
                        }
                        className="min-w-0 flex-1 truncate overflow-hidden whitespace-nowrap border-b border-outline/40 bg-transparent py-1 text-body-sm text-on-surface outline-none transition-colors focus:border-primary"
                        style={{
                          maskImage:
                            'linear-gradient(to right, black calc(100% - 1.5rem), transparent)',
                          WebkitMaskImage:
                            'linear-gradient(to right, black calc(100% - 1.5rem), transparent)',
                        }}
                      >
                        {note.content}
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleDeleteNote(note)}
                        aria-label={t('task.detail.deleteNote')}
                        data-testid="detail-note-delete"
                        className="flex-shrink-0 rounded p-1 text-on-surface-variant transition-colors hover:bg-on-surface/10 hover:text-on-surface"
                      >
                        <span className="material-symbols-outlined text-[18px] leading-none" aria-hidden="true">
                          delete
                        </span>
                      </button>
                    </div>
                    <p className="text-[11px] text-on-surface-variant">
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
                {t('task.detail.noNotes')}
              </p>
            )}

            {/* Add-note line (Req 13.4, 13.5, 13.6): the same underline style with
                an "Add a note" placeholder. Auto-saves on blur when valid; Enter
                (form submit) also saves. There is no separate submit button. */}
            <form
              className="flex items-center gap-2"
              data-testid="add-note-form"
              onSubmit={(event) => void handleAddNote(event)}
            >
              <label htmlFor="add-note-input" className="sr-only">
                {t('task.detail.addNote')}
              </label>
              <input
                id="add-note-input"
                data-testid="add-note-input"
                type="text"
                value={draft}
                disabled={submitting}
                onChange={(event) => {
                  setDraft(event.target.value);
                  if (noteError !== null) setNoteError(null);
                }}
                onBlur={() => void submitAddNote(false)}
                maxLength={NOTE_CONTENT_MAX_LENGTH}
                placeholder={t('task.detail.addNotePlaceholder')}
                className="min-w-0 flex-1 truncate border-b border-outline/40 bg-transparent py-1 text-body-sm text-on-surface outline-none transition-colors placeholder:text-on-surface-variant focus:border-primary"
              />
            </form>
            {noteError !== null && (
              <p className="text-body-sm text-error" role="alert" data-testid="add-note-error">
                {noteError}
              </p>
            )}
          </section>
        </div>

        {/* Change history (Req 22.3/22.4): the last block, pinned to the bottom
            of the panel via mt-auto, collapsed by default behind a clickable
            header with a downward arrow that rotates when expanded (Bug 5). */}
        <section
          className="mt-auto border-t border-outline/40"
          data-testid="detail-changelog-section"
        >
          <h3 className="m-0">
            <button
              type="button"
              onClick={() => setHistoryOpen((open) => !open)}
              aria-expanded={historyOpen}
              data-testid="detail-changelog-toggle"
              className="flex w-full items-center justify-between gap-2 px-gutter py-3 text-title-sm font-semibold text-on-surface transition-colors hover:bg-on-surface/10"
            >
              <span>{t('task.detail.changeLog')}</span>
              <span
                className={`material-symbols-outlined transition-transform ${
                  historyOpen ? 'rotate-180' : ''
                }`}
                aria-hidden="true"
              >
                expand_more
              </span>
            </button>
          </h3>
          {historyOpen && (
            <div className="max-h-64 overflow-y-auto px-gutter pb-4">
              <ChangeLogList taskId={task.id} client={client} />
            </div>
          )}
        </section>
      </aside>
    </div>
  );
}
