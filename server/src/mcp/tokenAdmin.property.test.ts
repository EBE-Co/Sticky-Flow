// Feature: hosted-team-mcp-account-management, Property 23: Token administration validation reports missing fields
//
// Property statement (design.md → Property 23):
//   For any MCP token creation request, validation SHALL reject the request and
//   identify missing required fields unless display name, owner type, owner
//   identifier, and Token_Scope are all present.
//
// Validates: Requirements 11.2

import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { validateCreateTokenInput, type CreateTokenInput } from './tokenService.js';
import { isAppError, ErrorCode } from '@kanban/domain';
import type { OwnerType, TokenScope, PermissionKey } from '@kanban/domain';
import { PERMISSION_KEYS } from '@kanban/domain';

// ---------------------------------------------------------------------------
// Arbitraries
// ---------------------------------------------------------------------------

/** Valid non-empty display name. */
const validDisplayNameArb = fc.string({ minLength: 1, maxLength: 80 }).filter((s) => s.trim().length > 0);

/** Valid owner type. */
const validOwnerTypeArb: fc.Arbitrary<OwnerType> = fc.constantFrom<OwnerType>('user', 'agent');

/** Valid owner identifier (UUID). */
const validOwnerIdArb = fc.uuid();

/** Valid permission key. */
const validPermissionArb: fc.Arbitrary<PermissionKey> = fc.constantFrom(...PERMISSION_KEYS);

/** Valid token scope with at least one permission. */
const validScopeArb: fc.Arbitrary<TokenScope> = fc.record({
  projectIds: fc.array(fc.uuid(), { minLength: 0, maxLength: 5 }),
  permissions: fc.array(validPermissionArb, { minLength: 1, maxLength: PERMISSION_KEYS.length }),
});

/**
 * Valid scope for agent owners — must have at least one projectId (Req 9.5).
 * Used when the ownerType is known to be 'agent'.
 */
const validAgentScopeArb: fc.Arbitrary<TokenScope> = fc.record({
  projectIds: fc.array(fc.uuid(), { minLength: 1, maxLength: 5 }),
  permissions: fc.array(validPermissionArb, { minLength: 1, maxLength: PERMISSION_KEYS.length }),
});

/** An "empty-ish" value representing a missing or invalid field. */
const missingFieldArb: fc.Arbitrary<unknown> = fc.oneof(
  fc.constant(undefined),
  fc.constant(null),
  fc.constant(''),
  fc.constant('   '),
);

/** Invalid owner type values. */
const invalidOwnerTypeArb: fc.Arbitrary<unknown> = fc.oneof(
  fc.constant(undefined),
  fc.constant(null),
  fc.constant(''),
  fc.constant('invalid'),
  fc.constant(123),
);

/** Invalid or empty scope values. */
const invalidScopeArb: fc.Arbitrary<unknown> = fc.oneof(
  fc.constant(undefined),
  fc.constant(null),
  fc.constant({ projectIds: [], permissions: [] }),
  fc.constant({ permissions: [] }),
);

// ---------------------------------------------------------------------------
// Property: valid inputs are accepted
// ---------------------------------------------------------------------------

