// Feature: hosted-team-mcp-account-management, Property 12: Duplicate account fields are identified
//
// Property statement (design.md → Property 12):
//   For any create or update user request and any existing user set, if the
//   requested username or email duplicates another user, the Account Management
//   API SHALL reject the request and identify each duplicated field.
//
// Validates: Requirements 6.7

import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { assertUniqueAccountFields, type DuplicateAccountFieldsInput } from './accountValidation.js';
import { ErrorCode, isAppError } from './errors.js';

/**
 * Arbitrary: generates a minimal user record with id, username, and email.
 */
const userRecordArb = fc.record({
  id: fc.uuid(),
  username: fc.string({ minLength: 1, maxLength: 30 }).map((s) => s.trim() || 'user'),
  email: fc.string({ minLength: 1, maxLength: 30 }).map((s) => {
    const trimmed = s.trim() || 'u';
    return trimmed.includes('@') ? trimmed : `${trimmed}@example.com`;
  }),
});

/**
 * Arbitrary: generates a list of existing users with unique ids.
 */
const existingUsersArb = fc.array(userRecordArb, { minLength: 1, maxLength: 10 }).map((users) => {
  // Ensure unique ids
  const seen = new Set<string>();
  return users.filter((u) => {
    if (seen.has(u.id)) return false;
    seen.add(u.id);
    return true;
  });
});

describe('Duplicate account fields — Property 12: Duplicate account fields are identified', () => {
  it('rejects and identifies username when it duplicates an existing user (case-insensitive)', () => {
    fc.assert(
      fc.property(existingUsersArb, fc.uuid(), (users, requestUserId) => {
        // Pick a random existing user's username and vary its case
        const target = users[0];
        const duplicateUsername = target.username.toUpperCase();
        // Ensure we aren't testing against the same user (exclude scenario)
        fc.pre(requestUserId !== target.id);

        const input: DuplicateAccountFieldsInput = {
          users,
          username: duplicateUsername,
          excludeUserId: requestUserId,
        };

        try {
          assertUniqueAccountFields(input);
          // If no throw, it means the username didn't match (e.g., trimming made them different)
          // This is acceptable if the normalized forms truly differ
          expect(target.username.trim().toLowerCase()).not.toBe(duplicateUsername.trim().toLowerCase());
        } catch (err) {
          expect(isAppError(err)).toBe(true);
          if (isAppError(err)) {
            expect(err.code).toBe(ErrorCode.DUPLICATE_NAME);
            expect(err.field).toContain('username');
          }
        }
      }),
      { numRuns: 150 },
    );
  });

  it('rejects and identifies email when it duplicates an existing user (case-insensitive)', () => {
    fc.assert(
      fc.property(existingUsersArb, fc.uuid(), (users, requestUserId) => {
        const target = users[0];
        const duplicateEmail = target.email.toUpperCase();
        fc.pre(requestUserId !== target.id);

        const input: DuplicateAccountFieldsInput = {
          users,
          email: duplicateEmail,
          excludeUserId: requestUserId,
        };

        try {
          assertUniqueAccountFields(input);
          expect(target.email.trim().toLowerCase()).not.toBe(duplicateEmail.trim().toLowerCase());
        } catch (err) {
          expect(isAppError(err)).toBe(true);
          if (isAppError(err)) {
            expect(err.code).toBe(ErrorCode.DUPLICATE_NAME);
            expect(err.field).toContain('email');
          }
        }
      }),
      { numRuns: 150 },
    );
  });

  it('rejects and identifies both fields when username AND email both duplicate', () => {
    fc.assert(
      fc.property(existingUsersArb, fc.uuid(), (users, requestUserId) => {
        const target = users[0];
        fc.pre(requestUserId !== target.id);

        const input: DuplicateAccountFieldsInput = {
          users,
          username: target.username,
          email: target.email,
          excludeUserId: requestUserId,
        };

        try {
          assertUniqueAccountFields(input);
          // Both didn't match — only valid if normalization makes them differ
          const usernameMatch = target.username.trim().toLowerCase() === target.username.trim().toLowerCase();
          const emailMatch = target.email.trim().toLowerCase() === target.email.trim().toLowerCase();
          // If we get here, at least one didn't match after normalization
          expect(usernameMatch && emailMatch).toBe(false);
        } catch (err) {
          expect(isAppError(err)).toBe(true);
          if (isAppError(err)) {
            expect(err.code).toBe(ErrorCode.DUPLICATE_NAME);
            // The field should contain both "email" and "username"
            expect(err.field).toContain('email');
            expect(err.field).toContain('username');
          }
        }
      }),
      { numRuns: 150 },
    );
  });

  it('accepts when username and email do not duplicate any existing user', () => {
    fc.assert(
      fc.property(
        existingUsersArb,
        fc.uuid(),
        fc.string({ minLength: 1, maxLength: 20 }),
        fc.string({ minLength: 1, maxLength: 20 }),
        (users, requestUserId, rawUsername, rawEmailLocal) => {
          // Generate values that are guaranteed unique
          const uniqueSuffix = `_unique_${Date.now()}`;
          const username = (rawUsername.trim() || 'newuser') + uniqueSuffix;
          const email = `${(rawEmailLocal.trim() || 'new')}${uniqueSuffix}@unique-domain.test`;

          // Precondition: the generated username/email must not collide
          const normalizedUsername = username.trim().toLowerCase();
          const normalizedEmail = email.trim().toLowerCase();
          const hasCollision = users.some(
            (u) =>
              (u.id !== requestUserId &&
                (u.username.trim().toLowerCase() === normalizedUsername ||
                  u.email.trim().toLowerCase() === normalizedEmail)),
          );
          fc.pre(!hasCollision);

          const input: DuplicateAccountFieldsInput = {
            users,
            username,
            email,
            excludeUserId: requestUserId,
          };

          // Should not throw
          expect(() => assertUniqueAccountFields(input)).not.toThrow();
        },
      ),
      { numRuns: 150 },
    );
  });

  it('allows duplicate fields when excludeUserId matches the conflicting user (self-update)', () => {
    fc.assert(
      fc.property(existingUsersArb, (users) => {
        // Simulate a user updating themselves — their own username/email should not count as duplicate
        const target = users[0];

        const input: DuplicateAccountFieldsInput = {
          users,
          username: target.username,
          email: target.email,
          excludeUserId: target.id,
        };

        // Check if any OTHER user has the same username/email
        const otherConflict = users.some(
          (u) =>
            u.id !== target.id &&
            (u.username.trim().toLowerCase() === target.username.trim().toLowerCase() ||
              u.email.trim().toLowerCase() === target.email.trim().toLowerCase()),
        );

        if (otherConflict) {
          expect(() => assertUniqueAccountFields(input)).toThrow();
        } else {
          expect(() => assertUniqueAccountFields(input)).not.toThrow();
        }
      }),
      { numRuns: 150 },
    );
  });
});
