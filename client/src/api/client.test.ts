import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { apiClient, type CreateTaskInput, type AdminCreateUserInput, type AdminCreateMcpTokenInput, type AuditLogFilters } from './client.js';
import { isAppError } from '@kanban/domain';

/** Build a minimal `Response`-like object for the mocked fetch. */
function jsonResponse(body: unknown, init: { status?: number; ok?: boolean } = {}): Response {
  const status = init.status ?? 200;
  return {
    ok: init.ok ?? (status >= 200 && status < 300),
    status,
    json: async () => body,
  } as unknown as Response;
}

describe('apiClient', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('login posts credentials and sends the session cookie (credentials: include)', async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ id: 'u1', username: 'alice', displayName: 'Alice' }),
    );

    const user = await apiClient.login('alice', 'secret');

    expect(user).toEqual({ id: 'u1', username: 'alice', displayName: 'Alice' });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toContain('/api/auth/login');
    expect(init).toMatchObject({ method: 'POST', credentials: 'include' });
    expect(init?.body).toBe(JSON.stringify({ username: 'alice', password: 'secret' }));
  });

  it('getAuthStatus returns the parsed auth status', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({ authenticated: true, user: { id: 'u1', username: 'a', displayName: 'A' } }),
    );

    const status = await apiClient.getAuthStatus();

    expect(status.authenticated).toBe(true);
    expect(status.user).toEqual({ id: 'u1', username: 'a', displayName: 'A' });
  });

  it('maps a 401 response to an AUTH_FAILED AppError (Req 12.6)', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({ error: { code: 'AUTH_FAILED', message: 'nope' } }, { status: 401, ok: false }),
    );

    await expect(apiClient.listTasks()).rejects.toSatisfy(
      (err: unknown) => isAppError(err) && err.code === 'AUTH_FAILED',
    );
  });

  it('maps a coded error body to the matching AppError code', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse(
        { error: { code: 'VALIDATION_ERROR', message: 'bad', field: 'name' } },
        { status: 400, ok: false },
      ),
    );

    await expect(apiClient.listColumns()).rejects.toSatisfy((err: unknown) => {
      return (
        isAppError(err) && err.code === 'VALIDATION_ERROR' && err.field === 'name'
      );
    });
  });

  it('wraps network failures as a PERSISTENCE_ERROR AppError', async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError('network down'));

    await expect(apiClient.getAuthStatus()).rejects.toSatisfy(
      (err: unknown) => isAppError(err) && err.code === 'PERSISTENCE_ERROR',
    );
  });

  it('logout resolves on a 204 No Content response', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse(undefined, { status: 204 }));

    await expect(apiClient.logout()).resolves.toBeUndefined();
  });

  it('moveTask posts the target column id to the move endpoint (Req 3.1)', async () => {
    const fetchMock = vi.mocked(fetch);
    const updated = {
      id: 't1',
      title: 'Task',
      description: '',
      category: '',
      assignee: null,
      creator: { id: 'c1', displayName: 'Creator', type: 'user' },
      status: 'doing',
      subtasks: [],
      notes: [],
      tags: [],
      archived: false,
      createdAt: '2024-01-01T00:00:00Z',
      updatedAt: '2024-01-02T00:00:00Z',
    };
    fetchMock.mockResolvedValueOnce(jsonResponse(updated));

    const result = await apiClient.moveTask('t1', 'doing');

    expect(result).toEqual(updated);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toContain('/api/tasks/t1/move');
    expect(init).toMatchObject({ method: 'POST', credentials: 'include' });
    expect(init?.body).toBe(JSON.stringify({ columnId: 'doing' }));
  });

  it('moveTask maps a COLUMN_NOT_FOUND error body to the matching AppError (Req 3.6)', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse(
        { error: { code: 'COLUMN_NOT_FOUND', message: 'no such column' } },
        { status: 404, ok: false },
      ),
    );

    await expect(apiClient.moveTask('t1', 'ghost')).rejects.toSatisfy(
      (err: unknown) => isAppError(err) && err.code === 'COLUMN_NOT_FOUND',
    );
  });

  it('addNote posts the content to the notes endpoint and returns the created Note (Req 13.4)', async () => {
    const fetchMock = vi.mocked(fetch);
    const created = {
      id: 'n1',
      content: 'first note',
      authorId: 'u1',
      authorName: 'Alice',
      createdAt: '2024-01-03T10:00:00Z',
    };
    fetchMock.mockResolvedValueOnce(jsonResponse(created));

    const note = await apiClient.addNote('t1', 'first note');

    expect(note).toEqual(created);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toContain('/api/tasks/t1/notes');
    expect(init).toMatchObject({ method: 'POST', credentials: 'include' });
    expect(init?.body).toBe(JSON.stringify({ content: 'first note' }));
  });

  it('addNote maps a validation error body to the matching AppError (Req 13.5)', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse(
        { error: { code: 'VALIDATION_ERROR', message: 'content required', field: 'content' } },
        { status: 400, ok: false },
      ),
    );

    await expect(apiClient.addNote('t1', '')).rejects.toSatisfy(
      (err: unknown) => isAppError(err) && err.code === 'VALIDATION_ERROR',
    );
  });

  it('updateNote PATCHes the edited content to the note endpoint and returns the updated Note', async () => {
    const fetchMock = vi.mocked(fetch);
    const updated = {
      id: 'n1',
      content: 'edited note',
      authorId: 'u1',
      authorName: 'Alice',
      createdAt: '2024-01-03T10:00:00Z',
    };
    fetchMock.mockResolvedValueOnce(jsonResponse(updated));

    const note = await apiClient.updateNote!('t1', 'n1', 'edited note');

    expect(note).toEqual(updated);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toContain('/api/tasks/t1/notes/n1');
    expect(init).toMatchObject({ method: 'PATCH', credentials: 'include' });
    expect(init?.body).toBe(JSON.stringify({ content: 'edited note' }));
  });

  it('updateNote encodes special characters in path segments', async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(jsonResponse({ id: 'n/1', content: 'x' }));

    await apiClient.updateNote!('t/1', 'n/1', 'x');

    const [url] = fetchMock.mock.calls[0]!;
    expect(String(url)).toContain('/api/tasks/t%2F1/notes/n%2F1');
  });

  it('updateNote maps a validation error body to the matching AppError', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse(
        { error: { code: 'VALIDATION_ERROR', message: 'content required', field: 'content' } },
        { status: 400, ok: false },
      ),
    );

    await expect(apiClient.updateNote!('t1', 'n1', '')).rejects.toSatisfy(
      (err: unknown) => isAppError(err) && err.code === 'VALIDATION_ERROR' && err.field === 'content',
    );
  });

  it('deleteNote sends DELETE to the note endpoint and resolves on 204', async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(jsonResponse(undefined, { status: 204 }));

    await expect(apiClient.deleteNote!('t1', 'n1')).resolves.toBeUndefined();

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toContain('/api/tasks/t1/notes/n1');
    expect(init).toMatchObject({ method: 'DELETE', credentials: 'include' });
  });

  it('deleteNote maps an error body to the matching AppError', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse(
        { error: { code: 'TASK_NOT_FOUND', message: 'no such note' } },
        { status: 404, ok: false },
      ),
    );

    await expect(apiClient.deleteNote!('t1', 'ghost')).rejects.toSatisfy(
      (err: unknown) => isAppError(err) && err.code === 'TASK_NOT_FOUND',
    );
  });

  it('getChangeLog fetches the changelog endpoint with credentials (Req 22.3)', async () => {
    const fetchMock = vi.mocked(fetch);
    const entries = [
      {
        id: 'c2',
        entityType: 'task',
        entityId: 't1',
        operationType: 'move',
        actorId: 'u1',
        actorName: 'Alice',
        origin: 'UI',
        createdAt: '2024-01-04T00:00:00Z',
      },
    ];
    fetchMock.mockResolvedValueOnce(jsonResponse(entries));

    const result = await apiClient.getChangeLog('t1');

    expect(result).toEqual(entries);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toContain('/api/tasks/t1/changelog');
    expect(init).toMatchObject({ method: 'GET', credentials: 'include' });
  });
});


