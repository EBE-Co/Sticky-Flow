// TokenService unit tests.
// Validates creation, hashing, authentication, revocation, rotation, scope
// validation, and the plaintext-only-once invariant.

import { describe, it, expect, beforeEach } from 'vitest';
import type { McpToken, OwnerType, TokenScope } from '@kanban/domain';
import {
  createTokenService,
  generateTokenPlaintext,
  hashToken,
  authenticateToken,
  validateCreateTokenInput,
  validateTokenScope,
  isPermissionInScope,
  isProjectInScope,
  validateActionScope,
  type TokenRepository,
  type TokenService,
  type CreateTokenInput,
} from './tokenService.js';

// ─── Helpers ──────────────────────────────────────────────────────────────────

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
      return new Set(projectIds); // default: all exist
    },
    async getExistingPermissionKeys() {
      return new Set(['project:read', 'task:write', 'project:manage', 'user:manage', 'mcp_token:manage', 'audit_log:view', 'system:admin']);
    },
  };
}

function validCreateInput(): CreateTokenInput {
  return {
    displayName: 'Test Token',
    ownerType: 'user',
    ownerUserId: 'user-1',
    ownerAgentId: null,
    scope: { projectIds: ['project-1'], permissions: ['project:read', 'task:write'] },
    expiresAt: null,
  };
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('generateTokenPlaintext', () => {
  it('produces a prefixed string with sufficient entropy', () => {
    const token = generateTokenPlaintext();
    expect(token).toMatch(/^sftkn_[a-f0-9]{64}$/);
    expect(token.length).toBe(6 + 64); // prefix + 64 hex chars
  });

  it('produces unique values', () => {
    const a = generateTokenPlaintext();
    const b = generateTokenPlaintext();
    expect(a).not.toBe(b);
  });
});

describe('hashToken', () => {
  it('produces a 64-char hex SHA-256 hash', () => {
    const hash = hashToken('sftkn_abc123');
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
  });

  it('is deterministic for the same input', () => {
    const h1 = hashToken('sftkn_test');
    const h2 = hashToken('sftkn_test');
    expect(h1).toBe(h2);
  });

  it('produces different hashes for different inputs', () => {
    const h1 = hashToken('sftkn_aaa');
    const h2 = hashToken('sftkn_bbb');
    expect(h1).not.toBe(h2);
  });
});

describe('validateCreateTokenInput', () => {
  it('accepts a fully valid input', () => {
    const result = validateCreateTokenInput(validCreateInput());
    expect(result.displayName).toBe('Test Token');
    expect(result.ownerType).toBe('user');
    expect(result.ownerUserId).toBe('user-1');
    expect(result.ownerAgentId).toBeNull();
  });

  it('rejects missing displayName', () => {
    expect(() => validateCreateTokenInput({ ...validCreateInput(), displayName: '' }))
      .toThrow(/displayName/);
  });

  it('rejects missing ownerType', () => {
    expect(() => validateCreateTokenInput({ ...validCreateInput(), ownerType: null }))
      .toThrow(/ownerType/);
  });

  it('rejects missing owner identifier for user type', () => {
    expect(() => validateCreateTokenInput({ ...validCreateInput(), ownerUserId: null }))
      .toThrow(/ownerIdentifier/);
  });

  it('rejects missing scope', () => {
    expect(() => validateCreateTokenInput({ ...validCreateInput(), scope: null }))
      .toThrow(/scope/);
  });

  it('rejects empty scope permissions', () => {
    expect(() => validateCreateTokenInput({
      ...validCreateInput(),
      scope: { projectIds: ['p1'], permissions: [] },
    })).toThrow(/scope/);
  });

  it('accepts agent owner type with agent id and at least one project', () => {
    const result = validateCreateTokenInput({
      displayName: 'Agent Token',
      ownerType: 'agent',
      ownerUserId: null,
      ownerAgentId: 'agent-1',
      scope: { projectIds: ['project-1'], permissions: ['project:read'] },
      expiresAt: null,
    });
    expect(result.ownerType).toBe('agent');
    expect(result.ownerAgentId).toBe('agent-1');
    expect(result.ownerUserId).toBeNull();
  });

  it('rejects agent token with empty projectIds (Req 9.5)', () => {
    expect(() => validateCreateTokenInput({
      displayName: 'Agent Token',
      ownerType: 'agent',
      ownerUserId: null,
      ownerAgentId: 'agent-1',
      scope: { projectIds: [], permissions: ['project:read'] },
      expiresAt: null,
    })).toThrow(/scope\.projectIds/);
  });
});

describe('validateTokenScope', () => {
  it('accepts valid scope with existing projects and permissions', () => {
    const result = validateTokenScope(
      { projectIds: ['p1', 'p2'], permissions: ['project:read'] },
      { existingProjectIds: new Set(['p1', 'p2', 'p3']), existingPermissionKeys: new Set(['project:read', 'task:write']) },
    );
    expect(result.valid).toBe(true);
    expect(result.errors).toHaveLength(0);
  });

  it('rejects non-existent project ids', () => {
    const result = validateTokenScope(
      { projectIds: ['p1', 'p-missing'], permissions: ['project:read'] },
      { existingProjectIds: new Set(['p1']), existingPermissionKeys: new Set(['project:read']) },
    );
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes('p-missing'))).toBe(true);
  });

  it('rejects invalid permission keys', () => {
    const result = validateTokenScope(
      { projectIds: [], permissions: ['project:read', 'fake:perm'] },
      { existingProjectIds: new Set(), existingPermissionKeys: new Set(['project:read', 'task:write']) },
    );
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes('fake:perm'))).toBe(true);
  });

  it('accepts empty projectIds (no project restriction)', () => {
    const result = validateTokenScope(
      { projectIds: [], permissions: ['project:read'] },
      { existingProjectIds: new Set(), existingPermissionKeys: new Set(['project:read']) },
    );
    expect(result.valid).toBe(true);
  });
});

