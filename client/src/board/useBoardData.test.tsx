import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { Column, Tag, Task } from '@kanban/domain';
import { persistenceError } from '@kanban/domain';
import { useBoardData } from './useBoardData.js';
import type { ApiClient, AuthStatus } from '../api/client.js';

const COLUMNS: Column[] = [{ id: 'todo', name: 'To Do', position: 0, baseGroup: 'To Do' }];

function makeTask(id: string): Task {
  return {
    id,
    title: `Task ${id}`,
    description: '',
    category: '',
    assignee: null,
    creator: { id: 'c1', displayName: 'Creator', type: 'user' },
    status: 'todo',
    subtasks: [],
    notes: [],
    tags: [],
    archived: false,
    createdAt: '2024-01-01T00:00:00Z',
    updatedAt: '2024-01-01T00:00:00Z',
  };
}

function fakeClient(overrides: Partial<ApiClient> = {}): ApiClient {
  const authed: AuthStatus = { authenticated: true, user: null };
  return {
    getAuthStatus: vi.fn(async () => authed),
    login: vi.fn(),
    logout: vi.fn(async () => undefined),
    listColumns: vi.fn(async () => COLUMNS),
    listTasks: vi.fn(async () => []),
    listTags: vi.fn(async (): Promise<Tag[]> => []),
    moveTask: vi.fn(async () => {
      throw new Error('moveTask not stubbed');
    }),
    addNote: vi.fn(async () => {
      throw new Error('addNote not stubbed');
    }),
    getChangeLog: vi.fn(async () => []),
    ...overrides,
  };
}

/** Tiny harness component that surfaces the hook state into the DOM. */
function Harness({ client }: { client: ApiClient }): JSX.Element {
  const { status, tasks, error, reload } = useBoardData(client);
  return (
    <div>
      <span data-testid="status">{status}</span>
      <span data-testid="task-ids">{tasks.map((t) => t.id).join(',')}</span>
      <span data-testid="error">{error ?? ''}</span>
      <button type="button" onClick={reload}>
        reload
      </button>
    </div>
  );
}

describe('useBoardData', () => {
  it('loads columns, tasks and tags on mount', async () => {
    const client = fakeClient({ listTasks: vi.fn(async () => [makeTask('t1')]) });
    render(<Harness client={client} />);

    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('ready'));
    expect(screen.getByTestId('task-ids')).toHaveTextContent('t1');
    expect(client.listColumns).toHaveBeenCalledOnce();
    expect(client.listTags).toHaveBeenCalledOnce();
  });

  it('keeps previously loaded tasks when a reload fails (Req 1.6)', async () => {
    const listTasks = vi
      .fn<ApiClient['listTasks']>()
      .mockResolvedValueOnce([makeTask('t1')])
      .mockRejectedValueOnce(persistenceError('reload failed'));
    const client = fakeClient({ listTasks });

    render(<Harness client={client} />);

    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('ready'));
    expect(screen.getByTestId('task-ids')).toHaveTextContent('t1');

    // Reload fails: status flips to error but the previous card data is kept.
    fireEvent.click(screen.getByText('reload'));
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('error'));
    expect(screen.getByTestId('task-ids')).toHaveTextContent('t1');
    expect(screen.getByTestId('error')).toHaveTextContent('reload failed');
  });

  it('recovers to ready data after a successful retry (Req 1.7)', async () => {
    const listTasks = vi
      .fn<ApiClient['listTasks']>()
      .mockRejectedValueOnce(persistenceError('first fail'))
      .mockResolvedValue([makeTask('t9')]);
    const client = fakeClient({ listTasks });

    render(<Harness client={client} />);

    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('error'));

    fireEvent.click(screen.getByText('reload'));
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('ready'));
    expect(screen.getByTestId('task-ids')).toHaveTextContent('t9');
  });
});
