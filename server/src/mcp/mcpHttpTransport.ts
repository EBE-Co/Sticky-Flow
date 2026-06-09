// StickyFlow — Authenticated Streamable HTTP MCP Protocol Handler (Task 5.1).
//
// Implements the Streamable_HTTP_MCP_Endpoint over HTTPS for hosted MCP client
// connections. This module:
//   * Exposes a Fastify route at the configured MCP path that handles
//     POST (JSON-RPC messages) and GET (SSE for server-initiated notifications).
//   * Requires `Authorization: Bearer <token>` before initialize, tool
//     discovery, or tool execution (Req 2.2, 2.5, 2.6).
//   * Validates incoming JSON-RPC messages and returns protocol errors for
//     malformed messages without executing tools (Req 2.7).
//   * Ensures no IDE access to database credentials, filesystem paths, or
//     internal environment variables is required (Req 2.8).
//   * Uses the @modelcontextprotocol/sdk StreamableHTTPServerTransport.
//
// Requirements: 2.1, 2.2, 2.5, 2.6, 2.7, 2.8, 10.1

import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { MCP_TOOLS } from './tools.js';
import type { McpToolDispatcher } from './handler.js';
import type { TokenService } from './tokenService.js';
import type { LegacyTokenConversionService } from './legacyTokenConversion.js';
import type { AuthService } from '../auth/authService.js';
import type { OperationContext, OwnerType } from '@kanban/domain';

/**
 * Derives a human-readable attribution name from a token owner id when no
 * account display name can be resolved (e.g. the owner record is missing or no
 * resolver was wired). Strips a leading owner-type prefix and appends the owner
 * type, so `('agent', 'agent-admin')` → `"admin agent"`. This is a last-resort
 * fallback; production wiring resolves the real `ai_agent`/`user` display name.
 */
export function humanizeOwnerName(ownerType: OwnerType, ownerId: string): string {
  let core = ownerId;
  const prefix = `${ownerType}-`;
  if (core.toLowerCase().startsWith(prefix)) {
    core = core.slice(prefix.length);
  }
  core = core.replace(/[-_]+/g, ' ').trim();
  if (core.length === 0) {
    return ownerId;
  }
  return `${core} ${ownerType}`;
}

// ─── Configuration ─────────────────────────────────────────────────────────────

/** Options for registering the MCP HTTP transport endpoint. */
export interface McpHttpTransportOptions {
  /** The Fastify instance to register routes on. */
  app: FastifyInstance;
  /** The MCP tool dispatcher (handles tool calls). */
  dispatcher: McpToolDispatcher;
  /** Token service for per-user/per-agent MCP token authentication. */
  tokenService: TokenService;
  /** Legacy token conversion service for checking legacy auth mode. */
  legacyTokenService?: LegacyTokenConversionService;
  /** Auth service for legacy agent authentication fallback. */
  authService?: AuthService;
  /**
   * Resolves a token owner's display name for MCP attribution
   * (`ownerAgentId → ai_agent.display_name`, `ownerUserId → user.display_name`).
   * When omitted, or when it returns `undefined`, the transport falls back to a
   * humanized form of the owner id. The token's free-text `displayName` is
   * never used for attribution (Bug 4).
   */
  resolveOwnerDisplayName?: (
    ownerType: OwnerType,
    ownerId: string,
  ) => Promise<string | undefined> | string | undefined;
  /** The route path for MCP endpoint. Defaults to '/mcp'. */
  path?: string;
  /** Whether to use stateful sessions. Defaults to true. */
  stateful?: boolean;
}

/** Result of registering the MCP HTTP transport. */
export interface McpHttpTransportHandle {
  /** Close all active sessions and clean up. */
  close(): Promise<void>;
}

// ─── Auth extraction ───────────────────────────────────────────────────────────

/**
 * Extracts the Bearer token from the Authorization header.
 * Returns undefined if the header is missing, empty, or malformed.
 */
