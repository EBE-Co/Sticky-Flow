// Smoke tests for production cookies, CORS, HTTPS validation, and health output.
//
// Task 7.6 — Verify production-mode server config rejects insecure inputs and
// health responses do not include secret configuration values.
//
// Requirements: 10.1, 10.6, 10.7, 10.8

import { describe, it, expect } from 'vitest';
import { authFailed } from '@kanban/domain';
import type { OperationContext, Session, Task } from '@kanban/domain';
import { buildApp } from './server.js';
import {
  describeSessionCookie,
  SESSION_COOKIE_NAME,
} from '../auth/index.js';
import { serializeSessionCookie } from './cookie.js';
import { loadConfig, ConfigError } from '../config/index.js';
import type { HttpAppDeps, HttpTaskStore, SessionUser } from './deps.js';
import type { AuthService } from '../auth/index.js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const FIXED_NOW = new Date('2024-06-15T10:00:00Z');
const SESSION_ID = 'sess-prod-1';
const USER: SessionUser = { id: 'u-1', username: 'admin', displayName: 'Admin' };
const UI_CONTEXT: OperationContext = {
  actor: { id: USER.id, displayName: USER.displayName, type: 'user' },
  origin: 'UI',
};
const VALID_SESSION: Session = {
  id: SESSION_ID,
  userId: USER.id,
  createdAt: '2024-06-15T10:00:00Z',
  expiresAt: '2024-06-15T11:00:00Z',
};

