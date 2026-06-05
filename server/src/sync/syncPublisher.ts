// StickyFlow — SyncPublisher (Task 8.3).
//
// Project-scoped update delivery with authorization rechecking.
//
// The SyncPublisher extends the WebSocket Sync_Channel's broadcast model to:
//   1. Track the authenticated user id for each connected client.
//   2. When a SyncEvent carries a `projectId`, recheck authorization for each
//      client before delivering the event (Req 1.6, 7.8, 9.4).
//   3. Events without a projectId are delivered to all authenticated clients
//      (backward-compatible broadcast for non-project-scoped events like
//      column.created).
//
// This ensures that when a user is removed from a project (Req 9.4), when roles
// change (Req 7.8), or when project-scoped task updates occur (Req 1.6), the
// authorization is rechecked before delivery rather than relying on stale
// connection-time authorization.
//
// Requirements: 1.6, 7.8, 9.4

import type { SyncEvent, SyncEmitter } from '../store/index.js';
import { WS_OPEN, type SyncClient } from './syncChannel.js';

// ─── Types ──────────────────────────────────────────────────────────────────

/** Information tracked for each connected client in the sync publisher. */
export interface SyncClientContext {
  /** The underlying WebSocket client. */
  readonly client: SyncClient;
  /** The authenticated user id (resolved at connection time). */
  readonly userId: string;
}

/**
 * Checks whether a user still has access to a project. Called before delivering
 * project-scoped events. The implementation should be lightweight (e.g. a DB
 * lookup or short-lived cache check) and return `true` if the user has
 * `project:read` access to the given project.
 *
 * When this rejects or returns false, the event is NOT delivered to that client.
 */
export type ProjectAccessChecker = (userId: string, projectId: string) => Promise<boolean>;

/** Options for constructing a SyncPublisher. */
export interface SyncPublisherOptions {
  /**
   * Checks if a user has access to a project. Called for every project-scoped
   * event delivery. Should be fast (cached or direct lookup).
   */
  readonly checkProjectAccess: ProjectAccessChecker;
  /**
   * Optional error handler invoked when sending an event to a client throws.
   * Delivery is best-effort; failures are swallowed after this callback.
   */
  readonly onSendError?: (error: unknown, event: SyncEvent) => void;
  /**
   * Optional error handler invoked when a project access check throws.
   * The client is skipped (event not delivered) and the error is reported here.
   */
  readonly onAccessCheckError?: (error: unknown, userId: string, projectId: string) => void;
}

// ─── Implementation ─────────────────────────────────────────────────────────

/**
 * SyncPublisher: project-scoped update delivery with authorization rechecking.
 *
 * Implements the SyncEmitter interface so it can be used as the syncEmitter for
 * Task_Store. Unlike the base WebSocketSyncChannel which broadcasts to all
 * clients, this publisher:
 *
 * - Tracks user identity per client (added via `addClient`)
 * - Rechecks project access before delivering project-scoped events
 * - Falls back to broadcast for events without a projectId
 *
 * Delivery is always best-effort: a failing access check or send never
 * propagates to the caller or affects other clients.
 */
export class SyncPublisher implements SyncEmitter {
  private readonly clients = new Map<SyncClient, SyncClientContext>();
  private readonly checkProjectAccess: ProjectAccessChecker;
  private readonly onSendError: (error: unknown, event: SyncEvent) => void;
  private readonly onAccessCheckError: (error: unknown, userId: string, projectId: string) => void;

  constructor(options: SyncPublisherOptions) {
    this.checkProjectAccess = options.checkProjectAccess;
    this.onSendError = options.onSendError ?? (() => { /* swallow */ });
    this.onAccessCheckError = options.onAccessCheckError ?? (() => { /* swallow */ });
  }

  /** Number of currently registered clients. */
  get clientCount(): number {
    return this.clients.size;
  }

  /**
   * Registers a connected and authenticated client with its user context.
   * The userId is used for authorization rechecks on project-scoped events.
   */
  addClient(client: SyncClient, userId: string): void {
    this.clients.set(client, { client, userId });
    client.on?.('close', () => {
      this.removeClient(client);
    });
  }

  /** Removes a client from the publisher (no error if not present). */
  removeClient(client: SyncClient): void {
    this.clients.delete(client);
  }

  /**
   * Emits one change event to authorized clients.
   *
   * - If the event has a `projectId`, each client's project access is rechecked
   *   before delivery. Only clients with confirmed access receive the event.
   * - If the event has no `projectId` (null/undefined), it is broadcast to all
   *   connected clients (backward-compatible behavior).
   *
   * Delivery is best-effort: errors from access checks or send calls are
   * caught and routed to the error handlers without affecting other clients
   * or propagating to the caller.
   */
  async emit(event: SyncEvent): Promise<void> {
    const projectId = event.projectId;
    const payload = JSON.stringify({
      type: event.type,
      entityId: event.entityId,
      entity: event.entity,
    });

    if (projectId === undefined || projectId === null) {
      // No project scope — broadcast to all open clients (legacy behavior).
      this.broadcastToAll(payload, event);
      return;
    }

    // Project-scoped event — recheck authorization before delivery (Req 1.6, 7.8, 9.4).
    const deliveryPromises: Promise<void>[] = [];

    for (const [client, context] of this.clients) {
      if (client.readyState !== WS_OPEN) {
        continue;
      }
      deliveryPromises.push(this.deliverIfAuthorized(client, context, projectId, payload, event));
    }

    // Wait for all access checks to complete (parallel for performance).
    await Promise.all(deliveryPromises);
  }

  /**
   * Broadcasts payload to all OPEN clients without authorization checks.
   * Used for non-project-scoped events.
   */
  private broadcastToAll(payload: string, event: SyncEvent): void {
    for (const [client] of this.clients) {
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

  /**
   * Checks project access for a single client and delivers the event if authorized.
   * Errors in access checks or sends are caught and reported.
   */
  private async deliverIfAuthorized(
    client: SyncClient,
    context: SyncClientContext,
    projectId: string,
    payload: string,
    event: SyncEvent,
  ): Promise<void> {
    try {
      const hasAccess = await this.checkProjectAccess(context.userId, projectId);
      if (!hasAccess) {
        return; // User no longer has access — do not deliver (Req 9.4).
      }
    } catch (error) {
      // Access check failed — skip this client (fail-closed for security).
      this.onAccessCheckError(error, context.userId, projectId);
      return;
    }

    // Recheck readyState after the async access check — client may have disconnected.
    if (client.readyState !== WS_OPEN) {
      return;
    }

    try {
      client.send(payload);
    } catch (error) {
      this.onSendError(error, event);
    }
  }
}

/**
 * Creates a SyncPublisher instance. Convenience factory for the common case.
 */
export function createSyncPublisher(options: SyncPublisherOptions): SyncPublisher {
  return new SyncPublisher(options);
}
