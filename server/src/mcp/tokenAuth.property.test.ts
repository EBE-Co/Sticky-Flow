// Feature: hosted-team-mcp-account-management, Property 8: Expired or revoked tokens cannot authenticate
//
// Property statement (design.md → Property 8):
//   For any MCP token, current UTC time, and revoked status, MCP authentication
//   SHALL succeed only when the token hash matches, the token is not revoked,
//   the token is not expired, and the owner is active.
//
// Validates: Requirements 4.5, 13.3
//
// Strategy: exercise the pure `authenticateToken` function with arbitrary
// combinations of token state (revoked, expired, valid), owner account status,
// and current time. Assert that:
//   - Revoked tokens always reject authentication (Req 4.5)
//   - Expired tokens always reject authentication (Req 4.5)
//   - Tokens with inactive owners always reject authentication (Req 13.3)
//   - Only non-revoked, non-expired tokens with active owners succeed

import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import type { McpToken, OwnerType, PermissionKey, TokenScope, AccountStatus } from '@kanban/domain';
import { AppError, ErrorCode } from '@kanban/domain';
import { authenticateToken } from './tokenService.js';

// ---------------------------------------------------------------------------
// Arbitraries
// ---------------------------------------------------------------------------

const ownerTypeArb: fc.Arbitrary<OwnerType> = fc.constantFrom('user', 'agent');

const permissionKeyArb: fc.Arbitrary<PermissionKey> = fc.constantFrom(
  'project:read',
  'task:write',
  'project:manage',
  'user:manage',
  'mcp_token:manage',
  'audit_log:view',
  'system:admin',
);

const tokenScopeArb: fc.Arbitrary<TokenScope> = fc.record({
  projectIds: fc.array(fc.uuid(), { minLength: 0, maxLength: 5 }),
  permissions: fc.array(permissionKeyArb, { minLength: 1, maxLength: 4 }),
});

/** Generates a base McpToken that is valid (not revoked, not expired, active owner). */
const baseTokenArb: fc.Arbitrary<McpToken> = fc.record({
  id: fc.uuid(),
  tokenHash: fc.hexaString({ minLength: 64, maxLength: 64 }),
  displayName: fc.string({ minLength: 1, maxLength: 40 }),
  ownerType: ownerTypeArb,
  scope: tokenScopeArb,
  createdAt: fc.date({ min: new Date('2020-01-01'), max: new Date('2024-01-01') })
    .map((d) => d.toISOString()),
}).chain((base) => {
  const ownerUserId = base.ownerType === 'user' ? fc.uuid() : fc.constant(null);
  const ownerAgentId = base.ownerType === 'agent' ? fc.uuid() : fc.constant(null);
  return fc.record({
    ownerUserId,
    ownerAgentId,
  }).map(({ ownerUserId: uid, ownerAgentId: aid }) => ({
    ...base,
    ownerUserId: uid,
    ownerAgentId: aid,
    expiresAt: null as string | null,
    revokedAt: null as string | null,
    revokedBy: null as string | null,
    lastUsedAt: null as string | null,
  }));
});

/** Arbitrary for a timestamp in the past relative to a reference time. */
function pastDateArb(referenceMs: number): fc.Arbitrary<string> {
  return fc.integer({ min: 1, max: Math.max(1, referenceMs - 1) })
    .map((ms) => new Date(ms).toISOString());
}

/** Arbitrary for a timestamp in the future relative to a reference time. */
function futureDateArb(referenceMs: number): fc.Arbitrary<string> {
  return fc.integer({ min: referenceMs + 1000, max: referenceMs + 365 * 24 * 3600 * 1000 })
    .map((ms) => new Date(ms).toISOString());
}

const nowArb: fc.Arbitrary<Date> = fc.date({
  min: new Date('2023-01-01'),
  max: new Date('2026-01-01'),
});

const inactiveStatusArb: fc.Arbitrary<AccountStatus> = fc.constantFrom('disabled', 'deleted');

// ---------------------------------------------------------------------------
// Helper: capture auth error
// ---------------------------------------------------------------------------

function captureAuthError(fn: () => McpToken): AppError | undefined {
  try {
    fn();
    return undefined;
  } catch (e) {
    if (e instanceof AppError) return e;
    throw e;
  }
}

// ---------------------------------------------------------------------------
// Property 8 — Tests
// ---------------------------------------------------------------------------

