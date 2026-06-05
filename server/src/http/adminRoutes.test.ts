// StickyFlow — Admin REST Endpoints tests (task 8.1).
//
// Validates the admin API for account management, roles, and audit log:
//   * GET /api/admin/users returns paginated list of sanitized users (Req 6.1)
//   * POST /api/admin/users creates a user and returns sanitized DTO (Req 6.2)
//   * PATCH /api/admin/users/:id updates user and returns sanitized DTO (Req 6.3)
//   * POST /api/admin/users/:id/disable disables user (Req 6.4)
//   * POST /api/admin/users/:id/enable re-enables user (Req 13.4)
//   * DELETE /api/admin/users/:id deletes/anonymizes user (Req 6.5)
//   * POST /api/admin/users/:id/reset-password resets password (Req 14.4)
//   * GET /api/admin/roles returns roles with permissions
//   * PATCH /api/admin/roles/:id/permissions updates role permissions
//   * GET /api/admin/audit-log returns filtered audit events (Req 8.6)
//   * Non-admin users are rejected (Req 6.6)

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { authFailed, validationError } from '@kanban/domain';
import type { OperationContext, PublicUserDto, Session } from '@kanban/domain';
import type { AuthService } from '../auth/index.js';
import { SESSION_COOKIE_NAME } from '../auth/index.js';
import { buildApp } from './server.js';
import type { HttpAppDeps, HttpTaskStore } from './deps.js';
import type { AccountManagementService } from '../management/accountManagementService.js';
import type { AuditLogService } from '../audit/index.js';
import type { RoleWithPermissions } from './adminRoutes.js';

// ─── Fixtures ─────────────────────────────────────────────────────────────────

const SESSION_ID = 'sess-admin-1';
const ADMIN_USER = { id: 'admin-1', username: 'admin', displayName: 'Admin User' };
const NON_ADMIN_SESSION_ID = 'sess-nonadmin-1';
const NON_ADMIN_USER = { id: 'user-2', username: 'viewer', displayName: 'Viewer' };

const ADMIN_CONTEXT: OperationContext = {
  actor: { id: ADMIN_USER.id, displayName: ADMIN_USER.displayName, type: 'user' },
  origin: 'UI',
};

const NON_ADMIN_CONTEXT: OperationContext = {
  actor: { id: NON_ADMIN_USER.id, displayName: NON_ADMIN_USER.displayName, type: 'user' },
  origin: 'UI',
};

const VALID_SESSION: Session = {
  id: SESSION_ID,
  userId: ADMIN_USER.id,
  createdAt: '2024-01-02T03:04:05Z',
  expiresAt: '2024-01-02T04:04:05Z',
};

const SAMPLE_PUBLIC_USER: PublicUserDto = {
  id: 'user-123',
  username: 'jdoe',
  email: 'jdoe@example.com',
  displayName: 'John Doe',
  roles: [{ id: 'r1', key: 'member', name: 'Member', description: 'Standard member', editable: true }],
  status: 'active',
  createdAt: '2024-06-01T00:00:00Z',
  updatedAt: '2024-06-01T00:00:00Z',
  lastLoginAt: null,
};

const SAMPLE_ROLES: RoleWithPermissions[] = [
  { id: 'r1', key: 'admin', name: 'Admin', description: 'Full access', editable: false, permissions: ['user:manage', 'mcp_token:manage', 'audit_log:view'] },
  { id: 'r2', key: 'member', name: 'Member', description: 'Standard member', editable: true, permissions: ['project:read', 'task:write'] },
];

// ─── Helpers ──────────────────────────────────────────────────────────────────

function makeAuthService(): AuthService {
  return {
    login: vi.fn(),
    logout: vi.fn(),
    authenticateSession: vi.fn(async (sessionId: string) => {
      if (sessionId === SESSION_ID) return ADMIN_CONTEXT;
      if (sessionId === NON_ADMIN_SESSION_ID) return NON_ADMIN_CONTEXT;
      throw authFailed('Session not found');
    }),
    invalidateUserSessions: vi.fn(),
    changePassword: vi.fn(),
  };
}

function makeMinimalStore(): HttpTaskStore {
  return {
    listColumns: vi.fn(async () => []),
    listTags: vi.fn(async () => []),
    getChangeLog: vi.fn(async () => []),
    createTask: vi.fn(),
    moveTask: vi.fn(),
    completeTask: vi.fn(),
    archiveTask: vi.fn(),
    assignTask: vi.fn(),
    createColumn: vi.fn(),
    createSubtask: vi.fn(),
    updateSubtaskStatus: vi.fn(),
    addNote: vi.fn(),
    createTag: vi.fn(),
    addTagToTask: vi.fn(),
    removeTagFromTask: vi.fn(),
  };
}

