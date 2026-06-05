import { afterEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type React from 'react';
import type { Column, Tag, Task } from '@kanban/domain';
import { BoardLayout } from './BoardLayout.js';
import { KanbanColumn } from './KanbanColumn.js';
import { AuthProvider } from '../auth/AuthContext.js';
import type { ApiClient, AuthStatus } from '../api/client.js';
import { LoginScreen } from '../components/LoginScreen.js';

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

function fakeAuthedClient(overrides: Partial<ApiClient> = {}): ApiClient {
  const authed: AuthStatus = { authenticated: true, user: USER };
  return {
    getAuthStatus: vi.fn(async () => authed),
    login: vi.fn(async () => USER),
    logout: vi.fn(async () => undefined),
    listColumns: vi.fn(async () => COLUMNS),
    listTasks: vi.fn(async () => [
      makeTask({ id: 'active', status: 'todo', archived: false, title: 'Active task' }),
      makeTask({ id: 'archived', status: 'todo', archived: true, title: 'Archived task' }),
      makeTask({ id: 'completed', status: 'done', archived: false, title: 'Completed task' }),
    ]),
    listTags: vi.fn(async (): Promise<Tag[]> => []),
    moveTask: vi.fn(async () => makeTask({ id: 'moved', status: 'todo' })),
    addNote: vi.fn(async () => makeTask({ id: 'noted', status: 'todo' })),
    getChangeLog: vi.fn(async () => []),
    ...overrides,
  } as ApiClient;
}

function fakeUnauthedClient(overrides: Partial<ApiClient> = {}): ApiClient {
  const unauthed: AuthStatus = { authenticated: false, user: null };
  return {
    ...fakeAuthedClient(),
    getAuthStatus: vi.fn(async () => unauthed),
    login: vi.fn(async () => USER),
    ...overrides,
  } as ApiClient;
}

function renderBoard(client: ApiClient, props: Partial<React.ComponentProps<typeof BoardLayout>> = {}): void {
  render(
    <AuthProvider client={client}>
      <BoardLayout client={client} {...props} />
    </AuthProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

type BugConditionAction =
  | 'click_all_projects'
  | 'click_archived'
  | 'click_completed'
  | 'click_bottom_right_plus'
  | 'toggle_sidebar_collapse';

const bugConditionActionArb: fc.Arbitrary<BugConditionAction> = fc.constantFrom(
  'click_all_projects',
  'click_archived',
  'click_completed',
  'click_bottom_right_plus',
  'toggle_sidebar_collapse',
);

describe('Property 1: Bug Condition - Kanban UI/account bug-condition flows satisfy expected behavior', () => {
  it('routes authenticated sidebar and board-control bug-condition actions to their required functional behavior', async () => {
    /** Validates: Requirements 1.1, 1.4, 1.5, 1.13, 1.15 */
    await fc.assert(
      fc.asyncProperty(bugConditionActionArb, async (action) => {
        cleanup();
        const onAddTask = vi.fn();
        renderBoard(fakeAuthedClient(), { onAddTask });
        await screen.findByTestId('board-area');

        if (action === 'click_all_projects') {
          fireEvent.click(screen.getByRole('link', { name: /All Projects/i }));
          expect(screen.getByRole('heading', { name: /All Projects/i })).toBeInTheDocument();
          expect(screen.queryByText('Active task')).not.toBeInTheDocument();
        }

        if (action === 'click_archived') {
          fireEvent.click(screen.getByRole('link', { name: /Archived/i }));
          expect(screen.getByRole('heading', { name: /Archived/i })).toBeInTheDocument();
          expect(screen.getByText('Archived task')).toBeInTheDocument();
          expect(screen.queryByText('Active task')).not.toBeInTheDocument();
        }

        if (action === 'click_completed') {
          fireEvent.click(screen.getByRole('link', { name: /Completed/i }));
          expect(screen.getByRole('heading', { name: /Completed/i })).toBeInTheDocument();
          expect(screen.getByText('Completed task')).toBeInTheDocument();
          expect(screen.queryByText('Active task')).not.toBeInTheDocument();
        }

        if (action === 'click_bottom_right_plus') {
          fireEvent.click(screen.getByRole('button', { name: 'Tạo bảng' }));
          expect(onAddTask).not.toHaveBeenCalled();
          expect(screen.getByRole('dialog', { name: /create board|new board|tạo bảng/i })).toBeInTheDocument();
        }

        if (action === 'toggle_sidebar_collapse') {
          const nav = screen.getByTestId('side-nav');
          fireEvent.click(screen.getByRole('button', { name: /collapse sidebar|thu gọn/i }));
          expect(nav).toHaveAttribute('data-collapsed', 'true');
          expect(screen.getByRole('link', { name: /Active Sprint/i })).toBeInTheDocument();
          fireEvent.click(screen.getByRole('button', { name: /expand sidebar|mở rộng/i }));
          expect(nav).toHaveAttribute('data-collapsed', 'false');
          expect(screen.getByRole('link', { name: /Active Sprint/i })).toHaveAttribute('aria-current', 'page');
        }

        cleanup();
      }),
      { numRuns: 8, seed: 20241115 },
    );
  });

  it('renders the empty-column task action inside the empty-state area with the exact required label', () => {
    /** Validates: Requirements 1.7 */
    const onAddTask = vi.fn();
    render(<KanbanColumn column={COLUMNS[0]} tasks={[]} onAddTask={onAddTask} />);

    const emptyState = screen.getByTestId('column-empty');
    const addButton = within(emptyState).getByRole('button', { name: 'Thêm task' });
    fireEvent.click(addButton);
    expect(onAddTask).toHaveBeenCalledWith(COLUMNS[0]);
  });

  it('toggles login password visibility without changing typed content or focus', async () => {
    /** Validates: Requirements 1.14 */
    render(
      <AuthProvider client={fakeUnauthedClient()}>
        <LoginScreen />
      </AuthProvider>,
    );

    const password = await screen.findByLabelText<HTMLInputElement>('Mật khẩu');
    fireEvent.change(password, { target: { value: 'typed-secret' } });
    password.focus();

    const toggle = screen.getByRole('button', { name: /show password|hiện mật khẩu|eye/i });
    fireEvent.click(toggle);
    expect(password).toHaveAttribute('type', 'text');
    expect(password).toHaveValue('typed-secret');
    expect(password).toHaveFocus();

    fireEvent.click(toggle);
    expect(password).toHaveAttribute('type', 'password');
    expect(password).toHaveValue('typed-secret');
    expect(password).toHaveFocus();
  });
});


describe('Task 3.7 board creation controls', () => {
  it('persists a created board and adds it to navigation without reloading or losing sidebar state', async () => {
    /** Validates: Requirements 2.19, 2.20, 2.23, 2.24, 3.12 */
    const createdBoard = { id: 'board-1', name: 'Roadmap', projectId: null, createdAt: '2024-01-01T00:00:00Z' };
    const createBoard = vi.fn<NonNullable<ApiClient['createBoard']>>().mockResolvedValue(createdBoard);
    renderBoard(fakeAuthedClient({ createBoard }));
    await screen.findByTestId('board-area');

    fireEvent.change(screen.getByLabelText('Lọc theo tiêu đề'), { target: { value: 'Active' } });
    fireEvent.click(screen.getByRole('button', { name: /collapse sidebar/i }));
    expect(screen.getByTestId('side-nav')).toHaveAttribute('data-collapsed', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'Tạo bảng' }));
    fireEvent.change(screen.getByLabelText('Board name'), { target: { value: 'Roadmap' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create board' }));

    expect(await screen.findByRole('button', { name: 'Open board Roadmap' })).toHaveAttribute('aria-current', 'page');
    expect(createBoard).toHaveBeenCalledWith({ name: 'Roadmap', projectId: null });
    expect(screen.getByTestId('selected-board')).toHaveTextContent('Roadmap');
    expect(screen.getByTestId('side-nav')).toHaveAttribute('data-collapsed', 'true');
    expect(screen.getByLabelText('Lọc theo tiêu đề')).toHaveValue('Active');
  });
});
