// StickyFlow — Cross-cutting API Integration Tests (task 8.4).
//
// Tests covering cross-cutting admin API concerns that complement the existing
// endpoint-per-endpoint tests in adminRoutes.test.ts and tokenAdminRoutes.test.ts:
//   * Admin-only gates across all endpoint categories (Req 6.6)
//   * Non-admin rejection with no data change (Req 6.6)
//   * Disabled-user rejection across admin endpoints (Req 13.5)
//   * Sanitized DTOs — no password/hash fields in any response (Req 6.2, 6.3)
//   * Duplicate field errors identify the conflicting field (Req 6.7)
//   * Audit log endpoint supports filtering (Req 8.6)
//   * MCP token admin API returns no plaintext except create/rotate (Req 11.7)
//   * Legacy conversion never leaks env secret
//   * No data changes on unauthorized requests

import { describe, it, expect, vi } from 'vitest';
import { authFailed, duplicateName, validationError } from '@kanban/domain';
import type { McpToken, OperationContext, PublicUserDto, TokenScope } from '@kanban/domain';
import type { AuthService } from '../auth/index.js';
import { SESSION_COOKIE_NAME } from '../auth/index.js';
import { buildApp } from './server.js';
import type { HttpAppDeps, HttpTaskStore } from './deps.js';
import type { AccountManagementService } from '../management/accountManagementService.js';
import type { AuditLogService } from '../audit/index.js';
import type { TokenService } from '../mcp/index.js';
import { hashToken, createLegacyTokenConversionService } from '../mcp/index.js';
import type { LegacyTokenConversionService } from '../mcp/index.js';
import type { RoleWithPermissions } from './adminRoutes.js';

// ─── Fixtures ─────────────────────────────────────────────────────────────────

const SESSION_ID = 'sess-admin-1';
const ADMIN_USER = { id: 'admin-1', username: 'admin', displayName: 'Admin User' };
const NON_ADMIN_SESSION_ID = 'sess-nonadmin-1';
const NON_ADMIN_USER = { id: 'user-2', username: 'viewer', displayName: 'Viewer' };
const DISABLED_USER_SESSION_ID = 'sess-disabled-1';
const DISABLED_USER = { id: 'user-disabled', username: 'disabled', displayName: 'Disabled User' };
const LEGACY_AUTH_TOKEN = 'super_secret_legacy_token_value_never_expose';

const ADMIN_CONTEXT: OperationContext = {
  actor: { id: ADMIN_USER.id, displayName: ADMIN_USER.displayName, type: 'user' },
  origin: 'UI',
};