describe('apiClient management and account flows', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('preserves role-aware session metadata from the auth status response', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({
        authenticated: true,
        user: {
          id: 'u1',
          username: 'admin',
          displayName: 'Admin',
          roles: ['admin'],
          permissions: ['account:create'],
          isAdmin: true,
        },
      }),
    );

    const status = await apiClient.getAuthStatus();

    expect(status.user).toMatchObject({
      roles: ['admin'],
      permissions: ['account:create'],
      isAdmin: true,
    });
  });

  it('sends project CRUD and deletion requests to the management endpoints', async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock
      .mockResolvedValueOnce(jsonResponse([{ id: 'p1', name: 'Alpha' }]))
      .mockResolvedValueOnce(jsonResponse({ id: 'p2', name: 'Beta', description: 'New' }))
      .mockResolvedValueOnce(jsonResponse({ id: 'p2', name: 'Beta 2' }))
      .mockResolvedValueOnce(jsonResponse(undefined, { status: 204 }));

    await expect(apiClient.listProjects!()).resolves.toEqual([{ id: 'p1', name: 'Alpha' }]);
    await expect(apiClient.createProject!({ name: 'Beta', description: 'New' })).resolves.toEqual({
      id: 'p2',
      name: 'Beta',
      description: 'New',
    });
    await expect(apiClient.updateProject!('p2', { name: 'Beta 2' })).resolves.toEqual({
      id: 'p2',
      name: 'Beta 2',
    });
    await expect(apiClient.deleteProject!('p2')).resolves.toBeUndefined();

    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual(
      expect.arrayContaining([
        expect.stringContaining('/api/projects'),
        expect.stringContaining('/api/projects/p2'),
      ]),
    );
    expect(fetchMock.mock.calls[1]![1]).toMatchObject({ method: 'POST' });
    expect(fetchMock.mock.calls[1]![1]?.body).toBe(
      JSON.stringify({ name: 'Beta', description: 'New' }),
    );
    expect(fetchMock.mock.calls[2]![1]).toMatchObject({ method: 'PATCH' });
    expect(fetchMock.mock.calls[3]![1]).toMatchObject({ method: 'DELETE' });
  });

  it('sends project membership add and remove requests with encoded path segments', async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock
      .mockResolvedValueOnce(jsonResponse([{ userId: 'u1', role: 'member' }]))
      .mockResolvedValueOnce(jsonResponse({ userId: 'u 2', role: 'maintainer' }))
      .mockResolvedValueOnce(jsonResponse(undefined, { status: 204 }));

    await apiClient.listProjectMembers!('p/1');
    await apiClient.addProjectMember!('p/1', { userId: 'u 2', role: 'maintainer' });
    await apiClient.removeProjectMember!('p/1', 'u 2');

    expect(String(fetchMock.mock.calls[0]![0])).toContain('/api/projects/p%2F1/members');
    expect(fetchMock.mock.calls[1]![1]).toMatchObject({ method: 'POST' });
    expect(fetchMock.mock.calls[1]![1]?.body).toBe(
      JSON.stringify({ userId: 'u 2', role: 'maintainer' }),
    );
    expect(String(fetchMock.mock.calls[2]![0])).toContain('/api/projects/p%2F1/members/u%202');
    expect(fetchMock.mock.calls[2]![1]).toMatchObject({ method: 'DELETE' });
  });

  it('creates boards and target-column tasks with the expected payloads', async () => {
    const fetchMock = vi.mocked(fetch);
    const taskInput: CreateTaskInput = {
      title: 'Task',
      description: 'Details',
      category: 'UI',
      assigneeId: null,
      boardId: 'b1',
      columnId: 'done',
    };
    const createdTask = {
      id: 't1',
      title: 'Task',
      description: 'Details',
      category: 'UI',
      assignee: null,
      creator: { id: 'u1', displayName: 'Admin', type: 'user' },
      status: 'done',
      subtasks: [],
      notes: [],
      tags: [],
      archived: false,
      createdAt: '2024-01-01T00:00:00Z',
      updatedAt: '2024-01-01T00:00:00Z',
    };
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ id: 'b1', name: 'Board', projectId: 'p1' }))
      .mockResolvedValueOnce(jsonResponse(createdTask));

    await expect(apiClient.createBoard!({ name: 'Board', projectId: 'p1' })).resolves.toEqual({
      id: 'b1',
      name: 'Board',
      projectId: 'p1',
    });
    await expect(apiClient.createTask!(taskInput)).resolves.toEqual(createdTask);

    expect(fetchMock.mock.calls[0]![0]).toContain('/api/boards');
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ method: 'POST' });
    expect(fetchMock.mock.calls[0]![1]?.body).toBe(JSON.stringify({ name: 'Board', projectId: 'p1' }));
    expect(fetchMock.mock.calls[1]![0]).toContain('/api/tasks');
    expect(fetchMock.mock.calls[1]![1]?.body).toBe(JSON.stringify(taskInput));
  });

  it('lists archived and completed task views through query-specific task endpoints', async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(jsonResponse([])).mockResolvedValueOnce(jsonResponse([]));

    await apiClient.listArchivedTasks!();
    await apiClient.listCompletedTasks!();

    expect(String(fetchMock.mock.calls[0]![0])).toContain('/api/tasks?archived=true');
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ method: 'GET', credentials: 'include' });
    expect(String(fetchMock.mock.calls[1]![0])).toContain('/api/tasks?completed=true');
  });

  it('posts password changes and admin account creation payloads', async () => {
    const fetchMock = vi.mocked(fetch);
    const account = {
      id: 'u2',
      username: 'bob',
      displayName: 'Bob',
      roles: ['user'],
      permissions: [],
      isAdmin: false,
    };
    fetchMock
      .mockResolvedValueOnce(jsonResponse(undefined, { status: 204 }))
      .mockResolvedValueOnce(jsonResponse(account));

    await expect(
      apiClient.changePassword!({ currentPassword: 'old-secret', newPassword: 'new-secret' }),
    ).resolves.toBeUndefined();
    await expect(
      apiClient.createAccount!({
        username: 'bob',
        displayName: 'Bob',
        password: 'secret',
        roles: ['user'],
      }),
    ).resolves.toEqual(account);

    expect(fetchMock.mock.calls[0]![0]).toContain('/api/auth/change-password');
    expect(fetchMock.mock.calls[0]![1]?.body).toBe(
      JSON.stringify({ currentPassword: 'old-secret', newPassword: 'new-secret' }),
    );
    expect(fetchMock.mock.calls[1]![0]).toContain('/api/accounts');
    expect(fetchMock.mock.calls[1]![1]?.body).toBe(
      JSON.stringify({ username: 'bob', displayName: 'Bob', password: 'secret', roles: ['user'] }),
    );
  });

  it('maps management validation errors without changing existing error semantics', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse(
        { error: { code: 'VALIDATION_ERROR', message: 'duplicate username', field: 'username' } },
        { status: 400, ok: false },
      ),
    );

    await expect(
      apiClient.createAccount!({ username: 'taken', displayName: 'Taken', password: 'secret', roles: [] }),
    ).rejects.toSatisfy((err: unknown) => {
      return isAppError(err) && err.code === 'VALIDATION_ERROR' && err.field === 'username';
    });
  });
});


