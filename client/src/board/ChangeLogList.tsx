// <ChangeLogList> — renders a Task's change history (audit log).
//
// Fetches the Task's Change_Log_Entry list via `api.getChangeLog(task.id)`
// (Req 22.3) and renders the entries newest-first. The server is expected to
// return entries already ordered by `createdAt` descending (Property 19), but
// this component re-sorts defensively so the newest-first guarantee holds even
// if the transport reorders them.
//
// States:
//  - loading: a status message while the fetch is in flight.
//  - error: an inline message (read-only; the panel stays usable).
//  - empty: the "Chưa có lịch sử thay đổi" indicator (Req 22.4).
//  - loaded: one row per entry (operation, actor, origin, timestamp).
//
// This component is read-only — opening or viewing history never mutates Task
// data (Req 13.7).

import { useEffect, useState } from 'react';
import type { ChangeLogEntry } from '@kanban/domain';
import { isAppError } from '@kanban/domain';
import type { ApiClient } from '../api/client.js';
import { formatDateTime } from './dateFormat.js';

export interface ChangeLogListProps {
  taskId: string;
  client: ApiClient;
}

type LoadState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'loaded'; entries: ChangeLogEntry[] };

/** Compare two entries so the newest `createdAt` sorts first. */
function byCreatedAtDesc(a: ChangeLogEntry, b: ChangeLogEntry): number {
  // ISO 8601 strings sort lexicographically in chronological order, so a plain
  // string comparison is enough and avoids `Date` parsing surprises.
  if (a.createdAt < b.createdAt) return 1;
  if (a.createdAt > b.createdAt) return -1;
  return 0;
}

/**
 * Vietnamese label for the operation's Origin (Req 21). MCP-originated entries
 * are attributed to the linked account's agent/user name (carried in
 * `actorName`), so no redundant origin label is appended for them (Bug 4); the
 * UI-origin label is preserved unchanged (req 3.6).
 */
function originLabel(origin: ChangeLogEntry['origin']): string | null {
  return origin === 'MCP' ? null : 'Giao diện (UI)';
}

export function ChangeLogList({ taskId, client }: ChangeLogListProps): JSX.Element {
  const [state, setState] = useState<LoadState>({ status: 'loading' });

  useEffect(() => {
    let active = true;
    setState({ status: 'loading' });

    client
      .getChangeLog(taskId)
      .then((entries) => {
        if (!active) return;
        const ordered = [...entries].sort(byCreatedAtDesc);
        setState({ status: 'loaded', entries: ordered });
      })
      .catch((error: unknown) => {
        if (!active) return;
        const message = isAppError(error)
          ? error.message
          : 'Không thể tải lịch sử thay đổi.';
        setState({ status: 'error', message });
      });

    // Ignore the result of an in-flight request if the Task changes / unmounts.
    return () => {
      active = false;
    };
  }, [taskId, client]);

  if (state.status === 'loading') {
    return (
      <p className="text-body-sm text-on-surface-variant" role="status" data-testid="changelog-loading">
        Đang tải lịch sử thay đổi…
      </p>
    );
  }

  if (state.status === 'error') {
    return (
      <p className="text-body-sm text-error" role="alert" data-testid="changelog-error">
        {state.message}
      </p>
    );
  }

  if (state.entries.length === 0) {
    return (
      <p className="text-body-sm italic text-on-surface-variant" data-testid="changelog-empty">
        Chưa có lịch sử thay đổi
      </p>
    );
  }

  return (
    <ol className="flex flex-col gap-2" data-testid="changelog-list">
      {state.entries.map((entry) => (
        <li
          key={entry.id}
          className="rounded-lg border border-outline/40 bg-surface px-3 py-2 text-body-sm"
          data-testid="changelog-entry"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <span className="font-semibold text-on-surface" data-testid="changelog-operation">
              {entry.operationType}
              {entry.field !== undefined && entry.field !== '' ? ` · ${entry.field}` : ''}
            </span>
            <time className="text-on-surface-variant" dateTime={entry.createdAt}>
              {formatDateTime(entry.createdAt)}
            </time>
          </div>
          <div className="mt-0.5 text-on-surface-variant">
            {entry.actorName}
            {originLabel(entry.origin) !== null ? ` · ${originLabel(entry.origin)}` : ''}
          </div>
        </li>
      ))}
    </ol>
  );
}
