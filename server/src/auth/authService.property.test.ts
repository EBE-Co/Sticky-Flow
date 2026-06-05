// Feature: kanban-ai-agent-board, Property 23: Xác thực và quản lý phiên
//
// Property statement (design.md → Property 23):
//   For any password, chuỗi băm lưu trữ SHALL khác với mật khẩu thuần và việc
//   kiểm tra (verify) SHALL trả về đúng với mật khẩu đúng và sai với mật khẩu
//   sai; for any Session, Auth_Service SHALL coi là đã xác thực khi và chỉ khi
//   Session tồn tại và `expiresAt` lớn hơn thời điểm hiện tại; và đăng nhập
//   thất bại do sai tên đăng nhập HOẶC sai mật khẩu SHALL trả về cùng một
//   thông báo lỗi chung không tiết lộ trường nào sai.
//
// Validates: Requirements 12.1, 12.3, 12.4, 12.5, 12.6
//
// Strategy: drive the real `createAuthService` against an in-memory
// AuthRepository backed by Maps. The clock (`now`) is a mutable closure we
// advance per-step, the session-id generator is a deterministic counter, and
// the password verifier is a stub modelling Req 12.4: a user's stored
// `passwordHash` is a derived string that is never equal to the plaintext, and
// `verifyPassword(plain, hash)` returns true iff `plain` is the plaintext that
// produced `hash`. fast-check generates arbitrary users, ttl values, "now"
// instants and (correct vs incorrect) login attempts.

import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { AppError, ErrorCode } from '@kanban/domain';
import type { Session, User } from '@kanban/domain';
import {
  createAuthService,
  type AuthRepository,
  type PasswordVerifier,
} from './authService.js';

// ---------------------------------------------------------------------------
// Password model (Req 12.4). `makeHash(plaintext)` produces a stored hash that
// is strictly longer than — and therefore never equal to — the plaintext, so
// the plaintext is never stored verbatim. `verifyPassword` compares only
// against this stored hash and returns true iff the supplied plaintext is the
// one that produced it.
// ---------------------------------------------------------------------------

function makeHash(plaintext: string): string {
  return `bcrypt-hash::${plaintext}`;
}

const verifyPassword: PasswordVerifier = async (plaintext, hash) =>
  hash === makeHash(plaintext);

/** A user described by its plaintext password (only the hash is ever stored). */
interface SeedUser {
  readonly id: string;
  readonly username: string;
  readonly displayName: string;
  readonly password: string;
}

function toStoredUser(seed: SeedUser): User {
  return {
    id: seed.id,
    username: seed.username,
    displayName: seed.displayName,
    passwordHash: makeHash(seed.password),
  };
}

// ---------------------------------------------------------------------------
// In-memory AuthRepository backed by Maps. Exposes the sessions map so tests
// can assert persistence / absence of a session.
// ---------------------------------------------------------------------------

interface InMemoryRepo extends AuthRepository {
  readonly sessions: Map<string, Session>;
}

function createInMemoryRepo(users: readonly User[]): InMemoryRepo {
  const byUsername = new Map(users.map((u) => [u.username, u]));
  const byId = new Map(users.map((u) => [u.id, u]));
  const sessions = new Map<string, Session>();
  return {
    sessions,
    async findUserByUsername(username) {
      return byUsername.get(username);
    },
    async findUserById(id) {
      return byId.get(id);
    },
    async createSession(session) {
      sessions.set(session.id, { ...session });
    },
    async findSessionById(id) {
      return sessions.get(id);
    },
    async deleteSession(id) {
      sessions.delete(id);
    },
  };
}

/** Service + handles for a controllable clock and the backing repository. */
interface Harness {
  readonly service: ReturnType<typeof createAuthService>;
  readonly repo: InMemoryRepo;
  setNow(date: Date): void;
}

function createHarness(
  seeds: readonly SeedUser[],
  ttlSeconds: number,
  now0: Date,
): Harness {
  const repo = createInMemoryRepo(seeds.map(toStoredUser));
  let currentNow = new Date(now0.getTime());
  let counter = 0;
  const service = createAuthService({
    repository: repo,
    sessionTtlSeconds: ttlSeconds,
    mcpAuthToken: 'mcp-token-not-under-test',
    now: () => currentNow,
    generateSessionId: () => `sid-${++counter}`,
    verifyPassword,
  });
  return {
    service,
    repo,
    setNow(date) {
      currentNow = date;
    },
  };
}

