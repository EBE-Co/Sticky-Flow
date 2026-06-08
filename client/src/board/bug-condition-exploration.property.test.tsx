import { afterEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { cleanup, fireEvent, render as baseRender, screen, within } from '@testing-library/react';
import type React from 'react';
import type { ReactElement, ReactNode } from 'react';
import type { Column, Note, Tag, Task } from '@kanban/domain';
import { BoardLayout } from './BoardLayout.js';
import { KanbanColumn } from './KanbanColumn.js';
import { BoardArea } from './BoardArea.js';
import { AuthProvider } from '../auth/AuthContext.js';
import type { ApiClient, AuthStatus } from '../api/client.js';
import { LoginScreen } from '../components/LoginScreen.js';
import { I18nProvider, useI18n } from '../i18n/index.js';
import { TaskCard } from './TaskCard.js';
import { SyncIndicator } from './SyncIndicator.js';
import { TaskDetailPanel } from './TaskDetailPanel.js';
import { ChangeLogList } from './ChangeLogList.js';
import type { ChangeLogEntry } from '@kanban/domain';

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
          fireEvent.click(screen.getByRole('link', { name: /Tất cả dự án/i }));
          expect(screen.getByRole('heading', { name: /Tất cả dự án/i })).toBeInTheDocument();
          expect(screen.queryByText('Active task')).not.toBeInTheDocument();
        }

        if (action === 'click_archived') {
          fireEvent.click(screen.getByRole('link', { name: /Đã lưu trữ/i }));
          expect(screen.getByRole('heading', { name: /Đã lưu trữ/i })).toBeInTheDocument();
          expect(screen.getByText('Archived task')).toBeInTheDocument();
          expect(screen.queryByText('Active task')).not.toBeInTheDocument();
        }

        if (action === 'click_completed') {
          fireEvent.click(screen.getByRole('link', { name: /Đã hoàn thành/i }));
          expect(screen.getByRole('heading', { name: /Đã hoàn thành/i })).toBeInTheDocument();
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
    fireEvent.change(screen.getByLabelText('Tên bảng'), { target: { value: 'Roadmap' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tạo bảng mới' }));

    expect(await screen.findByRole('button', { name: 'Open board Roadmap' })).toHaveAttribute('aria-current', 'page');
    expect(createBoard).toHaveBeenCalledWith({ name: 'Roadmap', projectId: null });
    expect(screen.getByTestId('selected-board')).toHaveTextContent('Roadmap');
    expect(screen.getByTestId('side-nav')).toHaveAttribute('data-collapsed', 'true');
    expect(screen.getByLabelText('Lọc theo tiêu đề')).toHaveValue('Active');
  });
});

// ───────────────────────────────────────────────────────────────────────────
// board-mcp-i18n-fixes — Property 1: Bug Condition exploration (eight defects).
//
// These tests encode the EXPECTED (post-fix) behavior for the client-side
// defects (Bugs 2, 3, 5, 6, 7, 8). They MUST FAIL on the current unfixed code —
// each failure is a counterexample proving the bug exists. (Bugs 1 and 4 are
// covered server-side in server/src/mcp/bug-condition-exploration.property.test.ts.)
// ───────────────────────────────────────────────────────────────────────────

/** Reads the resolved locale from the surrounding I18nProvider (Bug 7). */
function LocaleProbe(): JSX.Element {
  const { locale } = useI18n();
  return <span data-testid="locale">{locale}</span>;
}

/** Renders the translation of a single key under the active locale (Bug 8). */
function TranslateProbe({ translationKey }: { translationKey: string }): JSX.Element {
  const { t } = useI18n();
  return <span data-testid="translated">{t(translationKey)}</span>;
}

