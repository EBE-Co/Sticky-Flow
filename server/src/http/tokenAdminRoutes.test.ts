// StickyFlow — MCP Token Administration REST Endpoints tests (task 4.2).
//
// Validates the token admin API:
//   * List returns metadata only, no plaintext (Req 11.1, 11.7)
//   * Create returns plaintext exactly once (Req 11.2, 11.7)
//   * Detail returns metadata only, no plaintext recovery (Req 11.6)
//   * Update returns metadata only, no plaintext (Req 11.4, 11.7)
//   * Rotate revokes old and returns new plaintext exactly once (Req 11.3, 11.7)
//   * Revoke returns metadata only, no plaintext (Req 11.5, 11.7)
//   * Non-admin users are rejected (Req 6.8)

import { describe, it, expect, beforeEach } from 'vitest';
import { authFailed } from '@kanban/domain';
import type { McpToken, OperationContext, Session, TokenScope } from '@kanban/domain';
import type { AuthService } from '../auth/index.js';
import { SESSION_COOKIE_NAME } from '../auth/index.js';
import { buildApp } from './server.js';
import type { HttpAppDeps, HttpTaskStore } from './deps.js';
import type { TokenService } from '../mcp/index.js';
import { hashToken } from '../mcp/index.js';

// ─── Fixtures ─────────────────────────────────────────────────────────────────

const SESSION_ID = 'sess-admin-1';
const ADMIN_USER = { id: 'admin-1', username: 'admin', displayName: 'Admin User' };
const NON_ADMIN_USER = { id: 'user-2', username: 'viewer', displayName: 'Viewer' };
const NON_ADMIN_SESSION_ID = 'sess-nonadmin-1';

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

// ─── Fakes ────────────────────────────────────────────────────────────────────