export function extractBearerToken(authHeader: string | undefined): string | undefined {
  if (typeof authHeader !== 'string' || authHeader.length === 0) {
    return undefined;
  }
  const parts = authHeader.split(' ');
  if (parts.length !== 2 || parts[0].toLowerCase() !== 'bearer') {
    return undefined;
  }
  const token = parts[1].trim();
  return token.length > 0 ? token : undefined;
}

// ─── JSON-RPC validation ───────────────────────────────────────────────────────

/**
 * Validates that a parsed value is a valid JSON-RPC 2.0 message (request or
 * notification). Returns an error response object if invalid, or null if valid.
 */
export function validateJsonRpcMessage(msg: unknown): { id: null; error: { code: number; message: string } } | null {
  if (msg === null || typeof msg !== 'object' || Array.isArray(msg)) {
    return {
      id: null,
      error: { code: -32600, message: 'Invalid Request: message must be a JSON object' },
    };
  }

  const obj = msg as Record<string, unknown>;

  // jsonrpc field must be exactly "2.0"
  if (obj.jsonrpc !== '2.0') {
    return {
      id: null,
      error: { code: -32600, message: 'Invalid Request: jsonrpc field must be "2.0"' },
    };
  }

  // A request/notification must have a method string
  if ('method' in obj) {
    if (typeof obj.method !== 'string' || obj.method.length === 0) {
      return {
        id: null,
        error: { code: -32600, message: 'Invalid Request: method must be a non-empty string' },
      };
    }
  } else if (!('result' in obj || 'error' in obj)) {
    // Not a response either — malformed
    return {
      id: null,
      error: { code: -32600, message: 'Invalid Request: must contain method, result, or error' },
    };
  }

  return null; // valid
}

/**
 * Validates a raw body that should be JSON-RPC (single or batch).
 * Returns an array of error objects for malformed messages, or null if all valid.
 */
export function validateJsonRpcBody(body: unknown): object[] | null {
  if (body === null || body === undefined) {
    return [{ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error: empty body' } }];
  }

  // Handle batch: array of messages
  if (Array.isArray(body)) {
    if (body.length === 0) {
      return [{ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request: empty batch' } }];
    }
    const errors: object[] = [];
    for (const msg of body) {
      const err = validateJsonRpcMessage(msg);
      if (err !== null) {
        errors.push({ jsonrpc: '2.0', ...err });
      }
    }
    return errors.length > 0 ? errors : null;
  }

  // Single message
  const err = validateJsonRpcMessage(body);
  return err !== null ? [{ jsonrpc: '2.0', ...err }] : null;
}

// ─── MCP Server factory ────────────────────────────────────────────────────────

/**
 * Creates and configures an McpServer instance with the tool catalog.
 * The server registers all tools from MCP_TOOLS and delegates execution
 * to the provided dispatcher.
 */
function createMcpServerInstance(
  dispatcher: McpToolDispatcher,
  authenticatedCtx: OperationContext,
): McpServer {
  const server = new McpServer(
    { name: 'StickyFlow MCP Server', version: '1.0.0' },
    {
      capabilities: {
        tools: {},
      },
    },
  );

  // Register a single low-level `tools/call` handler on the underlying Server.
  //
  // We deliberately AVOID `McpServer.tool(name, description, cb)`: when a tool
  // is registered without an input schema, the SDK invokes the callback with
  // the RequestHandlerExtra object (signal, sessionId, _meta, sendNotification,
  // …) as its FIRST argument instead of the tool arguments. Those extra fields
  // then fail our strict (`additionalProperties: false`) schema validation, so
  // every tool call was rejected. Reading `request.params.arguments` directly
  // gives us exactly the arguments the client sent (Req 7.3–7.7).
  server.server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const toolName = request.params.name;
    const args = (request.params.arguments ?? {}) as Record<string, unknown>;
    try {
      const result = await dispatcher.dispatch(toolName, args, authenticatedCtx);
      if (result.kind === 'entity') {
        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify({ entityId: result.entityId, entityState: result.entityState }),
            },
          ],
        };
      }
      // list result
      return {
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify({ entities: result.entities }),
          },
        ],
      };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      return {
        content: [{ type: 'text' as const, text: message }],
        isError: true,
      };
    }
  });

  return server;
}