describe('board-mcp-i18n-fixes Property 1: Bug Condition - eight defects (exploration)', () => {
  it('Bug 2: dragstart on a tilted/done card invokes setDragImage with an untransformed image', () => {
    /** Validates: Requirements 1.2, 2.2 */
    const task = makeTask({ id: 'measure-task', status: 'done', title: 'measure task' });
    render(<TaskCard task={task} done />);

    const card = screen.getByTestId('task-card');
    const setDragImage = vi.fn();
    const dataTransfer = {
      effectAllowed: '',
      setData: vi.fn(),
      setDragImage,
    };

    fireEvent.dragStart(card, { dataTransfer });

    // A done card carries opacity-75/grayscale (and a deterministic tilt), so the
    // native snapshot clips/fades it. The fix must set an explicit, untransformed
    // drag image. On unfixed code setDragImage is never called.
    expect(setDragImage).toHaveBeenCalled();
  });

  it('Bug 3: active-sprint and backlog render functionally distinct output', async () => {
    /** Validates: Requirements 1.3, 2.3 */
    renderBoard(fakeAuthedClient());
    await screen.findByTestId('board-area');

    const activeSprintMarkup = screen.getByTestId('board-area').innerHTML;
    fireEvent.click(screen.getByRole('link', { name: /Backlog/i }));
    const backlogMarkup = screen.getByTestId('board-area').innerHTML;

    // Both views fall through to the same board branch on unfixed code, so the
    // rendered output is byte-for-byte identical.
    expect(backlogMarkup).not.toEqual(activeSprintMarkup);
  });

  it('Bug 5: detail sidebar is ~1/3 width with a collapsible, bottom-pinned change history', () => {
    /** Validates: Requirements 1.6, 2.6 */
    const task = makeTask({ id: 'sidebar-task', status: 'todo', title: 'Sidebar task' });
    render(<TaskDetailPanel task={task} onClose={() => undefined} client={fakeAuthedClient()} />);

    const panel = screen.getByRole('dialog');

    // The panel is capped at max-w-md instead of ~1/3 of the screen width.
    expect(panel.className).not.toContain('max-w-md');

    // Change history must be collapsed by default behind a clickable control with
    // a downward arrow. On unfixed code there is no such toggle (the list renders
    // inline, always expanded).
    const historyToggle = screen.queryByRole('button', { name: /lịch sử thay đổi|change history/i });
    expect(historyToggle).not.toBeNull();
  });

  it('Bug 4: an MCP change-log row shows the linked account name, not "AI Agent (MCP)"', async () => {
    /** Validates: Requirements 1.5, 2.5 */
    const mcpEntry: ChangeLogEntry = {
      id: 'cl-1',
      entityType: 'task',
      entityId: 'task-1',
      operationType: 'create',
      actorId: 'agent-admin',
      actorName: 'admin agent',
      origin: 'MCP',
      createdAt: '2024-01-01T00:00:00Z',
    };
    const client = fakeAuthedClient({ getChangeLog: vi.fn(async () => [mcpEntry]) });

    render(<ChangeLogList taskId="task-1" client={client} />);

    const entry = await screen.findByTestId('changelog-entry');
    // The linked account's agent name must be shown.
    expect(entry).toHaveTextContent('admin agent');
    // On unfixed code the row appends the literal "AI Agent (MCP)".
    expect(entry.textContent ?? '').not.toMatch(/AI Agent \(MCP\)/);
  });

  it('Bug 6: SyncIndicator under locale "en" shows English text, not hardcoded Vietnamese', () => {
    /** Validates: Requirements 1.7, 2.7 */
    baseRender(
      <I18nProvider defaultLocale="en">
        <SyncIndicator status="connected" />
      </I18nProvider>,
    );

    const indicator = screen.getByTestId('sync-indicator');
    // On unfixed code the literal "Đã đồng bộ" leaks into English mode.
    expect(indicator.textContent ?? '').not.toMatch(/Đã đồng bộ/);
  });

  it('Bug 7: getInitialLocale resolves to "en" with no stored preference (non-Vietnamese browser)', () => {
    /** Validates: Requirements 1.8, 2.8 */
    const browserLanguages = ['en-US', 'en-GB', 'fr-FR', 'de-DE', 'ja-JP', 'es-ES', ''];

    fc.assert(
      fc.property(fc.constantFrom(...browserLanguages), (lang) => {
        cleanup();
        localStorage.clear();
        Object.defineProperty(window.navigator, 'language', { value: lang, configurable: true });

        baseRender(
          <I18nProvider>
            <LocaleProbe />
          </I18nProvider>,
        );

        // With no stored preference and a non-Vietnamese browser language, the
        // app should default to English. On unfixed code the fallbacks resolve to
        // 'vi' for unsupported languages and the empty case.
        expect(screen.getByTestId('locale').textContent).toBe('en');
      }),
      { numRuns: browserLanguages.length, seed: 20241115 },
    );
  });

  it('Bug 8: non-domain nav/admin strings render in Vietnamese under locale "vi"', () => {
    /** Validates: Requirements 1.9, 2.9 */
    // [translationKey, current English value in vi.json]. Domain/technical terms
    // (sprint, backlog) are intentionally excluded.
    const nonDomainStrings: Array<[string, string]> = [
      ['nav.allProjects', 'All Projects'],
      ['nav.completed', 'Completed'],
      ['nav.archived', 'Archived'],
      ['nav.adminUsers', 'User Management'],
      ['nav.adminTokens', 'MCP Tokens'],
      ['nav.adminAudit', 'Audit Log'],
      ['board.boardName', 'Board name'],
      ['common.save', 'Save'],
      ['common.create', 'Create'],
      ['common.delete', 'Delete'],
      ['project.allProjects', 'All Projects'],
      ['task.noMatchingRecords', 'No matching records.'],
    ];

    fc.assert(
      fc.property(fc.constantFrom(...nonDomainStrings), ([translationKey, english]) => {
        cleanup();
        baseRender(
          <I18nProvider defaultLocale="vi">
            <TranslateProbe translationKey={translationKey} />
          </I18nProvider>,
        );

        // Under 'vi', these non-domain strings must be Vietnamese. On unfixed code
        // vi.json still holds the English value for each key.
        expect(screen.getByTestId('translated').textContent).not.toBe(english);
      }),
      { numRuns: nonDomainStrings.length, seed: 20241115 },
    );
  });
});

