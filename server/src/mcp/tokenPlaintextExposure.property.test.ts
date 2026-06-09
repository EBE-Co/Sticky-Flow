// Feature: hosted-team-mcp-account-management, Property 22: Plaintext MCP token appears only in create and rotate responses
//
// Property statement (design.md → Property 22):
//   For any MCP token API operation, plaintext token values SHALL appear only in
//   successful create-token or rotate-token responses, and SHALL be absent from
//   storage, logs, list responses, detail responses, update responses, revoke
//   responses, and legacy conversion responses.
//
// Validates: Requirements 4.2, 10.5, 11.3, 11.6, 11.7, 12.2

import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import type { McpToken, TokenScope, PermissionKey } from '@kanban/domain';
import { PERMISSION_KEYS } from '@kanban/domain';
import {
  createTokenService,
  hashToken,
  type TokenRepository,
  type TokenService,
  type CreateTokenInput,
} from './tokenService.js';
import { toTokenMetadataDto } from '../http/tokenAdminRoutes.js';

// ─── Arbitraries ──────────────────────────────────────────────────────────────

const permissionKeyArb: fc.Arbitrary<PermissionKey> = fc.constantFrom(...PERMISSION_KEYS);

const tokenScopeArb: fc.Arbitrary<TokenScope> = fc.record({
  projectIds: fc.array(fc.uuid(), { minLength: 0, maxLength: 5 }),
  permissions: fc.array(permissionKeyArb, { minLength: 1, maxLength: PERMISSION_KEYS.length }),
});

const validCreateInputArb: fc.Arbitrary<CreateTokenInput> = fc.record({
  displayName: fc.string({ minLength: 1, maxLength: 50 }).filter((s) => s.trim().length > 0),
  ownerType: fc.constantFrom<'user' | 'agent'>('user', 'agent'),
  ownerUserId: fc.uuid(),
  ownerAgentId: fc.uuid(),
  scope: tokenScopeArb,
  fallbackProjectId: fc.uuid(),
  expiresAt: fc.option(
    fc.date({ min: new Date('2025-01-01'), max: new Date('2030-12-31') }).map((d) => d.toISOString()),
    { nil: null },
  ),
}).map((r) => {
  // Req 9.5: project-scoped AI_Agent tokens MUST have at least one project, so
  // a "valid" create input for an agent owner always carries ≥1 projectId.
  // User tokens may have an empty projectIds set.
  const projectIds =
    r.ownerType === 'agent' && r.scope.projectIds.length === 0
      ? [r.fallbackProjectId]
      : r.scope.projectIds;
  return {
    displayName: r.displayName,
    ownerType: r.ownerType,
    ownerUserId: r.ownerType === 'user' ? r.ownerUserId : null,
    ownerAgentId: r.ownerType === 'agent' ? r.ownerAgentId : null,
    scope: { projectIds, permissions: r.scope.permissions },
    expiresAt: r.expiresAt,
  };
});

// ─── Token-like string detector ───────────────────────────────────────────────

/** The prefix used by generateTokenPlaintext — any appearance outside
 *  create/rotate responses means a leak. */
const TOKEN_PREFIX = 'sftkn_';

/** Checks whether any value in an object (deep) contains a plaintext token. */
function containsPlaintextToken(obj: unknown, knownPlaintexts: Set<string>): boolean {
  if (obj === null || obj === undefined) return false;
  if (typeof obj === 'string') {
    // Check if any known plaintext appears within the string
    for (const pt of knownPlaintexts) {
      if (obj.includes(pt)) return true;
    }
    return false;
  }
  if (Array.isArray(obj)) {
    return obj.some((item) => containsPlaintextToken(item, knownPlaintexts));
  }
  if (typeof obj === 'object') {
    return Object.values(obj).some((val) => containsPlaintextToken(val, knownPlaintexts));
  }
  return false;
}

// ─── Mock repository factory ──────────────────────────────────────────────────