function makeAuthService(): AuthService {
  return {
    async login() { throw authFailed('not used'); },
    async authenticateSession(sessionId) {
      if (sessionId === SESSION_ID) return ADMIN_CONTEXT;
      if (sessionId === NON_ADMIN_SESSION_ID) return NON_ADMIN_CONTEXT;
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
    async authenticate() {
      return { token: SAMPLE_TOKEN };
    },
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
      // Revoke old
      existing.revokedAt = '2024-06-15T13:00:00Z';
      existing.revokedBy = rotatedBy;
      // Create new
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
    async getById(tokenId) {
      return tokens.find((t) => t.id === tokenId);
    },
    async validateScope() {
      return { valid: true, errors: [] };
    },
  };
}

function makeDeps(overrides?: { adminPermission?: boolean }): {
  deps: HttpAppDeps;
  tokenService: ReturnType<typeof makeFakeTokenService>;
} {
  const tokenService = makeFakeTokenService();
  const adminPermission = overrides?.adminPermission ?? true;
  const deps: HttpAppDeps = {
    authService: makeAuthService(),
    store: makeMinimalStore(),
    loadTasks: async () => [],
    findUserById: async (id) =>
      id === ADMIN_USER.id ? ADMIN_USER : id === NON_ADMIN_USER.id ? NON_ADMIN_USER : undefined,
    tokenService,
    hasPermission: async (userId, permission) => {
      if (userId === ADMIN_USER.id && permission === 'mcp_token:manage') return adminPermission;
      return false;
    },
  };
  return { deps, tokenService };
}

function authCookie(sessionId: string = SESSION_ID): string {
  return `${SESSION_COOKIE_NAME}=${sessionId}`;
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('MCP Token Admin REST Endpoints (task 4.2)', () => {
  describe('GET /api/admin/mcp-tokens', () => {
    it('returns a list of tokens with metadata only, no plaintext (Req 11.1, 11.7)', async () => {
      const { deps } = makeDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'GET',
        url: '/api/admin/mcp-tokens',
        headers: { cookie: authCookie() },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(Array.isArray(body.items)).toBe(true);
      expect(body.items.length).toBeGreaterThan(0);
      const token = body.items[0];
      // Metadata fields present
      expect(token.id).toBe('tok-1');
      expect(token.displayName).toBe('CI Agent Token');
      expect(token.ownerType).toBe('user');
      expect(token.ownerUserId).toBe('user-1');
      expect(token.scope).toBeDefined();
      expect(token.createdAt).toBeDefined();
      expect(token.lastUsedAt).toBeDefined();
      expect(token.revokedAt).toBeNull();
      // No plaintext and no tokenHash in response
      expect(token.plaintext).toBeUndefined();
      expect(token.tokenHash).toBeUndefined();
      await app.close();
    });

    it('supports filtering by ownerUserId', async () => {
      const { deps } = makeDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'GET',
        url: '/api/admin/mcp-tokens?ownerUserId=user-1',
        headers: { cookie: authCookie() },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().items.length).toBeGreaterThan(0);
      await app.close();
    });

    it('rejects non-admin user (Req 6.8)', async () => {
      const { deps } = makeDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'GET',
        url: '/api/admin/mcp-tokens',
        headers: { cookie: authCookie(NON_ADMIN_SESSION_ID) },
      });
      expect(res.statusCode).toBe(401);
      await app.close();
    });

    it('rejects unauthenticated request', async () => {
      const { deps } = makeDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'GET',
        url: '/api/admin/mcp-tokens',
      });
      expect(res.statusCode).toBe(401);
      await app.close();
    });
  });

  describe('GET /api/admin/mcp-tokens/:id', () => {
    it('returns token detail without plaintext (Req 11.6)', async () => {
      const { deps } = makeDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'GET',
        url: '/api/admin/mcp-tokens/tok-1',
        headers: { cookie: authCookie() },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.id).toBe('tok-1');
      expect(body.displayName).toBe('CI Agent Token');
      expect(body.plaintext).toBeUndefined();
      expect(body.tokenHash).toBeUndefined();
      await app.close();
    });

    it('returns 400 for non-existent token', async () => {
      const { deps } = makeDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'GET',
        url: '/api/admin/mcp-tokens/tok-nonexistent',
        headers: { cookie: authCookie() },
      });
      expect(res.statusCode).toBe(400);
      await app.close();
    });
  });

  describe('POST /api/admin/mcp-tokens', () => {
    it('creates a token and returns plaintext exactly once (Req 11.2, 11.7)', async () => {
      const { deps } = makeDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'POST',
        url: '/api/admin/mcp-tokens',
        headers: { cookie: authCookie() },
        payload: {
          displayName: 'New CI Token',
          ownerType: 'user',
          ownerUserId: 'user-1',
          scope: { projectIds: ['project-1'], permissions: ['project:read'] },
        },
      });
      expect(res.statusCode).toBe(201);
      const body = res.json();
      // Plaintext is present in create response
      expect(body.plaintext).toBeDefined();
      expect(body.plaintext).toMatch(/^sftkn_/);
      // Metadata is present
      expect(body.id).toBeDefined();
      expect(body.displayName).toBeDefined();
      expect(body.ownerType).toBe('user');
      expect(body.scope).toBeDefined();
      // No tokenHash
      expect(body.tokenHash).toBeUndefined();
      await app.close();
    });

    it('rejects non-admin user (Req 6.8)', async () => {
      const { deps } = makeDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'POST',
        url: '/api/admin/mcp-tokens',
        headers: { cookie: authCookie(NON_ADMIN_SESSION_ID) },
        payload: {
          displayName: 'Token',
          ownerType: 'user',
          ownerUserId: 'user-1',
          scope: { projectIds: [], permissions: ['project:read'] },
        },
      });
      expect(res.statusCode).toBe(401);
      await app.close();
    });
  });

  describe('PATCH /api/admin/mcp-tokens/:id', () => {
    it('updates display name and returns metadata without plaintext (Req 11.4, 11.7)', async () => {
      const { deps } = makeDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'PATCH',
        url: '/api/admin/mcp-tokens/tok-1',
        headers: { cookie: authCookie() },
        payload: { displayName: 'Updated Name' },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.displayName).toBe('Updated Name');
      expect(body.plaintext).toBeUndefined();
      expect(body.tokenHash).toBeUndefined();
      expect(body.id).toBe('tok-1');
      await app.close();
    });

    it('updates scope and returns metadata without plaintext (Req 11.4, 11.7)', async () => {
      const { deps } = makeDeps();
      const app = buildApp(deps);
      const newScope: TokenScope = { projectIds: ['project-2'], permissions: ['task:write'] };
      const res = await app.inject({
        method: 'PATCH',
        url: '/api/admin/mcp-tokens/tok-1',
        headers: { cookie: authCookie() },
        payload: { scope: newScope },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.scope).toEqual(newScope);
      expect(body.plaintext).toBeUndefined();
      expect(body.tokenHash).toBeUndefined();
      await app.close();
    });

    it('rejects empty update body', async () => {
      const { deps } = makeDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'PATCH',
        url: '/api/admin/mcp-tokens/tok-1',
        headers: { cookie: authCookie() },
        payload: {},
      });
      expect(res.statusCode).toBe(400);
      await app.close();
    });
  });

  describe('POST /api/admin/mcp-tokens/:id/rotate', () => {
    it('revokes old token and returns new plaintext exactly once (Req 11.3, 11.7)', async () => {
      const { deps, tokenService } = makeDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'POST',
        url: '/api/admin/mcp-tokens/tok-1/rotate',
        headers: { cookie: authCookie() },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      // New plaintext is present
      expect(body.plaintext).toBeDefined();
      expect(body.plaintext).toMatch(/^sftkn_/);
      // New token metadata
      expect(body.id).not.toBe('tok-1'); // new token has different id
      expect(body.displayName).toBe('CI Agent Token'); // same display name
      expect(body.revokedAt).toBeNull(); // new token is not revoked
      expect(body.tokenHash).toBeUndefined();
      // Old token should be revoked
      const oldToken = tokenService.tokens.find((t) => t.id === 'tok-1');
      expect(oldToken?.revokedAt).not.toBeNull();
      await app.close();
    });
  });

  describe('POST /api/admin/mcp-tokens/:id/revoke', () => {
    it('marks token as revoked and returns metadata without plaintext (Req 11.5, 11.7)', async () => {
      const { deps } = makeDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'POST',
        url: '/api/admin/mcp-tokens/tok-1/revoke',
        headers: { cookie: authCookie() },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.revokedAt).toBeDefined();
      expect(body.revokedAt).not.toBeNull();
      expect(body.revokedBy).toBe(ADMIN_USER.id);
      expect(body.plaintext).toBeUndefined();
      expect(body.tokenHash).toBeUndefined();
      expect(body.id).toBe('tok-1');
      await app.close();
    });

    it('rejects non-admin user (Req 6.8)', async () => {
      const { deps } = makeDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'POST',
        url: '/api/admin/mcp-tokens/tok-1/revoke',
        headers: { cookie: authCookie(NON_ADMIN_SESSION_ID) },
      });
      expect(res.statusCode).toBe(401);
      await app.close();
    });
  });
});