// ───────────────────────────────────────────────────────────────────────────
// board-task-detail-ui-fixes — Property 1–5: Bug Condition exploration.
//
// These tests encode the EXPECTED (post-fix) behavior for the five defects in
// the board lane / task-detail UI. They MUST FAIL on the current unfixed code —
// each failure is a counterexample proving the corresponding defect exists.
//
//   Defect 1 — hardcoded Vietnamese board strings leak into English mode.
//   Defect 2 — task detail panel omits description / category / assignee /
//              progress / tags.
//   Defect 3 — sub-task colors in the panel are dark-on-dark (unreadable).
//   Defect 4 — sub-tasks render as static chips, not checkbox rows.
//   Defect 5 — notes render as read-only bordered boxes, not editable
//              underline lines.
//
// These are deterministic rendering bugs, so each property is scoped to
// concrete fixtures (a controlled locale + task fixtures) for reproducibility,
// per the design's "Scoped PBT" approach.
// ───────────────────────────────────────────────────────────────────────────

/** Render wrapped in an I18nProvider pinned to the given locale. */
function renderWithLocale(
  ui: ReactElement,
  locale: 'en' | 'vi',
): ReturnType<typeof baseRender> {
  return baseRender(ui, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <I18nProvider defaultLocale={locale}>{children}</I18nProvider>
    ),
  });
}

