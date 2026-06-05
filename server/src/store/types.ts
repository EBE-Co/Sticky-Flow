// StickyFlow (kanban-ai-agent-board) — Task_Store core types.
//
// Shared structural types for the Task_Store foundation (task 8.1) that the
// business operations added by later tasks (8.2/8.4/8.6/8.11 columns + task
// lifecycle, 9.x subtask/note/tag/changelog) compose. Nothing here performs
// I/O; these are the contracts wiring together context validation, the
// transactional audit recorder, and best-effort Sync_Channel emission.

import type {
  ChangeEntityType,
  ChangeLogEntry,
} from '@kanban/domain';
import type { DbConnection, ConnectionPool } from '../db/index.js';

/**
 * A change notification published on the Sync_Channel after a successful write
 * commits. Mirrors the design's event shape
 * `{ type, entityId, entity }` (Req 8.1, 8.3-8.6). `type` is a dotted event
 * name such as `'task.created'` / `'task.updated'` / `'column.created'`;
 * `entity` is the post-operation state of the affected entity.
 */
export interface SyncEvent {
  /** Dotted event name, e.g. `'task.created'`, `'task.updated'`. */
  readonly type: string;
  /** Identifier of the affected entity (Req 8.1). */
  readonly entityId: string;
  /** Post-operation state of the affected entity (Req 8.3-8.6). */
  readonly entity: unknown;
  /**
   * Project that this event belongs to. When present, the sync publisher
   * rechecks each client's project access before delivering the event
   * (Req 1.6, 7.8, 9.4). Events without a projectId are delivered to all
   * authenticated clients (backward-compatible broadcast).
   */
  readonly projectId?: string | null;
}

/**
 * Sink for Sync_Channel events. Implemented by the WebSocket Sync_Channel in
 * task 11.1; Task_Store depends only on this minimal interface so it stays
 * decoupled from the transport and is trivial to fake in tests.
 *
 * Emission is invoked AFTER the database transaction has committed and is
 * best-effort: a thrown/rejected `emit` MUST NOT fail the already-committed
 * operation (Req 8.2).
 */
export interface SyncEmitter {
  emit(event: SyncEvent): void | Promise<void>;
}

/**
 * Monotonic-enough wall clock returning the current instant as an ISO-8601
 * string with SECOND precision (Req 22.1). Injectable so tests can use a fixed
 * clock and so every Change_Log_Entry / timestamp in one operation agrees.
 */
export type Clock = () => string;

/** Generates a unique identifier (Change_Log_Entry id, entity ids, ...). */
export type IdGenerator = () => string;

/**
 * The fields a write method supplies to record one audit entry; the actor,
 * origin, generated id and timestamp are filled in from the
 * {@link OperationContext}, {@link IdGenerator} and {@link Clock} by the
 * recorder so callers cannot forge or forget them.
 */
export interface ChangeRecordInput {
  /** Entity kind touched: task | subtask | column | note | tag. */
  readonly entityType: ChangeEntityType;
  /** Identifier of the touched entity. */
  readonly entityId: string;
  /** Operation label, e.g. `'create'`, `'move'`, `'assign'`, `'archive'`. */
  readonly operationType: string;
  /** Changed field name, when applicable (Req 22.1). */
  readonly field?: string;
  /** Previous value, when applicable. */
  readonly oldValue?: string | null;
  /** New value, when applicable. */
  readonly newValue?: string | null;
}

/**
 * Records Change_Log_Entry rows INSIDE the active write transaction so the
 * primary write and the audit write commit or roll back together (Req 22.5).
 * A failure to append surfaces as `AUDIT_WRITE_ERROR`, which forces the
 * enclosing transaction to roll back (Req 22.6).
 *
 * Handed to each write's work callback by {@link TaskStoreBase.runWrite}.
 */
export interface ChangeRecorder {
  /**
   * Appends one audit entry on the transaction's connection and returns the
   * fully-built entry (id + timestamp + actor/origin populated from context).
   */
  record(input: ChangeRecordInput): Promise<ChangeLogEntry>;
}

/**
 * What a write's transactional work returns: the value to hand back to the
 * caller plus the Sync_Channel events to emit best-effort AFTER commit.
 */
export interface WriteResult<T> {
  /** Value returned to the caller of the write method (e.g. the updated Task). */
  readonly value: T;
  /**
   * Events emitted on the Sync_Channel after the transaction commits. May be
   * omitted/empty when an operation publishes nothing (e.g. a pure no-op).
   */
  readonly events?: readonly SyncEvent[];
}

/**
 * The transactional work a write method performs: it receives the active
 * {@link DbConnection} (for primary writes via the repository primitives) and
 * a {@link ChangeRecorder} (for in-transaction audit entries), and returns the
 * caller value plus post-commit Sync events.
 */
export type WriteWork<T> = (
  conn: DbConnection,
  recorder: ChangeRecorder,
) => Promise<WriteResult<T>>;

/**
 * Construction dependencies for {@link TaskStoreBase}. Everything except the
 * pool is optional and has a production-safe default, so wiring code passes
 * just the pool while tests inject deterministic fakes (fixed clock, counting
 * id generator, capturing emitter).
 */
export interface TaskStoreOptions {
  /**
   * Connection pool built from Environment_Config (see `db/pool.ts`); the core
   * never hard-codes connection parameters — they live in the config-built
   * pool (Req 9.8, 11.3).
   */
  readonly pool: ConnectionPool;
  /** Unique-id source. Defaults to `crypto.randomUUID`. */
  readonly idGenerator?: IdGenerator;
  /** Wall clock (ISO-8601, second precision). Defaults to system time. */
  readonly clock?: Clock;
  /** Sync_Channel sink. Defaults to a no-op (events are dropped). */
  readonly syncEmitter?: SyncEmitter;
  /**
   * Optional hook invoked when a post-commit Sync emission throws/rejects.
   * Defaults to a no-op so emission failures are swallowed (Req 8.2). Wiring
   * may pass a logger here.
   */
  readonly onEmitError?: (error: unknown, event: SyncEvent) => void;
}
