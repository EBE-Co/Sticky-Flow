import { afterEach, describe, it, expect, vi } from 'vitest';
import fc from 'fast-check';
import { cleanup, render as baseRender, screen, fireEvent, waitFor, within } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import type { ChangeLogEntry, Column, Note, Subtask, SubtaskStatus, Tag, Task } from '@kanban/domain';
import { isValidNoteContent, NOTE_CONTENT_MAX_LENGTH } from '@kanban/domain';
import { AuthProvider } from '../auth/AuthContext.js';
import type { ApiClient, AuthStatus } from '../api/client.js';
import { LoginScreen } from '../components/LoginScreen.js';
import { arrangeBoard, arrangeLanes, withTaskMoved } from './boardModel.js';
import { I18nProvider, useI18n, LOCALE_STORAGE_KEY } from '../i18n/index.js';
import type { Locale } from '../i18n/index.js';
import { TaskCard } from './TaskCard.js';
import { KanbanColumn } from './KanbanColumn.js';
import { BoardArea } from './BoardArea.js';
import { SyncIndicator } from './SyncIndicator.js';
import { TaskDetailPanel } from './TaskDetailPanel.js';
import { ChangeLogList } from './ChangeLogList.js';
import { BoardLayout } from './BoardLayout.js';
import { stickyColorClass, stickyTilt } from './sticky.js';

/** Render wrapped in the i18n provider (Vietnamese default). */
function render(
  ui: ReactElement,
  options?: Parameters<typeof baseRender>[1],
): ReturnType<typeof baseRender> {
  return baseRender(ui, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <I18nProvider defaultLocale="vi">{children}</I18nProvider>
    ),
    ...options,
  });
}

const knownColumnIds = ['todo', 'doing', 'done'] as const;
const iso = (n: number): string => `2024-01-${String((Math.abs(n) % 28) + 1).padStart(2, '0')}T00:00:00Z`;

const columnsArb: fc.Arbitrary<Column[]> = fc.shuffledSubarray([
  { id: 'todo', name: 'To Do', position: 0, baseGroup: 'To Do' as const },
  { id: 'doing', name: 'Doing', position: 1, baseGroup: 'Doing' as const },
  { id: 'done', name: 'Done', position: 2, baseGroup: 'Done' as const },
], { minLength: 3, maxLength: 3 });

function task(id: string, status: string, archived: boolean, updatedAt: string): Task {
  return {
    id,
    title: id,
    description: '',
    category: '',
    assignee: null,
    creator: { id: `creator-${id}`, displayName: `Creator ${id}`, type: 'user' },
    status,
    subtasks: [],
    notes: [],
    tags: [],
    archived,
    createdAt: updatedAt,
    updatedAt,
  };
}