describe('board-task-detail-ui-fixes Property 1: Bug Condition - localized board strings (Defect 1)', () => {
  it('renders empty-state, add-task buttons, and no-filter-match text in English under locale "en"', () => {
    /** Validates: Requirements 1.1, 1.2, 1.3 */
    // Empty lane under "en": empty-state text + add button must be English.
    renderWithLocale(<KanbanColumn column={COLUMNS[0]} tasks={[]} onAddTask={vi.fn()} />, 'en');
    const emptyState = screen.getByTestId('column-empty');
    expect(emptyState).toHaveTextContent('No tasks yet');
    expect(emptyState.textContent ?? '').not.toMatch(/Chưa có công việc/);
    expect(within(emptyState).getByRole('button', { name: 'Add task' })).toBeInTheDocument();
    cleanup();

    // Populated lane under "en": the footer add button must also be English.
    renderWithLocale(
      <KanbanColumn
        column={COLUMNS[0]}
        tasks={[makeTask({ id: 'card-1', status: 'todo', title: 'Card 1' })]}
        onAddTask={vi.fn()}
      />,
      'en',
    );
    expect(screen.getByRole('button', { name: 'Add task' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Thêm task' })).not.toBeInTheDocument();
    cleanup();

    // No-filter-match indicator under "en".
    renderWithLocale(<BoardArea lanes={[]} noFilterMatches />, 'en');
    const boardEmpty = screen.getByTestId('board-empty');
    expect(boardEmpty).toHaveTextContent('No matching results');
    expect(boardEmpty.textContent ?? '').not.toMatch(/Không có công việc nào khớp/);
  });
});

describe('board-task-detail-ui-fixes Property 2: Bug Condition - panel shows card information (Defect 2)', () => {
  it('displays description, category, assignee, progress, and tags in the detail panel', () => {
    /** Validates: Requirements 1.4, 1.5 */
    const task = makeTask({
      id: 'full',
      status: 'doing',
      title: 'Fully populated task',
      description: 'Analyze competitor boards.',
      category: 'RESEARCH',
      assignee: { id: 'a1', displayName: 'Bob Builder' },
      subtasks: [
        { id: 's1', title: 'Sub A', status: 'done' },
        { id: 's2', title: 'Sub B', status: 'not done' },
      ],
      tags: [{ id: 'tag-1', name: 'urgent' }],
    });

    render(<TaskDetailPanel task={task} onClose={vi.fn()} client={fakeAuthedClient()} />);
    const panel = screen.getByRole('dialog');

    // Description (req 1.4) and every present card field (req 1.5).
    expect(panel).toHaveTextContent('Analyze competitor boards.');
    expect(panel).toHaveTextContent('RESEARCH');
    expect(panel).toHaveTextContent('Bob Builder');
    expect(panel).toHaveTextContent('urgent');
    // Progress (computeProgress over sub-tasks = 50%) must be surfaced.
    expect(within(panel).queryByTestId('progress-bar')).not.toBeNull();
  });
});

describe('board-task-detail-ui-fixes Property 3: Bug Condition - readable sub-task states on dark panel (Defect 3)', () => {
  it('renders the done sub-task row with light-on-dark/accent tokens, not dark-on-dark chip tokens', () => {
    /** Validates: Requirements 1.6 */
    const task = makeTask({
      id: 'sub-readable',
      status: 'doing',
      title: 'Task with done sub-task',
      subtasks: [{ id: 's1', title: 'Done sub', status: 'done' }],
    });

    render(<TaskDetailPanel task={task} onClose={vi.fn()} client={fakeAuthedClient()} />);
    const panel = screen.getByRole('dialog');
    const html = panel.innerHTML;

    // The dark-on-dark chip tokens tuned for the light sticky card must not be
    // used inside the dark panel. Unfixed code renders SubtaskChip with these.
    expect(html).not.toContain('text-green-950');
    expect(html).not.toContain('text-black/70');
  });
});

describe('board-task-detail-ui-fixes Property 4: Bug Condition - sub-tasks are checkbox rows with strikethrough (Defect 4)', () => {
  it('renders each sub-task as a checkbox row and strikes through the done row', () => {
    /** Validates: Requirements 1.7 */
    const task = makeTask({
      id: 'sub-checkbox',
      status: 'doing',
      title: 'Task with two sub-tasks',
      subtasks: [
        { id: 's1', title: 'Done sub', status: 'done' },
        { id: 's2', title: 'Todo sub', status: 'not done' },
      ],
    });

    render(<TaskDetailPanel task={task} onClose={vi.fn()} client={fakeAuthedClient()} />);
    const panel = screen.getByRole('dialog');

    // A checkbox control per sub-task row. Unfixed code renders static chips.
    const checkboxes = within(panel).queryAllByRole('checkbox');
    expect(checkboxes.length).toBeGreaterThanOrEqual(2);

    // The done row's title text is struck through.
    const doneTitle = within(panel).getByText('Done sub');
    const struck =
      doneTitle.className.includes('line-through') ||
      doneTitle.closest('[class*="line-through"]') !== null;
    expect(struck).toBe(true);
  });
});

describe('board-task-detail-ui-fixes Property 5: Bug Condition - notes are editable underline lines (Defect 5)', () => {
  it('renders notes as underline fields with delete + add-a-note line, auto-saving on blur', () => {
    /** Validates: Requirements 1.8, 1.9, 1.10, 1.11 */
    const note: Note = {
      id: 'n1',
      content:
        'Remember to ping the design team about the new sticky palette before Friday.',
      authorId: 'u1',
      authorName: 'Alice',
      createdAt: '2024-01-01T00:00:00Z',
    };
    const addNote = vi.fn(async () => ({
      id: 'n2',
      content: 'A brand new note',
      authorId: 'u1',
      authorName: 'Alice',
      createdAt: '2024-01-02T00:00:00Z',
    }));
    const task = makeTask({ id: 'noted', status: 'todo', title: 'Task with a note', notes: [note] });

    renderWithLocale(
      <TaskDetailPanel task={task} onClose={vi.fn()} client={fakeAuthedClient({ addNote })} />,
      'en',
    );
    const panel = screen.getByRole('dialog');
    const html = panel.innerHTML;

    // (req 1.8) Underline style — not a surrounding box border.
    expect(html).not.toContain('border border-outline/40 bg-background');
    // (req 1.9) Single-line clip — no multi-line wrapping.
    expect(html).not.toContain('whitespace-pre-wrap');

    // (req 1.10) A trash-can delete control on the note line.
    const deleteControls = within(panel)
      .queryAllByRole('button')
      .filter(
        (b) =>
          (b.textContent ?? '').includes('delete') ||
          /delete|xóa|xoá/i.test(b.getAttribute('aria-label') ?? ''),
      );
    expect(deleteControls.length).toBeGreaterThanOrEqual(1);

    // (req 1.11) The add-a-note line shows the exact placeholder "Add a note"
    // (the unfixed textarea placeholder is "Add a note…").
    const addLine = screen.queryByPlaceholderText('Add a note');
    expect(addLine).not.toBeNull();

    // (req 1.11) Blurring a changed add line auto-saves via addNote.
    if (addLine !== null) {
      fireEvent.change(addLine, { target: { value: 'A brand new note' } });
      fireEvent.blur(addLine);
      expect(addNote).toHaveBeenCalled();
    }
  });
});
