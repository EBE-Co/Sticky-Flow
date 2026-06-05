// Feature: hosted-team-mcp-account-management, Property 26: Password change requires current password and valid new password
//
// Property statement (design.md → Property 26):
//   For any user password-change request, the Auth Service SHALL change the
//   password only when the current password is correct and the new password
//   satisfies password policy; otherwise it SHALL reject the request without
//   exposing plaintext password values.
//
// Validates: Requirements 14.5, 14.6
//
// Strategy: drive the real `createAuthService.changePassword` against an
// in-memory AuthRepository. The password verifier is a deterministic stub so
// tests run fast. fast-check generates arbitrary users, password lengths,
// correct/incorrect current passwords, and new passwords of varying lengths
// to exercise the password change decision logic across many inputs.

import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { AppError, ErrorCode } from '@kanban/domain';
import type { OperationContext, Session, User } from '@kanban/domain';
import {
  createAuthService,
  type AuthRepository,
  type PasswordVerifier,
} from './authService.js';

// ---------------------------------------------------------------------------
// Password model — deterministic hash/verify for property testing.
// ---------------------------------------------------------------------------

function makeHash(plaintext: string): string {
  return `bcrypt-hash::${plaintext}`;
}

const verifyPassword: PasswordVerifier = async (plaintext, hash) =>
  hash === makeHash(plaintext);

// ---------------------------------------------------------------------------
// In-memory AuthRepository with tracking of mutations.
// ---------------------------------------------------------------------------

interface InMemoryRepo extends AuthRepository {
  readonly users: Map<string, User>;
  readonly sessions: Map<string, Session>;
  passwordHashUpdates: Array<{ userId: string; passwordHash: string }>;
  sessionsInvalidated: string[];
}