describe('authenticateToken', () => {
  const baseToken: McpToken = {
    id: 'tok-1',
    tokenHash: 'abc123hash',
    displayName: 'Test',
    ownerType: 'user',
    ownerUserId: 'user-1',
    ownerAgentId: null,
    scope: { projectIds: ['p1'], permissions: ['project:read'] },
    createdAt: '2024-01-01T00:00:00Z',
    expiresAt: null,
    revokedAt: null,
    revokedBy: null,
    lastUsedAt: null,
  };

  it('succeeds for a valid, active, non-expired, non-revoked token', () => {
    const result = authenticateToken({
      plaintext: 'sftkn_xxx',
      storedToken: baseToken,
      now: new Date('2024-06-01T00:00:00Z'),
      ownerStatus: 'active',
    });
    expect(result.id).toBe('tok-1');
  });

  it('rejects when no matching token found', () => {
    expect(() => authenticateToken({
      plaintext: 'sftkn_xxx',
      storedToken: undefined,
      now: new Date(),
      ownerStatus: undefined,
    })).toThrow(/Invalid MCP token/);
  });

  it('rejects revoked token', () => {
    expect(() => authenticateToken({
      plaintext: 'sftkn_xxx',
      storedToken: { ...baseToken, revokedAt: '2024-01-02T00:00:00Z', revokedBy: 'admin' },
      now: new Date('2024-06-01T00:00:00Z'),
      ownerStatus: 'active',
    })).toThrow(/revoked/);
  });

  it('rejects expired token', () => {
    expect(() => authenticateToken({
      plaintext: 'sftkn_xxx',
      storedToken: { ...baseToken, expiresAt: '2024-01-15T00:00:00Z' },
      now: new Date('2024-06-01T00:00:00Z'),
      ownerStatus: 'active',
    })).toThrow(/expired/);
  });

  it('rejects disabled owner', () => {
    expect(() => authenticateToken({
      plaintext: 'sftkn_xxx',
      storedToken: baseToken,
      now: new Date('2024-06-01T00:00:00Z'),
      ownerStatus: 'disabled',
    })).toThrow(/not active/);
  });

  it('rejects deleted owner', () => {
    expect(() => authenticateToken({
      plaintext: 'sftkn_xxx',
      storedToken: baseToken,
      now: new Date('2024-06-01T00:00:00Z'),
      ownerStatus: 'deleted',
    })).toThrow(/not active/);
  });

  it('accepts token that expires in the future', () => {
    const result = authenticateToken({
      plaintext: 'sftkn_xxx',
      storedToken: { ...baseToken, expiresAt: '2025-12-31T23:59:59Z' },
      now: new Date('2024-06-01T00:00:00Z'),
      ownerStatus: 'active',
    });
    expect(result.id).toBe('tok-1');
  });
});

