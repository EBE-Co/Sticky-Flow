// StickyFlow — MCP Token Administration REST Endpoints (task 4.2).
//
// Implements the admin API for MCP token management:
//   GET    /api/admin/mcp-tokens         — list all tokens (metadata only)
//   GET    /api/admin/mcp-tokens/:id     — get single token detail (no plaintext recovery)
//   POST   /api/admin/mcp-tokens         — create a new token (returns plaintext once)
//   PATCH  /api/admin/mcp-tokens/:id     — update display name or scope (no plaintext)
//   POST   /api/admin/mcp-tokens/:id/rotate  — rotate token (returns new plaintext once)
//   POST   /api/admin/mcp-tokens/:id/revoke  — revoke token (no plaintext)
//
// Security invariants (Requirements 11.6, 11.7):
//   - Plaintext token value appears ONLY in create and rotate responses.
//   - List, detail, update, and revoke responses include metadata but NO plaintext.
//   - No plaintext recovery is available after creation or rotation.
//
// Requirements: 6.8, 11.1, 11.2, 11.3, 11.4, 11.5, 11.6, 11.7

import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import type { McpToken, TokenScope } from '@kanban/domain';
import { authFailed, validationError } from '@kanban/domain';
import type { TokenService } from '../mcp/index.js';
import { toHttpError } from './httpError.js';
import type { OperationContext } from '@kanban/domain';

// ─── DTO helpers ──────────────────────────────────────────────────────────────

/**
 * Strips the internal tokenHash and produces a safe metadata-only DTO.
 * This is returned for list/detail/update/revoke responses.
 * Requirement 11.7: no plaintext token value in these responses.
 */
export function toTokenMetadataDto(token: McpToken): McpTokenMetadataDto {
  return {
    id: token.id,
    displayName: token.displayName,
    ownerType: token.ownerType,
    ownerUserId: token.ownerUserId,
    ownerAgentId: token.ownerAgentId,
    scope: token.scope,
    createdAt: token.createdAt,
    expiresAt: token.expiresAt,
    revokedAt: token.revokedAt,
    revokedBy: token.revokedBy,
    lastUsedAt: token.lastUsedAt,
  };
}

/**
 * DTO returned for create and rotate operations.
 * Includes the plaintext token value exactly once (Requirements 11.3, 11.7).
 */
export interface McpTokenCreateResponseDto extends McpTokenMetadataDto {
  /** Plaintext token value — shown exactly once. */
  plaintext: string;
}

/**
 * DTO for list/detail/update/revoke — metadata only, no plaintext.
 */
export interface McpTokenMetadataDto {
  id: string;
  displayName: string;
  ownerType: string;
  ownerUserId: string | null;
  ownerAgentId: string | null;
  scope: TokenScope;
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  revokedBy: string | null;
  lastUsedAt: string | null;
}

// ─── Permission check helper ──────────────────────────────────────────────────

export interface TokenAdminRouteDeps {
  tokenService: TokenService;
  /**
   * Checks whether the actor in the request context has the mcp_token:manage
   * permission. Returns true if authorized. Called with the actor's user ID.
   */
  hasPermission: (userId: string, permission: string) => Promise<boolean>;
}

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

// ─── Route registration ───────────────────────────────────────────────────────

/**
 * Registers MCP token administration routes on the Fastify app.
 * All routes require session authentication (handled by the global preHandler)
 * and the `mcp_token:manage` permission (Requirement 6.8).
 */
