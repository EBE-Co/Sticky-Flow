// StickyFlow (kanban-ai-agent-board) — REST API + auth middleware tests (task 13.1).
//
// Exercises the Fastify app built by `buildApp` end-to-end via `app.inject()`
// against in-memory fakes (no real DB / network). The dependencies are injected
// so the dedicated REST-auth integration suite (task 13.2) can extend these
// fakes. Focus here:
//   * the app builds and serves a public health route;
//   * a protected /api route is rejected 401 WITHOUT a session (Req 12.8);
//   * login sets the session cookie and authenticated requests succeed,
//     carrying an origin='UI' OperationContext into Task_Store (Req 21.1);
//   * AppError → HTTP status/body mapping (validation 400, not-found 404).

import { describe, it, expect, beforeEach } from 'vitest';
import { authFailed, validationError, taskNotFound } from '@kanban/domain';
import type {
  Column,
  OperationContext,
  Session,
  Tag,
  Task,
} from '@kanban/domain';
import type { AuthService } from '../auth/index.js';
import { SESSION_COOKIE_NAME } from '../auth/index.js';
import { buildApp } from './server.js';
import type { HttpAppDeps, HttpTaskStore, SessionUser } from './deps.js';
import type { AuthorizedRepository } from '../authz/index.js';

// ---------------------------------------------------------------------------
// Fixtures + fakes.
// ---------------------------------------------------------------------------

const FIXED_NOW = new Date('2024-01-02T03:04:05Z');
const SESSION_ID = 'sess-1';
const USER: SessionUser = { id: 'u-1', username: 'an', displayName: 'An Nguyen' };
const ROLE_AWARE_USER = {
  ...USER,
  roles: ['admin'],
  permissions: ['account:create'],
  isAdmin: true,
};

const UI_CONTEXT: OperationContext = {
  actor: { id: USER.id, displayName: USER.displayName, type: 'user' },
  origin: 'UI',
};

const VALID_SESSION: Session = {
  id: SESSION_ID,
  userId: USER.id,
  createdAt: '2024-01-02T03:04:05Z',
  expiresAt: '2024-01-02T04:04:05Z',
};

const SAMPLE_TASK: Task = {
  id: 't-1',
  title: 'Viết tài liệu',
  description: '',
  category: '',
  assignee: null,
  creator: { id: USER.id, displayName: USER.displayName, type: 'user' },
  status: 'col-todo',
  subtasks: [],
  notes: [],
  tags: [],
  archived: false,
  createdAt: '2024-01-02T03:04:05Z',
  updatedAt: '2024-01-02T03:04:05Z',
};

const ARCHIVED_TASK: Task = { ...SAMPLE_TASK, id: 't-2', archived: true };

const COLUMNS: Column[] = [
  { id: 'col-todo', name: 'To Do', position: 0, baseGroup: 'To Do' },
  { id: 'col-doing', name: 'Doing', position: 1, baseGroup: 'Doing' },
  { id: 'col-done', name: 'Done', position: 2, baseGroup: 'Done' },
];

const TAGS: Tag[] = [
  { id: 'tag-bug', name: 'bug' },
  { id: 'tag-feature', name: 'feature' },
];

/** A minimal fake AuthService: only username 'an' / password 'secret' works. */
function makeAuthService(): AuthService {
  return {
    async login(username, password) {
      if (username === 'an' && password === 'secret') {
        return VALID_SESSION;
      }
      throw authFailed('Tên đăng nhập hoặc mật khẩu không đúng.');
    },
    async authenticateSession(sessionId) {
      if (sessionId === SESSION_ID) {
        return UI_CONTEXT;
      }
      throw authFailed('Phiên không hợp lệ.');
    },
    async authenticateAgent() {
      throw authFailed('not used');
    },
    async logout() {
      /* no-op */
    },
  };
}

/** Records the last OperationContext each mutating call received. */
interface FakeStore extends HttpTaskStore {
  lastContext: OperationContext | undefined;
}

