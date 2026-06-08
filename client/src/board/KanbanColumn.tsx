// <KanbanColumn> — one lane on the board (ported from `template.html`).
//
// Renders a column header (name + count badge), the stack of `<TaskCard>`s, an
// empty-state message when the column has no visible cards (Req 1.5) and an
// "Add Task" footer. The count badge reflects the number of *visible* cards in
// the column. Columns are rendered in position order by the parent board.
//
// Quick-create (the "Add Task" footer / FAB) is wired in a later task; here the
// footer renders and invokes the optional `onAddTask` callback.

import { useState, type DragEvent } from 'react';
import type { Column, Task } from '@kanban/domain';
import { TaskCard } from './TaskCard.js';
import { isDoneColumn } from './boardModel.js';
import { useI18n } from '../i18n/index.js';

export interface KanbanColumnProps {
  column: Column;
  /** Visible (non-archived) Tasks for this column, already ordered. */
  tasks: Task[];
  /** Open a Task's detail panel (task 16.3). */
  onOpenTask?: (task: Task) => void;
  /** Begin quick-creating a Task in this column (later task). */
  onAddTask?: (column: Column) => void;
  /** Notify the board that a card drag has started (Req 3.1). */
  onTaskDragStart?: (task: Task) => void;
  /** Notify the board that a card drag has ended. */
  onTaskDragEnd?: (task: Task) => void;
  /**
   * A card was dropped on this Column. The board decides whether to move it
   * (different Column → one request, Req 3.1) or ignore it (same Column → no
   * request, Req 3.7).
   */
  onTaskDrop?: (taskId: string, column: Column) => void;
}

export function KanbanColumn({
  column,
  tasks,
  onOpenTask,
  onAddTask,
  onTaskDragStart,
  onTaskDragEnd,
  onTaskDrop,
}: KanbanColumnProps): JSX.Element {
  const done = isDoneColumn(column);
  const { t } = useI18n();
  // Highlight the column while a card is dragged over a valid drop zone.
  const [dragOver, setDragOver] = useState(false);

  const handleDragOver = (event: DragEvent<HTMLElement>): void => {
    // Only act as a drop target when a drop handler is wired up.
    if (onTaskDrop === undefined) {
      return;
    }
    // Preventing default marks this element as a valid drop target.
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    if (!dragOver) {
      setDragOver(true);
    }
  };

  const handleDragLeave = (): void => {
    if (dragOver) {
      setDragOver(false);
    }
  };

  const handleDrop = (event: DragEvent<HTMLElement>): void => {
    if (onTaskDrop === undefined) {
      return;
    }
    event.preventDefault();
    setDragOver(false);
    const taskId = event.dataTransfer.getData('text/plain');
    if (taskId !== '') {
      onTaskDrop(taskId, column);
    }
  };

  return (
    <section
      className={[
        'flex h-full w-column-width flex-col rounded-xl border bg-[#1E1E1E]',
        dragOver ? 'border-primary' : 'border-[#2C2C2C]',
      ].join(' ')}
      data-testid="kanban-column"
      data-column-id={column.id}
      data-drag-over={dragOver ? 'true' : 'false'}
      aria-label={column.name}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* Header: name + count badge (Req 1.1). */}
      <div className="flex items-center justify-between p-4">
        <div className="flex items-center gap-2">
          <span className="font-label-caps text-label-caps uppercase text-on-surface-variant">
            {column.name}
          </span>
          <span
            className="rounded-full bg-surface-container-high px-2 py-0.5 text-[10px] text-on-surface-variant"
            data-testid="column-count"
          >
            {tasks.length}
          </span>
        </div>
      </div>

      {/* Card stack or empty state (Req 1.5). */}
      <div className="kanban-scroll flex-1 space-y-3 overflow-y-auto px-4 py-2">
        {tasks.length === 0 ? (
          <div
            className="rounded-lg border-2 border-dashed border-[#2C2C2C] px-3 py-6 text-center text-body-sm text-on-surface-variant"
            data-testid="column-empty"
          >
            <p className="mb-3">{t('task.noTasks')}</p>
            <button
              type="button"
              onClick={() => onAddTask?.(column)}
              className="inline-flex items-center justify-center gap-2 rounded-lg border-2 border-dashed border-[#2C2C2C] px-4 py-2 text-label-caps transition-all hover:bg-surface-variant hover:text-on-surface"
            >
              <span className="material-symbols-outlined text-sm" aria-hidden="true">
                add
              </span>
              {t('task.addTask')}
            </button>
          </div>
        ) : (
          tasks.map((task) => (
            <TaskCard
              key={task.id}
              task={task}
              done={done}
              onOpen={onOpenTask}
              onDragStart={onTaskDragStart}
              onDragEnd={onTaskDragEnd}
            />
          ))
        )}
      </div>

      {tasks.length > 0 && (
        <div className="border-t border-[#2C2C2C] p-4">
          <button
            type="button"
            onClick={() => onAddTask?.(column)}
            className="flex w-full items-center justify-center gap-2 rounded-lg border-2 border-dashed border-[#2C2C2C] py-2 text-label-caps text-on-surface-variant transition-all hover:bg-surface-variant hover:text-on-surface"
          >
            <span className="material-symbols-outlined text-sm" aria-hidden="true">
              add
            </span>
            {t('task.addTask')}
          </button>
        </div>
      )}
    </section>
  );
}
