import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import type React from 'react';
import type { Column, Tag, Task } from '@kanban/domain';
import { persistenceError } from '@kanban/domain';
import { BoardLayout } from './BoardLayout.js';
import type { SyncSocket } from './useSyncChannel.js';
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

/** Build a fake ApiClient (authenticated by default) with overridable methods. */
function fakeClient(overrides: Partial<ApiClient> = {}): ApiClient {
  const authed: AuthStatus = { authenticated: true, user: USER };
  return {
    getAuthStatus: vi.fn(async () => authed),
    login: vi.fn(async () => USER),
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

/** Render BoardLayout inside an AuthProvider primed with the same client. */
function renderBoard(client: ApiClient, props: Partial<React.ComponentProps<typeof BoardLayout>> = {}): void {
  render(
    <I18nProvider>
      <AuthProvider client={client}>
        <BoardLayout client={client} {...props} />
      </AuthProvider>
    </I18nProvider>,
  );
}

describe('<BoardLayout>', () => {
  it('renders columns in position order with count badges and cards', async () => {
    const client = fakeClient({
      listTasks: vi.fn(async () => [
        makeTask({ id: 't1', status: 'todo' }),
        makeTask({ id: 't2', status: 'doing' }),
      ]),
    });

    renderBoard(client);

    await screen.findByTestId('board-area');
    const columns = screen.getAllByTestId('kanban-column');
    expect(columns.map((c) => c.getAttribute('data-column-id'))).toEqual([
      'To Do',
      'Doing',
      'Done',
    ]);
    expect(screen.getAllByTestId('task-card')).toHaveLength(2);
    // The empty Done column shows its empty state (Req 1.5).
    expect(screen.getByTestId('column-empty')).toBeInTheDocument();
  });

  it('shows a full-screen error with retry when the initial load fails (Req 1.6)', async () => {
    const client = fakeClient({
      listColumns: vi.fn(async () => {
        throw persistenceError('boom');
      }),
    });

    renderBoard(client);

    expect(await screen.findByTestId('board-error')).toBeInTheDocument();
    expect(screen.getByText('boom')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Thử lại' })).toBeInTheDocument();
    expect(screen.queryByTestId('board-area')).not.toBeInTheDocument();
  });

  it('reloads board data when retry is activated (Req 1.7)', async () => {
    const listColumns = vi
      .fn<ApiClient['listColumns']>()
      .mockRejectedValueOnce(persistenceError('temporary'))
      .mockResolvedValue(COLUMNS);
    const client = fakeClient({ listColumns });

    renderBoard(client);

    fireEvent.click(await screen.findByRole('button', { name: 'Thử lại' }));

    await screen.findByTestId('board-area');
    expect(listColumns).toHaveBeenCalledTimes(2);
  });

  it('shows a loading indicator before the first load resolves', async () => {
    let resolveColumns: (cols: Column[]) => void = () => {};
    const client = fakeClient({
      listColumns: vi.fn(
        () =>
          new Promise<Column[]>((resolve) => {
            resolveColumns = resolve;
          }),
      ),
    });

    renderBoard(client);

    expect(screen.getByTestId('board-loading')).toBeInTheDocument();
    resolveColumns(COLUMNS);
    await waitFor(() => expect(screen.queryByTestId('board-loading')).not.toBeInTheDocument());
  });
});

describe('<BoardLayout> filter + View_Mode (task 16.4)', () => {
  /** Find the lane (kanban-column) with the given synthetic lane id. */
  function lane(laneId: string): HTMLElement {
    const found = screen
      .getAllByTestId('kanban-column')
      .find((el) => el.getAttribute('data-column-id') === laneId);
    if (found === undefined) {
      throw new Error(`lane "${laneId}" not found`);
    }
    return found;
  }

  it('narrows visible cards by the title filter, case-insensitively (Req 20.2)', async () => {
    const client = fakeClient({
      listTasks: vi.fn(async () => [
        makeTask({ id: 't1', status: 'todo', title: 'Fix login bug' }),
        makeTask({ id: 't2', status: 'todo', title: 'Write docs' }),
      ]),
    });

    renderBoard(client);
    await screen.findByTestId('board-area');
    expect(screen.getAllByTestId('task-card')).toHaveLength(2);

    fireEvent.change(screen.getByLabelText('Lọc theo tiêu đề'), { target: { value: 'LOGIN' } });

    const cards = screen.getAllByTestId('task-card');
    expect(cards).toHaveLength(1);
    expect(cards[0]).toHaveAttribute('data-task-id', 't1');
  });

  it('narrows visible cards by the Creator filter (Req 20.1, 20.3)', async () => {
    const alice = { id: 'u1', displayName: 'Alice', type: 'user' as const };
    const bob = { id: 'u2', displayName: 'Bob', type: 'user' as const };
    const client = fakeClient({
      listTasks: vi.fn(async () => [
        makeTask({ id: 't1', status: 'todo', creator: alice }),
        makeTask({ id: 't2', status: 'doing', creator: bob }),
      ]),
    });

    renderBoard(client);
    await screen.findByTestId('board-area');

    const dropdown = screen.getByLabelText<HTMLSelectElement>('Lọc theo người tạo');
    // Options are populated from the distinct Creators on the board (Req 20.1).
    const optionValues = Array.from(dropdown.options).map((o) => o.value);
    expect(optionValues).toEqual(['', 'u1', 'u2']);

    fireEvent.change(dropdown, { target: { value: 'u2' } });

    const cards = screen.getAllByTestId('task-card');
    expect(cards).toHaveLength(1);
    expect(cards[0]).toHaveAttribute('data-task-id', 't2');
  });

  it('shows an overall empty indicator when nothing matches the filter (Req 20.6, 20.9)', async () => {
    const client = fakeClient({
      listTasks: vi.fn(async () => [makeTask({ id: 't1', status: 'todo', title: 'Alpha' })]),
    });

    renderBoard(client);
    await screen.findByTestId('board-area');

    fireEvent.change(screen.getByLabelText('Lọc theo tiêu đề'), {
      target: { value: 'no-such-task' },
    });

    expect(screen.getByTestId('board-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('task-card')).not.toBeInTheDocument();
  });

  it('defaults to Humanize: three base-group lanes (Req 18.1)', async () => {
    const client = fakeClient();
    renderBoard(client);
    await screen.findByTestId('board-area');

    expect(
      screen.getAllByTestId('kanban-column').map((c) => c.getAttribute('data-column-id')),
    ).toEqual(['To Do', 'Doing', 'Done']);
    // The default toggle reflects "Humanize" as the active mode.
    expect(screen.getByRole('button', { name: 'Humanize' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('re-lanes Doing tasks into Spec_Stage lanes in Dev/Agent mode (Req 18.3, 18.4, 18.6)', async () => {
    // A board with a custom "Doing"-group column named after a Spec_Stage.
    const columns: Column[] = [
      { id: 'todo', name: 'To Do', position: 0, baseGroup: 'To Do' },
      { id: 'doing', name: 'Doing', position: 1, baseGroup: 'Doing' },
      { id: 'design', name: 'code design', position: 2, baseGroup: 'Doing' },
      { id: 'done', name: 'Done', position: 3, baseGroup: 'Done' },
    ];
    const client = fakeClient({
      listColumns: vi.fn(async () => columns),
      listTasks: vi.fn(async () => [
        makeTask({ id: 'plain', status: 'doing' }),
        makeTask({ id: 'designing', status: 'design' }),
      ]),
    });

    renderBoard(client);
    await screen.findByTestId('board-area');

    // Humanize: both Doing-group tasks live under the single "Doing" lane.
    expect(within(lane('Doing')).getAllByTestId('task-card')).toHaveLength(2);

    // Switch to Dev/Agent — the Doing group splits into the four Spec_Stage lanes.
    fireEvent.click(screen.getByRole('button', { name: 'Dev/Agent' }));

    expect(
      screen.getAllByTestId('kanban-column').map((c) => c.getAttribute('data-column-id')),
    ).toEqual(['To Do', 'creating spec', 'code design', 'task list', 'execute', 'Done']);

    // The plain Doing column maps to the default first stage; the "code design"
    // column maps to its matching Spec_Stage (Req 18.4).
    expect(within(lane('creating spec')).getByTestId('task-card')).toHaveAttribute(
      'data-task-id',
      'plain',
    );
    expect(within(lane('code design')).getByTestId('task-card')).toHaveAttribute(
      'data-task-id',
      'designing',
    );
  });

  it('does not change task data or send requests when toggling View_Mode (Req 18.6)', async () => {
    const moveTask = vi.fn(async () => {
      throw new Error('moveTask should not be called by a view toggle');
    });
    const tasks = [makeTask({ id: 't1', status: 'doing' })];
    const client = fakeClient({ listTasks: vi.fn(async () => tasks), moveTask });

    renderBoard(client);
    await screen.findByTestId('board-area');

    fireEvent.click(screen.getByRole('button', { name: 'Dev/Agent' }));
    fireEvent.click(screen.getByRole('button', { name: 'Humanize' }));

    expect(moveTask).not.toHaveBeenCalled();
    // Underlying task object is untouched by filtering/laning (Req 18.6, 20.7).
    expect(tasks[0]!.status).toBe('doing');
  });
});

describe('<BoardLayout> Sync_Channel (task 16.5)', () => {
  it('shows sync indicator state and applies a live task event', async () => {
    const socket: SyncSocket = { onopen: null, onmessage: null, onclose: null, onerror: null, close: vi.fn() };
    const socketFactory = vi.fn(() => socket);
    const client = fakeClient({
      listTasks: vi.fn(async () => [makeTask({ id: 't1', status: 'todo', title: 'Old title' })]),
    });

    renderBoard(client, { socketFactory });
    await screen.findByTestId('board-area');

    expect(screen.getByTestId('sync-indicator')).toHaveAccessibleName('Mất kết nối đồng bộ');
    expect(socketFactory).toHaveBeenCalledTimes(1);

    const updated = makeTask({ id: 't1', status: 'doing', title: 'Live title' });
    act(() => socket.onopen?.());
    expect(screen.getByTestId('sync-indicator')).toHaveAccessibleName('Đồng bộ ổn định');

    act(() =>
      socket.onmessage?.({
        data: JSON.stringify({ type: 'task.updated', entityId: 't1', entity: updated }),
      }),
    );

    expect(await screen.findByText('Live title')).toBeInTheDocument();
    expect(screen.queryByText('Old title')).not.toBeInTheDocument();
  });
});

describe('<BoardLayout> authenticated management views', () => {
  it('switches sidebar active state and preserves active board until a management view is selected', async () => {
    const client = fakeClient({
      listTasks: vi.fn(async () => [makeTask({ id: 't1', status: 'todo', title: 'Active task' })]),
    });

    renderBoard(client);
    await screen.findByTestId('board-area');
    expect(screen.getByText('Active task')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Active Sprint/i })).toHaveAttribute('aria-current', 'page');

    fireEvent.click(screen.getByRole('link', { name: /Tất cả dự án/i }));

    expect(await screen.findByRole('heading', { name: 'Tất cả dự án' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Tất cả dự án/i })).toHaveAttribute('aria-current', 'page');
    expect(screen.queryByTestId('board-area')).not.toBeInTheDocument();
  });

  it('lists visible projects in the All Projects view', async () => {
    const client = fakeClient({
      listProjects: vi.fn(async () => [
        { id: 'p1', name: 'Alpha', description: 'First' },
        { id: 'p2', name: 'Archived Project', archived: true },
      ]),
    });

    renderBoard(client);
    await screen.findByTestId('board-area');
    fireEvent.click(screen.getByRole('link', { name: /Tất cả dự án/i }));

    expect(await screen.findByText('Alpha')).toBeInTheDocument();
    expect(screen.queryByText('Archived Project')).not.toBeInTheDocument();
  });

  it('adds and removes project members from the All Projects view without page reload', async () => {
    const listProjects = vi.fn(async () => [{ id: 'p1', name: 'Alpha', description: 'First' }]);
    const listProjectMembers = vi
      .fn<NonNullable<ApiClient['listProjectMembers']>>()
      .mockResolvedValueOnce([{ userId: 'u2', displayName: 'Bob', role: 'member' }])
      .mockResolvedValueOnce([{ userId: 'u2', displayName: 'Bob', role: 'member' }, { userId: 'u3', displayName: 'Cara', role: 'member' }])
      .mockResolvedValueOnce([]);
    const addProjectMember = vi.fn(async () => ({ userId: 'u3', displayName: 'Cara', role: 'member' }));
    const removeProjectMember = vi.fn(async () => undefined);
    const client = fakeClient({
      listProjects,
      listProjectMembers,
      addProjectMember,
      removeProjectMember,
    });

    renderBoard(client);
    await screen.findByTestId('board-area');
    fireEvent.click(screen.getByRole('link', { name: /Tất cả dự án/i }));

    expect(await screen.findByText('Bob')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('ID thành viên cho Alpha'), { target: { value: 'u3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Thêm thành viên' }));

    await waitFor(() => expect(addProjectMember).toHaveBeenCalledWith('p1', { userId: 'u3' }));
    expect(await screen.findByText('Cara')).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole('button', { name: 'Xóa thành viên' })[0]!);
    await waitFor(() => expect(removeProjectMember).toHaveBeenCalledWith('p1', 'u2'));
  });

  it('filters archived and completed views to matching records only', async () => {
    const client = fakeClient({
      listArchivedTasks: vi.fn(async () => [
        makeTask({ id: 'a1', status: 'todo', title: 'Archived task', archived: true }),
        makeTask({ id: 'a2', status: 'todo', title: 'Active task', archived: false }),
      ]),
      listCompletedTasks: vi.fn(async () => [
        makeTask({ id: 'd1', status: 'done', title: 'Done task' }),
        makeTask({ id: 'd2', status: 'todo', title: 'Todo task' }),
        makeTask({ id: 'd3', status: 'completed', title: 'Completed task' }),
      ]),
    });

    renderBoard(client);
    await screen.findByTestId('board-area');
    fireEvent.click(screen.getByRole('link', { name: /Đã lưu trữ/i }));
    expect(await screen.findByText('Archived task')).toBeInTheDocument();
    expect(screen.queryByText('Active task')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('link', { name: /Đã hoàn thành/i }));
    expect(await screen.findByText('Done task')).toBeInTheDocument();
    expect(screen.getByText('Completed task')).toBeInTheDocument();
    expect(screen.queryByText('Todo task')).not.toBeInTheDocument();
  });
});

it('creates a task in the requested column and appends it after existing cards', async () => {
  const existing = makeTask({ id: 'old', status: 'doing', title: 'Existing', updatedAt: '2024-01-02T00:00:00Z' });
  const created = makeTask({ id: 'new', status: 'doing', title: 'New UI task', updatedAt: '2024-01-01T23:59:59Z' });
  const createTask = vi.fn(async () => created);
  const client = fakeClient({
    listTasks: vi.fn(async () => [existing]),
    createTask,
  });

  renderBoard(client);

  await screen.findByTestId('board-area');
  const doingColumn = screen.getAllByTestId('kanban-column').find((column) => column.getAttribute('data-column-id') === 'Doing');
  expect(doingColumn).toBeDefined();
  fireEvent.click(within(doingColumn!).getByRole('button', { name: 'Thêm task' }));

  fireEvent.change(screen.getByLabelText('Tiêu đề'), { target: { value: 'New UI task' } });
  fireEvent.click(screen.getByRole('button', { name: 'Tạo task' }));

  await waitFor(() => expect(createTask).toHaveBeenCalledWith({
    title: 'New UI task',
    description: '',
    category: '',
    columnId: 'doing',
    boardId: undefined,
  }));

  await screen.findByText('New UI task');
  const titles = within(doingColumn!).getAllByTestId('task-card').map((card) => card.textContent ?? '');
  expect(titles[0]).toContain('Existing');
  expect(titles[1]).toContain('New UI task');
});