describe('scope helpers', () => {
  const token: McpToken = {
    id: 'tok-1',
    tokenHash: 'hash',
    displayName: 'T',
    ownerType: 'user',
    ownerUserId: 'u1',
    ownerAgentId: null,
    scope: { projectIds: ['p1', 'p2'], permissions: ['project:read', 'task:write'] },
    createdAt: '2024-01-01T00:00:00Z',
    expiresAt: null,
    revokedAt: null,
    revokedBy: null,
    lastUsedAt: null,
  };

  it('isPermissionInScope returns true for included permission', () => {
    expect(isPermissionInScope(token, 'project:read')).toBe(true);
    expect(isPermissionInScope(token, 'task:write')).toBe(true);
  });

  it('isPermissionInScope returns false for excluded permission', () => {
    expect(isPermissionInScope(token, 'project:manage')).toBe(false);
  });

  it('isProjectInScope returns true for included project', () => {
    expect(isProjectInScope(token, 'p1')).toBe(true);
  });

  it('isProjectInScope returns false for excluded project', () => {
    expect(isProjectInScope(token, 'p3')).toBe(false);
  });

  it('validateActionScope validates both permission and project', () => {
    expect(validateActionScope(token, 'project:read', 'p1')).toBe(true);
    expect(validateActionScope(token, 'project:read', 'p3')).toBe(false);
    expect(validateActionScope(token, 'project:manage', 'p1')).toBe(false);
  });

  it('validateActionScope allows null project', () => {
    expect(validateActionScope(token, 'project:read', null)).toBe(true);
    expect(validateActionScope(token, 'project:read', undefined)).toBe(true);
  });
});