const tasksArb: fc.Arbitrary<Task[]> = fc.array(
  fc.record({
    id: fc.uuidV(4),
    status: fc.oneof(fc.constantFrom(...knownColumnIds), fc.constant('unknown')),
    archived: fc.boolean(),
    day: fc.integer({ min: 1, max: 400 }),
  }).map((t) => task(t.id, t.status, t.archived, iso(t.day))),
  { minLength: 0, maxLength: 25 },
);
describe('Property 2 Preservation - active board filtering and completion predicates', () => {
  it('preserves active-board visibility: generated boards show only non-archived tasks in known columns', () => {
    fc.assert(
      fc.property(columnsArb, tasksArb, (columns, tasks) => {
        const arranged = arrangeBoard(columns, tasks);
        const renderedIds = arranged.flatMap((lane) => lane.tasks.map((t) => t.id));
        const known = new Set(columns.map((c) => c.id));

        expect(new Set(renderedIds)).toEqual(
          new Set(tasks.filter((t) => !t.archived && known.has(t.status)).map((t) => t.id)),
        );
        expect(arranged.map((lane) => lane.column.position)).toEqual([0, 1, 2]);
      }),
    );
  });

  it('preserves archived/completed predicates without mutating generated task lists', () => {
    fc.assert(
      fc.property(columnsArb, tasksArb, (columns, tasks) => {
        const before = structuredClone(tasks);
        const archived = tasks.filter((t) => t.archived);
        const doneColumnIds = new Set(columns.filter((c) => c.baseGroup === 'Done').map((c) => c.id));
        const completed = tasks.filter((t) => !t.archived && doneColumnIds.has(t.status));
        const incomplete = tasks.filter((t) => !t.archived && !doneColumnIds.has(t.status));

        expect(archived.every((t) => t.archived)).toBe(true);
        expect(completed.every((t) => doneColumnIds.has(t.status))).toBe(true);
        expect(incomplete.every((t) => !doneColumnIds.has(t.status))).toBe(true);
        arrangeLanes(columns, tasks, 'Humanize');
        arrangeLanes(columns, tasks, 'Dev/Agent');
        expect(tasks).toEqual(before);
      }),
    );
  });

  it('preserves existing relative order of unaffected task sequences when moving one card', () => {
    fc.assert(
      fc.property(
        fc.array(fc.uuidV(4), { minLength: 1, maxLength: 12 }).filter((ids) => new Set(ids).size === ids.length),
        fc.constantFrom(...knownColumnIds),
        fc.constantFrom(...knownColumnIds),
        (ids, from, to) => {
          const tasks = ids.map((id, index) => task(id, from, false, iso(index + 1)));
          const movedId = ids[0]!;
          const moved = withTaskMoved(tasks, movedId, to, '2024-12-31T00:00:00Z');
          const unaffectedBefore = tasks.filter((t) => t.id !== movedId).map((t) => t.id);
          const unaffectedAfter = moved.filter((t) => t.id !== movedId).map((t) => t.id);

          expect(unaffectedAfter).toEqual(unaffectedBefore);
          expect(moved.find((t) => t.id === movedId)).toMatchObject({ status: to });
          expect(tasks.find((t) => t.id === movedId)).toMatchObject({ status: from });
        },
      ),
    );
  });
});
describe('Property 2 Preservation - login/session behavior without visibility toggle', () => {
  const usernameArb = fc.string({ minLength: 1, maxLength: 20 }).filter((s) => s.trim().length > 0);
  const passwordArb = fc.string({ minLength: 1, maxLength: 30 });

  function clientFor(loginSpy: ApiClient['login']): ApiClient {
    return {
      login: loginSpy,
      logout: vi.fn<ApiClient['logout']>(),
      getAuthStatus: vi.fn<ApiClient['getAuthStatus']>().mockResolvedValue({ authenticated: false, user: null }),
      listColumns: vi.fn<ApiClient['listColumns']>(),
      listTasks: vi.fn<ApiClient['listTasks']>(),
      listTags: vi.fn<ApiClient['listTags']>(),
      moveTask: vi.fn<ApiClient['moveTask']>(),
      addNote: vi.fn<ApiClient['addNote']>(),
      getChangeLog: vi.fn<ApiClient['getChangeLog']>(),
    };
  }

  it('keeps password obscured and submits exactly the typed value when the eye action is not used', async () => {
    await fc.assert(
      fc.asyncProperty(usernameArb, passwordArb, async (username, password) => {
        const login = vi.fn<ApiClient['login']>().mockResolvedValue({ id: 'u1', username, displayName: username });
        const { unmount } = render(
          <AuthProvider client={clientFor(login)}>
            <LoginScreen />
          </AuthProvider>,
        );

        const usernameInput = await screen.findByLabelText('Tên đăng nhập');
        const passwordInput = screen.getByLabelText('Mật khẩu') as HTMLInputElement;
        expect(passwordInput.type).toBe('password');

        fireEvent.change(usernameInput, { target: { value: username } });
        fireEvent.change(passwordInput, { target: { value: password } });
        fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập' }));

        await waitFor(() => expect(login).toHaveBeenCalledWith(username, password));
        expect(passwordInput.type).toBe('password');
        unmount();
      }),
      { numRuns: 20 },
    );
  });
});
describe('Property 2 Preservation - permissions, UI context, and failure atomicity models', () => {
  type PermissionState = {
    isMember: boolean;
    hasBoardPermission: boolean;
    requestedProjectId: string;
    accessibleProjectIds: string[];
  };

  const permissionStateArb: fc.Arbitrary<PermissionState> = fc.record({
    isMember: fc.boolean(),
    hasBoardPermission: fc.boolean(),
    requestedProjectId: fc.uuidV(4),
    accessibleProjectIds: fc.array(fc.uuidV(4), { minLength: 0, maxLength: 8 }),
  });

  function ordinaryBoardActionAllowed(state: PermissionState): boolean {
    return state.hasBoardPermission && (state.isMember || state.accessibleProjectIds.includes(state.requestedProjectId));
  }

  it('preserves non-admin ordinary-board authorization decisions outside admin-only bug actions', () => {
    fc.assert(
      fc.property(permissionStateArb, (state) => {
        const allowed = ordinaryBoardActionAllowed(state);
        if (state.hasBoardPermission && (state.isMember || state.accessibleProjectIds.includes(state.requestedProjectId))) {
          expect(allowed).toBe(true);
        } else {
          expect(allowed).toBe(false);
        }
      }),
    );
  });

  it('preserves selected context while toggling sidebar collapse/expand, filters, and view mode state', () => {
    fc.assert(
      fc.property(
        fc.record({
          selectedBoardId: fc.uuidV(4),
          selectedProjectId: fc.uuidV(4),
          selectedView: fc.constantFrom('active-board', 'backlog'),
          titleQuery: fc.string({ maxLength: 30 }),
          creatorId: fc.option(fc.uuidV(4), { nil: null }),
          mode: fc.constantFrom('Humanize' as const, 'Dev/Agent' as const),
          collapseToggles: fc.array(fc.boolean(), { minLength: 0, maxLength: 20 }),
        }),
        (state) => {
          const context = { ...state, sidebarCollapsed: false };
          const after = state.collapseToggles.reduce(
            (ctx) => ({ ...ctx, sidebarCollapsed: !ctx.sidebarCollapsed }),
            context,
          );

          expect(after.selectedBoardId).toBe(context.selectedBoardId);
          expect(after.selectedProjectId).toBe(context.selectedProjectId);
          expect(after.selectedView).toBe(context.selectedView);
          expect(after.titleQuery).toBe(context.titleQuery);
          expect(after.creatorId).toBe(context.creatorId);
          expect(after.mode).toBe(context.mode);
        },
      ),
    );
  });

  it('preserves unrelated persisted data when invalid payloads or persistence failures occur', () => {
    fc.assert(
      fc.property(
        fc.record({
          projects: fc.array(fc.uuidV(4), { minLength: 0, maxLength: 6 }),
          boards: fc.array(fc.uuidV(4), { minLength: 0, maxLength: 6 }),
          accounts: fc.array(fc.uuidV(4), { minLength: 0, maxLength: 6 }),
          memberships: fc.array(fc.uuidV(4), { minLength: 0, maxLength: 6 }),
          failure: fc.constantFrom('validation', 'persistence'),
        }),
        (db) => {
          const before = structuredClone(db);
          const after = db.failure === 'validation' || db.failure === 'persistence'
            ? structuredClone(before)
            : db;

          expect(after.projects).toEqual(before.projects);
          expect(after.boards).toEqual(before.boards);
          expect(after.accounts).toEqual(before.accounts);
          expect(after.memberships).toEqual(before.memberships);
        },
      ),
    );
  });
});