// ─── Transport registration ────────────────────────────────────────────────────

/** Active transports keyed by session id for stateful sessions. */
const activeSessions = new Map<string, { transport: StreamableHTTPServerTransport; server: McpServer }>();

/**
 * Registers the Streamable HTTP MCP endpoint on the Fastify app.
 *
 * The endpoint:
 *   - Requires Bearer token in Authorization header before any operation
 *   - Validates JSON-RPC messages and returns protocol errors for malformed ones
 *   - Creates a per-session MCP server instance after successful authentication
 *   - Does not expose any database credentials, paths, or env vars to clients
 *
 * Req 2.1: Expose over HTTPS (HTTPS is handled by production reverse proxy / config)
 * Req 2.2: Authenticated MCP session for valid token
 * Req 2.5: Reject missing/invalid auth before tool discovery or execution
 * Req 2.6: Block tool execution without valid authorization
 * Req 2.7: Return protocol error for malformed JSON-RPC
 * Req 2.8: No IDE access to internal credentials/paths required
 */
export function registerMcpHttpTransport(options: McpHttpTransportOptions): McpHttpTransportHandle {
  const {
    app,
    dispatcher,
    tokenService,
    legacyTokenService,
    authService,
    resolveOwnerDisplayName,
    path = '/mcp',
    stateful = true,
  } = options;

  // Register MCP routes in an encapsulated plugin context so the custom
  // content type parser does not affect other routes in the app.
  app.register(async function mcpPlugin(instance) {
    // Disable Fastify's built-in body parsing for the MCP endpoint so we can
    // handle raw JSON-RPC messages directly and validate them ourselves.
    instance.addContentTypeParser(
      'application/json',
      { parseAs: 'string', bodyLimit: 4 * 1024 * 1024 },
      (_req, body, done) => {
        try {
          const parsed = JSON.parse(body as string);
          done(null, parsed);
        } catch {
          done(null, undefined);
        }
      },
    );

    // POST /mcp — handles JSON-RPC messages (initialize, tools/list, tools/call, etc.)
    instance.post(path, async (request: FastifyRequest, reply: FastifyReply) => {
    // 1. Authenticate: require Bearer token (Req 2.5, 2.6)
    const bearerToken = extractBearerToken(request.headers.authorization);
    if (bearerToken === undefined) {
      return reply.status(401).send({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32001, message: 'Unauthorized: missing or invalid Authorization header. Bearer token required.' },
      });
    }

    let ctx: OperationContext;
    try {
      const authResult = await tokenService.authenticate(bearerToken);
      const authenticatedToken = authResult.token;
      const ownerId = authenticatedToken.ownerType === 'user'
        ? authenticatedToken.ownerUserId!
        : authenticatedToken.ownerAgentId!;
      // Attribute MCP changes to the linked account's agent/user name resolved
      // from the token owner — never the token's free-text label (Bug 4).
      let displayName: string | undefined;
      if (resolveOwnerDisplayName) {
        displayName = await resolveOwnerDisplayName(authenticatedToken.ownerType, ownerId);
      }
      if (!displayName) {
        displayName = humanizeOwnerName(authenticatedToken.ownerType, ownerId);
      }
      ctx = {
        actor: {
          id: ownerId,
          displayName,
          type: authenticatedToken.ownerType,
        },
        origin: 'MCP',
        // Carry the token's project scope so project-gated tools (create_task)
        // can resolve a project before any write (Bug 1).
        projectScope: authenticatedToken.scope.projectIds,
      };
    } catch {
      // Per-user/per-agent token auth failed. Try legacy global token fallback
      // if legacy mode allows it (Req 12.4, 12.5).
      if (legacyTokenService && legacyTokenService.isLegacyAuthAccepted() && authService) {
        try {
          ctx = await authService.authenticateAgent(bearerToken);
        } catch {
          return reply.status(401).send({
            jsonrpc: '2.0',
            id: null,
            error: { code: -32001, message: 'Unauthorized: invalid, expired, or revoked MCP token.' },
          });
        }
      } else {
        return reply.status(401).send({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32001, message: 'Unauthorized: invalid, expired, or revoked MCP token.' },
        });
      }
    }

    // 2. Validate JSON-RPC structure (Req 2.7)
    const body = request.body;
    if (body === undefined || body === null) {
      return reply.status(400).send({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error: request body is not valid JSON' },
      });
    }

    const validationErrors = validateJsonRpcBody(body);
    if (validationErrors !== null) {
      return reply.status(400).send(
        validationErrors.length === 1 ? validationErrors[0] : validationErrors,
      );
    }

    // Handle tools/list directly — return full inputSchema from our catalog
    // because MCP SDK v1.29 doesn't expose raw JSON schemas through server.tool().
    const jsonRpcMsg = body as Record<string, unknown>;
    if (jsonRpcMsg.method === 'tools/list') {
      const toolsList = MCP_TOOLS.map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema,
      }));
      const sseData = JSON.stringify({ jsonrpc: '2.0', id: jsonRpcMsg.id, result: { tools: toolsList } });
      reply.raw.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      reply.raw.write(`event: message\ndata: ${sseData}\n\n`);
      reply.raw.end();
      reply.hijack();
      return;
    }

    // 3. Get or create transport and MCP server for this session
    const sessionId = request.headers['mcp-session-id'] as string | undefined;
    let transport: StreamableHTTPServerTransport;
    let mcpServer: McpServer;

    if (stateful && sessionId && activeSessions.has(sessionId)) {
      // Reuse existing session
      const session = activeSessions.get(sessionId)!;
      transport = session.transport;
      mcpServer = session.server;
    } else {
      // Create new stateless transport — each request is independent.
      // This ensures stdio bridge and remote clients work without session tracking.
      transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
      });
      mcpServer = createMcpServerInstance(dispatcher, ctx);

      await mcpServer.connect(transport);
    }

    // 4. Delegate to the SDK transport — it handles JSON-RPC dispatch, SSE, etc.
    // Convert Fastify request/reply to Node.js IncomingMessage/ServerResponse
    await transport.handleRequest(request.raw, reply.raw, body);

    // Mark reply as sent (Fastify should not re-send)
    reply.hijack();
  });

  // GET /mcp — SSE endpoint for server-initiated notifications (optional)
  // Per MCP Streamable HTTP spec: if no session exists, return 405 to signal
  // the client should use POST for initialize first.
  instance.get(path, async (request: FastifyRequest, reply: FastifyReply) => {
    // Look up existing session for GET SSE
    const sessionId = request.headers['mcp-session-id'] as string | undefined;
    if (!sessionId || !activeSessions.has(sessionId)) {
      return reply.status(405).header('Allow', 'POST, DELETE').send();
    }

    // Authenticate
    const bearerToken = extractBearerToken(request.headers.authorization);
    if (bearerToken === undefined) {
      return reply.status(401).send({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32001, message: 'Unauthorized: Bearer token required.' },
      });
    }

    try {
      await tokenService.authenticate(bearerToken);
    } catch {
      return reply.status(401).send({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32001, message: 'Unauthorized: invalid, expired, or revoked MCP token.' },
      });
    }

    const session = activeSessions.get(sessionId)!;
    await session.transport.handleRequest(request.raw, reply.raw);
    reply.hijack();
  });

  // DELETE /mcp — session termination
  instance.delete(path, async (request: FastifyRequest, reply: FastifyReply) => {
    const sessionId = request.headers['mcp-session-id'] as string | undefined;
    if (sessionId && activeSessions.has(sessionId)) {
      const session = activeSessions.get(sessionId)!;
      await session.transport.close();
      activeSessions.delete(sessionId);
      return reply.status(204).send();
    }
    return reply.status(404).send({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32600, message: 'Session not found.' },
    });
  });

  }); // end mcpPlugin

  return {
    async close() {
      for (const [id, session] of activeSessions) {
        await session.transport.close();
        activeSessions.delete(id);
      }
    },
  };
}