describe('Property 8: Expired or revoked tokens cannot authenticate', () => {
  it('revoked tokens always reject authentication (Req 4.5)', () => {
    // Feature: hosted-team-mcp-account-management, Property 8: Expired or revoked tokens cannot authenticate
    fc.assert(
      fc.property(
        baseTokenArb,
        nowArb,
        fc.date({ min: new Date('2020-01-01'), max: new Date('2025-01-01') }).map((d) => d.toISOString()),
        fc.uuid(),
        (token, now, revokedAt, revokedBy) => {
          const revokedToken: McpToken = {
            ...token,
            revokedAt,
            revokedBy,
          };

          const err = captureAuthError(() =>
            authenticateToken({
              plaintext: 'sftkn_test',
              storedToken: revokedToken,
              now,
              ownerStatus: 'active',
            }),
          );

          expect(err).toBeInstanceOf(AppError);
          expect(err!.code).toBe(ErrorCode.AUTH_FAILED);
        },
      ),
      { numRuns: 150 },
    );
  });

  it('expired tokens always reject authentication (Req 4.5)', () => {
    // Feature: hosted-team-mcp-account-management, Property 8: Expired or revoked tokens cannot authenticate
    fc.assert(
      fc.property(
        baseTokenArb,
        nowArb,
        (token, now) => {
          // Ensure the token is expired: expiresAt is before or equal to now
          const expiredMs = now.getTime() - fc.sample(fc.integer({ min: 1, max: 365 * 24 * 3600 * 1000 }), 1)[0];
          const expiredToken: McpToken = {
            ...token,
            expiresAt: new Date(expiredMs).toISOString(),
            revokedAt: null,
            revokedBy: null,
          };

          const err = captureAuthError(() =>
            authenticateToken({
              plaintext: 'sftkn_test',
              storedToken: expiredToken,
              now,
              ownerStatus: 'active',
            }),
          );

          expect(err).toBeInstanceOf(AppError);
          expect(err!.code).toBe(ErrorCode.AUTH_FAILED);
        },
      ),
      { numRuns: 150 },
    );
  });

  it('tokens with inactive (disabled/deleted) owners reject authentication (Req 13.3)', () => {
    // Feature: hosted-team-mcp-account-management, Property 8: Expired or revoked tokens cannot authenticate
    fc.assert(
      fc.property(
        baseTokenArb,
        nowArb,
        inactiveStatusArb,
        (token, now, ownerStatus) => {
          // Token is valid (not revoked, not expired) but owner is inactive
          const validToken: McpToken = {
            ...token,
            revokedAt: null,
            revokedBy: null,
            expiresAt: null, // no expiration
          };

          const err = captureAuthError(() =>
            authenticateToken({
              plaintext: 'sftkn_test',
              storedToken: validToken,
              now,
              ownerStatus,
            }),
          );

          expect(err).toBeInstanceOf(AppError);
          expect(err!.code).toBe(ErrorCode.AUTH_FAILED);
        },
      ),
      { numRuns: 150 },
    );
  });

  it('non-revoked, non-expired tokens with active owners succeed authentication', () => {
    // Feature: hosted-team-mcp-account-management, Property 8: Expired or revoked tokens cannot authenticate
    fc.assert(
      fc.property(
        baseTokenArb,
        nowArb,
        (token, now) => {
          // Ensure token is not expired: set expiresAt to future or null
          const validToken: McpToken = {
            ...token,
            revokedAt: null,
            revokedBy: null,
            expiresAt: null, // no expiration = always valid
          };

          const result = authenticateToken({
            plaintext: 'sftkn_test',
            storedToken: validToken,
            now,
            ownerStatus: 'active',
          });

          expect(result.id).toBe(token.id);
        },
      ),
      { numRuns: 150 },
    );
  });

  it('non-revoked tokens with future expiration and active owners succeed', () => {
    // Feature: hosted-team-mcp-account-management, Property 8: Expired or revoked tokens cannot authenticate
    fc.assert(
      fc.property(
        baseTokenArb,
        nowArb,
        (token, now) => {
          // expiresAt is strictly in the future
          const futureMs = now.getTime() + 1000 + Math.floor(Math.random() * 365 * 24 * 3600 * 1000);
          const validToken: McpToken = {
            ...token,
            revokedAt: null,
            revokedBy: null,
            expiresAt: new Date(futureMs).toISOString(),
          };

          const result = authenticateToken({
            plaintext: 'sftkn_test',
            storedToken: validToken,
            now,
            ownerStatus: 'active',
          });

          expect(result.id).toBe(token.id);
        },
      ),
      { numRuns: 150 },
    );
  });

  it('authentication succeeds IFF token is not revoked AND not expired AND owner is active', () => {
    // Feature: hosted-team-mcp-account-management, Property 8: Expired or revoked tokens cannot authenticate
    //
    // Comprehensive property: generate all combinations and verify the bi-conditional
    fc.assert(
      fc.property(
        baseTokenArb,
        nowArb,
        fc.boolean(), // isRevoked
        fc.boolean(), // isExpired (when expiresAt is set)
        fc.boolean(), // hasExpiration
        fc.constantFrom<AccountStatus>('active', 'disabled', 'deleted'),
        (token, now, isRevoked, isExpired, hasExpiration, ownerStatus) => {
          let expiresAt: string | null = null;
          if (hasExpiration) {
            if (isExpired) {
              // Set expiry in the past
              const pastMs = now.getTime() - 1000 - Math.floor(Math.random() * 30 * 24 * 3600 * 1000);
              expiresAt = new Date(Math.max(0, pastMs)).toISOString();
            } else {
              // Set expiry in the future
              const futureMs = now.getTime() + 1000 + Math.floor(Math.random() * 30 * 24 * 3600 * 1000);
              expiresAt = new Date(futureMs).toISOString();
            }
          }

          const testToken: McpToken = {
            ...token,
            revokedAt: isRevoked ? '2023-06-01T00:00:00Z' : null,
            revokedBy: isRevoked ? 'admin' : null,
            expiresAt,
          };

          const shouldSucceed = !isRevoked && !(hasExpiration && isExpired) && ownerStatus === 'active';

          const err = captureAuthError(() =>
            authenticateToken({
              plaintext: 'sftkn_test',
              storedToken: testToken,
              now,
              ownerStatus,
            }),
          );

          if (shouldSucceed) {
            expect(err).toBeUndefined();
          } else {
            expect(err).toBeInstanceOf(AppError);
            expect(err!.code).toBe(ErrorCode.AUTH_FAILED);
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});
