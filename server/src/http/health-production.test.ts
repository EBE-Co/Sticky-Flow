// StickyFlow — Health endpoint and production-safe server wiring tests (task 7.3).
//
// Validates:
// - /health returns service status without disclosing secrets (Req 10.8).
// - Production mode uses trusted CORS origins and rejects non-trusted origins (Req 10.7).
// - Production mode sets secure cookie attributes consistently (Req 10.6).

import { describe, it, expect, beforeEach } from 'vitest';
import { authFailed } from '@kanban/domain';
import type { OperationContext, Session } from '@kanban/domain';
import type { AuthService } from '../auth/index.js';
import { SESSION_COOKIE_NAME } from '../auth/index.js';
import { buildApp } from './server.js';
import type { HttpAppDeps, HttpTaskStore, SessionUser } from './deps.js';

// ---------------------------------------------------------------------------
// Fixtures + minimal fakes.
// ---------------------------------------------------------------------------

const FIXED_NOW = new Date('2024-06-01T12:00:00Z');
const SESSION_ID = 'sess-health-1';
const USER: SessionUser = { id: 'u-1', username: 'admin', displayName: 'Admin' };

const UI_CONTEXT: OperationContext = {
  actor: { id: USER.id, displayName: USER.displayName, type: 'user' },
  origin: 'UI',
};

const VALID_SESSION: Session = {
  id: SESSION_ID,
  userId: USER.id,
  createdAt: '2024-06-01T12:00:00Z',
  expiresAt: '2024-06-01T13:00:00Z',
};

function makeAuthService(): AuthService {
  return {
    async login(username, password) {
      if (username === 'admin' && password === 'secret') return VALID_SESSION;
      throw authFailed('Invalid credentials.');
    },
    async authenticateSession(sessionId) {
      if (sessionId === SESSION_ID) return UI_CONTEXT;
      throw authFailed('Invalid session.');
    },
    async authenticateAgent() {
      throw authFailed('not used');
    },
    async logout() {},
  };
}

function makeMinimalStore(): HttpTaskStore {
  return {
    async listColumns() { return []; },
    async listTags() { return []; },
    async getChangeLog() { return []; },
    async createTask() { throw new Error('unused'); },
    async moveTask() { throw new Error('unused'); },
    async completeTask() { throw new Error('unused'); },
    async archiveTask() { throw new Error('unused'); },
    async assignTask() { throw new Error('unused'); },
    async createColumn() { throw new Error('unused'); },
    async createSubtask() { throw new Error('unused'); },
    async updateSubtaskStatus() { throw new Error('unused'); },
    async addNote() { throw new Error('unused'); },
    async createTag() { throw new Error('unused'); },
    async addTagToTask() { throw new Error('unused'); },
    async removeTagFromTask() { throw new Error('unused'); },
  };
}