export function registerTokenAdminRoutes(
  app: FastifyInstance,
  deps: TokenAdminRouteDeps,
): void {
  const { tokenService, hasPermission } = deps;

  /** Verifies the requesting user has token management permission. */
  async function requireTokenAdmin(request: FastifyRequest): Promise<OperationContext> {
    const ctx = requireContext(request);
    const allowed = await hasPermission(ctx.actor.id, 'mcp_token:manage');
    if (!allowed) {
      throw authFailed('Bạn không có quyền quản lý MCP token.');
    }
    return ctx;
  }

  // GET /api/admin/mcp-tokens — list all tokens (Requirement 11.1)
  // Returns metadata only — no plaintext token value.
  app.get('/api/admin/mcp-tokens', async (request, reply) => {
    try {
      await requireTokenAdmin(request);
      const query = asRecord(request.query);
      const filter: { ownerUserId?: string; ownerAgentId?: string } = {};
      if (typeof query.ownerUserId === 'string' && query.ownerUserId.length > 0) {
        filter.ownerUserId = query.ownerUserId;
      }
      if (typeof query.ownerAgentId === 'string' && query.ownerAgentId.length > 0) {
        filter.ownerAgentId = query.ownerAgentId;
      }
      const tokens = await tokenService.list(
        Object.keys(filter).length > 0 ? filter : undefined,
      );
      const allItems = tokens.map(toTokenMetadataDto);
      const page = Math.max(1, parseInt(String(query.page ?? '1'), 10) || 1);
      const pageSize = Math.min(100, Math.max(1, parseInt(String(query.pageSize ?? '20'), 10) || 20));
      const start = (page - 1) * pageSize;
      const paginatedItems = allItems.slice(start, start + pageSize);
      return reply.status(200).send({ items: paginatedItems, total: allItems.length, page, pageSize });
    } catch (error) {
      return sendError(reply, error);
    }
  });

  // GET /api/admin/mcp-tokens/:id — get single token detail (Requirement 11.6)
  // No plaintext recovery is available — returns metadata only.
  app.get('/api/admin/mcp-tokens/:id', async (request, reply) => {
    try {
      await requireTokenAdmin(request);
      const { id } = request.params as { id: string };
      const token = await tokenService.getById(id);
      if (token === undefined) {
        throw validationError('Token không tồn tại.', 'tokenId');
      }
      return reply.status(200).send(toTokenMetadataDto(token));
    } catch (error) {
      return sendError(reply, error);
    }
  });

  // POST /api/admin/mcp-tokens — create a new token (Requirement 11.2, 11.7)
  // Returns plaintext token value exactly once in the response.
  app.post('/api/admin/mcp-tokens', async (request, reply) => {
    try {
      const ctx = await requireTokenAdmin(request);
      const body = asRecord(request.body);
      const result = await tokenService.create(
        {
          displayName: body.displayName as string | undefined,
          ownerType: body.ownerType as 'user' | 'agent' | undefined,
          ownerUserId: body.ownerUserId as string | undefined,
          ownerAgentId: body.ownerAgentId as string | undefined,
          scope: body.scope as TokenScope | undefined,
          expiresAt: body.expiresAt as string | undefined,
        },
        ctx.actor.id,
      );
      // Return plaintext exactly once (Req 11.7)
      const responseDto: McpTokenCreateResponseDto = {
        ...toTokenMetadataDto(result.token),
        plaintext: result.plaintext,
      };
      return reply.status(201).send(responseDto);
    } catch (error) {
      return sendError(reply, error);
    }
  });

  // PATCH /api/admin/mcp-tokens/:id — update display name or scope (Requirement 11.4)
  // Returns updated metadata — no plaintext token value.
  app.patch('/api/admin/mcp-tokens/:id', async (request, reply) => {
    try {
      await requireTokenAdmin(request);
      const { id } = request.params as { id: string };
      const body = asRecord(request.body);
      const fields: { displayName?: string; scope?: TokenScope } = {};
      if (typeof body.displayName === 'string' && body.displayName.trim().length > 0) {
        fields.displayName = body.displayName.trim();
      }
      if (body.scope !== undefined && body.scope !== null) {
        fields.scope = body.scope as TokenScope;
      }
      if (Object.keys(fields).length === 0) {
        throw validationError('Cần cung cấp ít nhất displayName hoặc scope để cập nhật.', 'body');
      }
      const updated = await tokenService.update(id, fields);
      return reply.status(200).send(toTokenMetadataDto(updated));
    } catch (error) {
      return sendError(reply, error);
    }
  });

  // POST /api/admin/mcp-tokens/:id/rotate — rotate token (Requirement 11.3)
  // Revokes the previous token before returning the new plaintext exactly once.
  app.post('/api/admin/mcp-tokens/:id/rotate', async (request, reply) => {
    try {
      const ctx = await requireTokenAdmin(request);
      const { id } = request.params as { id: string };
      const result = await tokenService.rotate(id, ctx.actor.id);
      // Return new plaintext exactly once (Req 11.3, 11.7)
      const responseDto: McpTokenCreateResponseDto = {
        ...toTokenMetadataDto(result.token),
        plaintext: result.plaintext,
      };
      return reply.status(200).send(responseDto);
    } catch (error) {
      return sendError(reply, error);
    }
  });

  // POST /api/admin/mcp-tokens/:id/revoke — revoke a token (Requirement 11.5)
  // Returns revoked token metadata — no plaintext token value.
  app.post('/api/admin/mcp-tokens/:id/revoke', async (request, reply) => {
    try {
      const ctx = await requireTokenAdmin(request);
      const { id } = request.params as { id: string };
      const revoked = await tokenService.revoke(id, ctx.actor.id);
      return reply.status(200).send(toTokenMetadataDto(revoked));
    } catch (error) {
      return sendError(reply, error);
    }
  });
}
