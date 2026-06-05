// <BoardShell> — the authenticated board surface.
//
// Renders the full StickyFlow board layout (SideNav, TopNav, columns,
// sticky-note cards) implemented in task 16.1. Only reachable after login, so
// an unauthenticated request never sees any Task (Req 12.8). The API client is
// injectable so tests can supply a fake without touching the network.
//
// Owns the "currently opened Task" state so activating a card opens the
// <TaskDetailPanel> (task 16.3) and closing it returns to the board. Closing
// only clears local UI state — it never mutates Task data (Req 13.7).

import { useState } from 'react';
import type { Task } from '@kanban/domain';
import { apiClient, type ApiClient } from '../api/client.js';
import { BoardLayout, TaskDetailPanel } from '../board/index.js';

export interface BoardShellProps {
  /** API client override (tests inject a fake); defaults to the real client. */
  client?: ApiClient;
}

export function BoardShell({ client = apiClient }: BoardShellProps = {}): JSX.Element {
  // The Task whose detail panel is open, or null when the board is showing.
  const [openTask, setOpenTask] = useState<Task | null>(null);

  return (
    <>
      <BoardLayout client={client} onOpenTask={setOpenTask} />
      {openTask !== null && (
        <TaskDetailPanel
          task={openTask}
          client={client}
          onClose={() => setOpenTask(null)}
        />
      )}
    </>
  );
}