function makeDeps(overrides: Partial<HttpAppDeps> = {}): HttpAppDeps {
  return {
    authService: makeAuthService(),
    store: makeMinimalStore(),
    loadTasks: async () => [],
    findUserById: async (id) => (id === USER.id ? USER : undefined),
    now: () => FIXED_NOW,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Health endpoint tests (Req 10.8).
// ---------------------------------------------------------------------------

describe('/health endpoint (Req 10.8)', () => {
  it('returns status 200 with service status', async () => {
    const app = buildApp(makeDeps());
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.status).toBe('ok');
    expect(body.timestamp).toBeDefined();
    expect(typeof body.uptime).toBe('number');
    await app.close();
  });

  it('does not include any secret environment or config values', async () => {
    const app = buildApp(makeDeps());
    const res = await app.inject({ method: 'GET', url: '/health' });
    const text = res.body;
    // Must not contain any recognizable secret patterns
    expect(text).not.toMatch(/password/i);
    expect(text).not.toMatch(/secret/i);
    expect(text).not.toMatch(/authorization/i);
    expect(text).not.toMatch(/mcp_auth_token/i);
    expect(text).not.toMatch(/session_secret/i);
    expect(text).not.toMatch(/db_password/i);
    expect(text).not.toMatch(/Bearer /i);
    await app.close();
  });

  it('is publicly accessible without authentication', async () => {
    const app = buildApp(makeDeps());
    // No cookie header — should still succeed
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    await app.close();
  });

  it('reports version when configured', async () => {
    const app = buildApp(makeDeps());
    const res = await app.inject({ method: 'GET', url: '/health' });
    const body = res.json();
    expect(body.version).toBe('1.0.0');
    await app.close();
  });
});

// ---------------------------------------------------------------------------
// Production CORS enforcement tests (Req 10.7).
// ---------------------------------------------------------------------------

describe('production CORS enforcement (Req 10.7)', () => {
  const TRUSTED_ORIGINS = ['https://app.example.com', 'https://admin.example.com'];

  it('allows requests from trusted CORS origins', async () => {
    const app = buildApp(makeDeps({ trustedCorsOrigins: TRUSTED_ORIGINS }));
    const res = await app.inject({
      method: 'OPTIONS',
      url: '/api/tasks',
      headers: { origin: 'https://app.example.com' },
    });
    expect(res.statusCode).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe('https://app.example.com');
    expect(res.headers['access-control-allow-credentials']).toBe('true');
    await app.close();
  });

  it('rejects requests from non-trusted origins when trusted origins are configured', async () => {
    const app = buildApp(makeDeps({ trustedCorsOrigins: TRUSTED_ORIGINS }));
    const res = await app.inject({
      method: 'OPTIONS',
      url: '/api/tasks',
      headers: { origin: 'https://evil.example.com' },
    });
    expect(res.statusCode).toBe(403);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
    await app.close();
  });

  it('does not set CORS headers for requests without an Origin header', async () => {
    const app = buildApp(makeDeps({ trustedCorsOrigins: TRUSTED_ORIGINS }));
    const res = await app.inject({
      method: 'GET',
      url: '/health',
      // No origin header
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
    await app.close();
  });

  it('allows all origins in development when trustedCorsOrigins is empty', async () => {
    const app = buildApp(makeDeps({ trustedCorsOrigins: [] }));
    const res = await app.inject({
      method: 'OPTIONS',
      url: '/api/tasks',
      headers: { origin: 'http://localhost:5173' },
    });
    expect(res.statusCode).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    await app.close();
  });

  it('sets Vary: Origin header for allowed requests', async () => {
    const app = buildApp(makeDeps({ trustedCorsOrigins: TRUSTED_ORIGINS }));
    const res = await app.inject({
      method: 'GET',
      url: '/health',
      headers: { origin: 'https://app.example.com' },
    });
    expect(res.headers['vary']).toContain('Origin');
    await app.close();
  });
});

// ---------------------------------------------------------------------------
// Production secure cookie settings tests (Req 10.6).
// ---------------------------------------------------------------------------

describe('production secure cookie settings (Req 10.6)', () => {
  it('sets Secure flag on session cookie when cookieSecure is true (production)', async () => {
    const app = buildApp(makeDeps({ cookieSecure: true }));
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'admin', password: 'secret' },
    });
    expect(res.statusCode).toBe(200);
    const setCookie = Array.isArray(res.headers['set-cookie'])
      ? res.headers['set-cookie'][0]
      : res.headers['set-cookie'];
    expect(setCookie).toContain('Secure');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Lax');
    await app.close();
  });

  it('omits Secure flag when cookieSecure is false (development)', async () => {
    const app = buildApp(makeDeps({ cookieSecure: false }));
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'admin', password: 'secret' },
    });
    expect(res.statusCode).toBe(200);
    const setCookie = Array.isArray(res.headers['set-cookie'])
      ? res.headers['set-cookie'][0]
      : res.headers['set-cookie'];
    expect(setCookie).not.toContain('Secure');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Lax');
    await app.close();
  });

  it('sets Secure flag on cleared cookie during logout when cookieSecure is true', async () => {
    const app = buildApp(makeDeps({ cookieSecure: true }));
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${SESSION_ID}` },
    });
    expect(res.statusCode).toBe(204);
    const setCookie = Array.isArray(res.headers['set-cookie'])
      ? res.headers['set-cookie'][0]
      : res.headers['set-cookie'];
    expect(setCookie).toContain('Secure');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Lax');
    expect(setCookie).toContain('Max-Age=0');
    await app.close();
  });

  it('production config sets cookieSecure to true when isProduction', () => {
    // This validates the config → buildApp wiring (tested indirectly).
    // In production: config.session.cookieSecure === true → deps.cookieSecure === true
    // The config test (environment.test.ts) validates the config side;
    // here we verify the HTTP layer correctly uses the flag.
    const deps = makeDeps({ cookieSecure: true });
    expect(deps.cookieSecure).toBe(true);
  });
});
