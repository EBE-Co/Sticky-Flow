// useArchiveHide — remove an archived Task_Card from the board, with retries.
//
// When a Task becomes archived (via an archive action or a sync event), its
// card must be hidden from every Column (Req 5.2). Hiding is modelled as
// removing the Task from the board's rendered Task list; `arrangeBoard` already
// drops archived Tasks, so marking it archived locally takes it off the board.
//
// The bounded-retry policy (up to 3 retries at 1-second intervals, then an
// error — Req 5.3, 5.4) lives in the framework-free `hideArchivedWithRetry`
// helper; this hook adapts it to React state via the injected `setTasks`.

import { useCallback, useState, type Dispatch, type SetStateAction } from 'react';
import type { Task } from '@kanban/domain';
import { hideArchivedWithRetry, realDelay, type Delay } from './archiveHide.js';

/** Arguments for {@link useArchiveHide}. */
export interface UseArchiveHideArgs {
  /** Setter that updates the board's Task list (from `useBoardData`). */
  setTasks: Dispatch<SetStateAction<Task[]>>;
  /** Injectable delay for the retry interval (tests pass a fake delay). */
  delay?: Delay;
}

/** A Task is "visible" on the board when it exists and is not archived. */
function isVisible(tasks: Task[], taskId: string): boolean {
  return tasks.some((task) => task.id === taskId && !task.archived);
}

/** The hide action + error surface returned by {@link useArchiveHide}. */
export interface ArchiveHide {
  /**
   * Hide the archived Task `taskId` from the board, retrying as needed (Req
   * 5.2-5.4). Resolves once the card is hidden or all retries are exhausted.
   */
  hideArchived: (taskId: string) => Promise<void>;
  /** Message set when a card could not be hidden after retries (Req 5.4). */
  hideError: string | null;
  /** Clear the current hide error. */
  clearHideError: () => void;
}

export function useArchiveHide({ setTasks, delay = realDelay }: UseArchiveHideArgs): ArchiveHide {
  const [hideError, setHideError] = useState<string | null>(null);

  const hideArchived = useCallback(
    async (taskId: string): Promise<void> => {
      // `attemptHide` marks the Task archived (so `arrangeBoard` drops its
      // card) and records whether the hide actually took effect by inspecting
      // the post-update list inside the functional updater. This avoids relying
      // on a React re-render to observe the change: if the board's setter
      // ignores the update (the card was re-added by a sync event), `hiddenNow`
      // stays false and the retry loop keeps going (Req 5.3).
      let hiddenNow = false;
      const attemptHide = (): void => {
        hiddenNow = false;
        setTasks((prev) => {
          const next = prev.map((task) =>
            task.id === taskId ? { ...task, archived: true } : task,
          );
          hiddenNow = !isVisible(next, taskId);
          return next;
        });
      };

      const hidden = await hideArchivedWithRetry({
        attemptHide,
        isHidden: () => hiddenNow,
        delay,
      });

      if (!hidden) {
        // Could not hide after retries; leave archived=true untouched (Req 5.4).
        setHideError('Không thể ẩn thẻ công việc đã lưu trữ.');
      }
    },
    [setTasks, delay],
  );

  const clearHideError = useCallback(() => setHideError(null), []);

  return { hideArchived, hideError, clearHideError };
}