describe('Property 23: Token administration validation reports missing fields', () => {
  it('accepts fully valid token creation inputs with all required fields present', () => {
    fc.assert(
      fc.property(
        validDisplayNameArb,
        validOwnerTypeArb,
        validOwnerIdArb,
        validScopeArb,
        validAgentScopeArb,
        fc.option(fc.date().map((d) => d.toISOString()), { nil: null }),
        (displayName, ownerType, ownerId, userScope, agentScope, expiresAt) => {
          // Req 9.5: agent tokens must have at least one project in scope
          const scope = ownerType === 'agent' ? agentScope : userScope;
          const input: CreateTokenInput = {
            displayName,
            ownerType,
            ownerUserId: ownerType === 'user' ? ownerId : null,
            ownerAgentId: ownerType === 'agent' ? ownerId : null,
            scope,
            expiresAt,
          };

          const result = validateCreateTokenInput(input);

          expect(result.displayName).toBe(displayName.trim());
          expect(result.ownerType).toBe(ownerType);
          if (ownerType === 'user') {
            expect(result.ownerUserId).toBe(ownerId.trim());
            expect(result.ownerAgentId).toBeNull();
          } else {
            expect(result.ownerAgentId).toBe(ownerId.trim());
            expect(result.ownerUserId).toBeNull();
          }
          expect(result.scope.permissions.length).toBeGreaterThan(0);
        },
      ),
      { numRuns: 150 },
    );
  });

  // ---------------------------------------------------------------------------
  // Property: missing displayName is rejected and identified
  // ---------------------------------------------------------------------------

  it('rejects when displayName is missing or empty and identifies the displayName field', () => {
    fc.assert(
      fc.property(
        missingFieldArb,
        validOwnerTypeArb,
        validOwnerIdArb,
        validScopeArb,
        validAgentScopeArb,
        (displayName, ownerType, ownerId, userScope, agentScope) => {
          const scope = ownerType === 'agent' ? agentScope : userScope;
          const input: CreateTokenInput = {
            displayName: displayName as any,
            ownerType,
            ownerUserId: ownerType === 'user' ? ownerId : null,
            ownerAgentId: ownerType === 'agent' ? ownerId : null,
            scope,
          };

          try {
            validateCreateTokenInput(input);
            expect.fail('Expected validation to throw');
          } catch (err: unknown) {
            expect(isAppError(err)).toBe(true);
            if (isAppError(err)) {
              expect(err.code).toBe(ErrorCode.VALIDATION_ERROR);
              expect(err.message).toContain('displayName');
            }
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  // ---------------------------------------------------------------------------
  // Property: missing or invalid ownerType is rejected and identified
  // ---------------------------------------------------------------------------

  it('rejects when ownerType is missing or invalid and identifies the ownerType field', () => {
    fc.assert(
      fc.property(
        validDisplayNameArb,
        invalidOwnerTypeArb,
        validOwnerIdArb,
        validAgentScopeArb,
        (displayName, ownerType, ownerId, scope) => {
          const input: CreateTokenInput = {
            displayName,
            ownerType: ownerType as any,
            ownerUserId: ownerId,
            ownerAgentId: null,
            scope,
          };

          try {
            validateCreateTokenInput(input);
            expect.fail('Expected validation to throw');
          } catch (err: unknown) {
            expect(isAppError(err)).toBe(true);
            if (isAppError(err)) {
              expect(err.code).toBe(ErrorCode.VALIDATION_ERROR);
              expect(err.message).toContain('ownerType');
            }
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  // ---------------------------------------------------------------------------
  // Property: missing owner identifier is rejected and identified
  // ---------------------------------------------------------------------------

  it('rejects when owner identifier is missing and identifies the ownerIdentifier field', () => {
    fc.assert(
      fc.property(
        validDisplayNameArb,
        validOwnerTypeArb,
        validAgentScopeArb,
        (displayName, ownerType, scope) => {
          // Provide valid ownerType but no matching owner ID
          const input: CreateTokenInput = {
            displayName,
            ownerType,
            ownerUserId: ownerType === 'user' ? null : null,
            ownerAgentId: ownerType === 'agent' ? null : null,
            scope,
          };

          try {
            validateCreateTokenInput(input);
            expect.fail('Expected validation to throw');
          } catch (err: unknown) {
            expect(isAppError(err)).toBe(true);
            if (isAppError(err)) {
              expect(err.code).toBe(ErrorCode.VALIDATION_ERROR);
              expect(err.message).toContain('ownerIdentifier');
            }
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  // ---------------------------------------------------------------------------
  // Property: missing or empty scope is rejected and identified
  // ---------------------------------------------------------------------------

  it('rejects when scope is missing or has no permissions and identifies the scope field', () => {
    fc.assert(
      fc.property(
        validDisplayNameArb,
        validOwnerTypeArb,
        validOwnerIdArb,
        invalidScopeArb,
        (displayName, ownerType, ownerId, scope) => {
          const input: CreateTokenInput = {
            displayName,
            ownerType,
            ownerUserId: ownerType === 'user' ? ownerId : null,
            ownerAgentId: ownerType === 'agent' ? ownerId : null,
            scope: scope as any,
          };

          try {
            validateCreateTokenInput(input);
            expect.fail('Expected validation to throw');
          } catch (err: unknown) {
            expect(isAppError(err)).toBe(true);
            if (isAppError(err)) {
              expect(err.code).toBe(ErrorCode.VALIDATION_ERROR);
              expect(err.message).toContain('scope');
            }
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  // ---------------------------------------------------------------------------
  // Property: multiple missing fields are all identified in the error message
  // ---------------------------------------------------------------------------

  it('identifies all missing fields when multiple required fields are absent', () => {
    fc.assert(
      fc.property(
        fc.record({
          omitDisplayName: fc.boolean(),
          omitOwnerType: fc.boolean(),
          omitScope: fc.boolean(),
        }).filter((flags) =>
          // At least two fields must be missing for a "multiple" test
          Number(flags.omitDisplayName) + Number(flags.omitOwnerType) + Number(flags.omitScope) >= 2,
        ),
        validOwnerIdArb,
        (flags, ownerId) => {
          const input: CreateTokenInput = {
            displayName: flags.omitDisplayName ? null : 'Valid Name',
            ownerType: flags.omitOwnerType ? null : 'user',
            ownerUserId: flags.omitOwnerType ? null : ownerId,
            ownerAgentId: null,
            scope: flags.omitScope ? null : { projectIds: [], permissions: ['project:read'] },
          };

          try {
            validateCreateTokenInput(input);
            expect.fail('Expected validation to throw');
          } catch (err: unknown) {
            expect(isAppError(err)).toBe(true);
            if (isAppError(err)) {
              expect(err.code).toBe(ErrorCode.VALIDATION_ERROR);
              // Each omitted field should be identified in the message
              if (flags.omitDisplayName) {
                expect(err.message).toContain('displayName');
              }
              if (flags.omitOwnerType) {
                expect(err.message).toContain('ownerType');
              }
              if (flags.omitScope) {
                expect(err.message).toContain('scope');
              }
            }
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