describe('apiClient admin API methods', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('adminListUsers sends paginated GET to /api/admin/users', async () => {
    const fetchMock = vi.mocked(fetch);
    const response = { items: [{ id: 'u1', username: 'alice' }], total: 1, page: 1, pageSize: 20 };
    fetchMock.mockResolvedValueOnce(jsonResponse(response));

    const result = await apiClient.adminListUsers!(2, 10);

    expect(result).toEqual(response);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toContain('/api/admin/users?page=2&pageSize=10');
    expect(init).toMatchObject({ method: 'GET', credentials: 'include' });
  });

  it('adminCreateUser posts to /api/admin/users with required fields', async () => {
    const fetchMock = vi.mocked(fetch);
    const created = { id: 'u2', username: 'bob', email: 'bob@test.com', displayName: 'Bob', roles: [], status: 'active' };
    fetchMock.mockResolvedValueOnce(jsonResponse(created));

    const input: AdminCreateUserInput = {
      username: 'bob',
      email: 'bob@test.com',
      displayName: 'Bob',
      password: 'secret123',
      roleIds: ['role1'],
    };
    const result = await apiClient.adminCreateUser!(input);

    expect(result).toEqual(created);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toContain('/api/admin/users');
    expect(init).toMatchObject({ method: 'POST', credentials: 'include' });
    expect(init?.body).toBe(JSON.stringify(input));
  });

  it('adminUpdateUser sends PATCH to /api/admin/users/:id', async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(jsonResponse({ id: 'u1', displayName: 'Updated' }));

    await apiClient.adminUpdateUser!('u1', { displayName: 'Updated' });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toContain('/api/admin/users/u1');
    expect(init).toMatchObject({ method: 'PATCH' });
    expect(init?.body).toBe(JSON.stringify({ displayName: 'Updated' }));
  });

  it('adminDisableUser posts to /api/admin/users/:id/disable', async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(jsonResponse({ id: 'u1', status: 'disabled' }));

    await apiClient.adminDisableUser!('u1');

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toContain('/api/admin/users/u1/disable');
    expect(init).toMatchObject({ method: 'POST', credentials: 'include' });
  });

  it('adminEnableUser posts to /api/admin/users/:id/enable', async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(jsonResponse({ id: 'u1', status: 'active' }));

    await apiClient.adminEnableUser!('u1');

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toContain('/api/admin/users/u1/enable');
    expect(init).toMatchObject({ method: 'POST', credentials: 'include' });
  });

  it('adminDeleteUser sends DELETE to /api/admin/users/:id', async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(jsonResponse(undefined, { status: 204 }));

    await expect(apiClient.adminDeleteUser!('u1')).resolves.toBeUndefined();

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toContain('/api/admin/users/u1');
    expect(init).toMatchObject({ method: 'DELETE', credentials: 'include' });
  });

  it('adminResetPassword posts to /api/admin/users/:id/reset-password', async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(jsonResponse(undefined, { status: 204 }));

    await expect(apiClient.adminResetPassword!('u1', { newPassword: 'new-pass' })).resolves.toBeUndefined();

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toContain('/api/admin/users/u1/reset-password');
    expect(init).toMatchObject({ method: 'POST' });
    expect(init?.body).toBe(JSON.stringify({ newPassword: 'new-pass' }));
  });

  it('adminListRoles sends GET to /api/admin/roles', async () => {
    const fetchMock = vi.mocked(fetch);
    const roles = [{ id: 'r1', key: 'admin', name: 'Admin', description: '', editable: false, permissions: [] }];
    fetchMock.mockResolvedValueOnce(jsonResponse(roles));

    const result = await apiClient.adminListRoles!();

    expect(result).toEqual(roles);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toContain('/api/admin/roles');
    expect(init).toMatchObject({ method: 'GET', credentials: 'include' });
  });

  it('adminUpdateRolePermissions sends PATCH to /api/admin/roles/:id/permissions', async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(jsonResponse({ id: 'r1', permissions: ['task:write'] }));

    await apiClient.adminUpdateRolePermissions!('r1', { permissions: ['task:write'] });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toContain('/api/admin/roles/r1/permissions');
    expect(init).toMatchObject({ method: 'PATCH' });
    expect(init?.body).toBe(JSON.stringify({ permissions: ['task:write'] }));
  });

  it('adminListMcpTokens sends paginated GET to /api/admin/mcp-tokens', async () => {
    const fetchMock = vi.mocked(fetch);
    const response = { items: [], total: 0, page: 1, pageSize: 20 };
    fetchMock.mockResolvedValueOnce(jsonResponse(response));

    const result = await apiClient.adminListMcpTokens!();

    expect(result).toEqual(response);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toContain('/api/admin/mcp-tokens?page=1&pageSize=20');
    expect(init).toMatchObject({ method: 'GET', credentials: 'include' });
  });

  it('adminCreateMcpToken posts to /api/admin/mcp-tokens and returns plaintext', async () => {
    const fetchMock = vi.mocked(fetch);
    const tokenResp = { id: 'tk1', displayName: 'My Token', plaintext: 'sft_abc123' };
    fetchMock.mockResolvedValueOnce(jsonResponse(tokenResp));

    const input: AdminCreateMcpTokenInput = {
      displayName: 'My Token',
      ownerType: 'user',
      ownerId: 'u1',
      scope: { projectIds: ['p1'], permissions: ['task:write'] },
    };
    const result = await apiClient.adminCreateMcpToken!(input);

    expect(result.plaintext).toBe('sft_abc123');
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toContain('/api/admin/mcp-tokens');
    expect(init).toMatchObject({ method: 'POST' });
    expect(init?.body).toBe(JSON.stringify(input));
  });

  it('adminUpdateMcpToken sends PATCH to /api/admin/mcp-tokens/:id', async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(jsonResponse({ id: 'tk1', displayName: 'Updated' }));

    await apiClient.adminUpdateMcpToken!('tk1', { displayName: 'Updated' });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toContain('/api/admin/mcp-tokens/tk1');
    expect(init).toMatchObject({ method: 'PATCH' });
  });

  it('adminRotateMcpToken posts to /api/admin/mcp-tokens/:id/rotate', async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(jsonResponse({ id: 'tk1', plaintext: 'sft_new456' }));

    const result = await apiClient.adminRotateMcpToken!('tk1');

    expect(result.plaintext).toBe('sft_new456');
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toContain('/api/admin/mcp-tokens/tk1/rotate');
    expect(init).toMatchObject({ method: 'POST', credentials: 'include' });
  });

  it('adminRevokeMcpToken posts to /api/admin/mcp-tokens/:id/revoke', async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(jsonResponse({ id: 'tk1', revokedAt: '2024-01-01T00:00:00Z' }));

    const result = await apiClient.adminRevokeMcpToken!('tk1');

    expect(result.revokedAt).toBe('2024-01-01T00:00:00Z');
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toContain('/api/admin/mcp-tokens/tk1/revoke');
    expect(init).toMatchObject({ method: 'POST', credentials: 'include' });
  });

  it('adminGetAuditLog sends GET with filter query params to /api/admin/audit-log', async () => {
    const fetchMock = vi.mocked(fetch);
    const response = { items: [], total: 0, page: 1, pageSize: 50 };
    fetchMock.mockResolvedValueOnce(jsonResponse(response));

    const filters: AuditLogFilters = {
      actorId: 'u1',
      origin: 'MCP',
      projectId: 'p1',
      action: 'task:create',
      page: 2,
      pageSize: 50,
    };
    const result = await apiClient.adminGetAuditLog!(filters);

    expect(result).toEqual(response);
    const [url, init] = fetchMock.mock.calls[0]!;
    const urlStr = String(url);
    expect(urlStr).toContain('/api/admin/audit-log?');
    expect(urlStr).toContain('actorId=u1');
    expect(urlStr).toContain('origin=MCP');
    expect(urlStr).toContain('projectId=p1');
    expect(urlStr).toContain('action=task%3Acreate');
    expect(urlStr).toContain('page=2');
    expect(urlStr).toContain('pageSize=50');
    expect(init).toMatchObject({ method: 'GET', credentials: 'include' });
  });

  it('adminGetAuditLog sends GET without query params when no filters', async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(jsonResponse({ items: [], total: 0, page: 1, pageSize: 20 }));

    await apiClient.adminGetAuditLog!();

    const [url] = fetchMock.mock.calls[0]!;
    expect(String(url)).toMatch(/\/api\/admin\/audit-log$/);
  });

  it('adminGetLegacyTokenStatus sends GET to /api/admin/legacy-token/status', async () => {
    const fetchMock = vi.mocked(fetch);
    const status = { mode: 'enabled-with-warning', converted: false, tokenId: null };
    fetchMock.mockResolvedValueOnce(jsonResponse(status));

    const result = await apiClient.adminGetLegacyTokenStatus!();

    expect(result).toEqual(status);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toContain('/api/admin/legacy-token/status');
    expect(init).toMatchObject({ method: 'GET', credentials: 'include' });
  });

  it('admin methods propagate 403 errors for non-admin users (Req 6.8)', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse(
        { error: { code: 'FORBIDDEN', message: 'Admin permission required' } },
        { status: 403, ok: false },
      ),
    );

    await expect(apiClient.adminListUsers!()).rejects.toSatisfy(
      (err: unknown) => isAppError(err),
    );
  });

  it('adminListUsers encodes special characters in path segments', async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(jsonResponse({ id: 'u/1', status: 'disabled' }));

    await apiClient.adminDisableUser!('u/1');

    const [url] = fetchMock.mock.calls[0]!;
    expect(String(url)).toContain('/api/admin/users/u%2F1/disable');
  });
});