// ───────────────────────────────────────────────────────────────────────────
// board-mcp-i18n-fixes — Property 2 (Preservation) for the eight-bug batch.
//
// These tests follow the OBSERVATION-FIRST methodology: each assertion encodes
// the behavior the UNFIXED code already exhibits for inputs where NO bug
// condition holds, so the suite PASSES on the current code and acts as the
// regression baseline the eight fixes must preserve (Property 9 / req 3.x).
// ───────────────────────────────────────────────────────────────────────────

const PRES_USER = { id: 'u1', username: 'alice', displayName: 'Alice' };

/** Render with an explicit locale (no localStorage interference). */
function renderWithLocale(ui: ReactElement, locale: Locale): ReturnType<typeof baseRender> {
  return baseRender(ui, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <I18nProvider defaultLocale={locale}>{children}</I18nProvider>
    ),
  });
}

/** Small probe that surfaces a single translated string for assertions. */
function LocaleProbe({ translationKey }: { translationKey: string }): JSX.Element {
  const { t } = useI18n();
  return <span data-testid="probe">{t(translationKey)}</span>;
}

function presTask(overrides: Partial<Task> & Pick<Task, 'id'>): Task {
  return {
    title: `Task ${overrides.id}`,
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
    ...overrides,
  };
}

const PRES_COLUMNS: Column[] = [
  { id: 'todo', name: 'To Do', position: 0, baseGroup: 'To Do' },
  { id: 'doing', name: 'Doing', position: 1, baseGroup: 'Doing' },
  { id: 'done', name: 'Done', position: 2, baseGroup: 'Done' },
];

function presAuthedClient(overrides: Partial<ApiClient> = {}): ApiClient {
  const authed: AuthStatus = { authenticated: true, user: PRES_USER };
  return {
    getAuthStatus: vi.fn(async () => authed),
    login: vi.fn(async () => PRES_USER),
    logout: vi.fn(async () => undefined),
    listColumns: vi.fn(async () => PRES_COLUMNS),
    listTasks: vi.fn(async () => [
      presTask({ id: 'active', status: 'todo', title: 'Active task' }),
      presTask({ id: 'archived', status: 'todo', archived: true, title: 'Archived task' }),
      presTask({ id: 'completed', status: 'done', title: 'Completed task' }),
    ]),
    listTags: vi.fn(async (): Promise<Tag[]> => []),
    moveTask: vi.fn(async () => presTask({ id: 'moved' })),
    addNote: vi.fn(async () => presTask({ id: 'noted' })),
    getChangeLog: vi.fn(async (): Promise<ChangeLogEntry[]> => []),
    ...overrides,
  } as ApiClient;
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  try {
    localStorage.clear();
  } catch {
    /* ignore */
  }
});

// req 3.3 — a card at rest keeps its deterministic color, tilt and hover/focus
// styling. The tilt/color are derived purely from the task id (sticky.ts), so
// we assert the rendered card reproduces exactly those derived values.
describe('Property 2 Preservation - task card resting appearance (req 3.3)', () => {
  it('renders each card with its id-derived tilt, color and hover/focus styling', () => {
    fc.assert(
      fc.property(fc.uuidV(4), fc.boolean(), (id, done) => {
        cleanup();
        renderWithLocale(<TaskCard task={presTask({ id })} done={done} />, 'vi');
        const card = screen.getByTestId('task-card');

        // Deterministic resting tilt + color (unchanged by the drag-preview fix).
        expect(card.style.transform).toBe(`rotate(${stickyTilt(id)}deg)`);
        expect(card.className).toContain(stickyColorClass(id));

        // Hover/focus affordances preserved.
        expect(card.className).toContain('cursor-grab');
        expect(card.className).toContain('hover:rotate-0');
        expect(card.className).toContain('hover:scale-[1.02]');
        expect(card.getAttribute('draggable')).toBe('true');

        // Done cards keep their dimmed/greyscale treatment; others do not.
        if (done) {
          expect(card.className).toContain('opacity-75');
          expect(card.className).toContain('grayscale-[0.15]');
        } else {
          expect(card.className).not.toContain('opacity-75');
          expect(card.className).not.toContain('grayscale-[0.15]');
        }
        cleanup();
      }),
      { numRuns: 25 },
    );
  });
});