describe('TokenService (integration with mock repository)', () => {
  let service: TokenService;
  let repo: ReturnType<typeof createMockRepository>;
  let plaintextCounter: number;

  beforeEach(() => {
    plaintextCounter = 0;
    repo = createMockRepository();
    service = createTokenService({
      repository: repo,
      now: () => new Date('2024-06-15T12:00:00Z'),
      generatePlaintext: () => `sftkn_${'a'.repeat(64).slice(0, 62)}${String(plaintextCounter++).padStart(2, '0')}`,
      generateId: () => `tok-${plaintextCounter}`,
    });
  });

  describe('create', () => {
    it('creates a token and returns plaintext exactly once', async () => {
      const result = await service.create(validCreateInput());
      expect(result.plaintext).toMatch(/^sftkn_/);
      expect(result.token.tokenHash).toBe(hashToken(result.plaintext));
      expect(result.token.displayName).toBe('Test Token');
      expect(result.token.ownerType).toBe('user');
      expect(result.token.ownerUserId).toBe('user-1');
      expect(result.token.revokedAt).toBeNull();
      expect(result.token.lastUsedAt).toBeNull();
      expect(result.token.createdAt).toBe('2024-06-15T12:00:00Z');
      expect(repo.tokens).toHaveLength(1);
    });

    it('rejects invalid input', async () => {
      await expect(service.create({ displayName: '', ownerType: null, scope: null }))
        .rejects.toThrow(/Missing required fields/);
    });

    it('rejects scope with non-existent project', async () => {
      repo.getExistingProjectIds = async (ids) => new Set<string>(); // none exist
      await expect(service.create(validCreateInput()))
        .rejects.toThrow(/scope/i);
    });
  });

  describe('authenticate', () => {
    it('succeeds with a valid token and updates lastUsedAt', async () => {
      const createResult = await service.create(validCreateInput());
      const authResult = await service.authenticate(createResult.plaintext);
      expect(authResult.token.id).toBe(createResult.token.id);
      expect(authResult.token.lastUsedAt).toBe('2024-06-15T12:00:00Z');
    });

    it('rejects an unknown token', async () => {
      await expect(service.authenticate('sftkn_bogus'))
        .rejects.toThrow(/Invalid MCP token/);
    });

    it('rejects a revoked token', async () => {
      const createResult = await service.create(validCreateInput());
      await service.revoke(createResult.token.id, 'admin-1');
      await expect(service.authenticate(createResult.plaintext))
        .rejects.toThrow(/revoked/);
    });

    it('rejects when owner is disabled', async () => {
      const createResult = await service.create(validCreateInput());
      repo.getOwnerStatus = async () => 'disabled';
      await expect(service.authenticate(createResult.plaintext))
        .rejects.toThrow(/not active/);
    });
  });

  describe('revoke', () => {
    it('marks a token as revoked', async () => {
      const createResult = await service.create(validCreateInput());
      const revoked = await service.revoke(createResult.token.id, 'admin-1');
      expect(revoked.revokedAt).toBe('2024-06-15T12:00:00Z');
      expect(revoked.revokedBy).toBe('admin-1');
    });

    it('rejects revoking a non-existent token', async () => {
      await expect(service.revoke('nonexistent', 'admin-1'))
        .rejects.toThrow(/not found/i);
    });

    it('rejects revoking an already-revoked token', async () => {
      const createResult = await service.create(validCreateInput());
      await service.revoke(createResult.token.id, 'admin-1');
      await expect(service.revoke(createResult.token.id, 'admin-1'))
        .rejects.toThrow(/already revoked/i);
    });
  });

  describe('rotate', () => {
    it('revokes old token and creates new with same metadata', async () => {
      const createResult = await service.create(validCreateInput());
      const rotateResult = await service.rotate(createResult.token.id, 'admin-1');

      // Old token is revoked
      const oldToken = repo.tokens.find((t) => t.id === createResult.token.id);
      expect(oldToken?.revokedAt).not.toBeNull();

      // New token has same metadata
      expect(rotateResult.token.displayName).toBe(createResult.token.displayName);
      expect(rotateResult.token.ownerType).toBe(createResult.token.ownerType);
      expect(rotateResult.token.ownerUserId).toBe(createResult.token.ownerUserId);
      expect(rotateResult.token.scope).toEqual(createResult.token.scope);

      // New plaintext is different
      expect(rotateResult.plaintext).not.toBe(createResult.plaintext);
      expect(rotateResult.token.id).not.toBe(createResult.token.id);
      expect(rotateResult.token.tokenHash).not.toBe(createResult.token.tokenHash);
    });

    it('returns new plaintext exactly once', async () => {
      const createResult = await service.create(validCreateInput());
      const rotateResult = await service.rotate(createResult.token.id, 'admin-1');
      expect(rotateResult.plaintext).toMatch(/^sftkn_/);
      expect(hashToken(rotateResult.plaintext)).toBe(rotateResult.token.tokenHash);
    });
  });

  describe('update', () => {
    it('updates displayName', async () => {
      const createResult = await service.create(validCreateInput());
      const updated = await service.update(createResult.token.id, { displayName: 'New Name' });
      expect(updated.displayName).toBe('New Name');
    });

    it('updates scope with validation', async () => {
      const createResult = await service.create(validCreateInput());
      const newScope: TokenScope = { projectIds: ['project-1'], permissions: ['project:read'] };
      const updated = await service.update(createResult.token.id, { scope: newScope });
      expect(updated.scope.permissions).toContain('project:read');
    });

    it('rejects invalid scope update', async () => {
      const createResult = await service.create(validCreateInput());
      repo.getExistingPermissionKeys = async () => new Set(['project:read']); // only project:read exists
      await expect(service.update(createResult.token.id, {
        scope: { projectIds: [], permissions: ['nonexistent:perm'] },
      })).rejects.toThrow(/scope/i);
    });
  });

  describe('list and getById', () => {
    it('lists all tokens without plaintext', async () => {
      await service.create(validCreateInput());
      await service.create({ ...validCreateInput(), displayName: 'Token 2' });
      const all = await service.list();
      expect(all).toHaveLength(2);
      // Ensure no plaintext is in the list results
      for (const token of all) {
        expect(token.tokenHash).toBeDefined();
        expect((token as Record<string, unknown>)['plaintext']).toBeUndefined();
      }
    });

    it('gets a single token by id without plaintext', async () => {
      const createResult = await service.create(validCreateInput());
      const found = await service.getById(createResult.token.id);
      expect(found?.id).toBe(createResult.token.id);
      expect((found as Record<string, unknown>)['plaintext']).toBeUndefined();
    });

    it('returns undefined for non-existent id', async () => {
      const found = await service.getById('nonexistent');
      expect(found).toBeUndefined();
    });
  });

  describe('validateScope', () => {
    it('validates scope against repository data', async () => {
      const result = await service.validateScope({ projectIds: ['project-1'], permissions: ['project:read'] });
      expect(result.valid).toBe(true);
    });

    it('reports non-existent projects', async () => {
      repo.getExistingProjectIds = async () => new Set<string>();
      const result = await service.validateScope({ projectIds: ['missing'], permissions: ['project:read'] });
      expect(result.valid).toBe(false);
      expect(result.errors.some((e) => e.includes('missing'))).toBe(true);
    });
  });
});
