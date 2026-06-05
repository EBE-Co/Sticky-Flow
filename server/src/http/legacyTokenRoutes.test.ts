// StickyFlow — Legacy Token Conversion REST Endpoint tests (task 4.3).
//
// Validates:
//   * POST /api/admin/legacy-token/convert creates token without env secret (Req 12.1, 12.2)
//   * GET /api/admin/legacy-token/status returns warning state (Req 12.3)
//   * Non-admin users are rejected
//   * Conversion response never displays original env value (Req 12.2)

import { describe, it, expect } from 'vitest';
import { authFailed } from '@kanban/domain';
import type { McpToken, OperationContext, TokenScope } from '@kanban/domain';
import type { AuthService } from '../auth/index.js';
import { SESSION_COOKIE_NAME } from '../auth/index.js';
import { buildApp } from './server.js';
import type { HttpAppDeps, HttpTaskStore } from './deps.js';
import type { TokenService } from '../mcp/index.js';
import { hashToken, createLegacyTokenConversionService } from '../mcp/index.js';
import type { LegacyTokenConversionService } from '../mcp/index.js';

// ─── Fixtures ─────────────────────────────────────────────────────────────────

const SESSION_ID = 'sess-admin-1';
const ADMIN_USER = { id: 'admin-1', username: 'admin', displayName: 'Admin User' };
const NON_ADMIN_USER = { id: 'user-2', username: 'viewer', displayName: 'Viewer' };
const NON_ADMIN_SESSION_ID = 'sess-nonadmin-1';
const LEGACY_AUTH_TOKEN = 'super_secret_legacy_token_value';

const ADMIN_CONTEXT: OperationContext = {
  actor: { id: ADMIN_USER.id, displayName: ADMIN_USER.displayName, type: 'user' },
  origin: 'UI',
};