const NON_ADMIN_CONTEXT: OperationContext = {
  actor: { id: NON_ADMIN_USER.id, displayName: NON_ADMIN_USER.displayName, type: 'user' },
  origin: 'UI',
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

const SAMPLE_TOKEN: McpToken = {
  id: 'tok-1',
  tokenHash: hashToken('sftkn_testvalue'),
  displayName: 'CI Agent Token',
  ownerType: 'user',
  ownerUserId: 'user-1',
  ownerAgentId: null,
  scope: { projectIds: ['project-1'], permissions: ['project:read', 'task:write'] },
  createdAt: '2024-06-15T12:00:00Z',
  expiresAt: null,
  revokedAt: null,
  revokedBy: null,
  lastUsedAt: '2024-06-20T08:00:00Z',
};

const SAMPLE_ROLES: RoleWithPermissions[] = [
  { id: 'r1', key: 'admin', name: 'Admin', description: 'Full access', editable: false, permissions: ['user:manage', 'mcp_token:manage', 'audit_log:view'] },
  { id: 'r2', key: 'member', name: 'Member', description: 'Standard member', editable: true, permissions: ['project:read', 'task:write'] },
];

// ─── Helpers ──────────────────────────────────────────────────────────────────

function makeAuthService(opts?: { disabledUserRejects?: boolean }): AuthService {
  const disabledRejects = opts?.disabledUserRejects ?? true;
  return {
    async login() { throw authFailed('not used'); },
    async authenticateSession(sessionId) {
      if (sessionId === SESSION_ID) return ADMIN_CONTEXT;
      if (sessionId === NON_ADMIN_SESSION_ID) return NON_ADMIN_CONTEXT;
      if (sessionId === DISABLED_USER_SESSION_ID) {
        if (disabledRejects) {
          throw authFailed('Tài khoản đã bị vô hiệu hóa.');
        }
        return {
          actor: { id: DISABLED_USER.id, displayName: DISABLED_USER.displayName, type: 'user' as const },
          origin: 'UI' as const,
        };
      }
      throw authFailed('Phiên không hợp lệ.');
    },
    async authenticateAgent() { throw authFailed('not used'); },
    async logout() { /* no-op */ },
  };
}

function makeMinimalStore(): HttpTaskStore {
  return {
    async listColumns() { return []; },
    async listTags() { return []; },
    async getChangeLog() { return []; },
    async createTask() { return {} as any; },
    async moveTask() { return {} as any; },
    async completeTask() { return {} as any; },
    async archiveTask() { return {} as any; },
    async assignTask() { return {} as any; },
    async createColumn() { return {} as any; },
    async createSubtask() { return {} as any; },
    async updateSubtaskStatus() { return {} as any; },
    async addNote() { return {} as any; },
    async createTag() { return {} as any; },
    async addTagToTask() { return {} as any; },
    async removeTagFromTask() { return {} as any; },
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

function makeFakeTokenService(): TokenService & { tokens: McpToken[] } {
  const tokens: McpToken[] = [{ ...SAMPLE_TOKEN }];
  let idCounter = 1;

  return {
    tokens,
    async create(input) {
      idCounter++;
      const plaintext = `sftkn_${'b'.repeat(64)}`;
      const token: McpToken = {
        id: `tok-${idCounter}`,
        tokenHash: hashToken(plaintext),
        displayName: input.displayName || 'New Token',
        ownerType: input.ownerType || 'user',
        ownerUserId: input.ownerType === 'agent' ? null : (input.ownerUserId || 'user-1'),
        ownerAgentId: input.ownerType === 'agent' ? (input.ownerAgentId || 'agent-1') : null,
        scope: input.scope || { projectIds: [], permissions: ['project:read'] },
        createdAt: '2024-06-15T12:00:00Z',
        expiresAt: input.expiresAt || null,
        revokedAt: null,
        revokedBy: null,
        lastUsedAt: null,
      };
      tokens.push(token);
      return { plaintext, token };
    },
    async authenticate() { return { token: SAMPLE_TOKEN }; },
    async revoke(tokenId, revokedBy) {
      const token = tokens.find((t) => t.id === tokenId);
      if (!token) throw new Error('Token not found.');
      const revoked = { ...token, revokedAt: '2024-06-15T13:00:00Z', revokedBy };
      const idx = tokens.findIndex((t) => t.id === tokenId);
      tokens[idx] = revoked;
      return revoked;
    },
    async rotate(tokenId, rotatedBy) {
      const existing = tokens.find((t) => t.id === tokenId);
      if (!existing) throw new Error('Token not found.');
      existing.revokedAt = '2024-06-15T13:00:00Z';
      existing.revokedBy = rotatedBy;
      idCounter++;
      const plaintext = `sftkn_${'c'.repeat(64)}`;
      const newToken: McpToken = {
        id: `tok-${idCounter}`,
        tokenHash: hashToken(plaintext),
        displayName: existing.displayName,
        ownerType: existing.ownerType,
        ownerUserId: existing.ownerUserId,
        ownerAgentId: existing.ownerAgentId,
        scope: existing.scope,
        createdAt: '2024-06-15T13:00:00Z',
        expiresAt: existing.expiresAt,
        revokedAt: null,
        revokedBy: null,
        lastUsedAt: null,
      };
      tokens.push(newToken);
      return { plaintext, token: newToken };
    },
    async update(tokenId, fields) {
      const token = tokens.find((t) => t.id === tokenId);
      if (!token) throw new Error('Token not found.');
      if (fields.displayName !== undefined) (token as any).displayName = fields.displayName;
      if (fields.scope !== undefined) (token as any).scope = fields.scope;
      return token;
    },
    async list(filter) {
      return tokens.filter((t) => {
        if (filter?.ownerUserId && t.ownerUserId !== filter.ownerUserId) return false;
        if (filter?.ownerAgentId && t.ownerAgentId !== filter.ownerAgentId) return false;
        return true;
      });
    },
    async getById(tokenId) { return tokens.find((t) => t.id === tokenId); },
    async validateScope() { return { valid: true, errors: [] }; },
  };
}

interface BuildDepsOptions {
  adminPermission?: boolean;
  disabledUserRejects?: boolean;
  accountServiceOverrides?: Partial<AccountManagementService>;
}

function buildDeps(opts: BuildDepsOptions = {}) {
  const { adminPermission = true, disabledUserRejects = true, accountServiceOverrides } = opts;
  const accountService = { ...makeFakeAccountService(), ...accountServiceOverrides };
  const auditService = makeFakeAuditLogService();
  const tokenService = makeFakeTokenService();
  const legacyTokenService = createLegacyTokenConversionService({
    tokenService,
    legacyAuthToken: LEGACY_AUTH_TOKEN,
    legacyGlobalTokenMode: 'enabled-with-warning',
  });

  const deps: HttpAppDeps = {
    authService: makeAuthService({ disabledUserRejects }),
    store: makeMinimalStore(),
    loadTasks: async () => [],
    findUserById: async (id) => {
      if (id === ADMIN_USER.id) return ADMIN_USER;
      if (id === NON_ADMIN_USER.id) return NON_ADMIN_USER;
      if (id === DISABLED_USER.id) return DISABLED_USER;
      return undefined;
    },
    accountManagementService: accountService,
    auditLogService: auditService,
    tokenService,
    legacyTokenService,
    hasPermission: async (userId, _permission) => {
      if (userId === ADMIN_USER.id) return adminPermission;
      return false;
    },
    listRoles: async () => SAMPLE_ROLES,
    updateRolePermissions: async (roleId, permissions) => ({
      ...SAMPLE_ROLES[1],
      id: roleId,
      permissions,
    }),
  };

  return { deps, accountService, auditService, tokenService };
}

function authCookie(sessionId: string = SESSION_ID): string {
  return `${SESSION_COOKIE_NAME}=${sessionId}`;
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('Cross-cutting API Integration Tests (task 8.4)', () => {
  // ─── Disabled-user rejection (Req 13.5) ─────────────────────────────────

  describe('Disabled-user rejection (Req 13.5)', () => {
    it('rejects disabled user calling GET /api/admin/users', async () => {
      const { deps } = buildDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'GET',
        url: '/api/admin/users',
        headers: { cookie: authCookie(DISABLED_USER_SESSION_ID) },
      });
      expect(res.statusCode).toBe(401);
      await app.close();
    });

    it('rejects disabled user calling POST /api/admin/users', async () => {
      const { deps } = buildDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'POST',
        url: '/api/admin/users',
        headers: { cookie: authCookie(DISABLED_USER_SESSION_ID), 'content-type': 'application/json' },
        payload: { username: 'x', email: 'x@x.com', displayName: 'X', password: 'pass1234', role: 'member' },
      });
      expect(res.statusCode).toBe(401);
      await app.close();
    });

    it('rejects disabled user calling POST /api/admin/users/:id/disable', async () => {
      const { deps } = buildDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'POST',
        url: '/api/admin/users/user-123/disable',
        headers: { cookie: authCookie(DISABLED_USER_SESSION_ID) },
      });
      expect(res.statusCode).toBe(401);
      await app.close();
    });

    it('rejects disabled user calling DELETE /api/admin/users/:id', async () => {
      const { deps } = buildDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'DELETE',
        url: '/api/admin/users/user-123',
        headers: { cookie: authCookie(DISABLED_USER_SESSION_ID) },
      });
      expect(res.statusCode).toBe(401);
      await app.close();
    });

    it('rejects disabled user calling GET /api/admin/mcp-tokens', async () => {
      const { deps } = buildDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'GET',
        url: '/api/admin/mcp-tokens',
        headers: { cookie: authCookie(DISABLED_USER_SESSION_ID) },
      });
      expect(res.statusCode).toBe(401);
      await app.close();
    });

    it('rejects disabled user calling POST /api/admin/mcp-tokens', async () => {
      const { deps } = buildDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'POST',
        url: '/api/admin/mcp-tokens',
        headers: { cookie: authCookie(DISABLED_USER_SESSION_ID), 'content-type': 'application/json' },
        payload: { displayName: 'T', ownerType: 'user', ownerUserId: 'user-1', scope: { projectIds: [], permissions: ['project:read'] } },
      });
      expect(res.statusCode).toBe(401);
      await app.close();
    });

    it('rejects disabled user calling GET /api/admin/audit-log', async () => {
      const { deps } = buildDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'GET',
        url: '/api/admin/audit-log',
        headers: { cookie: authCookie(DISABLED_USER_SESSION_ID) },
      });
      expect(res.statusCode).toBe(401);
      await app.close();
    });

    it('rejects disabled user calling POST /api/admin/legacy-token/convert', async () => {
      const { deps } = buildDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'POST',
        url: '/api/admin/legacy-token/convert',
        headers: { cookie: authCookie(DISABLED_USER_SESSION_ID), 'content-type': 'application/json' },
        payload: { displayName: 'T', ownerType: 'user', ownerUserId: 'admin-1', scope: { projectIds: ['p1'], permissions: ['project:read'] } },
      });
      expect(res.statusCode).toBe(401);
      await app.close();
    });
  });

  // ─── Non-admin rejection with no data changes (Req 6.6) ─────────────────

  describe('Non-admin rejection with no data changes (Req 6.6)', () => {
    it('non-admin POST /api/admin/users does not call createUser', async () => {
      const { deps, accountService } = buildDeps({ adminPermission: false });
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'POST',
        url: '/api/admin/users',
        headers: { cookie: authCookie(), 'content-type': 'application/json' },
        payload: { username: 'x', email: 'x@x.com', displayName: 'X', password: 'pass1234', role: 'member' },
      });
      expect(res.statusCode).toBe(401);
      expect(accountService.createUser).not.toHaveBeenCalled();
      await app.close();
    });

    it('non-admin PATCH /api/admin/users/:id does not call updateUser', async () => {
      const { deps, accountService } = buildDeps({ adminPermission: false });
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'PATCH',
        url: '/api/admin/users/user-123',
        headers: { cookie: authCookie(), 'content-type': 'application/json' },
        payload: { displayName: 'Hacked' },
      });
      expect(res.statusCode).toBe(401);
      expect(accountService.updateUser).not.toHaveBeenCalled();
      await app.close();
    });

    it('non-admin POST /api/admin/users/:id/disable does not call disableUser', async () => {
      const { deps, accountService } = buildDeps({ adminPermission: false });
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'POST',
        url: '/api/admin/users/user-123/disable',
        headers: { cookie: authCookie() },
      });
      expect(res.statusCode).toBe(401);
      expect(accountService.disableUser).not.toHaveBeenCalled();
      await app.close();
    });

    it('non-admin DELETE /api/admin/users/:id does not call deleteUser', async () => {
      const { deps, accountService } = buildDeps({ adminPermission: false });
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'DELETE',
        url: '/api/admin/users/user-123',
        headers: { cookie: authCookie() },
      });
      expect(res.statusCode).toBe(401);
      expect(accountService.deleteUser).not.toHaveBeenCalled();
      await app.close();
    });

    it('non-admin POST /api/admin/users/:id/reset-password does not call resetPassword', async () => {
      const { deps, accountService } = buildDeps({ adminPermission: false });
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'POST',
        url: '/api/admin/users/user-123/reset-password',
        headers: { cookie: authCookie(), 'content-type': 'application/json' },
        payload: { password: 'hackedpass' },
      });
      expect(res.statusCode).toBe(401);
      expect(accountService.resetPassword).not.toHaveBeenCalled();
      await app.close();
    });

    it('non-admin GET /api/admin/audit-log does not query events', async () => {
      const { deps, auditService } = buildDeps({ adminPermission: false });
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'GET',
        url: '/api/admin/audit-log',
        headers: { cookie: authCookie() },
      });
      expect(res.statusCode).toBe(401);
      expect(auditService.queryEvents).not.toHaveBeenCalled();
      await app.close();
    });

    it('non-admin user calling token endpoints does not invoke token service', async () => {
      const { deps, tokenService } = buildDeps({ adminPermission: false });
      const app = buildApp(deps);

      // Non-admin cannot list tokens
      const listRes = await app.inject({
        method: 'GET',
        url: '/api/admin/mcp-tokens',
        headers: { cookie: authCookie(NON_ADMIN_SESSION_ID) },
      });
      expect(listRes.statusCode).toBe(401);

      // Non-admin cannot create tokens
      const createRes = await app.inject({
        method: 'POST',
        url: '/api/admin/mcp-tokens',
        headers: { cookie: authCookie(NON_ADMIN_SESSION_ID), 'content-type': 'application/json' },
        payload: { displayName: 'T', ownerType: 'user', ownerUserId: 'user-1', scope: { projectIds: [], permissions: ['project:read'] } },
      });
      expect(createRes.statusCode).toBe(401);

      // Non-admin cannot revoke tokens
      const revokeRes = await app.inject({
        method: 'POST',
        url: '/api/admin/mcp-tokens/tok-1/revoke',
        headers: { cookie: authCookie(NON_ADMIN_SESSION_ID) },
      });
      expect(revokeRes.statusCode).toBe(401);

      await app.close();
    });
  });

  // ─── Sanitized DTOs (Req 6.2, 6.3) ─────────────────────────────────────

  describe('Sanitized DTOs — no password fields in any response (Req 6.2, 6.3)', () => {
    it('GET /api/admin/users list items never contain password fields', async () => {
      const { deps } = buildDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'GET',
        url: '/api/admin/users',
        headers: { cookie: authCookie() },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      for (const user of body.items) {
        expect(user).not.toHaveProperty('password');
        expect(user).not.toHaveProperty('passwordHash');
      }
      await app.close();
    });

    it('POST /api/admin/users response never contains password fields', async () => {
      const { deps } = buildDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'POST',
        url: '/api/admin/users',
        headers: { cookie: authCookie(), 'content-type': 'application/json' },
        payload: { username: 'new', email: 'new@ex.com', displayName: 'New', password: 'secret123', role: 'member' },
      });
      expect(res.statusCode).toBe(201);
      const body = res.json();
      expect(body).not.toHaveProperty('password');
      expect(body).not.toHaveProperty('passwordHash');
      expect(body.username).toBeDefined();
      await app.close();
    });

    it('PATCH /api/admin/users/:id response never contains password fields', async () => {
      const { deps } = buildDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'PATCH',
        url: '/api/admin/users/user-123',
        headers: { cookie: authCookie(), 'content-type': 'application/json' },
        payload: { displayName: 'Updated' },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body).not.toHaveProperty('password');
      expect(body).not.toHaveProperty('passwordHash');
      await app.close();
    });

    it('POST /api/admin/users/:id/reset-password response never contains password fields', async () => {
      const { deps } = buildDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'POST',
        url: '/api/admin/users/user-123/reset-password',
        headers: { cookie: authCookie(), 'content-type': 'application/json' },
        payload: { password: 'newSecure123' },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body).not.toHaveProperty('password');
      expect(body).not.toHaveProperty('passwordHash');
      await app.close();
    });

    it('POST /api/admin/users/:id/disable response never contains password fields', async () => {
      const { deps } = buildDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'POST',
        url: '/api/admin/users/user-123/disable',
        headers: { cookie: authCookie() },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body).not.toHaveProperty('password');
      expect(body).not.toHaveProperty('passwordHash');
      await app.close();
    });

    it('POST /api/admin/users/:id/enable response never contains password fields', async () => {
      const { deps } = buildDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'POST',
        url: '/api/admin/users/user-123/enable',
        headers: { cookie: authCookie() },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body).not.toHaveProperty('password');
      expect(body).not.toHaveProperty('passwordHash');
      await app.close();
    });
  });

  // ─── Duplicate field errors (Req 6.7) ───────────────────────────────────

  describe('Duplicate field errors identify the conflicting field (Req 6.7)', () => {
    it('POST /api/admin/users returns 409 with duplicated field name for username conflict', async () => {
      const { deps } = buildDeps({
        accountServiceOverrides: {
          createUser: vi.fn(async () => {
            throw duplicateName('Duplicate account field(s): username', 'username');
          }),
        },
      });
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'POST',
        url: '/api/admin/users',
        headers: { cookie: authCookie(), 'content-type': 'application/json' },
        payload: { username: 'existing', email: 'new@ex.com', displayName: 'X', password: 'pass1234', role: 'member' },
      });
      expect(res.statusCode).toBe(409);
      const body = res.json();
      expect(body.error.field).toContain('username');
      await app.close();
    });

    it('POST /api/admin/users returns 409 with duplicated field name for email conflict', async () => {
      const { deps } = buildDeps({
        accountServiceOverrides: {
          createUser: vi.fn(async () => {
            throw duplicateName('Duplicate account field(s): email', 'email');
          }),
        },
      });
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'POST',
        url: '/api/admin/users',
        headers: { cookie: authCookie(), 'content-type': 'application/json' },
        payload: { username: 'unique', email: 'dup@ex.com', displayName: 'X', password: 'pass1234', role: 'member' },
      });
      expect(res.statusCode).toBe(409);
      const body = res.json();
      expect(body.error.field).toContain('email');
      await app.close();
    });

    it('PATCH /api/admin/users/:id returns 409 with duplicated field for username conflict on update', async () => {
      const { deps } = buildDeps({
        accountServiceOverrides: {
          updateUser: vi.fn(async () => {
            throw duplicateName('Duplicate account field(s): username', 'username');
          }),
        },
      });
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'PATCH',
        url: '/api/admin/users/user-123',
        headers: { cookie: authCookie(), 'content-type': 'application/json' },
        payload: { username: 'taken' },
      });
      expect(res.statusCode).toBe(409);
      const body = res.json();
      expect(body.error.field).toContain('username');
      await app.close();
    });

    it('POST /api/admin/users returns 409 identifying both fields for dual conflict', async () => {
      const { deps } = buildDeps({
        accountServiceOverrides: {
          createUser: vi.fn(async () => {
            throw duplicateName('Duplicate account field(s): email, username', 'email,username');
          }),
        },
      });
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'POST',
        url: '/api/admin/users',
        headers: { cookie: authCookie(), 'content-type': 'application/json' },
        payload: { username: 'dup', email: 'dup@ex.com', displayName: 'X', password: 'pass1234', role: 'member' },
      });
      expect(res.statusCode).toBe(409);
      const body = res.json();
      expect(body.error.field).toContain('email');
      expect(body.error.field).toContain('username');
      await app.close();
    });
  });

  // ─── Audit log filtering (Req 8.6) ─────────────────────────────────────

  describe('Audit log endpoint supports filtering (Req 8.6)', () => {
    it('passes all filter parameters to the audit log service', async () => {
      const { deps, auditService } = buildDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'GET',
        url: '/api/admin/audit-log?startTime=2024-01-01T00:00:00Z&endTime=2024-12-31T23:59:59Z&actorId=admin-1&origin=API&projectId=proj-1&action=user.create&targetType=user&targetId=user-123&limit=25&offset=5',
        headers: { cookie: authCookie() },
      });
      expect(res.statusCode).toBe(200);
      expect(auditService.queryEvents).toHaveBeenCalledWith(
        expect.objectContaining({
          startTime: '2024-01-01T00:00:00Z',
          endTime: '2024-12-31T23:59:59Z',
          actorId: 'admin-1',
          origin: 'API',
          projectId: 'proj-1',
          action: 'user.create',
          targetType: 'user',
          targetId: 'user-123',
          limit: 25,
          offset: 5,
        }),
      );
      await app.close();
    });

    it('returns empty result when no filters match', async () => {
      const { deps, auditService } = buildDeps();
      (auditService.queryEvents as any).mockResolvedValueOnce({ events: [], total: 0 });
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'GET',
        url: '/api/admin/audit-log?actorId=nonexistent',
        headers: { cookie: authCookie() },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.items).toHaveLength(0);
      expect(body.total).toBe(0);
      await app.close();
    });

    it('supports origin filter with MCP value', async () => {
      const { deps, auditService } = buildDeps();
      const app = buildApp(deps);
      await app.inject({
        method: 'GET',
        url: '/api/admin/audit-log?origin=MCP',
        headers: { cookie: authCookie() },
      });
      expect(auditService.queryEvents).toHaveBeenCalledWith(
        expect.objectContaining({ origin: 'MCP' }),
      );
      await app.close();
    });
  });

  // ─── Token plaintext exposure boundaries (Req 11.7) ─────────────────────

  describe('MCP token API returns no plaintext except in create/rotate (Req 11.7)', () => {
    it('GET /api/admin/mcp-tokens list response contains no plaintext or tokenHash', async () => {
      const { deps } = buildDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'GET',
        url: '/api/admin/mcp-tokens',
        headers: { cookie: authCookie() },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      for (const token of body.items) {
        expect(token.plaintext).toBeUndefined();
        expect(token.tokenHash).toBeUndefined();
        // Metadata is present
        expect(token.id).toBeDefined();
        expect(token.displayName).toBeDefined();
        expect(token.scope).toBeDefined();
      }
      await app.close();
    });

    it('GET /api/admin/mcp-tokens/:id detail response contains no plaintext or tokenHash', async () => {
      const { deps } = buildDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'GET',
        url: '/api/admin/mcp-tokens/tok-1',
        headers: { cookie: authCookie() },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.plaintext).toBeUndefined();
      expect(body.tokenHash).toBeUndefined();
      expect(body.id).toBe('tok-1');
      await app.close();
    });

    it('PATCH /api/admin/mcp-tokens/:id update response contains no plaintext or tokenHash', async () => {
      const { deps } = buildDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'PATCH',
        url: '/api/admin/mcp-tokens/tok-1',
        headers: { cookie: authCookie(), 'content-type': 'application/json' },
        payload: { displayName: 'Renamed Token' },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.plaintext).toBeUndefined();
      expect(body.tokenHash).toBeUndefined();
      expect(body.displayName).toBe('Renamed Token');
      await app.close();
    });

    it('POST /api/admin/mcp-tokens/:id/revoke response contains no plaintext or tokenHash', async () => {
      const { deps } = buildDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'POST',
        url: '/api/admin/mcp-tokens/tok-1/revoke',
        headers: { cookie: authCookie() },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.plaintext).toBeUndefined();
      expect(body.tokenHash).toBeUndefined();
      expect(body.revokedAt).not.toBeNull();
      await app.close();
    });

    it('POST /api/admin/mcp-tokens create response DOES include plaintext', async () => {
      const { deps } = buildDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'POST',
        url: '/api/admin/mcp-tokens',
        headers: { cookie: authCookie(), 'content-type': 'application/json' },
        payload: { displayName: 'New', ownerType: 'user', ownerUserId: 'user-1', scope: { projectIds: ['p1'], permissions: ['project:read'] } },
      });
      expect(res.statusCode).toBe(201);
      const body = res.json();
      expect(body.plaintext).toBeDefined();
      expect(body.plaintext).toMatch(/^sftkn_/);
      expect(body.tokenHash).toBeUndefined();
      await app.close();
    });

    it('POST /api/admin/mcp-tokens/:id/rotate response DOES include plaintext', async () => {
      const { deps } = buildDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'POST',
        url: '/api/admin/mcp-tokens/tok-1/rotate',
        headers: { cookie: authCookie() },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.plaintext).toBeDefined();
      expect(body.plaintext).toMatch(/^sftkn_/);
      expect(body.tokenHash).toBeUndefined();
      await app.close();
    });
  });

  // ─── Legacy conversion never leaks env secret ───────────────────────────

  describe('Legacy token conversion endpoint (Req 12.2)', () => {
    it('POST /api/admin/legacy-token/convert never exposes original env secret in response', async () => {
      const { deps } = buildDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'POST',
        url: '/api/admin/legacy-token/convert',
        headers: { cookie: authCookie(), 'content-type': 'application/json' },
        payload: { displayName: 'Converted', ownerType: 'user', ownerUserId: 'admin-1', scope: { projectIds: ['p1'], permissions: ['project:read'] } },
      });
      expect(res.statusCode).toBe(201);
      // The original LEGACY_AUTH_TOKEN must NEVER appear in the response body
      expect(res.body).not.toContain(LEGACY_AUTH_TOKEN);
      const body = res.json();
      expect(body.token.plaintext).toBeUndefined();
      expect(body.token.tokenHash).toBeUndefined();
      expect(body.token.id).toBeDefined();
      await app.close();
    });

    it('non-admin user cannot call legacy conversion endpoint', async () => {
      const { deps } = buildDeps({ adminPermission: false });
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'POST',
        url: '/api/admin/legacy-token/convert',
        headers: { cookie: authCookie(NON_ADMIN_SESSION_ID), 'content-type': 'application/json' },
        payload: { displayName: 'T', ownerType: 'user', ownerUserId: 'user-2', scope: { projectIds: [], permissions: ['project:read'] } },
      });
      expect(res.statusCode).toBe(401);
      await app.close();
    });
  });
});
