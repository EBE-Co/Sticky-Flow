import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { ChangeLogEntry, Tag } from '@kanban/domain';
import { persistenceError } from '@kanban/domain';
import { ChangeLogList } from './ChangeLogList.js';
import type { ApiClient, AuthStatus } from '../api/client.js';

const USER = { id: 'u1', username: 'alice', displayName: 'Alice' };

function entry(overrides: Partial<ChangeLogEntry> & Pick<ChangeLogEntry, 'id' | 'createdAt'>): ChangeLogEntry {
  return {
    entityType: 'task',
    entityId: 't1',
    operationType: 'update',
    actorId: 'u1',
    actorName: 'Alice',
    origin: 'UI',
    ...overrides,
  };
}

function fakeClient(overrides: Partial<ApiClient> = {}): ApiClient {
  const authed: AuthStatus = { authenticated: true, user: USER };
  return {
    getAuthStatus: vi.fn(async () => authed),
    login: vi.fn(async () => USER),
    logout: vi.fn(async () => undefined),
    listColumns: vi.fn(async () => []),
    listTasks: vi.fn(async () => []),
    listTags: vi.fn(async (): Promise<Tag[]> => []),
    moveTask: vi.fn(async () => {
      throw new Error('moveTask not stubbed');
    }),
    addNote: vi.fn(async () => {
      throw new Error('addNote not stubbed');
    }),
    getChangeLog: vi.fn(async (): Promise<ChangeLogEntry[]> => []),
    ...overrides,
  };
}

describe('<ChangeLogList>', () => {
  it('shows the empty indicator when there is no history (Req 22.4)', async () => {
    const client = fakeClient({ getChangeLog: vi.fn(async () => []) });
    render(<ChangeLogList taskId="t1" client={client} />);

    expect(await screen.findByTestId('changelog-empty')).toHaveTextContent(
      'Chưa có lịch sử thay đổi',
    );
  });

  it('fetches history for the task and renders an entry per record (Req 22.3)', async () => {
    const getChangeLog = vi.fn(async () => [
      entry({ id: 'c1', createdAt: '2024-01-01T00:00:00Z', operationType: 'create' }),
    ]);
    const client = fakeClient({ getChangeLog });
    render(<ChangeLogList taskId="t-42" client={client} />);

    await screen.findByTestId('changelog-list');
    expect(getChangeLog).toHaveBeenCalledWith('t-42');
    expect(screen.getAllByTestId('changelog-entry')).toHaveLength(1);
  });

  it('orders entries newest-first regardless of input order (Req 22.3)', async () => {
    const getChangeLog = vi.fn(async () => [
      entry({ id: 'old', createdAt: '2024-01-01T00:00:00Z', operationType: 'create' }),
      entry({ id: 'new', createdAt: '2024-03-01T00:00:00Z', operationType: 'archive' }),
      entry({ id: 'mid', createdAt: '2024-02-01T00:00:00Z', operationType: 'move' }),
    ]);
    const client = fakeClient({ getChangeLog });
    render(<ChangeLogList taskId="t1" client={client} />);

    await screen.findByTestId('changelog-list');
    const ops = screen.getAllByTestId('changelog-operation').map((el) => el.textContent);
    expect(ops).toEqual(['archive', 'move', 'create']);
  });

  it('shows an error message when the fetch fails', async () => {
    const client = fakeClient({
      getChangeLog: vi.fn(async () => {
        throw persistenceError('boom');
      }),
    });
    render(<ChangeLogList taskId="t1" client={client} />);

    expect(await screen.findByTestId('changelog-error')).toHaveTextContent('boom');
  });
});
