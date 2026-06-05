import { describe, it, expect, vi } from 'vitest';
import { useState } from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { Task } from '@kanban/domain';
import { persistenceError } from '@kanban/domain';
import { useBoardMoves } from './useBoardMoves.js';
import type { ApiClient } from '../api/client.js';

function makeTask(id: string, status: string): Task {
  return {
    id,
    title: `Task ${id}`,
    description: '',
    category: '',
    assignee: null,
    creator: { id: 'c1', displayName: 'Creator', type: 'user' },
    status,
    subtasks: [],
    notes: [],
    tags: [],
    archived: false,
    createdAt: '2024-01-01T00:00:00Z',
    updatedAt: '2024-01-01T00:00:00Z',
  };
}

/**
 * Harness that owns Task state (like `useBoardData`) and wires `useBoardMoves`.
 * It exposes each task's id→status mapping and the current move error so tests
 * can assert on the optimistic move / rollback behavior.
 */
function Harness({
  client,
  initial,
}: {
  client: Pick<ApiClient, 'moveTask'>;
  initial: Task[];
}): JSX.Element {
  const [tasks, setTasks] = useState<Task[]>(initial);
  const { moveTask, moveError } = useBoardMoves({ client, tasks, setTasks });

  return (
    <div>
      <span data-testid="statuses">
        {tasks.map((t) => `${t.id}:${t.status}`).join(',')}
      </span>
      <span data-testid="move-error">{moveError ?? ''}</span>
      <button type="button" onClick={() => moveTask('t1', 'doing')}>
        move-to-doing
      </button>
      <button type="button" onClick={() => moveTask('t1', 'todo')}>
        move-to-same
      </button>
    </div>
  );
}

describe('useBoardMoves', () => {
  it('sends exactly one moveTask request and moves the card on a cross-column drop (Req 3.1, 3.5)', async () => {
    const moveTaskApi = vi
      .fn<ApiClient['moveTask']>()
      .mockResolvedValue({ ...makeTask('t1', 'doing'), updatedAt: '2024-09-09T00:00:00Z' });
    const client = { moveTask: moveTaskApi };

    render(<Harness client={client} initial={[makeTask('t1', 'todo')]} />);

    fireEvent.click(screen.getByText('move-to-doing'));

    // Optimistic move is reflected immediately.
    expect(screen.getByTestId('statuses')).toHaveTextContent('t1:doing');

    await waitFor(() => expect(moveTaskApi).toHaveBeenCalledTimes(1));
    expect(moveTaskApi).toHaveBeenCalledWith('t1', 'doing');
    // Card stays in the new column after the server confirms (Req 3.5).
    expect(screen.getByTestId('statuses')).toHaveTextContent('t1:doing');
    expect(screen.getByTestId('move-error')).toHaveTextContent('');
  });

  it('sends NO request when dropping into the same column (Req 3.7)', async () => {
    const moveTaskApi = vi.fn<ApiClient['moveTask']>();
    const client = { moveTask: moveTaskApi };

    render(<Harness client={client} initial={[makeTask('t1', 'todo')]} />);

    fireEvent.click(screen.getByText('move-to-same'));

    expect(moveTaskApi).not.toHaveBeenCalled();
    expect(screen.getByTestId('statuses')).toHaveTextContent('t1:todo');
  });

  it('rolls the card back to its original column and surfaces an error on failure (Req 3.6)', async () => {
    const moveTaskApi = vi
      .fn<ApiClient['moveTask']>()
      .mockRejectedValue(persistenceError('server is down'));
    const client = { moveTask: moveTaskApi };

    render(<Harness client={client} initial={[makeTask('t1', 'todo')]} />);

    fireEvent.click(screen.getByText('move-to-doing'));

    // Optimistic move applied first...
    expect(screen.getByTestId('statuses')).toHaveTextContent('t1:doing');

    // ...then rolled back after the request fails, with an error message.
    await waitFor(() => expect(screen.getByTestId('statuses')).toHaveTextContent('t1:todo'));
    expect(screen.getByTestId('move-error')).toHaveTextContent('server is down');
    expect(moveTaskApi).toHaveBeenCalledTimes(1);
  });
});