function makeStore(): FakeStore {
  const store: FakeStore = {
    lastContext: undefined,
    async listColumns() {
      return COLUMNS;
    },
    async listTags() {
      return TAGS;
    },
    async getChangeLog() {
      return [];
    },
    async createTask(input, ctx) {
      store.lastContext = ctx;
      if (input.title.trim().length === 0) {
        throw validationError('Tiêu đề Task không hợp lệ', 'title');
      }
      return { ...SAMPLE_TASK, title: input.title };
    },
    async moveTask(taskId, columnId, ctx) {
      store.lastContext = ctx;
      if (taskId !== SAMPLE_TASK.id) {
        throw taskNotFound(taskId);
      }
      return { ...SAMPLE_TASK, status: columnId };
    },
    async completeTask(_taskId, ctx) {
      store.lastContext = ctx;
      return { ...SAMPLE_TASK, status: 'col-done' };
    },
    async archiveTask(_taskId, ctx) {
      store.lastContext = ctx;
      return { ...SAMPLE_TASK, archived: true };
    },
    async assignTask(_taskId, _assigneeId, ctx) {
      store.lastContext = ctx;
      return SAMPLE_TASK;
    },
    async createColumn(name, baseGroup, ctx) {
      store.lastContext = ctx;
      return { id: 'col-new', name, position: 3, baseGroup };
    },
    async createSubtask(_taskId, title, ctx) {
      store.lastContext = ctx;
      return { id: 'sub-1', title, status: 'not done' };
    },
    async updateSubtaskStatus(_taskId, _subtaskId, _status, ctx) {
      store.lastContext = ctx;
      return SAMPLE_TASK;
    },
    async addNote(_taskId, content, ctx) {
      store.lastContext = ctx;
      return {
        id: 'note-1',
        content,
        authorId: ctx.actor.id,
        authorName: ctx.actor.displayName,
        createdAt: '2024-01-02T03:04:05Z',
      };
    },
    async createTag(name, ctx) {
      store.lastContext = ctx;
      return { id: 'tag-new', name };
    },
    async addTagToTask(_taskId, _tagId, ctx) {
      store.lastContext = ctx;
      return SAMPLE_TASK;
    },
    async removeTagFromTask(_taskId, _tagId, ctx) {
      store.lastContext = ctx;
      return SAMPLE_TASK;
    },
  };
  return store;
}

function makeDeps(): { deps: HttpAppDeps; store: FakeStore } {
  const store = makeStore();
  const deps: HttpAppDeps = {
    authService: makeAuthService(),
    store,
    loadTasks: async () => [SAMPLE_TASK, ARCHIVED_TASK],
    findUserById: async (id) => (id === USER.id ? USER : undefined),
    now: () => FIXED_NOW,
  };
  return { deps, store };
}

/** Extracts the session cookie value from a `set-cookie` header value. */
function cookieHeader(setCookie: string | string[] | undefined): string {
  const raw = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  if (raw === undefined) {
    throw new Error('expected a set-cookie header');
  }
  return raw.split(';')[0];
}

// ---------------------------------------------------------------------------
// Tests.
// ---------------------------------------------------------------------------