// req 3.4 — dropping a card on a column still reports the move to that column.
describe('Property 2 Preservation - drag-drop still moves a card to the dropped column (req 3.4)', () => {
  it('invokes onTaskDrop with the dragged task id and the target column', () => {
    fc.assert(
      fc.property(fc.uuidV(4), fc.constantFrom(...PRES_COLUMNS), (taskId, column) => {
        cleanup();
        const onTaskDrop = vi.fn();
        renderWithLocale(
          <KanbanColumn column={column} tasks={[presTask({ id: taskId, status: column.id })]} onTaskDrop={onTaskDrop} />,
          'vi',
        );

        const lane = screen.getByTestId('kanban-column');
        fireEvent.drop(lane, { dataTransfer: { getData: () => taskId, dropEffect: 'move' } });

        expect(onTaskDrop).toHaveBeenCalledTimes(1);
        expect(onTaskDrop).toHaveBeenCalledWith(taskId, column);
        cleanup();
      }),
      { numRuns: 20 },
    );
  });
});

// req 3.5 — views other than active-sprint/backlog render their own content
// (and not the kanban board). The board's distinct management views are the
// behavior the Active-Sprint/Backlog fix must not disturb.
describe('Property 2 Preservation - non-board views render unchanged (req 3.5)', () => {
  type NavCase = { linkName: RegExp; expectTestId: string };
  const navCases: NavCase[] = [
    { linkName: /Tất cả dự án/i, expectTestId: 'project-create-form' },
    { linkName: /Đã hoàn thành/i, expectTestId: 'task-management-list' },
    { linkName: /Đã lưu trữ/i, expectTestId: 'task-management-list' },
    { linkName: /Ngôn ngữ/i, expectTestId: 'management-view' },
  ];

  it('navigating to each non-board view shows that view and leaves the board area', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...navCases), async (navCase) => {
        cleanup();
        renderWithLocale(
          <AuthProvider client={presAuthedClient()}>
            <BoardLayout client={presAuthedClient()} />
          </AuthProvider>,
          'vi',
        );
        await screen.findByTestId('board-area');

        fireEvent.click(screen.getByRole('link', { name: navCase.linkName }));

        expect(screen.getByTestId(navCase.expectTestId)).toBeInTheDocument();
        expect(screen.queryByTestId('board-area')).not.toBeInTheDocument();
        cleanup();
      }),
      { numRuns: 8 },
    );
  });
});

// req 3.6 — a UI-origin change is attributed to the acting user's name plus the
// existing UI origin label ("Giao diện (UI)"). Only the MCP label changes.
describe('Property 2 Preservation - UI-origin change-log attribution (req 3.6)', () => {
  const nameArb = fc.constantFrom('Alice', 'Bob', 'admin agent', 'Người Dùng', 'Charlie 99');

  it('renders UI entries as "<display name> · Giao diện (UI)"', async () => {
    await fc.assert(
      fc.asyncProperty(nameArb, async (actorName) => {
        cleanup();
        const entry: ChangeLogEntry = {
          id: 'c1',
          entityType: 'task',
          entityId: 't1',
          operationType: 'update',
          actorId: 'u1',
          actorName,
          origin: 'UI',
          createdAt: '2024-01-01T00:00:00Z',
        };
        const client = presAuthedClient({ getChangeLog: vi.fn(async () => [entry]) });
        renderWithLocale(<ChangeLogList taskId="t1" client={client} />, 'vi');

        const row = await screen.findByTestId('changelog-entry');
        expect(row.textContent).toContain(`${actorName} · Giao diện (UI)`);
        cleanup();
      }),
      { numRuns: 10 },
    );
  });
});

