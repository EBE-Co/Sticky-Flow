// StickyFlow (kanban-ai-agent-board) — Sync_Channel (WebSocket).
//
// Real-time change channel that pushes Task_Store change notifications to every
// connected Kanban_Board client (design.md "Sync_Channel"). It plays two roles:
//
//   1. As a {@link SyncEmitter} (the interface Task_Store depends on): after a
//      write commits, Task_Store calls `emit({ type, entityId, entity })` and
//      this channel broadcasts the JSON-serialized event to all OPEN clients
//      (Req 8.1, 8.3-8.6). Broadcasting is resilient — a failing or already
//      closed client never throws out of `emit`, so Task_Store's best-effort
//      post-commit emission stays safe and the committed operation is unaffected
//      (Req 8.2).
//
//   2. As a WebSocket server attached to the app's HTTP server. On each incoming
//      connection it authenticates using the session cookie (Req: clients
//      authenticate by session cookie on open): the `Cookie` header is parsed
//      for the session cookie and the injected `authenticate` function (in
//      production `Auth_Service.authenticateSession`) decides whether to accept
//      the socket or close it.
//
// The module is intentionally decoupled from the concrete transport for the
// parts that matter to tests: the broadcast logic works over a minimal
// {@link SyncClient} structural type (which the real `ws` socket satisfies), and
// the authentication decision is exposed as the standalone, injectable
// {@link handleSyncConnection}. Production wiring (task 13.1) uses
// {@link createSyncChannel} + {@link attachSyncChannel}.

import { WebSocketServer } from 'ws';
import type { WebSocket } from 'ws';
import type { Server as HttpServer, IncomingMessage } from 'node:http';
import { SESSION_COOKIE_NAME } from '../auth/index.js';
import type { SyncEmitter, SyncEvent } from '../store/index.js';
import type { SyncPublisher } from './syncPublisher.js';

/**
 * WebSocket `readyState` value meaning the connection is established and can
 * receive frames. Defined locally (rather than importing `WebSocket.OPEN`) so
 * the broadcast logic stays decoupled from the transport and is trivial to
 * exercise with mock clients in tests.
 */
export const WS_OPEN = 1;

/** WebSocket close code 1008 — "policy violation"; used to reject unauthenticated sockets. */
export const WS_POLICY_VIOLATION = 1008;

/** Default URL path the Sync_Channel WebSocket server listens on. */
export const DEFAULT_SYNC_PATH = '/ws';

/**
 * Minimal structural view of a connected WebSocket the channel needs. The real
 * `ws` socket satisfies this (its `send`/`close`/`on`/`readyState` are
 * compatible), and tests can supply a plain object with `vi.fn()` members.
 */
export interface SyncClient {
  /** Current connection state; `WS_OPEN` (1) means ready to receive. */
  readonly readyState: number;
  /** Sends one text frame. May throw if the socket is broken. */
  send(data: string): void;
  /** Closes the socket, optionally with a status code and reason. */
  close(code?: number, reason?: string): void;
  /** Registers an event listener (used to auto-remove on `'close'`). */
  on?(event: string, listener: (...args: unknown[]) => void): void;
}

/**
 * Result from session authentication for the sync connection. Contains at least
 * the user id so the publisher can track per-client project access.
 */
export interface SyncSessionResult {
  /** The authenticated user's id (for project-scoped delivery filtering). */
  userId: string;
}

/**
 * Resolves a session id to an authenticated context, or rejects/throws when the
 * session is missing or invalid. Matches `Auth_Service.authenticateSession`'s
 * shape; injected so the connection logic is testable without a real session
 * store.
 *
 * When a SyncPublisher is used, the resolved value should contain at minimum
 * `{ actor: { id } }` so the connection handler can extract the userId for
 * per-client project access tracking.
 */
export type AuthenticateSession = (sessionId: string) => Promise<unknown>;

/** Construction options for {@link WebSocketSyncChannel}. */
export interface WebSocketSyncChannelOptions {
  /**
   * Invoked when sending an event to a client throws. Best-effort delivery
   * means the error is reported here and otherwise swallowed so it never
   * propagates out of {@link WebSocketSyncChannel.emit} (Req 8.2).
   */
  readonly onSendError?: (error: unknown, event: SyncEvent) => void;
}

/**
 * The WebSocket Sync_Channel. Implements {@link SyncEmitter} so it can be handed
 * to Task_Store as its `syncEmitter`; managing the set of connected clients and
 * broadcasting committed change events to them.
 */
export class WebSocketSyncChannel implements SyncEmitter {
  private readonly clients = new Set<SyncClient>();
  private readonly onSendError: (error: unknown, event: SyncEvent) => void;

