// Feature: hosted-team-mcp-account-management, Property 6: MCP token owner is exactly one identity
//
// Property statement (design.md → Property 6):
//   For any MCP token creation or update input, token validation SHALL accept
//   the input only when exactly one User owner or exactly one AI_Agent owner is
//   specified.
//
// Validates: Requirements 4.1

import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { createMcpTokenMetadata, normalizeTokenScope, validateMcpTokenOwner } from './mcpToken.js';
import { PERMISSION_KEYS, type OwnerType, type PermissionKey, type TokenScope } from './types.js';

const ownerTypeArb: fc.Arbitrary<OwnerType | null | undefined> = fc.option(
  fc.constantFrom<OwnerType>('user', 'agent'),
  { nil: undefined },
);

const ownerIdArb: fc.Arbitrary<string | null | undefined> = fc.option(
  fc.uuid(),
  { nil: undefined },
);

function hasOwner(ownerId: string | null | undefined): boolean {
  return ownerId !== null && ownerId !== undefined;
}

describe('MCP token owner validation — Property 6: exactly one identity', () => {
  it('accepts only inputs with exactly one owner matching its owner type', () => {
    fc.assert(
      fc.property(
        fc.record({
          ownerType: ownerTypeArb,
          ownerUserId: ownerIdArb,
          ownerAgentId: ownerIdArb,
        }),
        (input) => {
          const userOwnerCount = Number(hasOwner(input.ownerUserId));
          const agentOwnerCount = Number(hasOwner(input.ownerAgentId));
          const exactlyOneOwner = userOwnerCount + agentOwnerCount === 1;
          const ownerTypeMatches =
            input.ownerType === undefined ||
            input.ownerType === null ||
            (input.ownerType === 'user' && hasOwner(input.ownerUserId)) ||
            (input.ownerType === 'agent' && hasOwner(input.ownerAgentId));

          const result = validateMcpTokenOwner(input);

          expect(result.accepted).toBe(exactlyOneOwner && ownerTypeMatches);
        },
      ),
      { numRuns: 200 },
    );
  });
});

const permissionKeyArb: fc.Arbitrary<PermissionKey> = fc.constantFrom(...PERMISSION_KEYS);

const tokenScopeArb: fc.Arbitrary<TokenScope> = fc.record({
  projectIds: fc.array(fc.uuid(), { minLength: 0, maxLength: 12 }),
  permissions: fc.array(permissionKeyArb, { minLength: 0, maxLength: PERMISSION_KEYS.length * 2 }),
});

const validTokenCreationArb = fc.record({
  id: fc.uuid(),
  tokenHash: fc.string({ minLength: 16, maxLength: 128 }),
  displayName: fc.string({ minLength: 1, maxLength: 80 }),
  ownerType: fc.constantFrom<OwnerType>('user', 'agent'),
  ownerId: fc.uuid(),
  scope: tokenScopeArb,
  createdAt: fc.date().map((date) => date.toISOString()),
  expiresAt: fc.option(fc.date().map((date) => date.toISOString()), { nil: null }),
});

describe('MCP token metadata creation — Property 7: complete unique metadata', () => {
  it('persists complete metadata with unique identifiers and normalized scopes for all valid create requests', () => {
    // Feature: hosted-team-mcp-account-management, Property 7: Created MCP tokens have complete unique metadata
    fc.assert(
      fc.property(fc.array(validTokenCreationArb, { minLength: 1, maxLength: 50 }), (requests) => {
        const seenIds = new Set<string>();

        for (const request of requests) {
          fc.pre(!seenIds.has(request.id));
          seenIds.add(request.id);

          const token = createMcpTokenMetadata({
            id: request.id,
            tokenHash: request.tokenHash,
            displayName: request.displayName,
            ownerType: request.ownerType,
            ownerUserId: request.ownerType === 'user' ? request.ownerId : null,
            ownerAgentId: request.ownerType === 'agent' ? request.ownerId : null,
            scope: request.scope,
            createdAt: request.createdAt,
            expiresAt: request.expiresAt,
          });

          expect(token.id).toBe(request.id);
          expect(token.id).not.toHaveLength(0);
          expect(token.displayName).toBe(request.displayName);
          expect(token.ownerType).toBe(request.ownerType);
          expect(token.ownerUserId).toBe(request.ownerType === 'user' ? request.ownerId : null);
          expect(token.ownerAgentId).toBe(request.ownerType === 'agent' ? request.ownerId : null);
          expect(token.scope).toEqual(normalizeTokenScope(request.scope));
          expect(token.createdAt).toBe(request.createdAt);
          expect(token.expiresAt).toBe(request.expiresAt);
          expect(token.revokedAt).toBeNull();
          expect(token.revokedBy).toBeNull();
          expect(Object.prototype.hasOwnProperty.call(token, 'lastUsedAt')).toBe(true);
          expect(token.lastUsedAt).toBeNull();
        }
      }),
      { numRuns: 150 },
    );
  });
});