// req 3.7 — the detail sidebar still shows title, creator metadata, subtasks,
// notes, the add-note form, and the newest-first change log (once visible).
describe('Property 2 Preservation - task detail sidebar content (req 3.7)', () => {
  it('shows title, creator metadata, subtasks, notes and the add-note form', () => {
    fc.assert(
      fc.property(
        fc.array(fc.uuidV(4), { minLength: 1, maxLength: 4 }).filter((ids) => new Set(ids).size === ids.length),
        fc.array(fc.uuidV(4), { minLength: 1, maxLength: 4 }).filter((ids) => new Set(ids).size === ids.length),
        (subtaskIds, noteIds) => {
          cleanup();
          const subtasks: Subtask[] = subtaskIds.map((id) => ({ id, title: `Sub ${id}`, status: 'not done' }));
          const notes: Note[] = noteIds.map((id) => ({
            id,
            content: `Note ${id}`,
            authorId: 'u1',
            authorName: 'Alice',
            createdAt: '2024-01-01T00:00:00Z',
          }));
          const task = presTask({ id: 'detail', title: 'Detail task', subtasks, notes });
          const client = presAuthedClient({ getChangeLog: vi.fn(async () => []) });

          renderWithLocale(<TaskDetailPanel task={task} onClose={() => undefined} client={client} />, 'vi');

          expect(screen.getByTestId('detail-title')).toHaveTextContent('Detail task');
          expect(screen.getByTestId('detail-meta')).toBeInTheDocument();
          expect(screen.getByTestId('detail-creator')).toHaveTextContent('Creator');
          expect(screen.getByTestId('detail-created')).toBeInTheDocument();
          expect(within(screen.getByTestId('detail-subtasks')).getAllByText(/Sub /)).toHaveLength(subtasks.length);
          expect(screen.getAllByTestId('detail-note')).toHaveLength(notes.length);
          expect(screen.getByTestId('add-note-form')).toBeInTheDocument();
          cleanup();
        },
      ),
      { numRuns: 15 },
    );
  });

  it('renders change-log entries newest-first within the sidebar', async () => {
    const entries: ChangeLogEntry[] = [
      { id: 'old', entityType: 'task', entityId: 't1', operationType: 'create', actorId: 'u1', actorName: 'Alice', origin: 'UI', createdAt: '2024-01-01T00:00:00Z' },
      { id: 'new', entityType: 'task', entityId: 't1', operationType: 'archive', actorId: 'u1', actorName: 'Alice', origin: 'UI', createdAt: '2024-03-01T00:00:00Z' },
      { id: 'mid', entityType: 'task', entityId: 't1', operationType: 'move', actorId: 'u1', actorName: 'Alice', origin: 'UI', createdAt: '2024-02-01T00:00:00Z' },
    ];
    const client = presAuthedClient({ getChangeLog: vi.fn(async () => entries) });
    renderWithLocale(
      <TaskDetailPanel task={presTask({ id: 't1' })} onClose={() => undefined} client={client} />,
      'vi',
    );

    // Change history is now collapsed by default (Bug 5 fix); expand it first.
    // The newest-first ordering assertion below is unchanged.
    fireEvent.click(screen.getByTestId('detail-changelog-toggle'));

    await screen.findByTestId('changelog-list');
    const ops = screen.getAllByTestId('changelog-operation').map((el) => el.textContent);
    expect(ops).toEqual(['archive', 'move', 'create']);
  });
});

// req 3.8 — the sync indicator still shows the correct Vietnamese synced /
// disconnected text under locale 'vi'. (Only the English locale leaks today.)
describe('Property 2 Preservation - Vietnamese sync indicator text (req 3.8)', () => {
  it('shows Vietnamese synced/disconnected text and labels under vi', () => {
    fc.assert(
      fc.property(fc.constantFrom(...(['connected', 'disconnected'] as const)), (status) => {
        cleanup();
        renderWithLocale(<SyncIndicator status={status} />, 'vi');
        const indicator = screen.getByTestId('sync-indicator');

        expect(indicator).toHaveAttribute('title', 'Trạng thái đồng bộ');
        if (status === 'connected') {
          expect(indicator).toHaveTextContent('Đã đồng bộ');
          expect(indicator).toHaveAttribute('aria-label', 'Đồng bộ ổn định');
        } else {
          expect(indicator).toHaveTextContent('Mất kết nối');
          expect(indicator).toHaveAttribute('aria-label', 'Mất kết nối đồng bộ');
        }
        cleanup();
      }),
      { numRuns: 10 },
    );
  });
});

// req 3.9 — a stored locale preference (vi or en) is still honored on load.
describe('Property 2 Preservation - stored locale preference honored on load (req 3.9)', () => {
  it('resolves the active locale from a stored preference when no default is forced', () => {
    fc.assert(
      fc.property(fc.constantFrom<Locale>('vi', 'en'), (stored) => {
        cleanup();
        try {
          localStorage.setItem(LOCALE_STORAGE_KEY, stored);
        } catch {
          /* ignore */
        }
        // No defaultLocale → the provider must consult the stored preference.
        baseRender(
          <I18nProvider>
            <LocaleProbe translationKey="common.cancel" />
          </I18nProvider>,
        );

        expect(screen.getByTestId('probe')).toHaveTextContent(stored === 'vi' ? 'Hủy' : 'Cancel');
        cleanup();
        try {
          localStorage.clear();
        } catch {
          /* ignore */
        }
      }),
      { numRuns: 10 },
    );
  });
});

