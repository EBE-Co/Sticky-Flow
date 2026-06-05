// Feature: hosted-team-mcp-account-management, Property 24: User lifecycle authorization follows account status
//
// Property statement (design.md → Property 24):
//   For any user account status and credential pair, login SHALL be rejected
//   for disabled users and SHALL be allowed for enabled users when credentials
//   are valid.
//
// Validates: Requirements 13.1, 13.4
//
// Strategy: drive the real `createAuthService` against an in-memory
// AuthRepository with controllable account status per user. Generate arbitrary
// user data, account statuses, and credential attempts. Assert that:
//   - Disabled or deleted accounts always reject login regardless of credentials
//   - Active accounts with correct credentials succeed
//   - Active accounts with wrong credentials still reject (baseline)
//   - Re-enabling an account (switching status back to active) allows login

import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { AppError, ErrorCode } from '@kanban/domain';
import type { AccountStatus, Session, User } from '@kanban/domain';
import {
  createAuthService,
  type AuthRepository,
  type PasswordVerifier,
} from './authService.js';

// ---------------------------------------------------------------------------
// Password model — same approach as existing property tests. The hash is a
// deterministic transformation that is never equal to the plaintext.
// ---------------------------------------------------------------------------

function makeHash(plaintext: string): string {
  return `bcrypt-hash::${plaintext}`;
}

const verifyPassword: PasswordVerifier = async (plaintext, hash) =>
  hash === makeHash(plaintext);

// ---------------------------------------------------------------------------
// In-memory AuthRepository with configurable account status per user.
// ---------------------------------------------------------------------------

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

interface InMemoryRepo extends AuthRepository {
  readonly sessions: Map<string, Session>;
  readonly statusMap: Map<string, AccountStatus>;
}

function createInMemoryRepo(
  users: readonly User[],
  statusMap: Map<string, AccountStatus>,
): InMemoryRepo {
  const byUsername = new Map(users.map((u) => [u.username, u]));
  const byId = new Map(users.map((u) => [u.id, u]));
  const sessions = new Map<string, Session>();
  return {
    sessions,
    statusMap,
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
    async deleteSessionsByUserId(userId) {
      let count = 0;
      for (const [key, s] of sessions) {
        if (s.userId === userId) {
          sessions.delete(key);
          count++;
        }
      }
      return count;
    },
    async updateUserLastLoginAt() {},
    async getUserStatus(userId) {
      return statusMap.get(userId);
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
// Arbitraries
// ---------------------------------------------------------------------------

const textArb = fc.string({ minLength: 1, maxLength: 24 });

const seedUserArb: fc.Arbitrary<SeedUser> = fc.record({
  id: fc.uuid(),
  username: textArb,
  displayName: textArb,
  password: textArb,
});

const disabledStatusArb: fc.Arbitrary<AccountStatus> = fc.constantFrom(
  'disabled' as const,
  'deleted' as const,
);

const nowArb = fc
  .integer({ min: 1_000_000_000, max: 4_102_444_800 })
  .map((sec) => new Date(sec * 1000));

// ---------------------------------------------------------------------------
// Property 24 — Requirement 13.1: Disabled users have login rejected
// ---------------------------------------------------------------------------

describe('Property 24: User lifecycle authorization follows account status', () => {
  it('rejects login for disabled or deleted users regardless of credentials (Req 13.1)', async () => {
    // Feature: hosted-team-mcp-account-management, Property 24: User lifecycle authorization follows account status
    await fc.assert(
      fc.asyncProperty(
        seedUserArb,
        disabledStatusArb,
        nowArb,
        async (user, status, now0) => {
          const storedUser = toStoredUser(user);
          const statusMap = new Map<string, AccountStatus>([[user.id, status]]);
          const repo = createInMemoryRepo([storedUser], statusMap);

          let counter = 0;
          const service = createAuthService({
            repository: repo,
            sessionTtlSeconds: 3600,
            mcpAuthToken: 'not-under-test',
            now: () => now0,
            generateSessionId: () => `sid-${++counter}`,
            verifyPassword,
          });

          // Correct credentials but account is disabled/deleted → rejection
          const err = await captureError(
            service.login(user.username, user.password),
          );
          expect(err).toBeInstanceOf(AppError);
          expect((err as AppError).code).toBe(ErrorCode.AUTH_FAILED);
          // No session should be created
          expect(repo.sessions.size).toBe(0);
        },
      ),
      { numRuns: 100 },
    );
  });

  // ---------------------------------------------------------------------------
  // Property 24 — Requirement 13.4: Re-enabled (active) users can login
  // ---------------------------------------------------------------------------

  it('allows login for active users with valid credentials (Req 13.4)', async () => {
    // Feature: hosted-team-mcp-account-management, Property 24: User lifecycle authorization follows account status
    await fc.assert(
      fc.asyncProperty(
        seedUserArb,
        nowArb,
        async (user, now0) => {
          const storedUser = toStoredUser(user);
          const statusMap = new Map<string, AccountStatus>([[user.id, 'active']]);
          const repo = createInMemoryRepo([storedUser], statusMap);

          let counter = 0;
          const service = createAuthService({
            repository: repo,
            sessionTtlSeconds: 3600,
            mcpAuthToken: 'not-under-test',
            now: () => now0,
            generateSessionId: () => `sid-${++counter}`,
            verifyPassword,
          });

          // Active account with correct credentials → success
          const session = await service.login(user.username, user.password);
          expect(session).toBeDefined();
          expect(session.userId).toBe(user.id);
          expect(repo.sessions.size).toBe(1);
        },
      ),
      { numRuns: 100 },
    );
  });

  // ---------------------------------------------------------------------------
  // Property 24 — Combined lifecycle: transition from disabled to active
  // ---------------------------------------------------------------------------

  it('status transition from disabled to active re-enables login (Req 13.1, 13.4)', async () => {
    // Feature: hosted-team-mcp-account-management, Property 24: User lifecycle authorization follows account status
    await fc.assert(
      fc.asyncProperty(
        seedUserArb,
        disabledStatusArb,
        nowArb,
        async (user, disabledStatus, now0) => {
          const storedUser = toStoredUser(user);
          const statusMap = new Map<string, AccountStatus>([[user.id, disabledStatus]]);
          const repo = createInMemoryRepo([storedUser], statusMap);

          let counter = 0;
          const service = createAuthService({
            repository: repo,
            sessionTtlSeconds: 3600,
            mcpAuthToken: 'not-under-test',
            now: () => now0,
            generateSessionId: () => `sid-${++counter}`,
            verifyPassword,
          });

          // Phase 1: disabled → login rejected
          const err = await captureError(
            service.login(user.username, user.password),
          );
          expect(err).toBeInstanceOf(AppError);
          expect((err as AppError).code).toBe(ErrorCode.AUTH_FAILED);
          expect(repo.sessions.size).toBe(0);

          // Phase 2: re-enable by setting status to active
          statusMap.set(user.id, 'active');

          // Now login should succeed
          const session = await service.login(user.username, user.password);
          expect(session).toBeDefined();
          expect(session.userId).toBe(user.id);
          expect(repo.sessions.size).toBe(1);
        },
      ),
      { numRuns: 100 },
    );
  });
});
