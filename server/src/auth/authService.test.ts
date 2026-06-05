import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AppError, ErrorCode } from '@kanban/domain';
import type { Session, User } from '@kanban/domain';
import {
  createAuthService,
  hashPassword,
  constantTimeEquals,
  describeSessionCookie,
  DUMMY_PASSWORD_HASH,
  AGENT_ACTOR_ID,
  SESSION_COOKIE_NAME,
  type AuthRepository,
  type AuthServiceDeps,
} from './authService.js';

// ---------------------------------------------------------------------------
// Mock repository. Every method is a vi.fn() so each test can program return
// values and assert calls. A successful login persists a session; we capture
// it to verify the id/userId/expiry are set correctly.
// ---------------------------------------------------------------------------

interface MockRepo extends AuthRepository {
  findUserByUsername: ReturnType<typeof vi.fn>;
  findUserById: ReturnType<typeof vi.fn>;
  createSession: ReturnType<typeof vi.fn>;
  findSessionById: ReturnType<typeof vi.fn>;
  deleteSession: ReturnType<typeof vi.fn>;
  deleteSessionsByUserId: ReturnType<typeof vi.fn>;
  updateUserLastLoginAt: ReturnType<typeof vi.fn>;
  updateUserPasswordHash: ReturnType<typeof vi.fn>;
  getUserStatus: ReturnType<typeof vi.fn>;
}

function makeRepo(): MockRepo {
  return {
    findUserByUsername: vi.fn().mockResolvedValue(undefined),
    findUserById: vi.fn().mockResolvedValue(undefined),
    createSession: vi.fn().mockResolvedValue(undefined),
    findSessionById: vi.fn().mockResolvedValue(undefined),
    deleteSession: vi.fn().mockResolvedValue(undefined),
    deleteSessionsByUserId: vi.fn().mockResolvedValue(undefined),
    updateUserLastLoginAt: vi.fn().mockResolvedValue(undefined),
    updateUserPasswordHash: vi.fn().mockResolvedValue(undefined),
    getUserStatus: vi.fn().mockResolvedValue('active'),
  };
}

const FIXED_NOW = new Date('2024-01-02T03:04:05Z');
const TTL_SECONDS = 3600;
const MCP_TOKEN = 'super-secret-mcp-token';

function sampleUser(overrides: Partial<User> = {}): User {
  return {
    id: 'u-1',
    username: 'an',
    displayName: 'An Nguyen',
    passwordHash: '$2b$10$hashedhashedhashedhashedhashedhashedhashedhashedha',
    ...overrides,
  };
}