describe('REST API app (task 13.1)', () => {
  let deps: HttpAppDeps;
  let store: FakeStore;

  beforeEach(() => {
    const made = makeDeps();
    deps = made.deps;
    store = made.store;
  });

  it('serves the public health route without a session', async () => {
    const app = buildApp(deps);
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.status).toBe('ok');
    expect(body.timestamp).toBeDefined();
    expect(typeof body.uptime).toBe('number');
    expect(body.version).toBe('1.0.0');
    await app.close();
  });

  it('rejects a protected /api route with 401 when unauthenticated (Req 12.8)', async () => {
    const app = buildApp(deps);
    const res = await app.inject({ method: 'GET', url: '/api/columns' });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe('AUTH_FAILED');
    await app.close();
  });

  it('rejects a mutating /api route with 401 when unauthenticated (Req 12.8)', async () => {
    const app = buildApp(deps);
    const res = await app.inject({
      method: 'POST',
      url: '/api/tasks',
      payload: { title: 'x' },
    });
    expect(res.statusCode).toBe(401);
    expect(store.lastContext).toBeUndefined();
    await app.close();
  });

  it('logs in, sets the session cookie, and returns the SessionUser', async () => {
    const app = buildApp(deps);
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'an', password: 'secret' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(USER);
    const setCookie = res.headers['set-cookie'];
    const cookie = cookieHeader(setCookie);
    expect(cookie).toBe(`${SESSION_COOKIE_NAME}=${SESSION_ID}`);
    await app.close();
  });

  it('returns database-backed role metadata on login when management service is available', async () => {
    deps.managementService = {
      getSessionUser: async (userId) => (userId === USER.id ? ROLE_AWARE_USER : undefined),
    } as HttpAppDeps['managementService'];
    const app = buildApp(deps);

    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'an', password: 'secret' },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(ROLE_AWARE_USER);
    await app.close();
  });

  it('returns a generic 401 on bad credentials (Req 12.3)', async () => {
    const app = buildApp(deps);
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'an', password: 'wrong' },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe('AUTH_FAILED');
    await app.close();
  });

  it('serves board data with a valid session cookie (Req 1.2)', async () => {
    const app = buildApp(deps);
    const res = await app.inject({
      method: 'GET',
      url: '/api/columns',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${SESSION_ID}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(COLUMNS);
    await app.close();
  });

  it('GET /api/tasks returns only non-archived tasks by default (Req 1.2)', async () => {
    const app = buildApp(deps);
    const res = await app.inject({
      method: 'GET',
      url: '/api/tasks',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${SESSION_ID}` },
    });
    expect(res.statusCode).toBe(200);
    const tasks = res.json() as Task[];
    expect(tasks.map((t) => t.id)).toEqual(['t-1']);
    await app.close();
  });

  it('GET /api/tasks?archived=true returns only archived tasks (Req 5.6)', async () => {
    const app = buildApp(deps);
    const res = await app.inject({
      method: 'GET',
      url: '/api/tasks?archived=true',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${SESSION_ID}` },
    });
    expect(res.statusCode).toBe(200);
    const tasks = res.json() as Task[];
    expect(tasks.map((t) => t.id)).toEqual(['t-2']);
    await app.close();
  });

  it('passes an origin=UI OperationContext to Task_Store on a mutation (Req 21.1)', async () => {
    const app = buildApp(deps);
    const res = await app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${SESSION_ID}` },
      payload: { title: 'Viết tài liệu' },
    });
    expect(res.statusCode).toBe(201);
    expect(store.lastContext).toEqual(UI_CONTEXT);
    expect(store.lastContext?.origin).toBe('UI');
    await app.close();
  });

  it('maps a validation error to HTTP 400 with field (Req 2.4)', async () => {
    const app = buildApp(deps);
    const res = await app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${SESSION_ID}` },
      payload: { title: '   ' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_ERROR');
    expect(res.json().error.field).toBe('title');
    await app.close();
  });

  it('maps a not-found error to HTTP 404 (Req 3.4)', async () => {
    const app = buildApp(deps);
    const res = await app.inject({
      method: 'POST',
      url: '/api/tasks/does-not-exist/move',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${SESSION_ID}` },
      payload: { columnId: 'col-doing' },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe('TASK_NOT_FOUND');
    await app.close();
  });

  it('logout clears the session cookie (Req 12.7)', async () => {
    const app = buildApp(deps);
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${SESSION_ID}` },
    });
    expect(res.statusCode).toBe(204);
    const setCookie = res.headers['set-cookie'];
    const raw = Array.isArray(setCookie) ? setCookie[0] : setCookie;
    expect(raw).toContain('Max-Age=0');
    await app.close();
  });

  it('GET /api/auth/session reports authenticated with a valid cookie', async () => {
    const app = buildApp(deps);
    const res = await app.inject({
      method: 'GET',
      url: '/api/auth/session',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${SESSION_ID}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ authenticated: true, user: USER });
    await app.close();
  });

  it('GET /api/auth/session reports unauthenticated without a cookie', async () => {
    const app = buildApp(deps);
    const res = await app.inject({ method: 'GET', url: '/api/auth/session' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ authenticated: false, user: null });
    await app.close();
  });
});

