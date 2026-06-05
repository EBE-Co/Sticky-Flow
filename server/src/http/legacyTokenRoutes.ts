// StickyFlow — Legacy Global MCP Token Conversion REST Endpoint (task 4.3).
//
// Implements:
//   POST /api/admin/legacy-token/convert — converts the configured legacy token
//   GET  /api/admin/legacy-token/status  — returns current legacy mode warning state
//
// Security invariants (Requirements 12.1, 12.2, 12.3, 12.4, 12.5):
//   - The original environment MCP_AUTH_TOKEN value is NEVER displayed in responses.
//   - The conversion creates a new owned scoped token identified by token id only.
//   - The warning state is exposed to admin when legacy mode is enabled-with-warning.
//   - Legacy-only auth is rejected when disabled.
//
// Requirements: 12.1, 12.2, 12.3, 12.4, 12.5

import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import type { OperationContext, TokenScope } from '@kanban/domain';
import { authFailed } from '@kanban/domain';
import type { LegacyTokenConversionService } from '../mcp/legacyTokenConversion.js';
import { toHttpError } from './httpError.js';
import { toTokenMetadataDto } from './tokenAdminRoutes.js';

// ─── Response DTOs ────────────────────────────────────────────────────────────

/**
 * DTO for legacy token conversion response.
 * Contains the token metadata (id, displayName, etc.) but NO plaintext —
 * neither the new token plaintext nor the original environment secret.
 * Requirement 12.2.
 */
export interface LegacyTokenConversionResponseDto {
  /** Created token metadata (no plaintext). */
  token: ReturnType<typeof toTokenMetadataDto>;
  /** Informational message. */
  message: string;
}

/**
 * DTO for legacy token warning state response.
 * Requirement 12.3.
 */
export interface LegacyTokenWarningResponseDto {
  legacyModeActive: boolean;
  mode: string;
  warning: string | null;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** Narrow an unknown request body to a string-keyed record. */
function asRecord(body: unknown): Record<string, unknown> {
  return typeof body === 'object' && body !== null
    ? (body as Record<string, unknown>)
    : {};
}

/** Writes an error response to the reply. */
function sendError(reply: FastifyReply, error: unknown): void {
  const { status, body } = toHttpError(error);
  void reply.status(status).send(body);
}

/** Gets the authenticated OperationContext or throws. */
function requireContext(request: FastifyRequest): OperationContext {
  const ctx = request.operationContext;
  if (ctx === undefined) {
    throw authFailed('Vui lòng đăng nhập lại.');
  }
  return ctx;
}

// ─── Route Deps ───────────────────────────────────────────────────────────────

export interface LegacyTokenRouteDeps {
  legacyTokenService: LegacyTokenConversionService;
  /**
   * Checks whether the actor has the required admin permission.
   */
  hasPermission: (userId: string, permission: string) => Promise<boolean>;
}

// ─── Route Registration ───────────────────────────────────────────────────────

/**
 * Registers legacy token conversion routes on the Fastify app.
 * All routes require session authentication and the `mcp_token:manage` permission.
 */
export function registerLegacyTokenRoutes(
  app: FastifyInstance,
  deps: LegacyTokenRouteDeps,
): void {
  const { legacyTokenService, hasPermission } = deps;

  /** Verifies the requesting user has token management permission. */
  async function requireTokenAdmin(request: FastifyRequest): Promise<OperationContext> {
    const ctx = requireContext(request);
    const allowed = await hasPermission(ctx.actor.id, 'mcp_token:manage');
    if (!allowed) {
      throw authFailed('Bạn không có quyền quản lý MCP token.');
    }
    return ctx;
  }

  // POST /api/admin/legacy-token/convert — convert legacy token (Requirement 12.1, 12.2)
  // The original env secret is NEVER returned. Response contains token id only.
  app.post('/api/admin/legacy-token/convert', async (request, reply) => {
    try {
      const ctx = await requireTokenAdmin(request);
      const body = asRecord(request.body);

      const result = await legacyTokenService.convert(
        {
          displayName: body.displayName as string,
          ownerType: body.ownerType as 'user' | 'agent',
          ownerUserId: body.ownerUserId as string | undefined,
          ownerAgentId: body.ownerAgentId as string | undefined,
          scope: body.scope as TokenScope,
          expiresAt: body.expiresAt as string | undefined,
        },
        ctx,
      );

      // Return token metadata without plaintext (Req 12.2)
      const responseDto: LegacyTokenConversionResponseDto = {
        token: toTokenMetadataDto(result.token),
        message: result.message,
      };
      return reply.status(201).send(responseDto);
    } catch (error) {
      return sendError(reply, error);
    }
  });

  // GET /api/admin/legacy-token/status — legacy mode warning state (Requirement 12.3)
  app.get('/api/admin/legacy-token/status', async (request, reply) => {
    try {
      await requireTokenAdmin(request);
      const warningState = legacyTokenService.getWarningState();
      const responseDto: LegacyTokenWarningResponseDto = {
        legacyModeActive: warningState.legacyModeActive,
        mode: warningState.mode,
        warning: warningState.warning,
      };
      return reply.status(200).send(responseDto);
    } catch (error) {
      return sendError(reply, error);
    }
  });
}