function makeFakeAccountService(): AccountManagementService {
  return {
    listUsers: vi.fn(async () => [SAMPLE_PUBLIC_USER]),
    getUser: vi.fn(async () => SAMPLE_PUBLIC_USER),
    createUser: vi.fn(async () => SAMPLE_PUBLIC_USER),
    updateUser: vi.fn(async () => SAMPLE_PUBLIC_USER),
    disableUser: vi.fn(async () => ({ ...SAMPLE_PUBLIC_USER, status: 'disabled' as const })),
    enableUser: vi.fn(async () => SAMPLE_PUBLIC_USER),
    deleteUser: vi.fn(async () => undefined),
    resetPassword: vi.fn(async () => SAMPLE_PUBLIC_USER),
  };
}

function makeFakeAuditLogService(): AuditLogService {
  return {
    appendEvent: vi.fn(async (input) => ({
      id: 'evt-1',
      ...input,
      mcpTokenId: input.mcpTokenId ?? null,
      projectId: input.projectId ?? null,
      metadata: input.metadata ?? {},
      createdAt: '2024-06-01T00:00:00Z',
    })),
    recordFailure: vi.fn(async (input) => ({
      id: 'fail-1',
      ...input,
      createdAt: '2024-06-01T00:00:00Z',
    })),
    queryEvents: vi.fn(async () => ({
      events: [{
        id: 'evt-1',
        actorId: 'admin-1',
        actorDisplayName: 'Admin',
        actorType: 'user' as const,
        origin: 'API' as const,
        mcpTokenId: null,
        projectId: null,
        action: 'user.create',
        targetType: 'user' as const,
        targetId: 'user-123',
        result: 'success' as const,
        metadata: {},
        createdAt: '2024-06-01T00:00:00Z',
      }],
      total: 1,
    })),
  };
}

function makeDeps(overrides?: { adminPermission?: boolean }): {
  deps: HttpAppDeps;
  accountService: ReturnType<typeof makeFakeAccountService>;
  auditService: ReturnType<typeof makeFakeAuditLogService>;
} {
  const adminPermission = overrides?.adminPermission ?? true;
  const accountService = makeFakeAccountService();
  const auditService = makeFakeAuditLogService();

  const deps: HttpAppDeps = {
    authService: makeAuthService(),
    store: makeMinimalStore(),
    loadTasks: async () => [],
    findUserById: async (id) =>
      id === ADMIN_USER.id ? ADMIN_USER : id === NON_ADMIN_USER.id ? NON_ADMIN_USER : undefined,
    accountManagementService: accountService,
    auditLogService: auditService,
    hasPermission: async (_userId, _permission) => adminPermission,
    listRoles: async () => SAMPLE_ROLES,
    updateRolePermissions: async (roleId, permissions) => ({
      ...SAMPLE_ROLES[1],
      id: roleId,
      permissions,
    }),
  };

  return { deps, accountService, auditService };
}

