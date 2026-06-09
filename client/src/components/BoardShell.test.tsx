import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { ChangeLogEntry, Column, Tag, Task } from '@kanban/domain';
import { BoardShell } from './BoardShell.js';
import { AuthProvider } from '../auth/AuthContext.js';
import { I18nProvider } from '../i18n/index.js';
import type { ApiClient, AuthStatus } from '../api/client.js';

const USER = { id: 'u1', username: 'alice', displayName: 'Alice' };

const COLUMNS: Column[] = [
  { id: 'todo', name: 'To Do', position: 0, baseGroup: 'To Do' },
  { id: 'doing', name: 'Doing', position: 1, baseGroup: 'Doing' },
  { id: 'done', name: 'Done', position: 2, baseGroup: 'Done' },
];

function makeTask(overrides: Partial<Task> & Pick<Task, 'id' | 'status'>): Task {
  return {
    title: `Task ${overrides.id}`,
    description: '',
    category: '',
    assignee: null,
    creator: { id: 'c1', displayName: 'Creator', type: 'user' },
    subtasks: [],
    notes: [],
    tags: [],
    archived: false,
    createdAt: '2024-01-01T00:00:00Z',
    updatedAt: '2024-01-01T00:00:00Z',
    ...overrides,
  };
}

function fakeClient(overrides: Partial<ApiClient> = {}): ApiClient {
  const authed: AuthStatus = { authenticated: true, user: USER };
  return {
    getAuthStatus: vi.fn(async () => authed),
    login: vi.fn(async () => USER),
    logout: vi.fn(async () => undefined),
    listColumns: vi.fn(async () => COLUMNS),
    listTasks: vi.fn(async () => [makeTask({ id: 't1', status: 'todo', title: 'Openable' })]),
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

function renderShell(client: ApiClient): void {
  render(
    <I18nProvider defaultLocale="vi">
      <AuthProvider client={client}>
        <BoardShell client={client} />
      </AuthProvider>
    </I18nProvider>,
  );
}

describe('<BoardShell> detail panel wiring (task 16.3)', () => {
  it('opens the detail panel when a card is activated', async () => {
    const client = fakeClient();
    renderShell(client);

    fireEvent.click(await screen.findByTestId('task-card'));

    expect(await screen.findByTestId('task-detail-panel')).toBeInTheDocument();
    expect(screen.getByTestId('detail-title')).toHaveTextContent('Openable');
  });

  it('closes the panel and returns to the board without mutating data (Req 13.7)', async () => {
    const client = fakeClient();
    renderShell(client);

    fireEvent.click(await screen.findByTestId('task-card'));
    await screen.findByTestId('task-detail-panel');

    fireEvent.click(screen.getByTestId('detail-close'));

    await waitFor(() =>
      expect(screen.queryByTestId('task-detail-panel')).not.toBeInTheDocument(),
    );
    // The board is still present; no write methods ran.
    expect(screen.getByTestId('board-area')).toBeInTheDocument();
    expect(client.addNote).not.toHaveBeenCalled();
    expect(client.moveTask).not.toHaveBeenCalled();
  });
});
