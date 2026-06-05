// StickyFlow — Legacy Global MCP Token Conversion Service tests (task 4.3).
//
// Validates:
//   * Legacy token conversion creates a new owned scoped token (Req 12.1)
//   * Conversion response identifies token by id without original env secret (Req 12.2)
//   * Warning state exposed when legacy mode is enabled-with-warning (Req 12.3)
//   * Legacy-only auth rejected when mode is disabled (Req 12.4)
//   * Deployments work without MCP_AUTH_TOKEN as primary credential (Req 12.5)

import { describe, it, expect } from 'vitest';
import type { McpToken, TokenScope } from '@kanban/domain';
import type { TokenService } from './tokenService.js';
import { hashToken } from './tokenService.js';
import {
  createLegacyTokenConversionService,
  type LegacyTokenConversionDeps,
  type LegacyTokenConversionInput,
} from './legacyTokenConversion.js';

// ─── Fixtures ─────────────────────────────────────────────────────────────────

const LEGACY_AUTH_TOKEN = 'legacy_secret_value_do_not_expose';

const ADMIN_CONTEXT = {
  actor: { id: 'admin-1', displayName: 'Admin', type: 'user' as const },
  origin: 'API' as const,
};

function makeFakeTokenService(): TokenService {
  let idCounter = 0;
  return {
    async create(input) {
      idCounter++;
      const plaintext = `sftkn_${'a'.repeat(64)}`;
      const token: McpToken = {
        id: `converted-tok-${idCounter}`,
        tokenHash: hashToken(plaintext),
        displayName: input.displayName || 'Token',
        ownerType: input.ownerType || 'user',
        ownerUserId: input.ownerType === 'agent' ? null : (input.ownerUserId || 'user-1'),
        ownerAgentId: input.ownerType === 'agent' ? (input.ownerAgentId || 'agent-1') : null,
        scope: input.scope || { projectIds: [], permissions: ['project:read'] },
        createdAt: '2024-06-15T12:00:00Z',
        expiresAt: input.expiresAt || null,
        revokedAt: null,
        revokedBy: null,
        lastUsedAt: null,
      };
      return { plaintext, token };
    },
    async authenticate() { return { token: {} as McpToken }; },
    async revoke() { return {} as McpToken; },
    async rotate() { return { plaintext: '', token: {} as McpToken }; },
    async update() { return {} as McpToken; },
    async list() { return []; },
    async getById() { return undefined; },
    async validateScope() { return { valid: true, errors: [] }; },
  };
}

function makeDeps(overrides?: Partial<LegacyTokenConversionDeps>): LegacyTokenConversionDeps {
  return {
    tokenService: makeFakeTokenService(),
    legacyAuthToken: LEGACY_AUTH_TOKEN,
    legacyGlobalTokenMode: 'disabled',
    ...overrides,
  };
}

