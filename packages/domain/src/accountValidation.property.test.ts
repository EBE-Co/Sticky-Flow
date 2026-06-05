// Feature: hosted-team-mcp-account-management, Property 25: Create-user validation reports missing or invalid password fields
//
// Property statement (design.md → Property 25):
//   For any create-user request and configured minimum password length,
//   validation SHALL reject the request with field-specific errors for each
//   missing username, email, display name, role, or initial password, and for
//   any initial password shorter than the configured minimum.
//
// Validates: Requirements 14.1, 14.2, 14.3

import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { validateCreateUserInput, DEFAULT_MIN_PASSWORD_LENGTH } from './accountValidation.js';
import { isAppError, ErrorCode } from './errors.js';

// ---------------------------------------------------------------------------
// Arbitraries
// ---------------------------------------------------------------------------

/** Non-empty trimmed string usable as a valid field value. */
const validStringArb = fc.string({ minLength: 1, maxLength: 60 }).filter((s) => s.trim().length > 0);

/** A valid email (contains '@'). */
const validEmailArb = fc.tuple(validStringArb, validStringArb).map(([local, domain]) => `${local}@${domain}`);

/** A minimum password length between 1 and 64. */
const minPasswordLengthArb = fc.integer({ min: 1, max: 64 });

/** A password that satisfies a given minimum length. */
function validPasswordArb(minLen: number): fc.Arbitrary<string> {
  return fc.string({ minLength: minLen, maxLength: Math.max(minLen, 128) }).filter((s) => s.length >= minLen);
}

/** An "empty-ish" value representing a missing or invalid required string field. */
const missingFieldArb: fc.Arbitrary<unknown> = fc.oneof(
  fc.constant(undefined),
  fc.constant(null),
  fc.constant(''),
  fc.constant('   '),
  fc.constant(123),
  fc.constant(false),
);

// ---------------------------------------------------------------------------
// Property: valid inputs are accepted
// ---------------------------------------------------------------------------