function makeService(
  repo: MockRepo,
  overrides: Partial<AuthServiceDeps> = {},
) {
  return createAuthService({
    repository: repo,
    sessionTtlSeconds: TTL_SECONDS,
    mcpAuthToken: MCP_TOKEN,
    now: () => FIXED_NOW,
    generateSessionId: () => 'session-fixed-id',
    verifyPassword: vi.fn().mockResolvedValue(true),
    ...overrides,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

// ---------------------------------------------------------------------------
// login — Req 12.1, 12.2, 12.3, 12.4
// ---------------------------------------------------------------------------

describe('login', () => {
  it('creates and persists a session on valid credentials (Req 12.1, 12.2)', async () => {
    const repo = makeRepo();
    repo.findUserByUsername.mockResolvedValue(sampleUser());
    const verifyPassword = vi.fn().mockResolvedValue(true);
    const service = makeService(repo, { verifyPassword });

    const session = await service.login('an', 'correct-password');

    // Verified against the stored hash, not the dummy.
    expect(verifyPassword).toHaveBeenCalledWith(
      'correct-password',
      sampleUser().passwordHash,
    );
    // Unique id, bound userId, expiry = now + ttl (Req 12.1).
    expect(session.id).toBe('session-fixed-id');
    expect(session.userId).toBe('u-1');
    expect(session.createdAt).toBe('2024-01-02T03:04:05Z');
    expect(session.expiresAt).toBe('2024-01-02T04:04:05Z');
    // Persisted (Req 12.2) and last-login metadata updated without secrets.
    expect(repo.createSession).toHaveBeenCalledWith(session);
    expect(repo.updateUserLastLoginAt).toHaveBeenCalledWith('u-1', session.createdAt);
  });

  it('rejects disabled users and creates no new session (Req 13.1)', async () => {
    const repo = makeRepo();
    repo.findUserByUsername.mockResolvedValue(sampleUser());
    repo.getUserStatus.mockResolvedValue('disabled');
    const service = makeService(repo);

    await expect(service.login('an', 'correct-password')).rejects.toMatchObject({
      code: ErrorCode.AUTH_FAILED,
    });
    expect(repo.createSession).not.toHaveBeenCalled();
    expect(repo.updateUserLastLoginAt).not.toHaveBeenCalled();
  });

  it('rejects with a generic error for an unknown username (Req 12.3)', async () => {
    const repo = makeRepo();
    repo.findUserByUsername.mockResolvedValue(undefined);
    const verifyPassword = vi.fn().mockResolvedValue(false);
    const service = makeService(repo, { verifyPassword });

    await expect(service.login('ghost', 'whatever')).rejects.toMatchObject({
      code: ErrorCode.AUTH_FAILED,
    });
    // No session created on failure (Req 12.3).
    expect(repo.createSession).not.toHaveBeenCalled();
    // Timing-equalization: a bcrypt comparison still runs against the dummy.
    expect(verifyPassword).toHaveBeenCalledWith('whatever', DUMMY_PASSWORD_HASH);
  });

  it('rejects with a generic error for a wrong password (Req 12.3)', async () => {
    const repo = makeRepo();
    repo.findUserByUsername.mockResolvedValue(sampleUser());
    const verifyPassword = vi.fn().mockResolvedValue(false);
    const service = makeService(repo, { verifyPassword });

    await expect(service.login('an', 'wrong')).rejects.toMatchObject({
      code: ErrorCode.AUTH_FAILED,
    });
    expect(repo.createSession).not.toHaveBeenCalled();
  });

  it('uses the identical error message for unknown user and wrong password (Req 12.3)', async () => {
    const repoUnknown = makeRepo();
    repoUnknown.findUserByUsername.mockResolvedValue(undefined);
    const serviceUnknown = makeService(repoUnknown, {
      verifyPassword: vi.fn().mockResolvedValue(false),
    });

    const repoWrong = makeRepo();
    repoWrong.findUserByUsername.mockResolvedValue(sampleUser());
    const serviceWrong = makeService(repoWrong, {
      verifyPassword: vi.fn().mockResolvedValue(false),
    });

    const errUnknown = await serviceUnknown
      .login('ghost', 'x')
      .catch((e: unknown) => e as AppError);
    const errWrong = await serviceWrong
      .login('an', 'x')
      .catch((e: unknown) => e as AppError);

    // Same message AND same code — never reveals which field was wrong. The
    // generic text deliberately names both fields together so neither is
    // singled out; the security property is that the two paths are
    // indistinguishable, which `toBe` verifies.
    expect(errUnknown.message).toBe(errWrong.message);
    expect(errUnknown.code).toBe(errWrong.code);
    expect(errUnknown.code).toBe(ErrorCode.AUTH_FAILED);
  });
});

// ---------------------------------------------------------------------------
// authenticateSession — Req 12.5, 12.6, 21.5
// ---------------------------------------------------------------------------

function sampleSession(overrides: Partial<Session> = {}): Session {
  return {
    id: 'session-fixed-id',
    userId: 'u-1',
    createdAt: '2024-01-02T03:04:05Z',
    expiresAt: '2024-01-02T04:04:05Z', // 1h after FIXED_NOW
    ...overrides,
  };
}

describe('authenticateSession', () => {
  it('returns a user OperationContext for a valid, unexpired session (Req 12.5, 21.5)', async () => {
    const repo = makeRepo();
    repo.findSessionById.mockResolvedValue(sampleSession());
    repo.findUserById.mockResolvedValue(sampleUser());
    const service = makeService(repo);

    const ctx = await service.authenticateSession('session-fixed-id');

    expect(ctx).toEqual({
      actor: { id: 'u-1', displayName: 'An Nguyen', type: 'user' },
      origin: 'UI',
    });
  });

  it('rejects a session whose owner is disabled (Req 13.2)', async () => {
    const repo = makeRepo();
    repo.findSessionById.mockResolvedValue(sampleSession());
    repo.findUserById.mockResolvedValue(sampleUser());
    repo.getUserStatus.mockResolvedValue('disabled');
    const service = makeService(repo);

    await expect(
      service.authenticateSession('session-fixed-id'),
    ).rejects.toMatchObject({ code: ErrorCode.AUTH_FAILED });
  });

  it('rejects when the session is missing (Req 12.6)', async () => {
    const repo = makeRepo();
    repo.findSessionById.mockResolvedValue(undefined);
    const service = makeService(repo);

    await expect(
      service.authenticateSession('nope'),
    ).rejects.toMatchObject({ code: ErrorCode.AUTH_FAILED });
    expect(repo.findUserById).not.toHaveBeenCalled();
  });

  it('rejects when the session has expired (Req 12.6)', async () => {
    const repo = makeRepo();
    // Expired one second before "now".
    repo.findSessionById.mockResolvedValue(
      sampleSession({ expiresAt: '2024-01-02T03:04:04Z' }),
    );
    const service = makeService(repo);

    await expect(
      service.authenticateSession('session-fixed-id'),
    ).rejects.toMatchObject({ code: ErrorCode.AUTH_FAILED });
    expect(repo.findUserById).not.toHaveBeenCalled();
  });

  it('treats a session expiring exactly now as unauthenticated (Req 12.5 boundary)', async () => {
    const repo = makeRepo();
    repo.findSessionById.mockResolvedValue(
      sampleSession({ expiresAt: '2024-01-02T03:04:05Z' }), // == FIXED_NOW
    );
    const service = makeService(repo);

    await expect(
      service.authenticateSession('session-fixed-id'),
    ).rejects.toMatchObject({ code: ErrorCode.AUTH_FAILED });
  });

  it('rejects when the session owner no longer exists (Req 21.5)', async () => {
    const repo = makeRepo();
    repo.findSessionById.mockResolvedValue(sampleSession());
    repo.findUserById.mockResolvedValue(undefined);
    const service = makeService(repo);

    await expect(
      service.authenticateSession('session-fixed-id'),
    ).rejects.toMatchObject({ code: ErrorCode.AUTH_FAILED });
  });
});

// ---------------------------------------------------------------------------
// authenticateAgent — Req 7.8, 7.9, 21.5
// ---------------------------------------------------------------------------

describe('authenticateAgent', () => {
  it('returns an agent OperationContext when the credential matches (Req 7.8, 21.5)', async () => {
    const service = makeService(makeRepo(), {
      agentDisplayName: 'Spec Agent',
    });

    const ctx = await service.authenticateAgent(MCP_TOKEN);

    expect(ctx).toEqual({
      actor: { id: AGENT_ACTOR_ID, displayName: 'Spec Agent', type: 'agent' },
      origin: 'MCP',
    });
  });

  it('rejects when the credential does not match (Req 7.9)', async () => {
    const service = makeService(makeRepo());

    await expect(
      service.authenticateAgent('wrong-token'),
    ).rejects.toMatchObject({ code: ErrorCode.AUTH_FAILED });
  });

  it('rejects an empty credential (Req 7.9)', async () => {
    const service = makeService(makeRepo());

    await expect(service.authenticateAgent('')).rejects.toMatchObject({
      code: ErrorCode.AUTH_FAILED,
    });
  });
});

// ---------------------------------------------------------------------------
// logout — Req 12.7
// ---------------------------------------------------------------------------

describe('logout', () => {
  it('deletes the session by id (Req 12.7)', async () => {
    const repo = makeRepo();
    const service = makeService(repo);

    await service.logout('session-fixed-id');

    expect(repo.deleteSession).toHaveBeenCalledWith('session-fixed-id');
  });
});

// ---------------------------------------------------------------------------
// Helpers: hashPassword, constantTimeEquals, describeSessionCookie
// ---------------------------------------------------------------------------

describe('hashPassword (Req 12.4)', () => {
  it('produces a bcrypt hash that differs from the plaintext and verifies', async () => {
    const bcrypt = await import('bcrypt');
    const plaintext = 'correct horse battery staple';

    const hash = await hashPassword(plaintext, 4); // low cost for test speed

    expect(hash).not.toBe(plaintext);
    expect(hash.startsWith('$2')).toBe(true);
    expect(await bcrypt.compare(plaintext, hash)).toBe(true);
    expect(await bcrypt.compare('wrong', hash)).toBe(false);
  });
});

describe('constantTimeEquals', () => {
  it('returns true for equal strings and false otherwise', () => {
    expect(constantTimeEquals('abc', 'abc')).toBe(true);
    expect(constantTimeEquals('abc', 'abd')).toBe(false);
    // Differing lengths are unequal.
    expect(constantTimeEquals('abc', 'abcd')).toBe(false);
    expect(constantTimeEquals('', '')).toBe(true);
  });
});

describe('describeSessionCookie', () => {
  it('describes an httpOnly session cookie with remaining lifetime', () => {
    const session = sampleSession();
    const cookie = describeSessionCookie(session, { now: () => FIXED_NOW });

    expect(cookie.name).toBe(SESSION_COOKIE_NAME);
    expect(cookie.value).toBe(session.id);
    expect(cookie.maxAgeSeconds).toBe(TTL_SECONDS);
    expect(cookie.httpOnly).toBe(true);
    expect(cookie.sameSite).toBe('lax');
    expect(cookie.path).toBe('/');
  });

  it('clamps maxAge to 0 for an already-expired session', () => {
    const session = sampleSession({ expiresAt: '2024-01-02T03:04:04Z' });
    const cookie = describeSessionCookie(session, { now: () => FIXED_NOW });

    expect(cookie.maxAgeSeconds).toBe(0);
  });
});


describe('authentication rate limiting', () => {
  it('rejects login attempts during cooldown after failed attempts exceed the limit (Req 10.10)', async () => {
    let currentNow = new Date(FIXED_NOW.getTime());
    const repo = makeRepo();
    const service = makeService(repo, {
      now: () => currentNow,
      verifyPassword: vi.fn().mockResolvedValue(false),
      loginRateLimit: {
        enabled: true,
        maxAttempts: 2,
        windowSeconds: 60,
        cooldownSeconds: 30,
      },
    });

    await expect(service.login('ghost', 'bad')).rejects.toMatchObject({
      code: ErrorCode.AUTH_FAILED,
    });
    await expect(service.login('ghost', 'bad')).rejects.toMatchObject({
      code: ErrorCode.AUTH_FAILED,
    });
    await expect(service.login('ghost', 'bad')).rejects.toMatchObject({
      code: ErrorCode.AUTH_FAILED,
    });

    repo.findUserByUsername.mockClear();
    await expect(service.login('ghost', 'bad')).rejects.toMatchObject({
      code: ErrorCode.AUTH_FAILED,
    });
    expect(repo.findUserByUsername).not.toHaveBeenCalled();

    currentNow = new Date(FIXED_NOW.getTime() + 31_000);
    await expect(service.login('ghost', 'bad')).rejects.toMatchObject({
      code: ErrorCode.AUTH_FAILED,
    });
    expect(repo.findUserByUsername).toHaveBeenCalledOnce();
  });

  it('rejects MCP authentication attempts during cooldown after failures exceed the limit (Req 10.10)', async () => {
    let currentNow = new Date(FIXED_NOW.getTime());
    const repo = makeRepo();
    const service = makeService(repo, {
      now: () => currentNow,
      mcpAuthRateLimit: {
        enabled: true,
        maxAttempts: 1,
        windowSeconds: 60,
        cooldownSeconds: 15,
      },
    });

    await expect(service.authenticateAgent('wrong')).rejects.toMatchObject({
      code: ErrorCode.AUTH_FAILED,
    });
    await expect(service.authenticateAgent('wrong')).rejects.toMatchObject({
      code: ErrorCode.AUTH_FAILED,
    });

    await expect(service.authenticateAgent('wrong')).rejects.toMatchObject({
      code: ErrorCode.AUTH_FAILED,
    });

    currentNow = new Date(FIXED_NOW.getTime() + 16_000);
    await expect(service.authenticateAgent(MCP_TOKEN)).resolves.toMatchObject({
      origin: 'MCP',
    });
  });
});

describe('hosted session lifecycle', () => {
  it('getSession returns null instead of exposing auth errors', async () => {
    const repo = makeRepo();
    const service = makeService(repo);

    await expect(service.getSession('missing')).resolves.toBeNull();
  });

  it('invalidates every session for a user (Req 13.2)', async () => {
    const repo = makeRepo();
    const service = makeService(repo);

    await service.invalidateUserSessions('u-1', 5000);

    expect(repo.deleteSessionsByUserId).toHaveBeenCalledWith('u-1');
  });
});

describe('changePassword', () => {
  it('requires current password, stores a bcrypt hash, and invalidates sessions (Req 10.4, 14.5)', async () => {
    const repo = makeRepo();
    repo.findUserById.mockResolvedValue(sampleUser());
    const verifyPassword = vi.fn().mockResolvedValue(true);
    const service = makeService(repo, { verifyPassword, bcryptRounds: 4 });

    await service.changePassword(
      { actor: { id: 'u-1', displayName: 'An Nguyen', type: 'user' }, origin: 'UI' },
      { currentPassword: 'old-password', newPassword: 'new-password' },
    );

    expect(verifyPassword).toHaveBeenCalledWith('old-password', sampleUser().passwordHash);
    expect(repo.updateUserPasswordHash).toHaveBeenCalledTimes(1);
    const [, storedHash] = repo.updateUserPasswordHash.mock.calls[0];
    expect(storedHash).not.toBe('new-password');
    expect(storedHash.startsWith('$2')).toBe(true);
    expect(repo.deleteSessionsByUserId).toHaveBeenCalledWith('u-1');
  });

  it('rejects an invalid new password with a generic policy error (Req 14.6)', async () => {
    const repo = makeRepo();
    repo.findUserById.mockResolvedValue(sampleUser());
    const service = makeService(repo, { minPasswordLength: 12 });

    await expect(
      service.changePassword(
        { actor: { id: 'u-1', displayName: 'An Nguyen', type: 'user' }, origin: 'UI' },
        { currentPassword: 'old-password', newPassword: 'short' },
      ),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_ERROR, field: 'newPassword' });
    expect(repo.updateUserPasswordHash).not.toHaveBeenCalled();
  });

  it('rejects an incorrect current password without changing storage (Req 14.5)', async () => {
    const repo = makeRepo();
    repo.findUserById.mockResolvedValue(sampleUser());
    const service = makeService(repo, { verifyPassword: vi.fn().mockResolvedValue(false) });

    await expect(
      service.changePassword(
        { actor: { id: 'u-1', displayName: 'An Nguyen', type: 'user' }, origin: 'UI' },
        { currentPassword: 'wrong', newPassword: 'new-password' },
      ),
    ).rejects.toMatchObject({ code: ErrorCode.AUTH_FAILED });
    expect(repo.updateUserPasswordHash).not.toHaveBeenCalled();
  });
});