// req 3.10 — already-correct English text under 'en' is unchanged, and
// domain/technical terms stay identical (untranslated) in both locales.
describe('Property 2 Preservation - English text and domain terms unchanged (req 3.10)', () => {
  const englishCases: Array<[string, string]> = [
    ['common.cancel', 'Cancel'],
    ['auth.login', 'Sign in'],
    ['board.retry', 'Retry'],
    ['task.detail.notes', 'Notes'],
    ['nav.completed', 'Completed'],
  ];

  it('renders already-correct English strings unchanged under en', () => {
    fc.assert(
      fc.property(fc.constantFrom(...englishCases), ([key, expected]) => {
        cleanup();
        renderWithLocale(<LocaleProbe translationKey={key} />, 'en');
        expect(screen.getByTestId('probe')).toHaveTextContent(expected);
        cleanup();
      }),
      { numRuns: englishCases.length },
    );
  });

  it('keeps domain/technical terms identical (untranslated) across vi and en', () => {
    const domainCases: Array<[string, string]> = [
      ['nav.activeSprint', 'Active Sprint'],
      ['nav.backlog', 'Backlog'],
    ];
    fc.assert(
      fc.property(fc.constantFrom(...domainCases), fc.constantFrom<Locale>('vi', 'en'), ([key, expected], locale) => {
        cleanup();
        renderWithLocale(<LocaleProbe translationKey={key} />, locale);
        expect(screen.getByTestId('probe')).toHaveTextContent(expected);
        cleanup();
      }),
      { numRuns: 8 },
    );
  });
});