/** Captures a thrown value (or `undefined` if the promise resolved). */
async function captureError(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
    return undefined;
  } catch (e) {
    return e;
  }
}

// ---------------------------------------------------------------------------
// Arbitraries.
// ---------------------------------------------------------------------------

/** Non-empty text usable as a username, display name or password. */
const textArb = fc.string({ minLength: 1, maxLength: 24 });

const seedUserArb: fc.Arbitrary<SeedUser> = fc.record({
  id: fc.string({ minLength: 1, maxLength: 12 }),
  username: textArb,
  displayName: textArb,
  password: textArb,
});

/** Session lifetime in seconds — at least 1s so there is a live window. */
const ttlArb = fc.integer({ min: 1, max: 365 * 24 * 3600 });

/** A "now" instant, generated at whole-second precision (epoch 0 .. ~2100). */
const nowArb = fc
  .integer({ min: 0, max: 4_102_444_800 })
  .map((sec) => new Date(sec * 1000));

// ---------------------------------------------------------------------------
// Req 12.4 — stored hash differs from plaintext; verify is correct/incorrect.
// ---------------------------------------------------------------------------

describe('Property 23: Xác thực và quản lý phiên — password hashing (Req 12.4)', () => {
  it('stored hash differs from plaintext and verify accepts only the correct password', async () => {
    await fc.assert(
      fc.asyncProperty(
        textArb,
        textArb,
        async (password, otherPassword) => {
          const hash = makeHash(password);

          // The stored representation is never the plaintext (Req 12.4).
          expect(hash).not.toBe(password);

          // Verify is true for the correct password ...
          expect(await verifyPassword(password, hash)).toBe(true);

          // ... and matches equality for any other password: true iff it is in
          // fact the same string, false otherwise (Req 12.4 verify semantics).
          expect(await verifyPassword(otherPassword, hash)).toBe(
            otherPassword === password,
          );
        },
      ),
      { numRuns: 200 },
    );
  });
});

// ---------------------------------------------------------------------------
// Req 12.1 + 12.5 — successful login creates a persisted session with
// expiresAt = createdAt + ttl, and authenticateSession on it (while now <
// expiresAt) yields the owner's user OperationContext.
// ---------------------------------------------------------------------------

describe('Property 23: Xác thực và quản lý phiên — login + session validity (Req 12.1, 12.5)', () => {
  it('login persists a session with expiresAt = createdAt + ttl and authenticates the owner while unexpired', async () => {
    await fc.assert(
      fc.asyncProperty(
        seedUserArb,
        ttlArb,
        nowArb,
        fc.double({ min: 0, max: 0.999_999, noNaN: true }),
        async (user, ttlSeconds, now0, livePosition) => {
          const harness = createHarness([user], ttlSeconds, now0);

          const session = await harness.service.login(
            user.username,
            user.password,
          );

          // Session is bound to the owner with a unique id (Req 12.1).
          expect(session.userId).toBe(user.id);
          expect(session.id).toBe('sid-1');

          // expiresAt = createdAt + ttl, exactly (Req 12.1).
          const createdAtMs = Date.parse(session.createdAt);
          const expiresAtMs = Date.parse(session.expiresAt);
          expect(expiresAtMs - createdAtMs).toBe(ttlSeconds * 1000);

          // It was durably persisted (Req 12.2 supports 12.5).
          expect(harness.repo.sessions.get(session.id)).toEqual(session);

          // While now is strictly before expiresAt the request is authenticated
          // and yields the owner's user context (Req 12.5).
          const liveOffset = Math.floor(livePosition * ttlSeconds * 1000);
          harness.setNow(new Date(createdAtMs + liveOffset));

          const ctx = await harness.service.authenticateSession(session.id);
          expect(ctx).toEqual({
            actor: {
              id: user.id,
              displayName: user.displayName,
              type: 'user',
            },
            origin: 'UI',
          });
        },
      ),
      { numRuns: 200 },
    );
  });
});