  constructor(options: WebSocketSyncChannelOptions = {}) {
    this.onSendError =
      options.onSendError ??
      (() => {
        /* swallow per-client send failures (Req 8.2) */
      });
  }

  /** Number of currently registered clients (open or not). */
  get clientCount(): number {
    return this.clients.size;
  }

  /**
   * Registers a connected client. If the client supports `on`, a one-shot
   * `'close'` listener is attached so the client is removed automatically when
   * the socket closes, preventing the set from leaking dead sockets.
   */
  addClient(client: SyncClient): void {
    this.clients.add(client);
    client.on?.('close', () => {
      this.removeClient(client);
    });
  }

  /** Removes a client from the broadcast set (no error if not present). */
  removeClient(client: SyncClient): void {
    this.clients.delete(client);
  }

  /**
   * Broadcasts one change event to every OPEN client as the JSON-serialized
   * shape `{ type, entityId, entity }` (Req 8.1, 8.3-8.6). Delivery is
   * resilient: clients that are not OPEN are skipped, and a `send` that throws
   * for one client is caught (routed to `onSendError`) so it neither aborts the
   * broadcast to the remaining clients nor propagates to the caller (Req 8.2).
   */
  emit(event: SyncEvent): void {
    const payload = JSON.stringify({
      type: event.type,
      entityId: event.entityId,
      entity: event.entity,
    });

    for (const client of this.clients) {
      if (client.readyState !== WS_OPEN) {
        continue;
      }
      try {
        client.send(payload);
      } catch (error) {
        this.onSendError(error, event);
      }
    }
  }
}

/**
 * Reads the value of a single cookie from a raw `Cookie` header. Returns
 * `undefined` when the header is absent or the named cookie is not present.
 * Values are URL-decoded best-effort (a malformed encoding falls back to the
 * raw value rather than throwing).
 */
export function readSessionCookie(
  cookieHeader: string | undefined,
  cookieName: string = SESSION_COOKIE_NAME,
): string | undefined {
  if (cookieHeader === undefined || cookieHeader.length === 0) {
    return undefined;
  }

  for (const part of cookieHeader.split(';')) {
    const separatorIndex = part.indexOf('=');
    if (separatorIndex === -1) {
      continue;
    }
    const name = part.slice(0, separatorIndex).trim();
    if (name !== cookieName) {
      continue;
    }
    const rawValue = part.slice(separatorIndex + 1).trim();
    try {
      return decodeURIComponent(rawValue);
    } catch {
      return rawValue;
    }
  }

  return undefined;
}

/** Parameters for {@link handleSyncConnection}. */
export interface HandleSyncConnectionParams {
  /** The freshly connected client to accept or reject. */
  readonly client: SyncClient;
  /** Raw `Cookie` request header from the WebSocket upgrade, if any. */
  readonly cookieHeader: string | undefined;
  /** Channel the client is added to when authentication succeeds. */
  readonly channel: WebSocketSyncChannel;
  /** Session authenticator (production: `Auth_Service.authenticateSession`). */
  readonly authenticate: AuthenticateSession;
  /** Cookie name carrying the session id. Defaults to `SESSION_COOKIE_NAME`. */
  readonly cookieName?: string;
  /** Optional hook invoked with the auth error when a connection is rejected. */
  readonly onAuthError?: (error: unknown) => void;
  /**
   * Optional SyncPublisher for project-scoped delivery (Task 8.3).
   * When provided, clients are also registered with the publisher using their
   * authenticated userId. The publisher handles project-scoped filtering.
   */
  readonly publisher?: SyncPublisher;
}

/** Closes a client as unauthenticated, never throwing out of the attempt. */
function closeUnauthenticated(client: SyncClient): void {
  try {
    client.close(WS_POLICY_VIOLATION, 'Unauthorized');
  } catch {
    /* a failing close must not break the connection handler */
  }
}

/**
 * Extracts the user id from an authentication result. Supports the common
 * OperationContext shape `{ actor: { id } }` returned by authenticateSession.
 * Returns undefined if the structure doesn't match.
 */
function extractUserId(authResult: unknown): string | undefined {
  if (typeof authResult !== 'object' || authResult === null) {
    return undefined;
  }
  const obj = authResult as Record<string, unknown>;
  if (typeof obj.actor === 'object' && obj.actor !== null) {
    const actor = obj.actor as Record<string, unknown>;
    if (typeof actor.id === 'string' && actor.id.length > 0) {
      return actor.id;
    }
  }
  // Fallback: direct userId field.
  if (typeof obj.userId === 'string' && obj.userId.length > 0) {
    return obj.userId;
  }
  return undefined;
}

