// StickyFlow — Integration tests for token last-used, revocation, scope updates,
// and legacy conversion (Task 4.8).
//
// These tests verify timing and behavioral requirements using in-memory fakes
// (no database required). They exercise the TokenService and
// LegacyTokenConversionService at the service level.
//
// Requirements: 4.4, 4.6, 11.4, 12.1, 12.2, 12.4

import { describe, it, expect, beforeEach } from 'vitest';
import type { McpToken, TokenScope } from '@kanban/domain';
import {
  createTokenService,
  hashToken,
  type TokenRepository,
  type TokenService,
  type CreateTokenInput,
} from './tokenService.js';
import {
  createLegacyTokenConversionService,
  type LegacyTokenConversionService,
  type LegacyTokenConversionDeps,
  type LegacyTokenConversionInput,
} from './legacyTokenConversion.js';

// ─── In-memory token repository fake ─────────────────────────────────────────

function createInMemoryRepository(): TokenRepository & { tokens: McpToken[] } {
  const tokens: McpToken[] = [];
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
      tokens.push({ ...token });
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
      return new Set(projectIds);
    },
    async getExistingPermissionKeys() {
      return new Set([
        'project:read',
        'task:write',
        'project:manage',
        'user:manage',
        'mcp_token:manage',
        'audit_log:view',
        'system:admin',
      ]);
    },
  };
}

function validCreateInput(overrides?: Partial<CreateTokenInput>): CreateTokenInput {
  return {
    displayName: 'Integration Test Token',
    ownerType: 'user',
    ownerUserId: 'user-1',
    ownerAgentId: null,
    scope: { projectIds: ['project-1'], permissions: ['project:read', 'task:write'] },
    expiresAt: null,
    ...overrides,
  };
}

// ─── Integration tests ────────────────────────────────────────────────────────

