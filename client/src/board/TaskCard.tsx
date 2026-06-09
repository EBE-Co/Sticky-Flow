// <TaskCard> — the StickyFlow sticky-note card for a single Task.
//
// Visual structure is ported from `template.html` (adhesive strip, slight
// stable tilt, multi-layer shadow, marker-font title). Card color and tilt are
// derived deterministically from the Task id so a card looks the same on every
// render (see `sticky.ts`).
//
// Field order on the card MUST be (Req 1.3):
//   1. title (with the status icon at its top-left — Req 16)
//   2. progress percentage (ProgressBar — Req 15.4)
//   3. description
//   4. category
//   5. assignee (or the unassigned indicator when unassigned — Req 1.4)
//   6. subtask chips (Req 14.3)
// Tag chips are also shown for every attached Tag (Req 23.10, 23.11). A Task in
// a "Done" column gets a distinct completed treatment (Req 4.3).
//
// Drag-and-drop (task 16.2) and the detail panel (task 16.3) plug in via the
// optional `onOpen` / drag props without changing this card's structure.

import { computeProgress, deriveTitleIcon, type Task } from '@kanban/domain';
import type { DragEvent, KeyboardEvent } from 'react';
import { ProgressBar } from './ProgressBar.js';
import { TitleStatusIcon } from './TitleStatusIcon.js';
import { SubtaskChip } from './SubtaskChip.js';
import { TagChip } from './TagChip.js';
import { stickyColorClass, stickyTilt } from './sticky.js';
import { useI18n } from '../i18n/index.js';

export interface TaskCardProps {
  task: Task;
  /** Whether this card sits in a "Done" column (drives completed styling). */
  done?: boolean;
  /** Invoked when the user opens the card (detail panel — task 16.3). */
  onOpen?: (task: Task) => void;
  /**
   * Invoked when the user starts dragging this card (Req 3.1). The board uses
   * this to remember which Task is being moved before the drop.
   */
  onDragStart?: (task: Task) => void;
  /** Invoked when the drag ends (drop or cancel), to clear drag state. */
  onDragEnd?: (task: Task) => void;
}