const VALID_INPUT: LegacyTokenConversionInput = {
  displayName: 'Converted Legacy Token',
  ownerType: 'user',
  ownerUserId: 'admin-1',
  scope: { projectIds: ['project-1'], permissions: ['project:read', 'task:write'] },
};

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('LegacyTokenConversionService (task 4.3)', () => {
  describe('convert()', () => {
    it('creates a new owned scoped MCP token (Req 12.1)', async () => {
      const service = createLegacyTokenConversionService(makeDeps());
      const result = await service.convert(VALID_INPUT, ADMIN_CONTEXT);

      expect(result.token).toBeDefined();
      expect(result.token.id).toMatch(/^converted-tok-/);
      expect(result.token.displayName).toBe('Converted Legacy Token');
      expect(result.token.ownerType).toBe('user');
      expect(result.token.ownerUserId).toBe('admin-1');
      expect(result.token.scope).toEqual(VALID_INPUT.scope);
    });

    it('never displays the original environment secret value (Req 12.2)', async () => {
      const service = createLegacyTokenConversionService(makeDeps());
      const result = await service.convert(VALID_INPUT, ADMIN_CONTEXT);

      // The result message and token should never contain the legacy secret
      expect(result.message).not.toContain(LEGACY_AUTH_TOKEN);
      expect(JSON.stringify(result.token)).not.toContain(LEGACY_AUTH_TOKEN);
      // Token is identified by id only
      expect(result.message).toContain(result.token.id);
    });

    it('identifies the created token by token identifier (Req 12.2)', async () => {
      const service = createLegacyTokenConversionService(makeDeps());
      const result = await service.convert(VALID_INPUT, ADMIN_CONTEXT);

      expect(result.message).toContain(result.token.id);
      expect(result.token.id).toBeDefined();
      expect(result.token.id.length).toBeGreaterThan(0);
    });

    it('rejects conversion when no legacy token is configured', async () => {
      const service = createLegacyTokenConversionService(
        makeDeps({ legacyAuthToken: '' }),
      );

      await expect(service.convert(VALID_INPUT, ADMIN_CONTEXT)).rejects.toMatchObject({
        code: 'VALIDATION_ERROR',
      });
    });

    it('rejects conversion with missing displayName', async () => {
      const service = createLegacyTokenConversionService(makeDeps());
      const input = { ...VALID_INPUT, displayName: '' };

      await expect(service.convert(input, ADMIN_CONTEXT)).rejects.toMatchObject({
        code: 'VALIDATION_ERROR',
        field: 'displayName',
      });
    });

    it('rejects conversion with invalid ownerType', async () => {
      const service = createLegacyTokenConversionService(makeDeps());
      const input = { ...VALID_INPUT, ownerType: 'invalid' as any };

      await expect(service.convert(input, ADMIN_CONTEXT)).rejects.toMatchObject({
        code: 'VALIDATION_ERROR',
        field: 'ownerType',
      });
    });

    it('rejects conversion with empty scope permissions', async () => {
      const service = createLegacyTokenConversionService(makeDeps());
      const input = { ...VALID_INPUT, scope: { projectIds: [], permissions: [] } };

      await expect(service.convert(input, ADMIN_CONTEXT)).rejects.toMatchObject({
        code: 'VALIDATION_ERROR',
        field: 'scope',
      });
    });

    it('works in all legacy modes (conversion is always allowed)', async () => {
      for (const mode of ['disabled', 'conversion-only', 'enabled-with-warning'] as const) {
        const service = createLegacyTokenConversionService(
          makeDeps({ legacyGlobalTokenMode: mode }),
        );
        const result = await service.convert(VALID_INPUT, ADMIN_CONTEXT);
        expect(result.token.id).toBeDefined();
      }
    });

    it('supports agent owner type', async () => {
      const service = createLegacyTokenConversionService(makeDeps());
      const input: LegacyTokenConversionInput = {
        displayName: 'Agent Token',
        ownerType: 'agent',
        ownerAgentId: 'agent-1',
        scope: { projectIds: ['project-1'], permissions: ['project:read'] },
      };
      const result = await service.convert(input, ADMIN_CONTEXT);
      expect(result.token.ownerType).toBe('agent');
      expect(result.token.ownerAgentId).toBe('agent-1');
    });
  });

  describe('getWarningState()', () => {
    it('returns warning when mode is enabled-with-warning (Req 12.3)', () => {
      const service = createLegacyTokenConversionService(
        makeDeps({ legacyGlobalTokenMode: 'enabled-with-warning' }),
      );
      const state = service.getWarningState();

      expect(state.legacyModeActive).toBe(true);
      expect(state.mode).toBe('enabled-with-warning');
      expect(state.warning).not.toBeNull();
      expect(state.warning).toContain('not recommended');
    });

    it('returns no warning when mode is disabled', () => {
      const service = createLegacyTokenConversionService(
        makeDeps({ legacyGlobalTokenMode: 'disabled' }),
      );
      const state = service.getWarningState();

      expect(state.legacyModeActive).toBe(false);
      expect(state.mode).toBe('disabled');
      expect(state.warning).toBeNull();
    });

    it('returns conversion-only info when mode is conversion-only', () => {
      const service = createLegacyTokenConversionService(
        makeDeps({ legacyGlobalTokenMode: 'conversion-only' }),
      );
      const state = service.getWarningState();

      expect(state.legacyModeActive).toBe(false);
      expect(state.mode).toBe('conversion-only');
      expect(state.warning).not.toBeNull();
      expect(state.warning).toContain('conversion-only');
    });
  });

  describe('isLegacyAuthAccepted()', () => {
    it('returns false when mode is disabled (Req 12.4)', () => {
      const service = createLegacyTokenConversionService(
        makeDeps({ legacyGlobalTokenMode: 'disabled' }),
      );
      expect(service.isLegacyAuthAccepted()).toBe(false);
    });

    it('returns false when mode is conversion-only', () => {
      const service = createLegacyTokenConversionService(
        makeDeps({ legacyGlobalTokenMode: 'conversion-only' }),
      );
      expect(service.isLegacyAuthAccepted()).toBe(false);
    });

    it('returns true when mode is enabled-with-warning', () => {
      const service = createLegacyTokenConversionService(
        makeDeps({ legacyGlobalTokenMode: 'enabled-with-warning' }),
      );
      expect(service.isLegacyAuthAccepted()).toBe(true);
    });
  });
});
