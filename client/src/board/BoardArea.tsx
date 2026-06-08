// <BoardArea> — the horizontally-scrolling row of lanes.
//
// Receives display lanes already arranged for the active View_Mode (each lane
// is a synthetic Column header + its ordered, visible Tasks + a real drop
// target) and renders one `<KanbanColumn>` each, in order. In "Humanize" the
// lanes are the three base groups; in "Dev/Agent" the "Doing" group is expanded
// into the four Spec_Stage lanes (Req 18.2–18.4).
//
// Drag-and-drop: a card dropped on a lane moves to that lane's representative
// real Column (`dropColumnId`); lanes that no Column maps to are not drop
// targets. An overall empty indicator is shown when an active filter/view
// matches no cards (Req 20.6, 20.9).

import type { Task } from '@kanban/domain';
import { KanbanColumn } from './KanbanColumn.js';
import type { LaneView } from './boardModel.js';
import type { ReactNode } from 'react';
import { useI18n } from '../i18n/index.js';

export interface BoardAreaProps {
  /** Display lanes for the active View_Mode (see {@link LaneView}). */
  lanes: LaneView[];
  onOpenTask?: (task: Task) => void;
  /** Begin quick-creating a Task in a lane. */
  onAddTask?: (columnId: string) => void;
  /** Notify the board that a card drag has started (Req 3.1). */
  onTaskDragStart?: (task: Task) => void;
  /** Notify the board that a card drag has ended. */
  onTaskDragEnd?: (task: Task) => void;
  /**
   * A card was dropped on a lane. `columnId` is the real Column the card should
   * move into (the lane's `dropColumnId`); the board decides whether to send a
   * request (different Column → Req 3.1) or ignore it (same Column → Req 3.7).
   */
  onTaskDrop?: (taskId: string, columnId: string) => void;
  /**
   * A view-specific banner rendered at the top of the board area (inside the
   * scrolling region). Used to differentiate the "Backlog" view from "Active
   * Sprint" (Bug 3); omitted for the default working board.
   */
  banner?: ReactNode;
  /**
   * Whether an active Task_Filter / view matched no visible cards at all, so an
   * overall "no matches" indicator should be shown (Req 20.6, 20.9).
   */
  noFilterMatches?: boolean;
}

export function BoardArea({
  lanes,
  onOpenTask,
  onAddTask,
  onTaskDragStart,
  onTaskDragEnd,
  onTaskDrop,
  banner,
  noFilterMatches = false,
}: BoardAreaProps): JSX.Element {
  const { t } = useI18n();
  return (
    <main
      className="kanban-scroll flex flex-1 flex-col overflow-y-hidden overflow-x-auto bg-[#121212] p-gutter"
      data-testid="board-area"
    >
      {banner}

      {/* Overall "nothing matches the filter" indicator (Req 20.6, 20.9). */}
      {noFilterMatches && (
        <p
          className="mb-gutter rounded-lg border-2 border-dashed border-[#2C2C2C] px-4 py-3 text-center text-body-sm text-on-surface-variant"
          data-testid="board-empty"
          role="status"
        >
          {t('board.noFilterMatches')}
        </p>
      )}

      <div className="flex h-full min-w-max gap-gutter">
        {lanes.map((lane) => {
          // Wire a drop target only when a real Column maps to this lane; an
          // empty Spec_Stage lane (no mapped Column) is not a drop target.
          const dropColumnId = lane.dropColumnId;
          const handleDrop =
            onTaskDrop === undefined || dropColumnId === null
              ? undefined
              : (taskId: string): void => onTaskDrop(taskId, dropColumnId);

          return (
            <KanbanColumn
              key={lane.column.id}
              column={lane.column}
              tasks={lane.tasks}
              onOpenTask={onOpenTask}
              onAddTask={() => {
                if (dropColumnId !== null) {
                  onAddTask?.(dropColumnId);
                }
              }}
              onTaskDragStart={onTaskDragStart}
              onTaskDragEnd={onTaskDragEnd}
              onTaskDrop={handleDrop === undefined ? undefined : (taskId) => handleDrop(taskId)}
            />
          );
        })}
      </div>
    </main>
  );
}
