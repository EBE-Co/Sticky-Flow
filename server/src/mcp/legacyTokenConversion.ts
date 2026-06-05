// StickyFlow — Legacy Global MCP Token Conversion Service (task 4.3).
//
// Implements the legacy token conversion endpoint behavior:
//   * Convert configured legacy MCP_AUTH_TOKEN into an owned scoped MCP_Token.
//   * Never display the original environment secret value in responses.
//   * Reject legacy-only authentication when legacy global token mode is disabled.
//   * Expose admin warning when mode is 'enabled-with-warning'.
//
// Requirements: 12.1, 12.2, 12.3, 12.4, 12.5

import type { LegacyGlobalTokenMode, McpToken, OperationContext, TokenScope } from '@kanban/domain';
import { validationError } from '@kanban/domain';
import type { TokenService, CreateTokenInput } from './tokenService.js';

// ─── Interfaces ───────────────────────────────────────────────────────────────

/**
 * Input for the legacy token conversion request.
 * Admin specifies who will own the converted token and what scope it gets.
 */
export interface LegacyTokenConversionInput {
  /** Display name for the newly created MCP token. */
  displayName: string;
  /** Owner type for the converted token. */
  ownerType: 'user' | 'agent';
  /** If ownerType='user', the user id. */
  ownerUserId?: string | null;
  /** If ownerType='agent', the agent id. */
  ownerAgentId?: string | null;
  /** The scope to assign to the converted token. */
  scope: TokenScope;
  /** Optional expiration timestamp. */
  expiresAt?: string | null;
}

/**
 * Result of a successful legacy token conversion.
 * Identifies the created token by id WITHOUT the original environment secret.
 * Requirement 12.2: The original environment value is never displayed.
 */
export interface LegacyTokenConversionResult {
  /** The newly created MCP token metadata (no plaintext of original env secret). */
  token: McpToken;
  /** A message confirming conversion. */
  message: string;
}

/**
 * Warning state information exposed to admin when legacy mode is enabled.
 * Requirement 12.3.
 */
export interface LegacyTokenWarningState {
  /** Whether legacy global token mode is active. */
  legacyModeActive: boolean;
  /** The current mode setting. */
  mode: LegacyGlobalTokenMode;
  /** Warning message shown to admin. */
  warning: string | null;
}

// ─── Dependencies ─────────────────────────────────────────────────────────────

export interface LegacyTokenConversionDeps {
  /** The token service for creating new managed tokens. */
  tokenService: TokenService;
  /** The configured legacy MCP_AUTH_TOKEN value (from environment). */
  legacyAuthToken: string;
  /** Current legacy global token mode from ProductionSecurityConfig. */
  legacyGlobalTokenMode: LegacyGlobalTokenMode;
}

// ─── Service ──────────────────────────────────────────────────────────────────

export interface LegacyTokenConversionService {
  /**
   * Converts the configured legacy global token into a new owned scoped MCP token.
   * The created token has its own new plaintext value — the original env secret is
   * never exposed in the response (Req 12.2).
   *
   * Requirement 12.1: allows conversion when a legacy MCP_AUTH_TOKEN is configured.
   */
  convert(input: LegacyTokenConversionInput, actor: OperationContext): Promise<LegacyTokenConversionResult>;

  /**
   * Returns the current legacy token warning state.
   * Requirement 12.3: if legacy mode remains enabled, display admin warning.
   */
  getWarningState(): LegacyTokenWarningState;

  /**
   * Checks whether legacy-only authentication should be accepted.
   * Requirement 12.4: when mode is 'disabled', reject legacy-only auth.
   * Returns true if legacy auth is accepted, false if rejected.
   */
  isLegacyAuthAccepted(): boolean;
}

/**
 * Creates a LegacyTokenConversionService.
 */
export function createLegacyTokenConversionService(
  deps: LegacyTokenConversionDeps,
): LegacyTokenConversionService {
  const { tokenService, legacyAuthToken, legacyGlobalTokenMode } = deps;

  return {
    async convert(input, _actor) {
      // Validate that a legacy token is configured (Req 12.1)
      if (!legacyAuthToken || legacyAuthToken.trim().length === 0) {
        throw validationError(
          'No legacy MCP_AUTH_TOKEN is configured. Conversion is not applicable.',
          'legacyToken',
        );
      }

      // Validate mode allows conversion (must not be 'disabled' if we want to convert)
      // Actually conversion is allowed in all modes when a legacy token exists —
      // it's the migration path. The mode controls ongoing AUTH behavior.
      // Conversion creates a new token without displaying the env secret.

      // Validate required fields in input
      if (!input.displayName || input.displayName.trim().length === 0) {
        throw validationError('Display name is required for conversion.', 'displayName');
      }
      if (!input.ownerType || (input.ownerType !== 'user' && input.ownerType !== 'agent')) {
        throw validationError('Owner type must be "user" or "agent".', 'ownerType');
      }
      if (!input.scope || !Array.isArray(input.scope.permissions) || input.scope.permissions.length === 0) {
        throw validationError('Token scope with at least one permission is required.', 'scope');
      }

      // Create a NEW owned scoped token through the token service.
      // This generates its own new plaintext — we do NOT pass the env secret.
      // Requirement 12.2: the original environment value is never displayed.
      const createInput: CreateTokenInput = {
        displayName: input.displayName.trim(),
        ownerType: input.ownerType,
        ownerUserId: input.ownerUserId ?? null,
        ownerAgentId: input.ownerAgentId ?? null,
        scope: input.scope,
        expiresAt: input.expiresAt ?? null,
      };

      const result = await tokenService.create(createInput);

      // Return the token metadata WITHOUT the plaintext of either the new token
      // or the original env secret. The response identifies the token by id only.
      // Requirement 12.2: conversion response never displays original env value.
      return {
        token: result.token,
        message:
          'Legacy token converted successfully. The new MCP token has been created ' +
          `with identifier "${result.token.id}". The original environment secret is not displayed.`,
      };
    },

    getWarningState() {
      // Requirement 12.3: display admin warning when legacy mode remains enabled
      if (legacyGlobalTokenMode === 'enabled-with-warning') {
        return {
          legacyModeActive: true,
          mode: legacyGlobalTokenMode,
          warning:
            'Global token mode is not recommended for team hosted deployment. ' +
            'Consider migrating to per-user/per-agent tokens and disabling legacy mode.',
        };
      }

      if (legacyGlobalTokenMode === 'conversion-only') {
        return {
          legacyModeActive: false,
          mode: legacyGlobalTokenMode,
          warning:
            'Legacy token mode is set to conversion-only. ' +
            'The legacy global token can be converted but cannot be used for ongoing MCP authentication.',
        };
      }

      // mode === 'disabled'
      return {
        legacyModeActive: false,
        mode: legacyGlobalTokenMode,
        warning: null,
      };
    },

    isLegacyAuthAccepted() {
      // Requirement 12.4: when legacy global token mode is disabled, reject
      // MCP requests authenticated only by the legacy global token.
      // 'enabled-with-warning' still accepts legacy auth (with the warning).
      // 'conversion-only' rejects ongoing legacy auth (only conversion is allowed).
      return legacyGlobalTokenMode === 'enabled-with-warning';
    },
  };
}
