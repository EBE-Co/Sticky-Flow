// StickyFlow (kanban-ai-agent-board) — Task_Store core (foundation).
//
// This is the reusable base every Task_Store write method builds on. It
// encodes the invariant pipeline from the design document:
//
//   validate context → open transaction → write primary data + Change_Log_Entry
//   (same transaction) → commit → emit Sync_Channel event (best-effort)
//
// (design.md "Task_Store" / "Nguyên tắc kiến trúc"). The business operations
// (createTask, moveTask, assignTask, createColumn, addNote, tag/subtask ops,
// ...) are added by tasks 8.2+/9.x as methods that call {@link
// TaskStoreBase.runWrite}; this file deliberately implements NONE of them — it
// only provides the foundation:
//
//   * context validation (`assertContext` → AUTH_FAILED, Req 21.5);
//   * a transactional write helper that exposes a {@link ChangeRecorder} so a
//     method's primary write and its audit entries commit atomically
//     (Req 22.1, 22.5, 22.6);
//   * a post-commit, best-effort Sync_Channel emission hook (Req 8.1, 8.2);
//   * injectable id generator + clock so writes are deterministic under test
//     and read their environment-driven dependencies (the pool) rather than
//     hard-coding them (Req 9.8, 11.3).

import { randomUUID } from 'node:crypto';
import { withTransaction, appendChangeLogEntry } from '../db/index.js';
import type { ConnectionPool, DbConnection } from '../db/index.js';
import type { ChangeLogEntry, OperationContext } from '@kanban/domain';
import { assertValidContext } from './context.js';
import { sanitizeForOutput } from '../security/sanitizer.js';
import type {
  Clock,
  ChangeRecorder,
  ChangeRecordInput,
  IdGenerator,
  SyncEmitter,
  SyncEvent,
  TaskStoreOptions,
  WriteWork,
} from './types.js';

/** Default clock: current system time as ISO-8601 with second precision. */
function defaultClock(): string {
  return `${new Date().toISOString().slice(0, 19)}Z`;
}

/** No-op Sync emitter used when wiring supplies none (events are dropped). */
const NOOP_EMITTER: SyncEmitter = {
  emit(): void {
    /* intentionally empty */
  },
};

/**
 * Foundation of Task_Store. Concrete write/read methods are mixed in by later
 * tasks by extending this class; this base is intentionally abstract-by-use
 * (it has no public business methods of its own) yet fully functional so its
 * pipeline can be unit-tested in isolation.
 */
export class TaskStoreBase {
  protected readonly pool: ConnectionPool;
  protected readonly newId: IdGenerator;
  protected readonly now: Clock;
  private readonly syncEmitter: SyncEmitter;
  private readonly onEmitError: (error: unknown, event: SyncEvent) => void;

  constructor(options: TaskStoreOptions) {
    this.pool = options.pool;
    this.newId = options.idGenerator ?? (() => randomUUID());
    this.now = options.clock ?? defaultClock;
    this.syncEmitter = options.syncEmitter ?? NOOP_EMITTER;
    this.onEmitError =
      options.onEmitError ??
      (() => {
        /* swallow emission failures by default (Req 8.2) */
      });
  }

  /**
   * Validates the {@link OperationContext}, throwing `AUTH_FAILED` when no
   * valid Actor is present (Req 21.5). Every write method MUST call this FIRST,
   * before any transaction is opened, so a rejected operation touches no data.
   */
  protected assertContext(
    ctx: OperationContext | null | undefined,
  ): OperationContext {
    return assertValidContext(ctx);
  }

  /**
   * Builds a {@link ChangeLogEntry} from a {@link ChangeRecordInput} and the
   * operation context, filling in the generated id, the clock timestamp, and
   * the actor/origin so individual write methods cannot forge or omit them
   * (Req 22.1). Pure (no I/O) so it is easy to assert in tests.
   */
  protected buildChangeLogEntry(
    ctx: OperationContext,
    input: ChangeRecordInput,
  ): ChangeLogEntry {
    return {
      id: this.newId(),
      entityType: input.entityType,
      entityId: input.entityId,
      operationType: input.operationType,
      field: input.field,
      oldValue: sanitizeForOutput(input.oldValue ?? null),
      newValue: sanitizeForOutput(input.newValue ?? null),
      actorId: ctx.actor.id,
      actorName: ctx.actor.displayName,
      origin: ctx.origin,
      createdAt: this.now(),
    };
  }

  /**
   * Runs one data-mutating operation through the full Task_Store pipeline:
   *
   *   1. Validate `ctx` (AUTH_FAILED if invalid — Req 21.5). Done BEFORE any
   *      connection is acquired, so an unauthenticated call performs no DB work.
   *   2. Open a single transaction (via {@link withTransaction}) and run `work`,
   *      handing it the active connection plus a {@link ChangeRecorder}. The
   *      `work` performs its primary write(s) and records its Change_Log_Entry
   *      row(s) on the SAME connection, so they commit or roll back together
   *      (Req 22.1, 22.5). An audit-write failure surfaces as
   *      `AUDIT_WRITE_ERROR` and forces rollback (Req 22.6).
   *   3. AFTER the commit resolves, emit each returned {@link SyncEvent} on the
   *      Sync_Channel best-effort: emission errors are caught and routed to
   *      `onEmitError` and never fail the already-committed operation
   *      (Req 8.1, 8.2).
   *
   * Returns the work's `value` to the caller. Because emission happens strictly
   * after `withTransaction` resolves, a failed/rolled-back transaction emits
   * nothing.
   */
  protected async runWrite<T>(
    ctx: OperationContext | null | undefined,
    work: WriteWork<T>,
  ): Promise<T> {
    const validCtx = this.assertContext(ctx);

    const { value, events } = await withTransaction(this.pool, async (conn) => {
      const recorder = this.createRecorder(conn, validCtx);
      return work(conn, recorder);
    });

    if (events !== undefined && events.length > 0) {
      await this.emitAll(events);
    }

    return value;
  }

  /**
   * Creates a {@link ChangeRecorder} bound to a transaction connection and the
   * operation context. Each `record` call builds the entry then appends it via
   * {@link appendChangeLogEntry} on the same `conn`, so the audit write lives in
   * the caller's transaction (Req 22.5).
   */
  private createRecorder(
    conn: DbConnection,
    ctx: OperationContext,
  ): ChangeRecorder {
    return {
      record: async (input: ChangeRecordInput): Promise<ChangeLogEntry> => {
        const entry = this.buildChangeLogEntry(ctx, input);
        await appendChangeLogEntry(conn, entry);
        return entry;
      },
    };
  }

  /**
   * Emits every event best-effort. A failure on one event is isolated (routed
   * to `onEmitError`) and never prevents the remaining events from being
   * attempted, nor does it propagate to the caller (Req 8.2).
   */
  private async emitAll(events: readonly SyncEvent[]): Promise<void> {
    for (const event of events) {
      try {
        await this.syncEmitter.emit(event);
      } catch (error) {
        this.onEmitError(error, event);
      }
    }
  }
}