// ---------------------------------------------------------------------------
// Task 8.2: Hosted multi-principal access tests.
// Requirements: 1.1, 1.2, 1.3, 1.6, 9.6
// ---------------------------------------------------------------------------

describe('Project and task routes with hosted multi-principal access (task 8.2)', () => {
  const TASK_WITH_PROJECT_A: Task = {
    ...SAMPLE_TASK,
    id: 't-proj-a',
    title: 'Task in project A',
  };
  const TASK_WITH_PROJECT_B: Task = {
    ...SAMPLE_TASK,
    id: 't-proj-b',
    title: 'Task in project B',
  };

  /** Creates a fake AuthorizedRepository for testing authorization filtering. */
  function makeAuthorizedRepository(overrides: {
    authorizedTaskIds?: string[];
    authorizeMutationResult?: 'allowed' | 'rejected';
    authorizeProjectResult?: 'allowed' | 'rejected';
  } = {}): AuthorizedRepository {
    const authorizedTaskIds = new Set(overrides.authorizedTaskIds ?? ['t-proj-a']);
    const mutationAllowed = overrides.authorizeMutationResult !== 'rejected';
    const projectAllowed = overrides.authorizeProjectResult !== 'rejected';

    return {
      async listTasks() { return []; },
      async listProjects() { return []; },
      async authorizeTaskMutation(_principal, taskId, _permission) {
        if (!mutationAllowed) {
          throw authFailed('Không có quyền thực hiện thao tác này.');
        }
      },
      async authorizeProjectAction(_principal, _projectId, _permission) {
        if (!projectAllowed) {
          throw authFailed('Không có quyền thực hiện thao tác này.');
        }
      },
      async filterTasksForPrincipal(_principal, tasks) {
        return tasks.filter((t: any) => authorizedTaskIds.has(t.id));
      },
    };
  }

  function makeDepsWithAuthz(authzOverrides?: Parameters<typeof makeAuthorizedRepository>[0]): { deps: HttpAppDeps; store: FakeStore } {
    const store = makeStore();
    const deps: HttpAppDeps = {
      authService: makeAuthService(),
      store,
      loadTasks: async () => [TASK_WITH_PROJECT_A, TASK_WITH_PROJECT_B, ARCHIVED_TASK],
      findUserById: async (id) => (id === USER.id ? USER : undefined),
      now: () => FIXED_NOW,
      authorizedRepository: makeAuthorizedRepository(authzOverrides),
    };
    return { deps, store };
  }

  // --- Req 1.2, 9.6: Return only authorized tasks for the session principal ---

  it('GET /api/tasks returns only authorized tasks when authorizedRepository is configured (Req 1.2, 9.6)', async () => {
    const { deps } = makeDepsWithAuthz({ authorizedTaskIds: ['t-proj-a'] });
    const app = buildApp(deps);
    const res = await app.inject({
      method: 'GET',
      url: '/api/tasks',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${SESSION_ID}` },
    });
    expect(res.statusCode).toBe(200);
    const tasks = res.json() as Task[];
    expect(tasks.map((t) => t.id)).toEqual(['t-proj-a']);
    await app.close();
  });

  it('GET /api/tasks returns empty array when user has no authorized projects (Req 1.2, 9.6)', async () => {
    const { deps } = makeDepsWithAuthz({ authorizedTaskIds: [] });
    const app = buildApp(deps);
    const res = await app.inject({
      method: 'GET',
      url: '/api/tasks',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${SESSION_ID}` },
    });
    expect(res.statusCode).toBe(200);
    const tasks = res.json() as Task[];
    expect(tasks).toEqual([]);
    await app.close();
  });

  it('GET /api/tasks/completed returns only authorized completed tasks (Req 1.2, 9.6)', async () => {
    const completedTaskA: Task = { ...TASK_WITH_PROJECT_A, id: 't-done-a', status: 'done' };
    const completedTaskB: Task = { ...TASK_WITH_PROJECT_B, id: 't-done-b', status: 'completed' };

    const store = makeStore();
    const deps: HttpAppDeps = {
      authService: makeAuthService(),
      store,
      loadTasks: async () => [completedTaskA, completedTaskB],
      findUserById: async (id) => (id === USER.id ? USER : undefined),
      now: () => FIXED_NOW,
      authorizedRepository: makeAuthorizedRepository({ authorizedTaskIds: ['t-done-a'] }),
    };
    const app = buildApp(deps);
    const res = await app.inject({
      method: 'GET',
      url: '/api/tasks/completed',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${SESSION_ID}` },
    });
    expect(res.statusCode).toBe(200);
    const tasks = res.json() as Task[];
    expect(tasks.map((t) => t.id)).toEqual(['t-done-a']);
    await app.close();
  });

  // --- Req 1.3: Reject unauthenticated project/task data requests ---

  it('GET /api/tasks rejects unauthenticated requests with 401 (Req 1.3)', async () => {
    const { deps } = makeDepsWithAuthz();
    const app = buildApp(deps);
    const res = await app.inject({
      method: 'GET',
      url: '/api/tasks',
    });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe('AUTH_FAILED');
    await app.close();
  });

  it('GET /api/tasks/completed rejects unauthenticated requests with 401 (Req 1.3)', async () => {
    const { deps } = makeDepsWithAuthz();
    const app = buildApp(deps);
    const res = await app.inject({
      method: 'GET',
      url: '/api/tasks/completed',
    });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe('AUTH_FAILED');
    await app.close();
  });

  // --- Req 1.5, 7.5: Reject unauthorized mutations and leave data unchanged ---

  it('POST /api/tasks/:id/move rejects unauthorized mutation and leaves data unchanged (Req 1.5, 7.5)', async () => {
    const { deps, store } = makeDepsWithAuthz({ authorizeMutationResult: 'rejected' });
    const app = buildApp(deps);
    const res = await app.inject({
      method: 'POST',
      url: '/api/tasks/t-proj-a/move',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${SESSION_ID}` },
      payload: { columnId: 'col-doing' },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe('AUTH_FAILED');
    // Store should NOT have been called (data unchanged).
    expect(store.lastContext).toBeUndefined();
    await app.close();
  });

  it('POST /api/tasks/:id/complete rejects unauthorized mutation (Req 1.5, 7.5)', async () => {
    const { deps, store } = makeDepsWithAuthz({ authorizeMutationResult: 'rejected' });
    const app = buildApp(deps);
    const res = await app.inject({
      method: 'POST',
      url: '/api/tasks/t-proj-a/complete',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${SESSION_ID}` },
    });
    expect(res.statusCode).toBe(401);
    expect(store.lastContext).toBeUndefined();
    await app.close();
  });

  it('POST /api/tasks/:id/archive rejects unauthorized mutation (Req 1.5, 7.5)', async () => {
    const { deps, store } = makeDepsWithAuthz({ authorizeMutationResult: 'rejected' });
    const app = buildApp(deps);
    const res = await app.inject({
      method: 'POST',
      url: '/api/tasks/t-proj-a/archive',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${SESSION_ID}` },
    });
    expect(res.statusCode).toBe(401);
    expect(store.lastContext).toBeUndefined();
    await app.close();
  });

  it('POST /api/tasks/:id/assign rejects unauthorized mutation (Req 1.5, 7.5)', async () => {
    const { deps, store } = makeDepsWithAuthz({ authorizeMutationResult: 'rejected' });
    const app = buildApp(deps);
    const res = await app.inject({
      method: 'POST',
      url: '/api/tasks/t-proj-a/assign',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${SESSION_ID}` },
      payload: { assigneeId: 'u-2' },
    });
    expect(res.statusCode).toBe(401);
    expect(store.lastContext).toBeUndefined();
    await app.close();
  });

  it('POST /api/tasks/:id/subtasks rejects unauthorized mutation (Req 1.5, 7.5)', async () => {
    const { deps, store } = makeDepsWithAuthz({ authorizeMutationResult: 'rejected' });
    const app = buildApp(deps);
    const res = await app.inject({
      method: 'POST',
      url: '/api/tasks/t-proj-a/subtasks',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${SESSION_ID}` },
      payload: { title: 'Sub task' },
    });
    expect(res.statusCode).toBe(401);
    expect(store.lastContext).toBeUndefined();
    await app.close();
  });

  it('POST /api/tasks/:id/notes rejects unauthorized mutation (Req 1.5, 7.5)', async () => {
    const { deps, store } = makeDepsWithAuthz({ authorizeMutationResult: 'rejected' });
    const app = buildApp(deps);
    const res = await app.inject({
      method: 'POST',
      url: '/api/tasks/t-proj-a/notes',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${SESSION_ID}` },
      payload: { content: 'A note' },
    });
    expect(res.statusCode).toBe(401);
    expect(store.lastContext).toBeUndefined();
    await app.close();
  });

  it('POST /api/tasks/:id/tags rejects unauthorized mutation (Req 1.5, 7.5)', async () => {
    const { deps, store } = makeDepsWithAuthz({ authorizeMutationResult: 'rejected' });
    const app = buildApp(deps);
    const res = await app.inject({
      method: 'POST',
      url: '/api/tasks/t-proj-a/tags',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${SESSION_ID}` },
      payload: { tagId: 'tag-bug' },
    });
    expect(res.statusCode).toBe(401);
    expect(store.lastContext).toBeUndefined();
    await app.close();
  });

  it('DELETE /api/tasks/:id/tags/:tagId rejects unauthorized mutation (Req 1.5, 7.5)', async () => {
    const { deps, store } = makeDepsWithAuthz({ authorizeMutationResult: 'rejected' });
    const app = buildApp(deps);
    const res = await app.inject({
      method: 'DELETE',
      url: '/api/tasks/t-proj-a/tags/tag-bug',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${SESSION_ID}` },
    });
    expect(res.statusCode).toBe(401);
    expect(store.lastContext).toBeUndefined();
    await app.close();
  });

  // --- Authorized mutations succeed ---

  it('POST /api/tasks/:id/move succeeds when authorized (Req 1.1, 1.6)', async () => {
    const { deps, store } = makeDepsWithAuthz({ authorizeMutationResult: 'allowed' });
    const app = buildApp(deps);
    const res = await app.inject({
      method: 'POST',
      url: `/api/tasks/${SAMPLE_TASK.id}/move`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${SESSION_ID}` },
      payload: { columnId: 'col-doing' },
    });
    expect(res.statusCode).toBe(200);
    expect(store.lastContext).toBeDefined();
    expect(store.lastContext?.origin).toBe('UI');
    await app.close();
  });

  it('POST /api/tasks creates a task when project access is authorized (Req 1.1)', async () => {
    const { deps, store } = makeDepsWithAuthz({ authorizeProjectResult: 'allowed' });
    const app = buildApp(deps);
    const res = await app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${SESSION_ID}` },
      payload: { title: 'New task', boardId: 'board-1' },
    });
    expect(res.statusCode).toBe(201);
    expect(store.lastContext).toBeDefined();
    await app.close();
  });

  it('POST /api/tasks rejects task creation when project access is unauthorized (Req 1.5)', async () => {
    const { deps, store } = makeDepsWithAuthz({ authorizeProjectResult: 'rejected' });
    const app = buildApp(deps);
    const res = await app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${SESSION_ID}` },
      payload: { title: 'Unauthorized task', boardId: 'board-1' },
    });
    expect(res.statusCode).toBe(401);
    expect(store.lastContext).toBeUndefined();
    await app.close();
  });
});