/** Assignee avatar + name, or the unassigned indicator (Req 1.4) when unassigned. */
function AssigneeSlot({ task }: { task: Task }): JSX.Element {
  const { t } = useI18n();
  if (task.assignee === null) {
    return (
      <span
        className="inline-flex items-center gap-1 text-[11px] font-semibold italic text-black/55"
        data-testid="assignee-unassigned"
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
    <span className="inline-flex items-center gap-1.5" data-testid="assignee">
      {avatarUrl !== undefined && avatarUrl !== '' ? (
        <img
          src={avatarUrl}
          alt={displayName}
          className="h-6 w-6 rounded-full border border-black/10 object-cover"
        />
      ) : (
        <span
          className="flex h-6 w-6 items-center justify-center rounded-full border border-black/10 bg-black/15 text-[10px] font-bold text-black/70"
          aria-hidden="true"
        >
          {displayName.trim().charAt(0).toUpperCase() || '?'}
        </span>
      )}
      <span className="max-w-[8rem] truncate text-[11px] font-semibold text-black/75">
        {displayName}
      </span>
    </span>
  );
}

export function TaskCard({
  task,
  done = false,
  onOpen,
  onDragStart,
  onDragEnd,
}: TaskCardProps): JSX.Element {
  const progress = computeProgress(task.subtasks);
  const titleIcon = deriveTitleIcon(task.subtasks);
  const colorClass = stickyColorClass(task.id);
  const tilt = stickyTilt(task.id);

  const handleOpen = (): void => onOpen?.(task);
  const handleKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onOpen?.(task);
    }
  };

  const handleDragStart = (event: DragEvent<HTMLElement>): void => {
    // Carry the Task id in the drag payload so a drop target knows what moved
    // (Req 3.1). `effectAllowed = 'move'` reflects a move, not a copy.
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', task.id);

    // Bug 2 fix: cards carry a resting `rotate(...)` tilt and, when done, an
    // `opacity-75 grayscale-[0.15]` treatment. The browser's default drag image
    // is a snapshot of that transformed/filtered element, which clips and fades
    // the rotated corners. Provide an explicit, untransformed, full-opacity
    // drag image so the whole card renders crisply during the drag. The resting
    // appearance (Req 3.3) is untouched because we snapshot an offscreen clone.
    if (typeof event.dataTransfer.setDragImage === 'function') {
      const source = event.currentTarget;
      const clone = source.cloneNode(true) as HTMLElement;

      // Neutralize the tilt, opacity, and grayscale filter for the snapshot.
      clone.style.transform = 'none';
      clone.style.opacity = '1';
      clone.style.filter = 'none';
      // Match the source's rendered size and keep it out of view.
      clone.style.position = 'fixed';
      clone.style.top = '-10000px';
      clone.style.left = '-10000px';
      clone.style.margin = '0';
      clone.style.pointerEvents = 'none';
      clone.style.width = `${source.offsetWidth}px`;
      clone.classList.remove('opacity-75', 'grayscale-[0.15]');

      document.body.appendChild(clone);
      event.dataTransfer.setDragImage(clone, source.offsetWidth / 2, source.offsetHeight / 2);

      // Remove the offscreen clone after the browser has captured the snapshot.
      window.setTimeout(() => {
        if (clone.parentNode !== null) {
          clone.parentNode.removeChild(clone);
        }
      }, 0);
    }

    onDragStart?.(task);
  };

  const handleDragEnd = (): void => onDragEnd?.(task);

  return (
    <article
      data-testid="task-card"
      data-task-id={task.id}
      role="button"
      tabIndex={0}
      draggable
      onClick={handleOpen}
      onKeyDown={handleKeyDown}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      style={{ transform: `rotate(${tilt}deg)` }}
      className={[
        'relative cursor-grab rounded-sm p-card-padding text-[#121212] sticky-note-shadow',
        'transition-transform hover:rotate-0 hover:scale-[1.02] focus:outline-none focus:ring-2 focus:ring-black/40',
        colorClass,
        done ? 'opacity-75 grayscale-[0.15]' : '',
      ].join(' ')}
    >
      {/* Adhesive strip across the top (template). */}
      <div className="adhesive-strip" aria-hidden="true" />

      {/* 1. Title with status icon at the top-left (Req 16). */}
      <div className="mb-2 flex items-start gap-1.5">
        <TitleStatusIcon icon={titleIcon} />
        <h3
          className={`marker-font text-xl leading-tight ${
            done ? 'line-through decoration-black/40' : ''
          }`}
        >
          {task.title}
        </h3>
      </div>

      {/* 2. Progress percentage (Req 15.4). */}
      <div className="mb-3">
        <ProgressBar value={progress} />
      </div>

      {/* 3. Description. */}
      {task.description !== '' && (
        <p className="mb-3 text-body-sm text-black/80" data-testid="task-description">
          {task.description}
        </p>
      )}

      {/* Tag chips (Req 23.10, 23.11) — shown for every attached Tag. */}
      {task.tags.length > 0 && (
        <div className="mb-3 flex flex-wrap gap-1" data-testid="tag-list">
          {task.tags.map((tag) => (
            <TagChip key={tag.id} tag={tag} />
          ))}
        </div>
      )}

      {/* 4. Category + 5. Assignee (or "Chưa gán"). */}
      <div className="mb-3 flex items-end justify-between gap-2">
        {task.category !== '' ? (
          <span
            className="rounded bg-black/15 px-2 py-1 text-[10px] font-bold uppercase tracking-wide"
            data-testid="task-category"
          >
            {task.category}
          </span>
        ) : (
          <span aria-hidden="true" />
        )}
        <AssigneeSlot task={task} />
      </div>

      {/* 6. Subtask chips (Req 14.3) — last per the Req 1.3 field order. */}
      {task.subtasks.length > 0 && (
        <div className="flex flex-wrap gap-1" data-testid="subtask-list">
          {task.subtasks.map((subtask) => (
            <SubtaskChip key={subtask.id} subtask={subtask} />
          ))}
        </div>
      )}
    </article>
  );
}