function createInMemoryRepo(users: User[]): InMemoryRepo {
  const userMap = new Map(users.map((u) => [u.id, u]));
  const sessions = new Map<string, Session>();
  const passwordHashUpdates: Array<{ userId: string; passwordHash: string }> = [];
  const sessionsInvalidated: string[] = [];

  return {
    users: userMap,
    sessions,
    passwordHashUpdates,
    sessionsInvalidated,
    async findUserByUsername(username) {
      for (const u of userMap.values()) {
        if (u.username === username) return u;
      }
      return undefined;
    },
    async findUserById(id) {
      return userMap.get(id);
    },
    async createSession(session) {
      sessions.set(session.id, session);
    },
    async findSessionById(id) {
      return sessions.get(id);
    },
    async deleteSession(id) {
      sessions.delete(id);
    },
    async deleteSessionsByUserId(userId) {
      sessionsInvalidated.push(userId);
      return 0;
    },
    async updateUserPasswordHash(userId, passwordHash) {
      passwordHashUpdates.push({ userId, passwordHash });
      const user = userMap.get(userId);
      if (user) {
        userMap.set(userId, { ...user, passwordHash });
      }
    },
    async getUserStatus(userId) {
      const user = userMap.get(userId);
      return user ? 'active' : undefined;
    },
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeActorContext(userId: string, displayName: string): OperationContext {
  return {
    actor: { id: userId, displayName, type: 'user' },
    origin: 'UI',
  };
}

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

/** Non-empty text for usernames, display names, passwords. */
const textArb = fc.string({ minLength: 1, maxLength: 30 });

/** Password of exactly the right length for testing boundary conditions. */
const passwordArb = (minLen: number) =>
  fc.string({ minLength: minLen, maxLength: Math.max(minLen, 60) });

/** A password shorter than minLen (for policy-failure testing). */
const shortPasswordArb = (minLen: number) =>
  minLen <= 1
    ? fc.constant('')
    : fc.string({ minLength: 0, maxLength: minLen - 1 });

/** Minimum password length configuration (realistic range). */
const minPasswordLengthArb = fc.integer({ min: 1, max: 32 });

// ---------------------------------------------------------------------------
// Property 26: Password change requires current password and valid new password
// ---------------------------------------------------------------------------

describe('Property 26: Password change requires current password and valid new password', () => {
  // Feature: hosted-team-mcp-account-management, Property 26: Password change requires current password and valid new password

  it('changes password only when current password is correct AND new password meets policy', async () => {
    await fc.assert(
      fc.asyncProperty(
        textArb,
        textArb,
        textArb,
        minPasswordLengthArb,
        async (userId, displayName, currentPassword, minPasswordLength) => {
          const user: User = {
            id: userId,
            username: `user_${userId}`,
            displayName,
            passwordHash: makeHash(currentPassword),
          };
          const repo = createInMemoryRepo([user]);
          const service = createAuthService({
            repository: repo,
            sessionTtlSeconds: 3600,
            mcpAuthToken: 'not-under-test',
            verifyPassword,
            minPasswordLength,
            bcryptRounds: 4,
          });
          const actor = makeActorContext(userId, displayName);

          // Generate a valid new password (meets minimum length)
          const newPassword = 'x'.repeat(minPasswordLength);

          await service.changePassword(actor, {
            currentPassword,
            newPassword,
          });

          // Password hash was updated (Req 14.5)
          expect(repo.passwordHashUpdates.length).toBe(1);
          expect(repo.passwordHashUpdates[0].userId).toBe(userId);
          // The stored hash is not the plaintext (Req 14.6)
          expect(repo.passwordHashUpdates[0].passwordHash).not.toBe(newPassword);
          // Sessions were invalidated
          expect(repo.sessionsInvalidated).toContain(userId);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('rejects password change when current password is incorrect — no state change', async () => {
    await fc.assert(
      fc.asyncProperty(
        textArb,
        textArb,
        textArb,
        textArb,
        minPasswordLengthArb,
        async (userId, displayName, currentPassword, wrongPassword, minPasswordLength) => {
          // Ensure the wrong password is actually wrong
          fc.pre(wrongPassword !== currentPassword);

          const user: User = {
            id: userId,
            username: `user_${userId}`,
            displayName,
            passwordHash: makeHash(currentPassword),
          };
          const repo = createInMemoryRepo([user]);
          const service = createAuthService({
            repository: repo,
            sessionTtlSeconds: 3600,
            mcpAuthToken: 'not-under-test',
            verifyPassword,
            minPasswordLength,
            bcryptRounds: 4,
          });
          const actor = makeActorContext(userId, displayName);

          const newPassword = 'x'.repeat(minPasswordLength);
          const err = await captureError(
            service.changePassword(actor, {
              currentPassword: wrongPassword,
              newPassword,
            }),
          );

          // Must reject (Req 14.5)
          expect(err).toBeInstanceOf(AppError);
          expect((err as AppError).code).toBe(ErrorCode.AUTH_FAILED);
          // No password hash update occurred
          expect(repo.passwordHashUpdates.length).toBe(0);
          // No sessions invalidated
          expect(repo.sessionsInvalidated.length).toBe(0);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('rejects password change when new password is below minimum length — no state change', async () => {
    await fc.assert(
      fc.asyncProperty(
        textArb,
        textArb,
        textArb,
        fc.integer({ min: 2, max: 32 }),
        async (userId, displayName, currentPassword, minPasswordLength) => {
          const user: User = {
            id: userId,
            username: `user_${userId}`,
            displayName,
            passwordHash: makeHash(currentPassword),
          };
          const repo = createInMemoryRepo([user]);
          const service = createAuthService({
            repository: repo,
            sessionTtlSeconds: 3600,
            mcpAuthToken: 'not-under-test',
            verifyPassword,
            minPasswordLength,
            bcryptRounds: 4,
          });
          const actor = makeActorContext(userId, displayName);

          // Generate a new password that's too short
          const tooShort = 'a'.repeat(minPasswordLength - 1);
          const err = await captureError(
            service.changePassword(actor, {
              currentPassword,
              newPassword: tooShort,
            }),
          );

          // Must reject with a validation error identifying the password field (Req 14.6)
          expect(err).toBeInstanceOf(AppError);
          expect((err as AppError).code).toBe(ErrorCode.VALIDATION_ERROR);
          expect((err as AppError).field).toBe('newPassword');
          // No password hash update occurred
          expect(repo.passwordHashUpdates.length).toBe(0);
          // No sessions invalidated
          expect(repo.sessionsInvalidated.length).toBe(0);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('error messages from rejected password changes never contain plaintext passwords', async () => {
    await fc.assert(
      fc.asyncProperty(
        textArb,
        textArb,
        textArb,
        textArb,
        fc.integer({ min: 2, max: 32 }),
        async (userId, displayName, currentPassword, wrongPassword, minPasswordLength) => {
          fc.pre(wrongPassword !== currentPassword);
          // Ensure both passwords are non-trivial so we can check for absence
          fc.pre(currentPassword.length >= 2);
          fc.pre(wrongPassword.length >= 2);

          const user: User = {
            id: userId,
            username: `user_${userId}`,
            displayName,
            passwordHash: makeHash(currentPassword),
          };
          const repo = createInMemoryRepo([user]);
          const service = createAuthService({
            repository: repo,
            sessionTtlSeconds: 3600,
            mcpAuthToken: 'not-under-test',
            verifyPassword,
            minPasswordLength,
            bcryptRounds: 4,
          });
          const actor = makeActorContext(userId, displayName);

          // Incorrect current password scenario
          const newPassword = 'x'.repeat(minPasswordLength);
          const err = await captureError(
            service.changePassword(actor, {
              currentPassword: wrongPassword,
              newPassword,
            }),
          );

          expect(err).toBeInstanceOf(AppError);
          const errMsg = (err as AppError).message;
          // Error message must never contain the submitted passwords (Req 14.6)
          expect(errMsg).not.toContain(wrongPassword);
          expect(errMsg).not.toContain(newPassword);
          expect(errMsg).not.toContain(currentPassword);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('rejects password change from non-user actors (agents cannot change passwords)', async () => {
    await fc.assert(
      fc.asyncProperty(
        textArb,
        textArb,
        fc.integer({ min: 1, max: 32 }),
        async (agentId, agentName, minPasswordLength) => {
          const repo = createInMemoryRepo([]);
          const service = createAuthService({
            repository: repo,
            sessionTtlSeconds: 3600,
            mcpAuthToken: 'not-under-test',
            verifyPassword,
            minPasswordLength,
            bcryptRounds: 4,
          });
          const agentActor: OperationContext = {
            actor: { id: agentId, displayName: agentName, type: 'agent' },
            origin: 'MCP',
          };

          const newPassword = 'x'.repeat(minPasswordLength);
          const err = await captureError(
            service.changePassword(agentActor, {
              currentPassword: 'anything',
              newPassword,
            }),
          );

          expect(err).toBeInstanceOf(AppError);
          expect((err as AppError).code).toBe(ErrorCode.AUTH_FAILED);
          expect(repo.passwordHashUpdates.length).toBe(0);
        },
      ),
      { numRuns: 100 },
    );
  });
});
