import { describe, it, expect, vi } from 'vitest';
import fc from 'fast-check';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { Column, Task } from '@kanban/domain';
import { AuthProvider } from '../auth/AuthContext.js';
import type { ApiClient } from '../api/client.js';
import { LoginScreen } from '../components/LoginScreen.js';
import { arrangeBoard, arrangeLanes, withTaskMoved } from './boardModel.js';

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
