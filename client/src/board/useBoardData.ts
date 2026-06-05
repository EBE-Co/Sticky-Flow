// useBoardData — loads and holds the board's Columns, Tasks and Tags.
//
// Fetches `listColumns` + `listTasks` + `listTags` from the API client on mount
// and exposes a `reload` action used by the error-retry control (Req 1.6, 1.7).
//
// Key behaviors:
//  - A failed (re)load keeps the previously displayed data so cards already on
//    screen are not wiped out by a transient error (Req 1.6).
//  - `status` reflects the *current* attempt; `hasData` lets the UI decide
//    between a full-screen error (nothing loaded yet) and an inline retry
//    banner over existing cards.

import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { isAppError, type Column, type Tag, type Task } from '@kanban/domain';
import type { ApiClient } from '../api/client.js';

/** Lifecycle of a board data load. */
export type BoardStatus = 'loading' | 'ready' | 'error';

/** The data + state exposed by {@link useBoardData}. */
export interface BoardData {
  status: BoardStatus;
  columns: Column[];
  tasks: Task[];
  tags: Tag[];
  /** Whether any data has ever loaded (drives full-screen vs inline error). */
  hasData: boolean;
  /** Human-readable error message for the current failed attempt, if any. */
  error: string | null;
  /** Re-fetch all board data (Req 1.7). */
  reload: () => void;
  /**
   * Update the local Task list without a server round-trip. Used for optimistic
   * drag-and-drop moves + rollback (Req 3.5, 3.6) and for hiding archived cards
   * (Req 5.2). Accepts a value or an updater, like `useState`'s setter.
   */
  setTasks: Dispatch<SetStateAction<Task[]>>;
  /**
   * Update the local Column list without a server round-trip. Used by the live
   * Sync_Channel to add a Column created elsewhere (Req 8.6). Accepts a value
   * or an updater, like `useState`'s setter.
   */
  setColumns: Dispatch<SetStateAction<Column[]>>;
}

/** Extract a user-facing message from an unknown thrown value. */
function errorMessage(cause: unknown): string {
  if (isAppError(cause)) {
    return cause.message;
  }
  return 'Không thể tải dữ liệu công việc.';
}

export function useBoardData(client: ApiClient): BoardData {
  const [status, setStatus] = useState<BoardStatus>('loading');
  const [columns, setColumns] = useState<Column[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [tags, setTags] = useState<Tag[]>([]);
  const [hasData, setHasData] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Bumping this triggers the effect to re-run (a fresh load attempt).
  const [attempt, setAttempt] = useState(0);

  const reload = useCallback(() => {
    setAttempt((n) => n + 1);
  }, []);

  useEffect(() => {
    let active = true;
    setStatus('loading');
    setError(null);

    void (async () => {
      try {
        const [nextColumns, nextTasks, nextTags] = await Promise.all([
          client.listColumns(),
          client.listTasks(),
          client.listTags(),
        ]);
        if (!active) return;
        // Successful load: replace data and clear any prior error.
        setColumns(nextColumns);
        setTasks(nextTasks);
        setTags(nextTags);
        setHasData(true);
        setStatus('ready');
      } catch (cause) {
        if (!active) return;
        // Keep previously displayed data on failure (Req 1.6); surface error.
        setError(errorMessage(cause));
        setStatus('error');
      }
    })();

    return () => {
      active = false;
    };
  }, [client, attempt]);

  return { status, columns, tasks, tags, hasData, error, reload, setTasks, setColumns };
}