describe('Property 25: Create-user validation reports missing or invalid password fields', () => {
  it('accepts fully valid create-user inputs with password >= minPasswordLength', () => {
    fc.assert(
      fc.property(
        validStringArb,
        validEmailArb,
        validStringArb,
        validStringArb,
        minPasswordLengthArb,
        (username, email, displayName, role, minLen) => {
          const password = 'x'.repeat(minLen); // exactly at minimum
          const result = validateCreateUserInput(
            { username, email, displayName, role, password },
            minLen,
          );
          expect(result.username).toBe(username.trim());
          expect(result.email).toBe(email.trim().toLowerCase());
          expect(result.displayName).toBe(displayName.trim());
          expect(result.role).toBe(role.trim());
          expect(result.password).toBe(password);
        },
      ),
      { numRuns: 150 },
    );
  });

  // ---------------------------------------------------------------------------
  // Property: missing username is rejected and field is identified (Req 14.2)
  // ---------------------------------------------------------------------------

  it('rejects when username is missing or invalid and identifies the username field', () => {
    fc.assert(
      fc.property(
        missingFieldArb,
        validEmailArb,
        validStringArb,
        validStringArb,
        minPasswordLengthArb,
        (username, email, displayName, role, minLen) => {
          const password = 'x'.repeat(minLen);
          try {
            validateCreateUserInput({ username, email, displayName, role, password }, minLen);
            // Should not reach here
            expect.fail('Expected validation to throw');
          } catch (err: unknown) {
            expect(isAppError(err)).toBe(true);
            if (isAppError(err)) {
              expect(err.code).toBe(ErrorCode.VALIDATION_ERROR);
              expect(err.field).toBe('username');
            }
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  // ---------------------------------------------------------------------------
  // Property: missing email is rejected and field is identified (Req 14.2)
  // ---------------------------------------------------------------------------

  it('rejects when email is missing or invalid and identifies the email field', () => {
    fc.assert(
      fc.property(
        validStringArb,
        missingFieldArb,
        validStringArb,
        validStringArb,
        minPasswordLengthArb,
        (username, email, displayName, role, minLen) => {
          const password = 'x'.repeat(minLen);
          try {
            validateCreateUserInput({ username, email, displayName, role, password }, minLen);
            expect.fail('Expected validation to throw');
          } catch (err: unknown) {
            expect(isAppError(err)).toBe(true);
            if (isAppError(err)) {
              expect(err.code).toBe(ErrorCode.VALIDATION_ERROR);
              expect(err.field).toBe('email');
            }
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  // ---------------------------------------------------------------------------
  // Property: missing displayName is rejected and field is identified (Req 14.2)
  // ---------------------------------------------------------------------------

  it('rejects when displayName is missing or invalid and identifies the displayName field', () => {
    fc.assert(
      fc.property(
        validStringArb,
        validEmailArb,
        missingFieldArb,
        validStringArb,
        minPasswordLengthArb,
        (username, email, displayName, role, minLen) => {
          const password = 'x'.repeat(minLen);
          try {
            validateCreateUserInput({ username, email, displayName, role, password }, minLen);
            expect.fail('Expected validation to throw');
          } catch (err: unknown) {
            expect(isAppError(err)).toBe(true);
            if (isAppError(err)) {
              expect(err.code).toBe(ErrorCode.VALIDATION_ERROR);
              expect(err.field).toBe('displayName');
            }
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  // ---------------------------------------------------------------------------
  // Property: missing role is rejected and field is identified (Req 14.2)
  // ---------------------------------------------------------------------------

  it('rejects when role is missing or invalid and identifies the role field', () => {
    fc.assert(
      fc.property(
        validStringArb,
        validEmailArb,
        validStringArb,
        missingFieldArb,
        minPasswordLengthArb,
        (username, email, displayName, role, minLen) => {
          const password = 'x'.repeat(minLen);
          try {
            validateCreateUserInput({ username, email, displayName, role, password }, minLen);
            expect.fail('Expected validation to throw');
          } catch (err: unknown) {
            expect(isAppError(err)).toBe(true);
            if (isAppError(err)) {
              expect(err.code).toBe(ErrorCode.VALIDATION_ERROR);
              expect(err.field).toBe('role');
            }
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  // ---------------------------------------------------------------------------
  // Property: missing password is rejected and field is identified (Req 14.1, 14.2)
  // ---------------------------------------------------------------------------

  it('rejects when password is missing or empty and identifies the password field', () => {
    const missingPasswordArb: fc.Arbitrary<unknown> = fc.oneof(
      fc.constant(undefined),
      fc.constant(null),
      fc.constant(''),
      fc.constant(123),
      fc.constant(false),
    );

    fc.assert(
      fc.property(
        validStringArb,
        validEmailArb,
        validStringArb,
        validStringArb,
        missingPasswordArb,
        minPasswordLengthArb,
        (username, email, displayName, role, password, minLen) => {
          try {
            validateCreateUserInput({ username, email, displayName, role, password }, minLen);
            expect.fail('Expected validation to throw');
          } catch (err: unknown) {
            expect(isAppError(err)).toBe(true);
            if (isAppError(err)) {
              expect(err.code).toBe(ErrorCode.VALIDATION_ERROR);
              expect(err.field).toBe('password');
            }
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  // ---------------------------------------------------------------------------
  // Property: password shorter than configured minimum is rejected (Req 14.3)
  // ---------------------------------------------------------------------------

  it('rejects when password is shorter than the configured minimum length and identifies the password field', () => {
    fc.assert(
      fc.property(
        validStringArb,
        validEmailArb,
        validStringArb,
        validStringArb,
        fc.integer({ min: 2, max: 64 }),
        (username, email, displayName, role, minLen) => {
          // Generate a password that is at least 1 char but strictly less than minLen
          const shortPasswordLen = fc.sample(fc.integer({ min: 1, max: minLen - 1 }), 1)[0];
          const shortPassword = 'a'.repeat(shortPasswordLen);

          try {
            validateCreateUserInput({ username, email, displayName, role, password: shortPassword }, minLen);
            expect.fail('Expected validation to throw');
          } catch (err: unknown) {
            expect(isAppError(err)).toBe(true);
            if (isAppError(err)) {
              expect(err.code).toBe(ErrorCode.VALIDATION_ERROR);
              expect(err.field).toBe('password');
            }
          }
        },
      ),
      { numRuns: 150 },
    );
  });

  // ---------------------------------------------------------------------------
  // Property: password at exactly the minimum length is accepted (Req 14.3 boundary)
  // ---------------------------------------------------------------------------

  it('accepts password at exactly the configured minimum length', () => {
    fc.assert(
      fc.property(
        validStringArb,
        validEmailArb,
        validStringArb,
        validStringArb,
        minPasswordLengthArb,
        (username, email, displayName, role, minLen) => {
          const exactPassword = 'p'.repeat(minLen);
          const result = validateCreateUserInput(
            { username, email, displayName, role, password: exactPassword },
            minLen,
          );
          expect(result.password).toBe(exactPassword);
          expect(result.password.length).toBe(minLen);
        },
      ),
      { numRuns: 100 },
    );
  });
});