function authCookie(sessionId: string = SESSION_ID): string {
  return `${SESSION_COOKIE_NAME}=${sessionId}`;
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('Admin REST Endpoints (task 8.1)', () => {
  describe('GET /api/admin/users', () => {
    it('returns paginated user list with sanitized DTOs (Req 6.1)', async () => {
      const { deps } = makeDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'GET',
        url: '/api/admin/users',
        headers: { cookie: authCookie() },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.users).toHaveLength(1);
      expect(body.users[0].username).toBe('jdoe');
      expect(body.total).toBe(1);
      expect(body.page).toBe(1);
      expect(body.pageSize).toBe(20);
      // Ensure no password fields (Req 6.2, 6.3)
      expect(body.users[0]).not.toHaveProperty('passwordHash');
      expect(body.users[0]).not.toHaveProperty('password');
    });

    it('supports page and pageSize query parameters', async () => {
      const { deps } = makeDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'GET',
        url: '/api/admin/users?page=2&pageSize=10',
        headers: { cookie: authCookie() },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.page).toBe(2);
      expect(body.pageSize).toBe(10);
    });

    it('rejects non-admin users (Req 6.6)', async () => {
      const { deps } = makeDeps({ adminPermission: false });
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'GET',
        url: '/api/admin/users',
        headers: { cookie: authCookie() },
      });
      expect(res.statusCode).toBe(401);
    });

    it('rejects unauthenticated requests', async () => {
      const { deps } = makeDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'GET',
        url: '/api/admin/users',
      });
      expect(res.statusCode).toBe(401);
    });
  });

  describe('POST /api/admin/users', () => {
    it('creates a user and returns sanitized DTO (Req 6.2)', async () => {
      const { deps, accountService } = makeDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'POST',
        url: '/api/admin/users',
        headers: { cookie: authCookie(), 'content-type': 'application/json' },
        payload: {
          username: 'newuser',
          email: 'new@example.com',
          displayName: 'New User',
          password: 'securepass123',
          role: 'member',
        },
      });
      expect(res.statusCode).toBe(201);
      expect(accountService.createUser).toHaveBeenCalledOnce();
      const body = res.json();
      expect(body).not.toHaveProperty('passwordHash');
      expect(body).not.toHaveProperty('password');
    });

    it('rejects non-admin users (Req 6.6)', async () => {
      const { deps } = makeDeps({ adminPermission: false });
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'POST',
        url: '/api/admin/users',
        headers: { cookie: authCookie(), 'content-type': 'application/json' },
        payload: { username: 'x', email: 'x@x.com', displayName: 'X', password: 'pass1234', role: 'member' },
      });
      expect(res.statusCode).toBe(401);
    });
  });

  describe('PATCH /api/admin/users/:id', () => {
    it('updates user and returns sanitized DTO (Req 6.3)', async () => {
      const { deps, accountService } = makeDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'PATCH',
        url: '/api/admin/users/user-123',
        headers: { cookie: authCookie(), 'content-type': 'application/json' },
        payload: { displayName: 'Updated Name' },
      });
      expect(res.statusCode).toBe(200);
      expect(accountService.updateUser).toHaveBeenCalledOnce();
      const body = res.json();
      expect(body).not.toHaveProperty('passwordHash');
      expect(body).not.toHaveProperty('password');
    });
  });

  describe('POST /api/admin/users/:id/disable', () => {
    it('disables a user (Req 6.4)', async () => {
      const { deps, accountService } = makeDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'POST',
        url: '/api/admin/users/user-123/disable',
        headers: { cookie: authCookie() },
      });
      expect(res.statusCode).toBe(200);
      expect(accountService.disableUser).toHaveBeenCalledOnce();
      const body = res.json();
      expect(body.status).toBe('disabled');
    });

    it('rejects non-admin users (Req 6.6)', async () => {
      const { deps } = makeDeps({ adminPermission: false });
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'POST',
        url: '/api/admin/users/user-123/disable',
        headers: { cookie: authCookie() },
      });
      expect(res.statusCode).toBe(401);
    });
  });

  describe('POST /api/admin/users/:id/enable', () => {
    it('re-enables a user (Req 13.4)', async () => {
      const { deps, accountService } = makeDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'POST',
        url: '/api/admin/users/user-123/enable',
        headers: { cookie: authCookie() },
      });
      expect(res.statusCode).toBe(200);
      expect(accountService.enableUser).toHaveBeenCalledOnce();
    });
  });

  describe('DELETE /api/admin/users/:id', () => {
    it('deletes a user and returns 204 (Req 6.5)', async () => {
      const { deps, accountService } = makeDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'DELETE',
        url: '/api/admin/users/user-123',
        headers: { cookie: authCookie() },
      });
      expect(res.statusCode).toBe(204);
      expect(accountService.deleteUser).toHaveBeenCalledOnce();
    });

    it('rejects non-admin users (Req 6.6)', async () => {
      const { deps } = makeDeps({ adminPermission: false });
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'DELETE',
        url: '/api/admin/users/user-123',
        headers: { cookie: authCookie() },
      });
      expect(res.statusCode).toBe(401);
    });
  });

  describe('POST /api/admin/users/:id/reset-password', () => {
    it('resets password and returns sanitized DTO (Req 14.4)', async () => {
      const { deps, accountService } = makeDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'POST',
        url: '/api/admin/users/user-123/reset-password',
        headers: { cookie: authCookie(), 'content-type': 'application/json' },
        payload: { password: 'newSecurePass123' },
      });
      expect(res.statusCode).toBe(200);
      expect(accountService.resetPassword).toHaveBeenCalledWith(
        expect.any(Object),
        'user-123',
        'newSecurePass123',
      );
      const body = res.json();
      expect(body).not.toHaveProperty('passwordHash');
      expect(body).not.toHaveProperty('password');
    });

    it('rejects empty password', async () => {
      const { deps } = makeDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'POST',
        url: '/api/admin/users/user-123/reset-password',
        headers: { cookie: authCookie(), 'content-type': 'application/json' },
        payload: { password: '' },
      });
      expect(res.statusCode).toBe(400);
    });

    it('rejects missing password field', async () => {
      const { deps } = makeDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'POST',
        url: '/api/admin/users/user-123/reset-password',
        headers: { cookie: authCookie(), 'content-type': 'application/json' },
        payload: {},
      });
      expect(res.statusCode).toBe(400);
    });
  });

  describe('GET /api/admin/roles', () => {
    it('returns roles with their permissions', async () => {
      const { deps } = makeDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'GET',
        url: '/api/admin/roles',
        headers: { cookie: authCookie() },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body).toHaveLength(2);
      expect(body[0].key).toBe('admin');
      expect(body[0].permissions).toContain('user:manage');
    });

    it('rejects non-admin users', async () => {
      const { deps } = makeDeps({ adminPermission: false });
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'GET',
        url: '/api/admin/roles',
        headers: { cookie: authCookie() },
      });
      expect(res.statusCode).toBe(401);
    });
  });

  describe('PATCH /api/admin/roles/:id/permissions', () => {
    it('updates role permissions and returns updated role', async () => {
      const { deps } = makeDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'PATCH',
        url: '/api/admin/roles/r2/permissions',
        headers: { cookie: authCookie(), 'content-type': 'application/json' },
        payload: { permissions: ['project:read', 'task:write', 'audit_log:view'] },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.permissions).toContain('audit_log:view');
    });

    it('calls onRolePermissionChange after a successful update (Req 7.8)', async () => {
      const onRolePermissionChange = vi.fn();
      const { deps } = makeDeps();
      (deps as { onRolePermissionChange?: () => void }).onRolePermissionChange = onRolePermissionChange;
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'PATCH',
        url: '/api/admin/roles/r2/permissions',
        headers: { cookie: authCookie(), 'content-type': 'application/json' },
        payload: { permissions: ['project:read', 'task:write'] },
      });
      expect(res.statusCode).toBe(200);
      expect(onRolePermissionChange).toHaveBeenCalledTimes(1);
    });

    it('rejects non-array permissions', async () => {
      const { deps } = makeDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'PATCH',
        url: '/api/admin/roles/r2/permissions',
        headers: { cookie: authCookie(), 'content-type': 'application/json' },
        payload: { permissions: 'not-an-array' },
      });
      expect(res.statusCode).toBe(400);
    });
  });

  describe('GET /api/admin/audit-log', () => {
    it('returns filtered audit events (Req 8.6)', async () => {
      const { deps, auditService } = makeDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'GET',
        url: '/api/admin/audit-log?action=user.create&limit=50',
        headers: { cookie: authCookie() },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.events).toHaveLength(1);
      expect(body.total).toBe(1);
      expect(body.events[0].action).toBe('user.create');
      expect(auditService.queryEvents).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'user.create', limit: 50 }),
      );
    });

    it('passes all filter parameters to the service', async () => {
      const { deps, auditService } = makeDeps();
      const app = buildApp(deps);
      await app.inject({
        method: 'GET',
        url: '/api/admin/audit-log?startTime=2024-01-01T00:00:00Z&endTime=2024-12-31T23:59:59Z&actorId=admin-1&origin=API&projectId=proj-1&targetType=user&targetId=user-123&offset=10',
        headers: { cookie: authCookie() },
      });
      expect(auditService.queryEvents).toHaveBeenCalledWith(
        expect.objectContaining({
          startTime: '2024-01-01T00:00:00Z',
          endTime: '2024-12-31T23:59:59Z',
          actorId: 'admin-1',
          origin: 'API',
          projectId: 'proj-1',
          targetType: 'user',
          targetId: 'user-123',
          offset: 10,
        }),
      );
    });

    it('rejects users without audit_log:view permission', async () => {
      const { deps } = makeDeps({ adminPermission: false });
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'GET',
        url: '/api/admin/audit-log',
        headers: { cookie: authCookie() },
      });
      expect(res.statusCode).toBe(401);
    });

    it('rejects unauthenticated requests', async () => {
      const { deps } = makeDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'GET',
        url: '/api/admin/audit-log',
      });
      expect(res.statusCode).toBe(401);
    });
  });
});