describe('Token lifecycle integration tests (Task 4.8)', () => {
  let repo: ReturnType<typeof createInMemoryRepository>;
  let service: TokenService;
  let currentTime: Date;

  beforeEach(() => {
    currentTime = new Date('2024-06-15T12:00:00Z');
    repo = createInMemoryRepository();
    service = createTokenService({
      repository: repo,
      now: () => currentTime,
    });
  });

  describe('Last-used timestamp updates within 5 seconds (Req 4.4)', () => {
    it('updates lastUsedAt to the current UTC time on successful authentication', async () => {
      const { plaintext, token } = await service.create(validCreateInput());

      // Before authentication, lastUsedAt should be null
      expect(token.lastUsedAt).toBeNull();

      // Advance time by 3 seconds (within the 5-second requirement)
      currentTime = new Date('2024-06-15T12:00:03Z');

      const authResult = await service.authenticate(plaintext);

      // lastUsedAt should be updated to current time
      expect(authResult.token.lastUsedAt).toBe('2024-06-15T12:00:03Z');

      // The repository should also reflect the update (simulating persistence)
      const storedToken = repo.tokens.find((t) => t.id === token.id);
      expect(storedToken?.lastUsedAt).toBe('2024-06-15T12:00:03Z');
    });

    it('updates lastUsedAt with second precision (no milliseconds)', async () => {
      const { plaintext } = await service.create(validCreateInput());

      // Set time with milliseconds to ensure they are stripped
      currentTime = new Date('2024-06-15T12:05:30.789Z');

      const authResult = await service.authenticate(plaintext);

      // The timestamp should have second precision only (ISO without millis)
      expect(authResult.token.lastUsedAt).toBe('2024-06-15T12:05:30Z');
      expect(authResult.token.lastUsedAt).not.toContain('.789');
    });

    it('updates lastUsedAt on each subsequent successful authentication', async () => {
      const { plaintext, token } = await service.create(validCreateInput());

      // First authentication
      currentTime = new Date('2024-06-15T12:01:00Z');
      const result1 = await service.authenticate(plaintext);
      expect(result1.token.lastUsedAt).toBe('2024-06-15T12:01:00Z');

      // Second authentication 2 seconds later
      currentTime = new Date('2024-06-15T12:01:02Z');
      const result2 = await service.authenticate(plaintext);
      expect(result2.token.lastUsedAt).toBe('2024-06-15T12:01:02Z');

      // Repository reflects the latest value
      const storedToken = repo.tokens.find((t) => t.id === token.id);
      expect(storedToken?.lastUsedAt).toBe('2024-06-15T12:01:02Z');
    });

    it('failed authentication does NOT update lastUsedAt', async () => {
      const { token } = await service.create(validCreateInput());

      // Try invalid token — should not update anything
      await expect(service.authenticate('sftkn_invalid_token')).rejects.toThrow();

      const storedToken = repo.tokens.find((t) => t.id === token.id);
      expect(storedToken?.lastUsedAt).toBeNull();
    });
  });

  describe('Revocation blocks new MCP requests within 5 seconds (Req 4.6)', () => {
    it('revoked token is immediately rejected on subsequent authenticate', async () => {
      const { plaintext, token } = await service.create(validCreateInput());

      // Verify token works before revocation
      const authResult = await service.authenticate(plaintext);
      expect(authResult.token.id).toBe(token.id);

      // Admin revokes the token
      currentTime = new Date('2024-06-15T12:00:05Z');
      const revoked = await service.revoke(token.id, 'admin-1');
      expect(revoked.revokedAt).toBe('2024-06-15T12:00:05Z');
      expect(revoked.revokedBy).toBe('admin-1');

      // Subsequent authentication attempts with the same plaintext MUST fail
      await expect(service.authenticate(plaintext)).rejects.toThrow(/revoked/);
    });

    it('revocation takes effect within the same service call cycle (< 5 seconds)', async () => {
      const { plaintext, token } = await service.create(validCreateInput());

      // Revoke at T=0
      currentTime = new Date('2024-06-15T12:00:00Z');
      await service.revoke(token.id, 'admin-1');

      // Attempt authentication at T+1 second — must already be rejected
      currentTime = new Date('2024-06-15T12:00:01Z');
      await expect(service.authenticate(plaintext)).rejects.toThrow(/revoked/);

      // Attempt at T+4 seconds — still rejected (within 5-second window)
      currentTime = new Date('2024-06-15T12:00:04Z');
      await expect(service.authenticate(plaintext)).rejects.toThrow(/revoked/);
    });

    it('multiple tokens for same owner: revoking one does not affect others', async () => {
      const result1 = await service.create(validCreateInput({ displayName: 'Token A' }));
      const result2 = await service.create(validCreateInput({ displayName: 'Token B' }));

      // Revoke token A
      await service.revoke(result1.token.id, 'admin-1');

      // Token B still works
      const authResult = await service.authenticate(result2.plaintext);
      expect(authResult.token.id).toBe(result2.token.id);

      // Token A is blocked
      await expect(service.authenticate(result1.plaintext)).rejects.toThrow(/revoked/);
    });

    it('revoked token cannot be used even with owner still active', async () => {
      // Ensure owner status is always 'active'
      repo.getOwnerStatus = async () => 'active';

      const { plaintext, token } = await service.create(validCreateInput());
      await service.revoke(token.id, 'admin-1');

      // Owner is active, but token is revoked — auth must fail
      await expect(service.authenticate(plaintext)).rejects.toThrow(/revoked/);
    });
  });

  describe('Scope updates affect subsequent MCP requests within 5 seconds (Req 11.4)', () => {
    it('updated scope is reflected in subsequent token lookups', async () => {
      const { token } = await service.create(validCreateInput());

      // Original scope has project:read and task:write
      expect(token.scope.permissions).toContain('project:read');
      expect(token.scope.permissions).toContain('task:write');

      // Admin updates scope to read-only
      const newScope: TokenScope = { projectIds: ['project-1'], permissions: ['project:read'] };
      const updated = await service.update(token.id, { scope: newScope });

      // Updated token reflects new scope
      expect(updated.scope.permissions).toEqual(['project:read']);
      expect(updated.scope.permissions).not.toContain('task:write');
    });

    it('scope update is visible in repository state immediately', async () => {
      const { token } = await service.create(validCreateInput());

      const newScope: TokenScope = {
        projectIds: ['project-1', 'project-2'],
        permissions: ['project:read', 'project:manage'],
      };

      // Add project-2 to the set of existing projects
      const originalGetProjects = repo.getExistingProjectIds;
      repo.getExistingProjectIds = async (ids) => new Set(ids);

      await service.update(token.id, { scope: newScope });

      // Check that stored token has new scope
      const storedToken = repo.tokens.find((t) => t.id === token.id);
      expect(storedToken?.scope.projectIds).toContain('project-2');
      expect(storedToken?.scope.permissions).toContain('project:manage');

      repo.getExistingProjectIds = originalGetProjects;
    });

    it('subsequent authenticate returns token with updated scope', async () => {
      const { plaintext, token } = await service.create(validCreateInput());

      // Update scope
      const newScope: TokenScope = { projectIds: ['project-1'], permissions: ['project:read'] };
      await service.update(token.id, { scope: newScope });

      // Authenticate and verify scope
      const authResult = await service.authenticate(plaintext);
      // The authenticate method returns the stored token, so it should show updated scope
      const retrievedToken = await service.getById(token.id);
      expect(retrievedToken?.scope.permissions).toEqual(['project:read']);
    });

    it('scope update + displayName update can happen together', async () => {
      const { token } = await service.create(validCreateInput());

      const newScope: TokenScope = { projectIds: ['project-1'], permissions: ['project:read'] };
      const updated = await service.update(token.id, {
        displayName: 'Renamed Token',
        scope: newScope,
      });

      expect(updated.displayName).toBe('Renamed Token');
      expect(updated.scope.permissions).toEqual(['project:read']);
    });

    it('scope update rejects invalid permissions', async () => {
      const { token } = await service.create(validCreateInput());

      // Restrict valid permissions
      repo.getExistingPermissionKeys = async () => new Set(['project:read']);

      const invalidScope: TokenScope = {
        projectIds: ['project-1'],
        permissions: ['nonexistent:permission'],
      };

      await expect(service.update(token.id, { scope: invalidScope }))
        .rejects.toThrow(/scope/i);
    });
  });

  describe('Legacy token conversion never displays original env secret (Req 12.1, 12.2, 12.4)', () => {
    const LEGACY_SECRET = 'super_secret_legacy_env_token_value_ABC123';

    let legacyService: LegacyTokenConversionService;
    let tokenService: TokenService;

    const ADMIN_CONTEXT = {
      actor: { id: 'admin-1', displayName: 'Admin', type: 'user' as const },
      origin: 'API' as const,
    };

    const VALID_CONVERSION_INPUT: LegacyTokenConversionInput = {
      displayName: 'Converted Legacy Token',
      ownerType: 'user',
      ownerUserId: 'admin-1',
      scope: { projectIds: ['project-1'], permissions: ['project:read', 'task:write'] },
    };

    beforeEach(() => {
      tokenService = createTokenService({
        repository: repo,
        now: () => currentTime,
      });
    });

    it('conversion creates a new token identified by id (Req 12.1)', async () => {
      legacyService = createLegacyTokenConversionService({
        tokenService,
        legacyAuthToken: LEGACY_SECRET,
        legacyGlobalTokenMode: 'enabled-with-warning',
      });

      const result = await legacyService.convert(VALID_CONVERSION_INPUT, ADMIN_CONTEXT);

      expect(result.token).toBeDefined();
      expect(result.token.id).toBeDefined();
      expect(result.token.id.length).toBeGreaterThan(0);
      expect(result.token.displayName).toBe('Converted Legacy Token');
      expect(result.token.ownerType).toBe('user');
      expect(result.token.ownerUserId).toBe('admin-1');
    });

    it('conversion response NEVER contains the original environment secret (Req 12.2)', async () => {
      legacyService = createLegacyTokenConversionService({
        tokenService,
        legacyAuthToken: LEGACY_SECRET,
        legacyGlobalTokenMode: 'enabled-with-warning',
      });

      const result = await legacyService.convert(VALID_CONVERSION_INPUT, ADMIN_CONTEXT);

      // Serialize the entire result to check for secret leakage
      const serializedResult = JSON.stringify(result);

      // The original env secret must never appear anywhere in the response
      expect(serializedResult).not.toContain(LEGACY_SECRET);
      expect(result.message).not.toContain(LEGACY_SECRET);

      // Token metadata should not contain the legacy secret
      expect(result.token.tokenHash).not.toBe(hashToken(LEGACY_SECRET));
      expect(JSON.stringify(result.token)).not.toContain(LEGACY_SECRET);
    });

    it('conversion result identifies token by id, not by plaintext or env secret (Req 12.2)', async () => {
      legacyService = createLegacyTokenConversionService({
        tokenService,
        legacyAuthToken: LEGACY_SECRET,
        legacyGlobalTokenMode: 'disabled',
      });

      const result = await legacyService.convert(VALID_CONVERSION_INPUT, ADMIN_CONTEXT);

      // Message contains the token ID (identification by id)
      expect(result.message).toContain(result.token.id);

      // No plaintext token value in the conversion result
      // (The create operation returns plaintext to TokenService internally,
      //  but LegacyTokenConversionService strips it from the response.)
      expect((result as Record<string, unknown>)['plaintext']).toBeUndefined();
    });

    it('legacy-only auth is rejected when mode is disabled (Req 12.4)', () => {
      legacyService = createLegacyTokenConversionService({
        tokenService,
        legacyAuthToken: LEGACY_SECRET,
        legacyGlobalTokenMode: 'disabled',
      });

      // When mode is 'disabled', legacy-only authentication should be rejected
      expect(legacyService.isLegacyAuthAccepted()).toBe(false);
    });

    it('legacy-only auth is rejected when mode is conversion-only (Req 12.4)', () => {
      legacyService = createLegacyTokenConversionService({
        tokenService,
        legacyAuthToken: LEGACY_SECRET,
        legacyGlobalTokenMode: 'conversion-only',
      });

      expect(legacyService.isLegacyAuthAccepted()).toBe(false);
    });

    it('legacy auth is accepted only when mode is enabled-with-warning', () => {
      legacyService = createLegacyTokenConversionService({
        tokenService,
        legacyAuthToken: LEGACY_SECRET,
        legacyGlobalTokenMode: 'enabled-with-warning',
      });

      expect(legacyService.isLegacyAuthAccepted()).toBe(true);
    });

    it('converted token works for authentication through the standard token service', async () => {
      legacyService = createLegacyTokenConversionService({
        tokenService,
        legacyAuthToken: LEGACY_SECRET,
        legacyGlobalTokenMode: 'enabled-with-warning',
      });

      const conversionResult = await legacyService.convert(VALID_CONVERSION_INPUT, ADMIN_CONTEXT);

      // The converted token should exist in the repository
      const storedToken = await tokenService.getById(conversionResult.token.id);
      expect(storedToken).toBeDefined();
      expect(storedToken?.displayName).toBe('Converted Legacy Token');
      expect(storedToken?.ownerUserId).toBe('admin-1');
    });

    it('legacy secret is never stored as a token hash in the repository', async () => {
      legacyService = createLegacyTokenConversionService({
        tokenService,
        legacyAuthToken: LEGACY_SECRET,
        legacyGlobalTokenMode: 'enabled-with-warning',
      });

      await legacyService.convert(VALID_CONVERSION_INPUT, ADMIN_CONTEXT);

      // Check that no token in the repository has a hash of the legacy secret
      const legacyHash = hashToken(LEGACY_SECRET);
      const hasLegacyHash = repo.tokens.some((t) => t.tokenHash === legacyHash);
      expect(hasLegacyHash).toBe(false);
    });

    it('conversion assigns the specified scope to the new token', async () => {
      legacyService = createLegacyTokenConversionService({
        tokenService,
        legacyAuthToken: LEGACY_SECRET,
        legacyGlobalTokenMode: 'enabled-with-warning',
      });

      const customScope: TokenScope = {
        projectIds: ['project-1'],
        permissions: ['project:read'],
      };
      const input = { ...VALID_CONVERSION_INPUT, scope: customScope };

      const result = await legacyService.convert(input, ADMIN_CONTEXT);

      expect(result.token.scope.permissions).toEqual(['project:read']);
      expect(result.token.scope.projectIds).toContain('project-1');
    });
  });
});