// ---------------------------------------------------------------------------
// Req 12.3 — failed login (unknown username OR wrong password) throws an
// identical generic AUTH_FAILED error and creates no session.
// ---------------------------------------------------------------------------

describe('Property 23: Xác thực và quản lý phiên — generic login failure (Req 12.3)', () => {
  it('unknown username and wrong password both reject identically and create no session', async () => {
    await fc.assert(
      fc.asyncProperty(
        seedUserArb,
        textArb,
        textArb,
        ttlArb,
        nowArb,
        async (user, attemptPassword, attemptUsername, ttlSeconds, now0) => {
          // Constrain the attempts to be genuinely invalid.
          fc.pre(attemptPassword !== user.password); // wrong password
          fc.pre(attemptUsername !== user.username); // unknown username

          // --- wrong password against the existing user ---
          const wrongPwHarness = createHarness([user], ttlSeconds, now0);
          const wrongPwErr = await captureError(
            wrongPwHarness.service.login(user.username, attemptPassword),
          );
          expect(wrongPwErr).toBeInstanceOf(AppError);
          expect((wrongPwErr as AppError).code).toBe(ErrorCode.AUTH_FAILED);
          expect(wrongPwHarness.repo.sessions.size).toBe(0);

          // --- unknown username ---
          const unknownHarness = createHarness([user], ttlSeconds, now0);
          const unknownErr = await captureError(
            unknownHarness.service.login(attemptUsername, attemptPassword),
          );
          expect(unknownErr).toBeInstanceOf(AppError);
          expect((unknownErr as AppError).code).toBe(ErrorCode.AUTH_FAILED);
          expect(unknownHarness.repo.sessions.size).toBe(0);

          // The two failures are indistinguishable: identical generic message,
          // never revealing which field was wrong (Req 12.3).
          expect((unknownErr as AppError).message).toBe(
            (wrongPwErr as AppError).message,
          );
        },
      ),
      { numRuns: 200 },
    );
  });
});

// ---------------------------------------------------------------------------
// Req 12.6 — expired session OR unknown session id is treated as
// unauthenticated (AUTH_FAILED).
// ---------------------------------------------------------------------------

describe('Property 23: Xác thực và quản lý phiên — expired / unknown session (Req 12.6)', () => {
  it('rejects a session once now >= expiresAt', async () => {
    await fc.assert(
      fc.asyncProperty(
        seedUserArb,
        ttlArb,
        nowArb,
        fc.integer({ min: 0, max: 7 * 24 * 3600 * 1000 }),
        async (user, ttlSeconds, now0, expiredOffsetMs) => {
          const harness = createHarness([user], ttlSeconds, now0);
          const session = await harness.service.login(
            user.username,
            user.password,
          );

          // Advance the clock to exactly expiresAt or beyond — the boundary is
          // closed (expiresAt <= now ⇒ unauthenticated, Req 12.5/12.6).
          const expiresAtMs = Date.parse(session.expiresAt);
          harness.setNow(new Date(expiresAtMs + expiredOffsetMs));

          const err = await captureError(
            harness.service.authenticateSession(session.id),
          );
          expect(err).toBeInstanceOf(AppError);
          expect((err as AppError).code).toBe(ErrorCode.AUTH_FAILED);
        },
      ),
      { numRuns: 150 },
    );
  });

  it('rejects an unknown session id', async () => {
    await fc.assert(
      fc.asyncProperty(
        seedUserArb,
        ttlArb,
        nowArb,
        fc.string({ minLength: 1, maxLength: 40 }),
        async (user, ttlSeconds, now0, unknownSessionId) => {
          // Fresh harness with no sessions persisted, so any id is unknown.
          const harness = createHarness([user], ttlSeconds, now0);
          expect(harness.repo.sessions.has(unknownSessionId)).toBe(false);

          const err = await captureError(
            harness.service.authenticateSession(unknownSessionId),
          );
          expect(err).toBeInstanceOf(AppError);
          expect((err as AppError).code).toBe(ErrorCode.AUTH_FAILED);
        },
      ),
      { numRuns: 150 },
    );
  });
});