function createMockRepository(initialTokens: McpToken[] = []): TokenRepository & { tokens: McpToken[] } {
  const tokens = [...initialTokens];
  return {
    tokens,
    async findByHash(tokenHash) {
      return tokens.find((t) => t.tokenHash === tokenHash);
    },
    async findById(id) {
      return tokens.find((t) => t.id === id);
    },
    async listTokens(filter) {
      return tokens.filter((t) => {
        if (filter?.ownerUserId && t.ownerUserId !== filter.ownerUserId) return false;
        if (filter?.ownerAgentId && t.ownerAgentId !== filter.ownerAgentId) return false;
        return true;
      });
    },
    async insert(token) {
      tokens.push(token);
    },
    async updateLastUsedAt(tokenId, lastUsedAt) {
      const token = tokens.find((t) => t.id === tokenId);
      if (token) (token as { lastUsedAt: string | null }).lastUsedAt = lastUsedAt;
    },
    async revoke(tokenId, revokedAt, revokedBy) {
      const token = tokens.find((t) => t.id === tokenId);
      if (token) {
        (token as { revokedAt: string | null }).revokedAt = revokedAt;
        (token as { revokedBy: string | null }).revokedBy = revokedBy;
      }
    },
    async update(tokenId, fields) {
      const token = tokens.find((t) => t.id === tokenId);
      if (token) {
        if (fields.displayName !== undefined) (token as { displayName: string }).displayName = fields.displayName;
        if (fields.scope !== undefined) (token as { scope: TokenScope }).scope = fields.scope;
      }
    },
    async getOwnerStatus() {
      return 'active';
    },
    async getExistingProjectIds(projectIds) {
      return new Set(projectIds); // all projects exist
    },
    async getExistingPermissionKeys() {
      return new Set(PERMISSION_KEYS);
    },
  };
}

// ─── Property tests ───────────────────────────────────────────────────────────