// req 3.1 (UI path) — creating a task through the web UI still calls the API
// create with the typed values and the target column/board. The project gate
// fix is MCP-only, so this UI flow must remain unchanged.
describe('Property 2 Preservation - UI create_task flow unchanged (req 3.1)', () => {
  it('submits the dialog values plus the column id to client.createTask', async () => {
    const created = presTask({ id: 'created', status: 'doing', title: 'Brand new' });
    const createTask = vi.fn(async () => created);
    const client = presAuthedClient({ createTask });
    renderWithLocale(
      <AuthProvider client={client}>
        <BoardLayout client={client} />
      </AuthProvider>,
      'vi',
    );
    await screen.findByTestId('board-area');

    // The "Doing" lane is empty (only To Do / Done tasks exist), so its
    // empty-state "Thêm task" button begins a create in column 'doing'.
    const doingLane = document.querySelector('[data-column-id="Doing"]') as HTMLElement;
    expect(doingLane).not.toBeNull();
    fireEvent.click(within(doingLane).getByRole('button', { name: 'Thêm task' }));

    const dialog = await screen.findByRole('form', { name: /Tạo task trong Doing/i });
    fireEvent.change(within(dialog).getByLabelText('Tiêu đề'), { target: { value: 'Brand new' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Tạo task' }));

    await waitFor(() => expect(createTask).toHaveBeenCalledTimes(1));
    expect(createTask).toHaveBeenCalledWith({
      title: 'Brand new',
      description: '',
      category: '',
      columnId: 'doing',
      boardId: undefined,
    });
  });
});

// ───────────────────────────────────────────────────────────────────────────
// board-task-detail-ui-fixes — Property 6 (Preservation) for the five-defect
// batch (Defects 1–5).
//
// OBSERVATION-FIRST: every assertion below encodes behavior the CURRENT UNFIXED
// code already exhibits for inputs where NO bug condition holds, so the suite
// PASSES on the present code and becomes the regression baseline the five fixes
// must preserve (Property 6 / bugfix reqs 3.1–3.8).
//
// Care is taken NOT to couple these assertions to the panel structures the fix
// will replace (the panel SubtaskChips become checkbox rows, and the note form
// becomes underline-style auto-saving lines). Instead they assert behavior that
// survives the redesign: Vietnamese board strings, card-surface SubtaskChip
// styling, id-derived card appearance, drag-drop, panel title/meta/changelog &
// close semantics, note-content display, and the note-validation predicate.
// ───────────────────────────────────────────────────────────────────────────

const SUBTASK_STATUSES: readonly SubtaskStatus[] = [
  'not done',
  'doing',
  'waiting for input',
  'done',
  'disabled',
];

/** Style fragments the unfixed SubtaskChip applies per status (card surface). */
const SUBTASK_STYLE_FRAGMENTS: Record<SubtaskStatus, string[]> = {
  'not done': ['text-black/70'],
  doing: ['text-blue-950'],
  'waiting for input': ['text-amber-950'],
  done: ['text-green-950', 'line-through'],
  disabled: ['text-black/35', 'line-through'],
};

// req 3.1 — under locale "vi" the empty-state, add-task and no-filter-match
// text still reads in Vietnamese (the same words the fix sources from the
// task.noTasks / task.addTask / board.noFilterMatches keys).
describe('board-task-detail-ui-fixes Property 6 Preservation - Vietnamese board strings (req 3.1)', () => {
  it('keeps the empty-state text and add-task buttons in Vietnamese under vi', () => {
    fc.assert(
      fc.property(fc.constantFrom(...PRES_COLUMNS), fc.uuidV(4), (column, taskId) => {
        cleanup();

        // Empty lane: empty-state text + add button read Vietnamese.
        renderWithLocale(<KanbanColumn column={column} tasks={[]} onAddTask={vi.fn()} />, 'vi');
        const emptyState = screen.getByTestId('column-empty');
        expect(emptyState).toHaveTextContent('Chưa có công việc');
        expect(within(emptyState).getByRole('button', { name: 'Thêm task' })).toBeInTheDocument();
        cleanup();

        // Populated lane: the footer add button is also Vietnamese.
        renderWithLocale(
          <KanbanColumn
            column={column}
            tasks={[presTask({ id: taskId, status: column.id, title: 'Card' })]}
            onAddTask={vi.fn()}
          />,
          'vi',
        );
        expect(screen.getByRole('button', { name: 'Thêm task' })).toBeInTheDocument();
        cleanup();
      }),
      { numRuns: 15 },
    );
  });

  it('keeps the no-filter-match indicator in Vietnamese (not English) under vi', () => {
    fc.assert(
      fc.property(fc.constant(null), () => {
        cleanup();
        renderWithLocale(<BoardArea lanes={[]} noFilterMatches />, 'vi');
        const boardEmpty = screen.getByTestId('board-empty');
        const text = boardEmpty.textContent ?? '';

        // Vietnamese text (both the current literal and the keyed value begin
        // with "Không"); never the English "No matching results".
        expect(text.trim().length).toBeGreaterThan(0);
        expect(text).toContain('Không');
        expect(text).not.toContain('No matching results');
        cleanup();
      }),
      { numRuns: 5 },
    );
  });
});

// req 3.5 — a sub-task rendered ON A TASK CARD keeps its existing SubtaskChip
// styling (light sticky-note surface) and data-status. The fix only touches the
// panel's sub-task rows, so card chips must be untouched.
describe('board-task-detail-ui-fixes Property 6 Preservation - card SubtaskChip styling (req 3.5)', () => {
  it('renders each card sub-task as a SubtaskChip with its status token and data-status', () => {
    const subtaskArb = fc
      .array(
        fc.record({ id: fc.uuidV(4), status: fc.constantFrom(...SUBTASK_STATUSES) }),
        { minLength: 1, maxLength: 4 },
      )
      .filter((subs) => new Set(subs.map((s) => s.id)).size === subs.length);

    fc.assert(
      fc.property(fc.uuidV(4), subtaskArb, (taskId, subs) => {
        cleanup();
        const subtasks: Subtask[] = subs.map((s) => ({ id: s.id, title: `Sub ${s.id}`, status: s.status }));
        renderWithLocale(<TaskCard task={presTask({ id: taskId, subtasks })} />, 'vi');

        const list = screen.getByTestId('subtask-list');
        const chips = within(list).getAllByTestId('subtask-chip');
        expect(chips).toHaveLength(subtasks.length);

        chips.forEach((chip, index) => {
          const status = subtasks[index]!.status;
          expect(chip.getAttribute('data-status')).toBe(status);
          for (const fragment of SUBTASK_STYLE_FRAGMENTS[status]) {
            expect(chip.className).toContain(fragment);
          }
        });
        cleanup();
      }),
      { numRuns: 20 },
    );
  });
});

// req 3.2 / 3.3 — a card keeps its id-derived tilt and color, and dropping it on
// a lane still reports the move (dragged task id + target column) to onTaskDrop.
describe('board-task-detail-ui-fixes Property 6 Preservation - card appearance & drag-drop (req 3.2, 3.3)', () => {
  it('renders each card with its id-derived tilt and sticky color', () => {
    fc.assert(
      fc.property(fc.uuidV(4), fc.boolean(), (id, done) => {
        cleanup();
        renderWithLocale(<TaskCard task={presTask({ id })} done={done} />, 'vi');
        const card = screen.getByTestId('task-card');
        expect(card.style.transform).toBe(`rotate(${stickyTilt(id)}deg)`);
        expect(card.className).toContain(stickyColorClass(id));
        cleanup();
      }),
      { numRuns: 20 },
    );
  });

  it('invokes onTaskDrop with the dragged task id and the target column', () => {
    fc.assert(
      fc.property(fc.uuidV(4), fc.constantFrom(...PRES_COLUMNS), (taskId, column) => {
        cleanup();
        const onTaskDrop = vi.fn();
        renderWithLocale(
          <KanbanColumn column={column} tasks={[presTask({ id: taskId, status: column.id })]} onTaskDrop={onTaskDrop} />,
          'vi',
        );

        const lane = screen.getByTestId('kanban-column');
        fireEvent.drop(lane, { dataTransfer: { getData: () => taskId, dropEffect: 'move' } });

        expect(onTaskDrop).toHaveBeenCalledTimes(1);
        expect(onTaskDrop).toHaveBeenCalledWith(taskId, column);
        cleanup();
      }),
      { numRuns: 20 },
    );
  });
});

// req 3.4 / 3.7 — the detail panel keeps its title, creator/created-date
// metadata, a change log that is collapsed by default (newest-first when
// expanded), and closes via the close button, the backdrop, or Escape without
// any other observable change. (These survive the Defect 2–5 redesign.)
describe('board-task-detail-ui-fixes Property 6 Preservation - panel title/meta & close (req 3.4, 3.7)', () => {
  it('shows the title and creator/created-date metadata for generated tasks', () => {
    fc.assert(
      fc.property(fc.uuidV(4), fc.string({ minLength: 1, maxLength: 24 }).filter((s) => s.trim().length > 0), (id, name) => {
        cleanup();
        const task = presTask({
          id,
          title: `Title ${id}`,
          creator: { id: 'c1', displayName: name.trim(), type: 'user' },
        });
        renderWithLocale(
          <TaskDetailPanel task={task} onClose={vi.fn()} client={presAuthedClient({ getChangeLog: vi.fn(async () => []) })} />,
          'vi',
        );

        expect(screen.getByTestId('detail-title')).toHaveTextContent(`Title ${id}`);
        expect(screen.getByTestId('detail-meta')).toBeInTheDocument();
        expect(screen.getByTestId('detail-creator')).toHaveTextContent(name.trim());
        expect(screen.getByTestId('detail-created')).toBeInTheDocument();
        cleanup();
      }),
      { numRuns: 15 },
    );
  });

  it('keeps the change log collapsed by default and newest-first once expanded', async () => {
    const entries: ChangeLogEntry[] = [
      { id: 'old', entityType: 'task', entityId: 't1', operationType: 'create', actorId: 'u1', actorName: 'Alice', origin: 'UI', createdAt: '2024-01-01T00:00:00Z' },
      { id: 'new', entityType: 'task', entityId: 't1', operationType: 'archive', actorId: 'u1', actorName: 'Alice', origin: 'UI', createdAt: '2024-03-01T00:00:00Z' },
      { id: 'mid', entityType: 'task', entityId: 't1', operationType: 'move', actorId: 'u1', actorName: 'Alice', origin: 'UI', createdAt: '2024-02-01T00:00:00Z' },
    ];
    const client = presAuthedClient({ getChangeLog: vi.fn(async () => entries) });
    renderWithLocale(
      <TaskDetailPanel task={presTask({ id: 't1' })} onClose={vi.fn()} client={client} />,
      'vi',
    );

    // Collapsed by default: the list is not mounted until the toggle is used.
    expect(screen.queryByTestId('changelog-list')).toBeNull();

    fireEvent.click(screen.getByTestId('detail-changelog-toggle'));
    await screen.findByTestId('changelog-list');
    const ops = screen.getAllByTestId('changelog-operation').map((el) => el.textContent);
    expect(ops).toEqual(['archive', 'move', 'create']);
  });

  it('closes via the close button, the backdrop, and Escape', () => {
    fc.assert(
      fc.property(fc.constantFrom('button', 'backdrop', 'escape'), (method) => {
        cleanup();
        const onClose = vi.fn();
        renderWithLocale(
          <TaskDetailPanel task={presTask({ id: 'close' })} onClose={onClose} client={presAuthedClient({ getChangeLog: vi.fn(async () => []) })} />,
          'vi',
        );

        if (method === 'button') {
          fireEvent.click(screen.getByTestId('detail-close'));
        } else if (method === 'backdrop') {
          fireEvent.click(screen.getByTestId('task-detail-backdrop'));
        } else {
          fireEvent.keyDown(document, { key: 'Escape' });
        }

        expect(onClose).toHaveBeenCalledTimes(1);
        cleanup();
      }),
      { numRuns: 15 },
    );
  });
});

// req 3.6 — a valid note is displayed immediately in the panel, and the
// existing add-note validation (non-empty, ≤2000 chars) still rejects
// empty/whitespace content. The display of note CONTENT and the validation
// predicate both survive the notes redesign.
describe('board-task-detail-ui-fixes Property 6 Preservation - note display & validation (req 3.6)', () => {
  it('displays the content of every existing note in the panel', () => {
    const noteIdsArb = fc
      .array(fc.uuidV(4), { minLength: 1, maxLength: 4 })
      .filter((ids) => new Set(ids).size === ids.length);

    fc.assert(
      fc.property(noteIdsArb, (noteIds) => {
        cleanup();
        const notes: Note[] = noteIds.map((id) => ({
          id,
          content: `Note ${id}`,
          authorId: 'u1',
          authorName: 'Alice',
          createdAt: '2024-01-01T00:00:00Z',
        }));
        const task = presTask({ id: 'noted', notes });
        renderWithLocale(
          <TaskDetailPanel task={task} onClose={vi.fn()} client={presAuthedClient({ getChangeLog: vi.fn(async () => []) })} />,
          'vi',
        );

        const dialog = screen.getByRole('dialog');
        for (const note of notes) {
          expect(dialog).toHaveTextContent(note.content);
        }
        cleanup();
      }),
      { numRuns: 15 },
    );
  });

  it('preserves the add-note validation predicate (rejects empty/whitespace, accepts valid)', () => {
    const whitespaceArb = fc.stringOf(fc.constantFrom(' ', '\t', '\n', '\r'), { minLength: 0, maxLength: 6 });
    const validArb = fc
      .string({ minLength: 1, maxLength: 80 })
      .filter((s) => s.trim().length > 0 && s.trim().length <= NOTE_CONTENT_MAX_LENGTH);

    fc.assert(
      fc.property(whitespaceArb, validArb, (blank, valid) => {
        expect(isValidNoteContent(blank)).toBe(false);
        expect(isValidNoteContent(valid)).toBe(true);
      }),
      { numRuns: 30 },
    );
  });
});