function makeAuthService(): AuthService {
  return {
    async login(username, password) {
      if (username === 'admin' && password === 'correct') return VALID_SESSION;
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
    async createTask(_input, _ctx) { return {} as Task; },
    async moveTask(_id, _col, _ctx) { return {} as Task; },
    async completeTask(_id, _ctx) { return {} as Task; },
    async archiveTask(_id, _ctx) { return {} as Task; },
    async assignTask(_id, _a, _ctx) { return {} as Task; },
    async createColumn(_n, _g, _ctx) { return { id: 'c', name: 'c', position: 0, baseGroup: 'To Do' as const }; },
    async createSubtask(_id, _t, _ctx) { return { id: 's', title: 't', status: 'not done' as const }; },
    async updateSubtaskStatus(_id, _sid, _s, _ctx) { return {} as Task; },
    async addNote(_id, _c, _ctx) { return { id: 'n', content: '', authorId: '', authorName: '', createdAt: '' }; },
    async createTag(_n, _ctx) { return { id: 'tag', name: 'tag' }; },
    async addTagToTask(_id, _tid, _ctx) { return {} as Task; },
    async removeTagFromTask(_id, _tid, _ctx) { return {} as Task; },
  };
}

function buildProductionDeps(overrides: Partial<HttpAppDeps> = {}): HttpAppDeps {
  return {
    authService: makeAuthService(),
    store: makeMinimalStore(),
    loadTasks: async () => [],
    findUserById: async (id) => (id === USER.id ? USER : undefined),
    now: () => FIXED_NOW,
    cookieSecure: true,
    trustedCorsOrigins: ['https://app.example.com', 'https://admin.example.com'],
    ...overrides,
  };
}

function validProductionEnv(overrides: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    DB_HOST: 'db.internal',
    DB_PORT: '3306',
    DB_NAME: 'stickyflow',
    DB_USER: 'kanban',
    DB_PASSWORD: 'db-secret-password-123',
    SESSION_SECRET: 'session-secret-key-456',
    SESSION_TTL_SECONDS: '3600',
    MCP_AUTH_TOKEN: 'mcp-secret-token-789',
    PORT: '8080',
    NODE_ENV: 'production',
    PUBLIC_BASE_URL: 'https://kanban.example.com',
    MCP_PUBLIC_URL: 'https://kanban.example.com/mcp',
    CORS_ORIGINS: 'https://kanban.example.com',
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Req 10.6: Production session cookies have HttpOnly, SameSite, and Secure
// ---------------------------------------------------------------------------

describe('Production session cookies (Req 10.6)', () => {
  it('login response sets cookie with HttpOnly, SameSite=Lax, and Secure flags in production mode', async () => {
    const deps = buildProductionDeps({ cookieSecure: true });
    const app = buildApp(deps);

    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'admin', password: 'correct' },
    });

    expect(res.statusCode).toBe(200);
    const setCookie = res.headers['set-cookie'];
    const raw = Array.isArray(setCookie) ? setCookie[0] : setCookie;
    expect(raw).toBeDefined();
    expect(raw).toContain('HttpOnly');
    expect(raw).toContain('SameSite=Lax');
    expect(raw).toContain('Secure');
    await app.close();
  });

  it('logout response clears cookie with HttpOnly and Secure flags in production mode', async () => {
    const deps = buildProductionDeps({ cookieSecure: true });
    const app = buildApp(deps);

    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${SESSION_ID}` },
    });

    expect(res.statusCode).toBe(204);
    const setCookie = res.headers['set-cookie'];
    const raw = Array.isArray(setCookie) ? setCookie[0] : setCookie;
    expect(raw).toContain('HttpOnly');
    expect(raw).toContain('Secure');
    expect(raw).toContain('Max-Age=0');
    await app.close();
  });

  it('cookie descriptor includes httpOnly=true, sameSite=lax, secure=true when configured for production', () => {
    const descriptor = describeSessionCookie(VALID_SESSION, {
      now: () => FIXED_NOW,
      secure: true,
    });

    expect(descriptor.httpOnly).toBe(true);
    expect(descriptor.sameSite).toBe('lax');
    expect(descriptor.secure).toBe(true);
  });

  it('serialized production cookie string includes all security attributes', () => {
    const descriptor = describeSessionCookie(VALID_SESSION, {
      now: () => FIXED_NOW,
      secure: true,
    });
    const serialized = serializeSessionCookie(descriptor);

    expect(serialized).toContain('HttpOnly');
    expect(serialized).toContain('SameSite=Lax');
    expect(serialized).toContain('Secure');
    expect(serialized).toContain(`Path=/`);
  });
});

// ---------------------------------------------------------------------------
// Req 10.7: CORS restricted to trusted origins in production
// ---------------------------------------------------------------------------

describe('Production CORS restriction (Req 10.7)', () => {
  it('allows requests from a trusted origin', async () => {
    const deps = buildProductionDeps({
      trustedCorsOrigins: ['https://app.example.com'],
    });
    const app = buildApp(deps);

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

  it('rejects preflight from an untrusted origin with 403', async () => {
    const deps = buildProductionDeps({
      trustedCorsOrigins: ['https://app.example.com'],
    });
    const app = buildApp(deps);

    const res = await app.inject({
      method: 'OPTIONS',
      url: '/api/tasks',
      headers: { origin: 'https://evil.example.com' },
    });

    expect(res.statusCode).toBe(403);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
    await app.close();
  });

  it('does not set CORS headers for non-matching origins on regular requests', async () => {
    const deps = buildProductionDeps({
      trustedCorsOrigins: ['https://app.example.com'],
    });
    const app = buildApp(deps);

    const res = await app.inject({
      method: 'GET',
      url: '/health',
      headers: { origin: 'https://attacker.example.com' },
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
    await app.close();
  });

  it('allows multiple configured trusted origins', async () => {
    const deps = buildProductionDeps({
      trustedCorsOrigins: ['https://app.example.com', 'https://admin.example.com'],
    });
    const app = buildApp(deps);

    const res1 = await app.inject({
      method: 'OPTIONS',
      url: '/api/tasks',
      headers: { origin: 'https://admin.example.com' },
    });
    expect(res1.statusCode).toBe(204);
    expect(res1.headers['access-control-allow-origin']).toBe('https://admin.example.com');

    const res2 = await app.inject({
      method: 'OPTIONS',
      url: '/api/tasks',
      headers: { origin: 'https://app.example.com' },
    });
    expect(res2.statusCode).toBe(204);
    expect(res2.headers['access-control-allow-origin']).toBe('https://app.example.com');
    await app.close();
  });
});

// ---------------------------------------------------------------------------
// Req 10.1: Production requires HTTPS for MCP endpoint and browser sessions
// ---------------------------------------------------------------------------

describe('Production HTTPS validation (Req 10.1)', () => {
  it('rejects production startup when PUBLIC_BASE_URL is HTTP (not HTTPS)', () => {
    expect(() =>
      loadConfig({
        env: validProductionEnv({ PUBLIC_BASE_URL: 'http://kanban.example.com' }),
        loadDotenv: false,
      }),
    ).toThrow(ConfigError);

    try {
      loadConfig({
        env: validProductionEnv({ PUBLIC_BASE_URL: 'http://kanban.example.com' }),
        loadDotenv: false,
      });
    } catch (err) {
      expect((err as ConfigError).invalid).toContain('PUBLIC_BASE_URL');
    }
  });

  it('rejects production startup when MCP_PUBLIC_URL is HTTP (not HTTPS)', () => {
    expect(() =>
      loadConfig({
        env: validProductionEnv({ MCP_PUBLIC_URL: 'http://mcp.example.com' }),
        loadDotenv: false,
      }),
    ).toThrow(ConfigError);

    try {
      loadConfig({
        env: validProductionEnv({ MCP_PUBLIC_URL: 'http://mcp.example.com' }),
        loadDotenv: false,
      });
    } catch (err) {
      expect((err as ConfigError).invalid).toContain('MCP_PUBLIC_URL');
    }
  });

  it('rejects production startup when MCP_PUBLIC_URL is missing', () => {
    try {
      loadConfig({
        env: validProductionEnv({ MCP_PUBLIC_URL: undefined }),
        loadDotenv: false,
      });
      expect.unreachable('should have thrown');
    } catch (err) {
      expect((err as ConfigError).missing).toContain('MCP_PUBLIC_URL');
    }
  });

  it('accepts production startup with valid HTTPS URLs', () => {
    const config = loadConfig({
      env: validProductionEnv(),
      loadDotenv: false,
    });
    expect(config.isProduction).toBe(true);
    expect(config.mcp.publicUrl).toBe('https://kanban.example.com/mcp');
    expect(config.productionSecurity.publicBaseUrl).toBe('https://kanban.example.com');
  });

  it('production config sets cookieSecure=true', () => {
    const config = loadConfig({
      env: validProductionEnv(),
      loadDotenv: false,
    });
    expect(config.session.cookieSecure).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Req 10.8: Health endpoint discloses status without secret configuration
// ---------------------------------------------------------------------------

describe('Health endpoint does not disclose secrets (Req 10.8)', () => {
  it('returns service status fields without any secret values', async () => {
    const deps = buildProductionDeps();
    const app = buildApp(deps);

    const res = await app.inject({ method: 'GET', url: '/health' });

    expect(res.statusCode).toBe(200);
    const body = res.json();

    // Should include operational metadata
    expect(body.status).toBe('ok');
    expect(body.timestamp).toBeDefined();
    expect(typeof body.uptime).toBe('number');
    expect(body.version).toBe('1.0.0');

    // Should NOT include any secret or configuration secrets
    const serialized = JSON.stringify(body);
    expect(serialized).not.toMatch(/password/i);
    expect(serialized).not.toMatch(/secret/i);
    expect(serialized).not.toMatch(/token/i);
    expect(serialized).not.toMatch(/authorization/i);
    expect(serialized).not.toMatch(/credential/i);
    expect(serialized).not.toMatch(/db_password/i);
    expect(serialized).not.toMatch(/session_secret/i);

    await app.close();
  });

  it('health endpoint is accessible without authentication', async () => {
    const deps = buildProductionDeps();
    const app = buildApp(deps);

    // No session cookie, no Authorization header
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe('ok');

    await app.close();
  });

  it('health response does not include database host, user, or internal URLs', async () => {
    const deps = buildProductionDeps();
    const app = buildApp(deps);

    const res = await app.inject({ method: 'GET', url: '/health' });
    const serialized = JSON.stringify(res.json());

    // Internal infrastructure details should not appear
    expect(serialized).not.toContain('db.internal');
    expect(serialized).not.toContain('mysql');
    expect(serialized).not.toContain('localhost');

    await app.close();
  });

  it('health response body has expected minimal shape', async () => {
    const deps = buildProductionDeps();
    const app = buildApp(deps);

    const res = await app.inject({ method: 'GET', url: '/health' });
    const body = res.json();

    // Exactly the expected keys, no extras leaking internal state
    const allowedKeys = new Set(['status', 'timestamp', 'uptime', 'version', 'services']);
    for (const key of Object.keys(body)) {
      expect(allowedKeys.has(key)).toBe(true);
    }

    await app.close();
  });
});

// ---------------------------------------------------------------------------
// Combined: Production config rejects insecure inputs (Req 10.1, 10.7)
// ---------------------------------------------------------------------------

describe('Production config rejects insecure CORS configurations (Req 10.7)', () => {
  it('rejects wildcard (*) as CORS origin in production', () => {
    try {
      loadConfig({
        env: validProductionEnv({ CORS_ORIGINS: '*' }),
        loadDotenv: false,
      });
      expect.unreachable('should have thrown');
    } catch (err) {
      expect((err as ConfigError).invalid).toContain('CORS_ORIGINS');
    }
  });

  it('rejects null as CORS origin in production', () => {
    try {
      loadConfig({
        env: validProductionEnv({ CORS_ORIGINS: 'null' }),
        loadDotenv: false,
      });
      expect.unreachable('should have thrown');
    } catch (err) {
      expect((err as ConfigError).invalid).toContain('CORS_ORIGINS');
    }
  });

  it('rejects HTTP (non-HTTPS) CORS origin in production', () => {
    try {
      loadConfig({
        env: validProductionEnv({ CORS_ORIGINS: 'http://insecure.example.com' }),
        loadDotenv: false,
      });
      expect.unreachable('should have thrown');
    } catch (err) {
      expect((err as ConfigError).invalid).toContain('CORS_ORIGINS');
    }
  });

  it('rejects empty CORS origins in production', () => {
    try {
      loadConfig({
        env: validProductionEnv({ CORS_ORIGINS: '' }),
        loadDotenv: false,
      });
      expect.unreachable('should have thrown');
    } catch (err) {
      expect((err as ConfigError).missing).toContain('CORS_ORIGINS');
    }
  });

  it('accepts valid HTTPS CORS origins in production', () => {
    const config = loadConfig({
      env: validProductionEnv({
        CORS_ORIGINS: 'https://app.example.com,https://admin.example.com',
      }),
      loadDotenv: false,
    });
    expect(config.cors.trustedOrigins).toEqual([
      'https://app.example.com',
      'https://admin.example.com',
    ]);
  });
});