describe('Property 22: Plaintext MCP token appears only in create and rotate responses', () => {
  // Feature: hosted-team-mcp-account-management, Property 22: Plaintext MCP token appears only in create and rotate responses

  it('create response includes plaintext, but stored token record does NOT contain plaintext (Req 4.2, 10.5)', async () => {
    // Feature: hosted-team-mcp-account-management, Property 22: Plaintext MCP token appears only in create and rotate responses
    await fc.assert(
      fc.asyncProperty(validCreateInputArb, async (input) => {
        const repo = createMockRepository();
        let idCounter = 0;
        const service = createTokenService({
          repository: repo,
          now: () => new Date('2024-06-15T12:00:00Z'),
          generateId: () => `tok-${++idCounter}`,
        });

        const result = await service.create(input);

        // Create response MUST contain plaintext
        expect(result.plaintext).toBeDefined();
        expect(result.plaintext.startsWith(TOKEN_PREFIX)).toBe(true);
        expect(result.plaintext.length).toBeGreaterThan(TOKEN_PREFIX.length);

        // Stored token record MUST NOT contain plaintext
        const storedToken = repo.tokens.find((t) => t.id === result.token.id)!;
        expect(storedToken).toBeDefined();
        // The tokenHash is a SHA-256 hash — not reversible to plaintext
        expect(storedToken.tokenHash).not.toBe(result.plaintext);
        expect(storedToken.tokenHash).toBe(hashToken(result.plaintext));
        // No field in the stored record contains the plaintext
        const knownPlaintexts = new Set([result.plaintext]);
        expect(containsPlaintextToken(storedToken, knownPlaintexts)).toBe(false);
      }),
      { numRuns: 100 },
    );
  });

  it('rotate response includes new plaintext, but stored token does NOT contain plaintext (Req 11.3)', async () => {
    // Feature: hosted-team-mcp-account-management, Property 22: Plaintext MCP token appears only in create and rotate responses
    await fc.assert(
      fc.asyncProperty(validCreateInputArb, async (input) => {
        const repo = createMockRepository();
        let idCounter = 0;
        const service = createTokenService({
          repository: repo,
          now: () => new Date('2024-06-15T12:00:00Z'),
          generateId: () => `tok-${++idCounter}`,
        });

        const createResult = await service.create(input);
        const rotateResult = await service.rotate(createResult.token.id, 'admin-1');

        // Rotate response MUST contain new plaintext
        expect(rotateResult.plaintext).toBeDefined();
        expect(rotateResult.plaintext.startsWith(TOKEN_PREFIX)).toBe(true);
        expect(rotateResult.plaintext).not.toBe(createResult.plaintext);

        // New stored token MUST NOT contain plaintext
        const newStoredToken = repo.tokens.find((t) => t.id === rotateResult.token.id)!;
        const knownPlaintexts = new Set([createResult.plaintext, rotateResult.plaintext]);
        expect(containsPlaintextToken(newStoredToken, knownPlaintexts)).toBe(false);
        expect(newStoredToken.tokenHash).toBe(hashToken(rotateResult.plaintext));
      }),
      { numRuns: 100 },
    );
  });

  it('list responses never contain plaintext token values (Req 11.7)', async () => {
    // Feature: hosted-team-mcp-account-management, Property 22: Plaintext MCP token appears only in create and rotate responses
    await fc.assert(
      fc.asyncProperty(
        fc.array(validCreateInputArb, { minLength: 1, maxLength: 5 }),
        async (inputs) => {
          const repo = createMockRepository();
          let idCounter = 0;
          const service = createTokenService({
            repository: repo,
            now: () => new Date('2024-06-15T12:00:00Z'),
            generateId: () => `tok-${++idCounter}`,
          });

          const knownPlaintexts = new Set<string>();
          for (const input of inputs) {
            const result = await service.create(input);
            knownPlaintexts.add(result.plaintext);
          }

          // List operation
          const listedTokens = await service.list();
          // Each listed token must not contain any known plaintext
          for (const token of listedTokens) {
            expect(containsPlaintextToken(token, knownPlaintexts)).toBe(false);
          }

          // Metadata DTO also must not contain plaintext
          for (const token of listedTokens) {
            const dto = toTokenMetadataDto(token);
            expect(containsPlaintextToken(dto, knownPlaintexts)).toBe(false);
            expect((dto as Record<string, unknown>)['plaintext']).toBeUndefined();
            expect((dto as Record<string, unknown>)['tokenHash']).toBeUndefined();
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it('detail (getById) response never contains plaintext token value (Req 11.6)', async () => {
    // Feature: hosted-team-mcp-account-management, Property 22: Plaintext MCP token appears only in create and rotate responses
    await fc.assert(
      fc.asyncProperty(validCreateInputArb, async (input) => {
        const repo = createMockRepository();
        let idCounter = 0;
        const service = createTokenService({
          repository: repo,
          now: () => new Date('2024-06-15T12:00:00Z'),
          generateId: () => `tok-${++idCounter}`,
        });

        const createResult = await service.create(input);
        const knownPlaintexts = new Set([createResult.plaintext]);

        // Get by ID (detail view)
        const detail = await service.getById(createResult.token.id);
        expect(detail).toBeDefined();
        expect(containsPlaintextToken(detail, knownPlaintexts)).toBe(false);

        // DTO of detail also must not contain plaintext
        const dto = toTokenMetadataDto(detail!);
        expect(containsPlaintextToken(dto, knownPlaintexts)).toBe(false);
        expect((dto as Record<string, unknown>)['plaintext']).toBeUndefined();
        expect((dto as Record<string, unknown>)['tokenHash']).toBeUndefined();
      }),
      { numRuns: 100 },
    );
  });

  it('update response never contains plaintext token value (Req 11.7)', async () => {
    // Feature: hosted-team-mcp-account-management, Property 22: Plaintext MCP token appears only in create and rotate responses
    await fc.assert(
      fc.asyncProperty(
        validCreateInputArb,
        fc.string({ minLength: 1, maxLength: 40 }).filter((s) => s.trim().length > 0),
        async (input, newDisplayName) => {
          const repo = createMockRepository();
          let idCounter = 0;
          const service = createTokenService({
            repository: repo,
            now: () => new Date('2024-06-15T12:00:00Z'),
            generateId: () => `tok-${++idCounter}`,
          });

          const createResult = await service.create(input);
          const knownPlaintexts = new Set([createResult.plaintext]);

          // Update display name
          const updated = await service.update(createResult.token.id, { displayName: newDisplayName });
          expect(containsPlaintextToken(updated, knownPlaintexts)).toBe(false);

          // DTO of updated token must not contain plaintext
          const dto = toTokenMetadataDto(updated);
          expect(containsPlaintextToken(dto, knownPlaintexts)).toBe(false);
          expect((dto as Record<string, unknown>)['plaintext']).toBeUndefined();
          expect((dto as Record<string, unknown>)['tokenHash']).toBeUndefined();
        },
      ),
      { numRuns: 100 },
    );
  });

  it('revoke response never contains plaintext token value (Req 11.7)', async () => {
    // Feature: hosted-team-mcp-account-management, Property 22: Plaintext MCP token appears only in create and rotate responses
    await fc.assert(
      fc.asyncProperty(validCreateInputArb, async (input) => {
        const repo = createMockRepository();
        let idCounter = 0;
        const service = createTokenService({
          repository: repo,
          now: () => new Date('2024-06-15T12:00:00Z'),
          generateId: () => `tok-${++idCounter}`,
        });

        const createResult = await service.create(input);
        const knownPlaintexts = new Set([createResult.plaintext]);

        // Revoke the token
        const revoked = await service.revoke(createResult.token.id, 'admin-1');
        expect(containsPlaintextToken(revoked, knownPlaintexts)).toBe(false);

        // DTO of revoked token must not contain plaintext
        const dto = toTokenMetadataDto(revoked);
        expect(containsPlaintextToken(dto, knownPlaintexts)).toBe(false);
        expect((dto as Record<string, unknown>)['plaintext']).toBeUndefined();
        expect((dto as Record<string, unknown>)['tokenHash']).toBeUndefined();
      }),
      { numRuns: 100 },
    );
  });

  it('toTokenMetadataDto excludes tokenHash and never includes plaintext field (Req 11.7, 12.2)', () => {
    // Feature: hosted-team-mcp-account-management, Property 22: Plaintext MCP token appears only in create and rotate responses
    fc.assert(
      fc.property(
        fc.record({
          id: fc.uuid(),
          tokenHash: fc.hexaString({ minLength: 64, maxLength: 64 }),
          displayName: fc.string({ minLength: 1, maxLength: 50 }),
          ownerType: fc.constantFrom<'user' | 'agent'>('user', 'agent'),
          ownerUserId: fc.option(fc.uuid(), { nil: null }),
          ownerAgentId: fc.option(fc.uuid(), { nil: null }),
          scope: tokenScopeArb,
          createdAt: fc.date().map((d) => d.toISOString()),
          expiresAt: fc.option(fc.date().map((d) => d.toISOString()), { nil: null }),
          revokedAt: fc.option(fc.date().map((d) => d.toISOString()), { nil: null }),
          revokedBy: fc.option(fc.uuid(), { nil: null }),
          lastUsedAt: fc.option(fc.date().map((d) => d.toISOString()), { nil: null }),
        }),
        (token) => {
          const dto = toTokenMetadataDto(token as McpToken);

          // The DTO must NOT contain the tokenHash field
          expect((dto as Record<string, unknown>)['tokenHash']).toBeUndefined();
          // The DTO must NOT have a plaintext field
          expect((dto as Record<string, unknown>)['plaintext']).toBeUndefined();
          // The DTO preserves metadata fields
          expect(dto.id).toBe(token.id);
          expect(dto.displayName).toBe(token.displayName);
          expect(dto.ownerType).toBe(token.ownerType);
          expect(dto.scope).toEqual(token.scope);
          expect(dto.createdAt).toBe(token.createdAt);
          expect(dto.expiresAt).toBe(token.expiresAt);
          expect(dto.revokedAt).toBe(token.revokedAt);
          expect(dto.lastUsedAt).toBe(token.lastUsedAt);
        },
      ),
      { numRuns: 150 },
    );
  });
});
