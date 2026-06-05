// useBoardMoves — optimistic drag-and-drop moves with rollback (Req 3).
//
// Encapsulates the board's "move a card to another Column" interaction so the
// request/no-request and optimistic-update/rollback decisions live in one
// testable unit rather than spread across the React tree:
//
//  - Dropping a card on a DIFFERENT Column → optimistically move it in local
//    state and send EXACTLY ONE `moveTask` request (Req 3.1). On success the
//    card stays and is reconciled with the server's authoritative Task (Req
//    3.5). On failure the card is rolled back to its original Column and an
//    error message describing the cause is surfaced (Req 3.6).
//  - Dropping a card on the SAME Column it already occupies → send NO request
//    and leave the card where it is (Req 3.7).
//
// Task state is owned by `useBoardData`; this hook mutates it through the
// injected `setTasks` setter so moves apply/roll back without a full reload.

import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { isAppError, type Task } from '@kanban/domain';
import type { ApiClient } from '../api/client.js';
import { nowIsoSeconds, withTaskMoved, withTaskReplaced } from './boardModel.js';

/** Arguments for {@link useBoardMoves}. */
export interface UseBoardMovesArgs {
  /** API client (only `moveTask` is used); tests inject a fake. */
  client: Pick<ApiClient, 'moveTask'>;
  /** Current board Tasks (used to find the dragged card + its origin). */
  tasks: Task[];
  /** Setter that updates the board's Task list (from `useBoardData`). */
  setTasks: Dispatch<SetStateAction<Task[]>>;
}

/** The move action + error surface returned by {@link useBoardMoves}. */
export interface BoardMoves {
  /**
   * Move the Task `taskId` to Column `toColumnId`. No-op when the Task is
   * unknown or already in the target Column (Req 3.7); otherwise applies an
   * optimistic move and sends one request (Req 3.1).
   */
  moveTask: (taskId: string, toColumnId: string) => void;
  /** Message describing the last failed move, or null (Req 3.6). */
  moveError: string | null;
  /** Clear the current move error (e.g. when the user dismisses the banner). */
  clearMoveError: () => void;
}

/** Extract a user-facing message describing why a move failed (Req 3.6). */
function moveErrorMessage(cause: unknown): string {
  if (isAppError(cause)) {
    return cause.message;
  }
  if (cause instanceof Error && cause.message !== '') {
    return cause.message;
  }
  return 'Không thể di chuyển công việc.';
}

export function useBoardMoves({ client, tasks, setTasks }: UseBoardMovesArgs): BoardMoves {
  // Keep the latest tasks in a ref so `moveTask` reads current state without
  // being re-created on every render (and without stale-closure bugs).
  const tasksRef = useRef(tasks);
  tasksRef.current = tasks;

  const [moveError, setMoveError] = useState<string | null>(null);

  const moveTask = useCallback(
    (taskId: string, toColumnId: string): void => {
      const original = tasksRef.current.find((task) => task.id === taskId);
      // Unknown card: nothing to move.
      if (original === undefined) {
        return;
      }
      // Same-column drop: send NO request, leave the card in place (Req 3.7).
      if (original.status === toColumnId) {
        return;
      }

      // Optimistic move: reflect the new Column immediately (Req 3.5). Bump
      // `updatedAt` so the card sorts to the top of its new lane (Req 1.2).
      setTasks((prev) => withTaskMoved(prev, taskId, toColumnId, nowIsoSeconds()));

      // Send EXACTLY ONE update request (Req 3.1).
      void (async () => {
        try {
          const updated = await client.moveTask(taskId, toColumnId);
          // Reconcile with the server's authoritative Task on success (Req 3.5).
          setTasks((prev) => withTaskReplaced(prev, updated));
        } catch (cause) {
          // Roll the card back to its original Column (Req 3.6) and surface why.
          setTasks((prev) => withTaskReplaced(prev, original));
          setMoveError(moveErrorMessage(cause));
        }
      })();
    },
    [client, setTasks],
  );

  const clearMoveError = useCallback(() => setMoveError(null), []);

  return { moveTask, moveError, clearMoveError };
}