/**
 * Authenticates a newly opened WebSocket connection by session cookie and
 * either accepts it (adding it to the channel) or closes it.
 *
 * The `Cookie` header is parsed for the session cookie; a missing/empty cookie
 * is rejected without calling `authenticate`. Otherwise the injected
 * `authenticate` is awaited: on success the client is added to the channel and
 * `true` is returned; if it rejects/throws the client is closed (policy
 * violation) and `false` is returned (the error is routed to `onAuthError`).
 *
 * When a `publisher` is provided, the authenticated client is also registered
 * with the SyncPublisher using the resolved userId for project-scoped delivery.
 *
 * Exposed standalone so the cookie-parsing + auth decision can be unit-tested
 * with a mock client and a mock `authenticate`.
 */
export async function handleSyncConnection(
  params: HandleSyncConnectionParams,
): Promise<boolean> {
  const {
    client,
    cookieHeader,
    channel,
    authenticate,
    cookieName = SESSION_COOKIE_NAME,
    onAuthError,
    publisher,
  } = params;

  const sessionId = readSessionCookie(cookieHeader, cookieName);
  if (sessionId === undefined || sessionId.length === 0) {
    closeUnauthenticated(client);
    return false;
  }

  let authResult: unknown;
  try {
    authResult = await authenticate(sessionId);
  } catch (error) {
    onAuthError?.(error);
    closeUnauthenticated(client);
    return false;
  }

  channel.addClient(client);

  // Register with the SyncPublisher for project-scoped delivery if available.
  if (publisher !== undefined) {
    const userId = extractUserId(authResult);
    if (userId !== undefined) {
      publisher.addClient(client, userId);
    }
  }

  return true;
}

/** Options for {@link attachSyncChannel}. */
export interface AttachSyncChannelOptions {
  /** The HTTP server whose `upgrade` requests the WS server should handle. */
  readonly server: HttpServer;
  /** Session authenticator used on each connection (Auth_Service binding). */
  readonly authenticate: AuthenticateSession;
  /**
   * Existing channel to attach to. When omitted a new one is created; pass the
   * same instance that was handed to Task_Store as its `syncEmitter` so commits
   * are broadcast to these sockets.
   */
  readonly channel?: WebSocketSyncChannel;
  /** URL path to accept connections on. Defaults to {@link DEFAULT_SYNC_PATH}. */
  readonly path?: string;
  /** Cookie name carrying the session id. Defaults to `SESSION_COOKIE_NAME`. */
  readonly cookieName?: string;
  /** Optional hook invoked with the auth error when a connection is rejected. */
  readonly onAuthError?: (error: unknown) => void;
  /**
   * Optional SyncPublisher for project-scoped delivery (Task 8.3).
   * When provided, clients are registered with both the channel (for backward-compat
   * non-project events) and the publisher (for project-scoped filtering).
   */
  readonly publisher?: SyncPublisher;
}

/** Handle returned by {@link attachSyncChannel}. */
export interface AttachedSyncChannel {
  /** The channel — pass this to Task_Store as its `syncEmitter`. */
  readonly channel: WebSocketSyncChannel;
  /** The underlying `ws` server (for advanced wiring/tests). */
  readonly wss: WebSocketServer;
  /** Closes the WebSocket server and releases its resources. */
  close(): void;
}

/**
 * Attaches a WebSocket Sync_Channel to an existing HTTP server. Each accepted
 * upgrade is authenticated by session cookie via {@link handleSyncConnection}
 * using the injected `authenticate`; unauthenticated sockets are closed. The
 * returned {@link AttachedSyncChannel.channel} is the {@link SyncEmitter} to
 * register with Task_Store. Does not start the HTTP server itself.
 */
export function attachSyncChannel(
  options: AttachSyncChannelOptions,
): AttachedSyncChannel {
  const {
    server,
    authenticate,
    channel = new WebSocketSyncChannel(),
    path = DEFAULT_SYNC_PATH,
    cookieName = SESSION_COOKIE_NAME,
    onAuthError,
    publisher,
  } = options;

  const wss = new WebSocketServer({ server, path });

  wss.on('connection', (socket: WebSocket, request: IncomingMessage) => {
    void handleSyncConnection({
      client: socket as unknown as SyncClient,
      cookieHeader: request.headers.cookie,
      channel,
      authenticate,
      cookieName,
      onAuthError,
      publisher,
    });
  });

  return {
    channel,
    wss,
    close(): void {
      wss.close();
    },
  };
}

/**
 * Creates a standalone {@link WebSocketSyncChannel}. Use this when the channel
 * must be constructed before the HTTP server (so it can be handed to Task_Store
 * as `syncEmitter`), then later passed to {@link attachSyncChannel} via its
 * `channel` option once the server exists.
 */
export function createSyncChannel(
  options: WebSocketSyncChannelOptions = {},
): WebSocketSyncChannel {
  return new WebSocketSyncChannel(options);
}