const NON_ADMIN_CONTEXT: OperationContext = {
  actor: { id: NON_ADMIN_USER.id, displayName: NON_ADMIN_USER.displayName, type: 'user' },
  origin: 'UI',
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

function makeFakeTokenService(): TokenService {
  let idCounter = 0;
  return {
    async create(input) {
      idCounter++;
      const plaintext = `sftkn_${'x'.repeat(64)}`;
      const token: McpToken = {
        id: `legacy-converted-${idCounter}`,
        tokenHash: hashToken(plaintext),
        displayName: input.displayName || 'Token',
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
      return { plaintext, token };
    },
    async authenticate() { return { token: {} as McpToken }; },
    async revoke() { return {} as McpToken; },
    async rotate() { return { plaintext: '', token: {} as McpToken }; },
    async update() { return {} as McpToken; },
    async list() { return []; },
    async getById() { return undefined; },
    async validateScope() { return { valid: true, errors: [] }; },
  };
}

function makeDeps(overrides?: {
  legacyMode?: 'disabled' | 'conversion-only' | 'enabled-with-warning';
}): HttpAppDeps {
  const tokenService = makeFakeTokenService();
  const mode = overrides?.legacyMode ?? 'enabled-with-warning';
  const legacyTokenService = createLegacyTokenConversionService({
    tokenService,
    legacyAuthToken: LEGACY_AUTH_TOKEN,
    legacyGlobalTokenMode: mode,
  });

  return {
    authService: makeAuthService(),
    store: makeMinimalStore(),
    loadTasks: async () => [],
    findUserById: async (id) =>
      id === ADMIN_USER.id ? ADMIN_USER : id === NON_ADMIN_USER.id ? NON_ADMIN_USER : undefined,
    tokenService,
    legacyTokenService,
    hasPermission: async (userId, permission) => {
      if (userId === ADMIN_USER.id && permission === 'mcp_token:manage') return true;
      return false;
    },
  };
}

function authCookie(sessionId: string = SESSION_ID): string {
  return `${SESSION_COOKIE_NAME}=${sessionId}`;
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('Legacy Token Conversion REST Endpoints (task 4.3)', () => {
  describe('POST /api/admin/legacy-token/convert', () => {
    it('creates a new owned scoped MCP token on conversion (Req 12.1)', async () => {
      const deps = makeDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'POST',
        url: '/api/admin/legacy-token/convert',
        headers: { cookie: authCookie() },
        payload: {
          displayName: 'Converted Token',
          ownerType: 'user',
          ownerUserId: 'admin-1',
          scope: { projectIds: ['project-1'], permissions: ['project:read', 'task:write'] },
        },
      });

      expect(res.statusCode).toBe(201);
      const body = res.json();
      expect(body.token).toBeDefined();
      expect(body.token.id).toBeDefined();
      expect(body.token.displayName).toBe('Converted Token');
      expect(body.token.ownerType).toBe('user');
      expect(body.token.ownerUserId).toBe('admin-1');
      expect(body.message).toBeDefined();
      await app.close();
    });

    it('never displays the original environment secret value (Req 12.2)', async () => {
      const deps = makeDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'POST',
        url: '/api/admin/legacy-token/convert',
        headers: { cookie: authCookie() },
        payload: {
          displayName: 'Converted Token',
          ownerType: 'user',
          ownerUserId: 'admin-1',
          scope: { projectIds: ['project-1'], permissions: ['project:read'] },
        },
      });

      expect(res.statusCode).toBe(201);
      const rawBody = res.body;
      // The original legacy secret must NEVER appear in the response
      expect(rawBody).not.toContain(LEGACY_AUTH_TOKEN);
      // Also no plaintext of the new token in the conversion response (Req 12.2)
      const body = res.json();
      expect(body.token.plaintext).toBeUndefined();
      expect(body.token.tokenHash).toBeUndefined();
      await app.close();
    });

    it('identifies the created token by token identifier (Req 12.2)', async () => {
      const deps = makeDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'POST',
        url: '/api/admin/legacy-token/convert',
        headers: { cookie: authCookie() },
        payload: {
          displayName: 'My Legacy Conversion',
          ownerType: 'user',
          ownerUserId: 'admin-1',
          scope: { projectIds: [], permissions: ['project:read'] },
        },
      });

      expect(res.statusCode).toBe(201);
      const body = res.json();
      expect(body.token.id).toBeDefined();
      expect(body.message).toContain(body.token.id);
      await app.close();
    });

    it('rejects non-admin users', async () => {
      const deps = makeDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'POST',
        url: '/api/admin/legacy-token/convert',
        headers: { cookie: authCookie(NON_ADMIN_SESSION_ID) },
        payload: {
          displayName: 'Token',
          ownerType: 'user',
          ownerUserId: 'user-2',
          scope: { projectIds: [], permissions: ['project:read'] },
        },
      });

      expect(res.statusCode).toBe(401);
      await app.close();
    });

    it('rejects unauthenticated requests', async () => {
      const deps = makeDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'POST',
        url: '/api/admin/legacy-token/convert',
      });

      expect(res.statusCode).toBe(401);
      await app.close();
    });

    it('rejects conversion with missing display name', async () => {
      const deps = makeDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'POST',
        url: '/api/admin/legacy-token/convert',
        headers: { cookie: authCookie() },
        payload: {
          displayName: '',
          ownerType: 'user',
          ownerUserId: 'admin-1',
          scope: { projectIds: [], permissions: ['project:read'] },
        },
      });

      expect(res.statusCode).toBe(400);
      await app.close();
    });

    it('rejects conversion with empty scope', async () => {
      const deps = makeDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'POST',
        url: '/api/admin/legacy-token/convert',
        headers: { cookie: authCookie() },
        payload: {
          displayName: 'Token',
          ownerType: 'user',
          ownerUserId: 'admin-1',
          scope: { projectIds: [], permissions: [] },
        },
      });

      expect(res.statusCode).toBe(400);
      await app.close();
    });
  });

  describe('GET /api/admin/legacy-token/status', () => {
    it('returns warning when mode is enabled-with-warning (Req 12.3)', async () => {
      const deps = makeDeps({ legacyMode: 'enabled-with-warning' });
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'GET',
        url: '/api/admin/legacy-token/status',
        headers: { cookie: authCookie() },
      });

      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.legacyModeActive).toBe(true);
      expect(body.mode).toBe('enabled-with-warning');
      expect(body.warning).not.toBeNull();
      expect(body.warning).toContain('not recommended');
      await app.close();
    });

    it('returns no warning when mode is disabled', async () => {
      const deps = makeDeps({ legacyMode: 'disabled' });
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'GET',
        url: '/api/admin/legacy-token/status',
        headers: { cookie: authCookie() },
      });

      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.legacyModeActive).toBe(false);
      expect(body.mode).toBe('disabled');
      expect(body.warning).toBeNull();
      await app.close();
    });

    it('returns conversion-only info', async () => {
      const deps = makeDeps({ legacyMode: 'conversion-only' });
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'GET',
        url: '/api/admin/legacy-token/status',
        headers: { cookie: authCookie() },
      });

      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.legacyModeActive).toBe(false);
      expect(body.mode).toBe('conversion-only');
      expect(body.warning).toContain('conversion-only');
      await app.close();
    });

    it('rejects non-admin users', async () => {
      const deps = makeDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'GET',
        url: '/api/admin/legacy-token/status',
        headers: { cookie: authCookie(NON_ADMIN_SESSION_ID) },
      });

      expect(res.statusCode).toBe(401);
      await app.close();
    });

    it('rejects unauthenticated requests', async () => {
      const deps = makeDeps();
      const app = buildApp(deps);
      const res = await app.inject({
        method: 'GET',
        url: '/api/admin/legacy-token/status',
      });

      expect(res.statusCode).toBe(401);
      await app.close();
    });
  });
});
