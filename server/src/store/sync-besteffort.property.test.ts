// Feature: kanban-ai-agent-board, Property 22: Đồng bộ best-effort tách rời khỏi kết quả thao tác
//
// Property 22 (design.md): "For any thao tác làm thay đổi dữ liệu thực hiện
// thành công, Task_Store SHALL phát một thông báo thay đổi qua Sync_Channel
// chứa định danh thực thể bị ảnh hưởng và loại thao tác; và nếu việc phát thông
// báo thất bại, Task_Store SHALL vẫn giữ kết quả đã commit và trả về kết quả
// thành công cho người gọi."  (Validates Requirements 8.1, 8.2.)
//
// We verify the property over a REAL committing operation (`TaskStore.createTask`)
// driven against the same in-memory MySQL engine the example-based store tests
// use, quantified over:
//
//   * arbitrary SyncEmitter behaviour — emit succeeds, throws synchronously, or
//     rejects asynchronously (chosen via a generated discriminator), and
//   * an arbitrary valid OperationContext + Task title.
//
// For every combination the operation MUST:
//   1. resolve successfully with the expected Task EVEN WHEN the emitter
//      throws/rejects (Req 8.2 — emission is decoupled from the result);
//   2. have actually committed the change (the Task is retrievable from the
//      backing store and a `task`/`create` audit row exists);
//   3. when the emitter SUCCEEDS, emit exactly one `task.created` event carrying
//      the affected entity id + the post-operation entity (Req 8.1); and
//   4. when the emitter FAILS, route the error to `onEmitError` (when provided)
//      instead of propagating it to the caller (Req 8.2).

import { describe, it, expect } from 'vitest';
import type { FieldPacket } from 'mysql2/promise';
import fc from 'fast-check';
import type { ActorType, Origin, OperationContext } from '@kanban/domain';
import type { DbConnection, ConnectionPool } from '../db/index.js';
import { BASE_COLUMNS, DEFAULT_TAGS } from '../db/index.js';
import { TaskStore } from './taskStore.js';
import type { SyncEmitter, SyncEvent, TaskStoreOptions } from './types.js';

// ---------------------------------------------------------------------------
// In-memory MySQL engine (mirrors taskStore.test.ts): runs the repository's
// REAL parameterized SQL against tiny in-memory Maps so we exercise the actual
// Task_Store write pipeline (transaction → primary write + audit → commit →
// best-effort emit) with no live database.
// ---------------------------------------------------------------------------

interface Db {
  columns: Map<string, Record<string, unknown>>;
  tasks: Map<string, Record<string, unknown>>;
  subtasks: Map<string, Record<string, unknown>>;
  notes: Array<Record<string, unknown>>;
  tags: Map<string, Record<string, unknown>>;
  taskTags: Array<{ task_id: string; tag_id: string }>;
  users: Map<string, Record<string, unknown>>;
  changeLog: Array<Record<string, unknown>>;
}

function emptyDb(): Db {
  return {
    columns: new Map(),
    tasks: new Map(),
    subtasks: new Map(),
    notes: [],
    tags: new Map(),
    taskTags: [],
    users: new Map(),
    changeLog: [],
  };
}

type Params = Record<string, unknown>;

/** Runs one repository SQL statement against the in-memory engine. */
function exec(db: Db, rawSql: string, params: Params = {}): unknown[] {
  const s = rawSql.replace(/\s+/g, ' ').trim();

  // --- INSERTS ---
  if (s.startsWith('INSERT INTO `change_log_entry`')) {
    db.changeLog.push({
      id: params.id,
      entity_type: params.entityType,
      entity_id: params.entityId,
      operation_type: params.operationType,
      field: params.field ?? null,
      old_value: params.oldValue ?? null,
      new_value: params.newValue ?? null,
      actor_id: params.actorId,
      actor_name: params.actorName,
      origin: params.origin,
      created_at: params.createdAt,
    });
    return [];
  }
  if (s.startsWith('INSERT INTO `task`')) {
    db.tasks.set(params.id as string, {
      id: params.id,
      title: params.title,
      description: params.description,
      category: params.category,
      assignee_id: params.assigneeId,
      assignee_name: params.assigneeName,
      creator_id: params.creatorId,
      creator_name: params.creatorName,
      creator_type: params.creatorType,
      status: params.status,
      archived: params.archived,
      created_at: params.createdAt,
      updated_at: params.updatedAt,
    });
    return [];
  }

  // --- SELECTS (only the ones the createTask path can reach) ---
  if (s.startsWith('SELECT * FROM `task` WHERE `id`')) {
    const row = db.tasks.get(params.id as string);
    return row === undefined ? [] : [row];
  }
  if (s.startsWith('SELECT * FROM `user` WHERE `id`')) {
    const row = db.users.get(params.id as string);
    return row === undefined ? [] : [row];
  }
  if (s.startsWith('SELECT * FROM `subtask` WHERE `task_id`')) {
    return [...db.subtasks.values()].filter((r) => r.task_id === params.taskId);
  }
  if (s.startsWith('SELECT * FROM `note` WHERE `task_id`')) {
    return db.notes.filter((r) => r.task_id === params.taskId);
  }
  if (s.startsWith('SELECT t.`id`')) {
    return [];
  }

  throw new Error(`Unhandled SQL in mock: ${s}`);
}

function makeConnection(db: Db): DbConnection {
  return {
    execute: async (sql: string, params?: unknown) => {
      const rows = exec(db, sql, (params as Params) ?? {});
      return [rows, [] as unknown as FieldPacket[]] as [unknown, FieldPacket[]];
    },
    query: async () =>
      [[], [] as unknown as FieldPacket[]] as [unknown, FieldPacket[]],
    beginTransaction: async () => undefined,
    commit: async () => undefined,
    rollback: async () => undefined,
    release: () => undefined,
  };
}

function makePool(db: Db): ConnectionPool {
  return { getConnection: async () => makeConnection(db) };
}

function seedBaseColumns(db: Db): void {
  for (const c of BASE_COLUMNS) {
    db.columns.set(c.id, {
      id: c.id,
      name: c.name,
      position: c.position,
      base_group: c.baseGroup,
    });
  }
}

function seedDefaultTags(db: Db): void {
  for (const t of DEFAULT_TAGS) {
    db.tags.set(t.id, { id: t.id, name: t.name });
  }
}

/** Deterministic id generator: id-1, id-2, ... */
function makeIdGen(): () => string {
  let n = 0;
  return () => `id-${++n}`;
}

/** Fixed clock: ISO-8601 second precision. */
function fixedClock(): string {
  return '2024-01-02T03:04:05Z';
}

// ---------------------------------------------------------------------------
// Generators.
// ---------------------------------------------------------------------------

/** How the injected SyncEmitter behaves on emit. */
type EmitMode = 'success' | 'throw' | 'reject';
const emitModeArb: fc.Arbitrary<EmitMode> = fc.constantFrom(
  'success',
  'throw',
  'reject',
);

/** A non-blank token usable as an actor id / display name / title. */
const nonBlank = fc.string({ minLength: 1, maxLength: 30 }).map((s) => {
  const t = s.replace(/\s/g, '');
  return t.length === 0 ? 'x' : t;
});

const originArb: fc.Arbitrary<Origin> = fc.constantFrom('UI', 'MCP');
const actorTypeArb: fc.Arbitrary<ActorType> = fc.constantFrom('user', 'agent');

const ctxArb: fc.Arbitrary<OperationContext> = fc.record({
  actor: fc.record({
    id: nonBlank,
    displayName: nonBlank,
    type: actorTypeArb,
  }),
  origin: originArb,
});

/**
 * Builds an emitter for the given mode plus capture buffers. `events` records
 * successfully emitted events; `errors` records (error, event) pairs routed to
 * `onEmitError`.
 */
function makeHarness(mode: EmitMode): {
  emitter: SyncEmitter;
  events: SyncEvent[];
  errors: Array<{ error: unknown; event: SyncEvent }>;
  onEmitError: (error: unknown, event: SyncEvent) => void;
} {
  const events: SyncEvent[] = [];
  const errors: Array<{ error: unknown; event: SyncEvent }> = [];
  const emitter: SyncEmitter = {
    emit(event: SyncEvent): void | Promise<void> {
      if (mode === 'throw') {
        throw new Error('emit threw synchronously');
      }
      if (mode === 'reject') {
        return Promise.reject(new Error('emit rejected asynchronously'));
      }
      events.push(event);
    },
  };
  const onEmitError = (error: unknown, event: SyncEvent): void => {
    errors.push({ error, event });
  };
  return { emitter, events, errors, onEmitError };
}

// ---------------------------------------------------------------------------
// Property 22.
// ---------------------------------------------------------------------------

describe('Property 22: best-effort Sync emission decoupled from the result (Req 8.1, 8.2)', () => {
  it('createTask succeeds and stays committed regardless of emitter outcome; emits on success, routes failure to onEmitError', async () => {
    await fc.assert(
      fc.asyncProperty(
        emitModeArb,
        ctxArb,
        nonBlank,
        fc.boolean(),
        async (mode, ctx, title, provideOnEmitError) => {
          const db = emptyDb();
          seedBaseColumns(db);
          seedDefaultTags(db);

          const harness = makeHarness(mode);
          const options: TaskStoreOptions = {
            pool: makePool(db),
            idGenerator: makeIdGen(),
            clock: fixedClock,
            syncEmitter: harness.emitter,
            ...(provideOnEmitError
              ? { onEmitError: harness.onEmitError }
              : {}),
          };
          const store = new TaskStore(options);

          // (1) The operation resolves successfully with the expected entity,
          //     EVEN WHEN the emitter throws/rejects (Req 8.2 — decoupled).
          const task = await store.createTask({ title }, ctx);

          expect(task.title).toBe(title);
          expect(task.status).toBe('col-todo');
          expect(task.archived).toBe(false);
          expect(task.creator).toEqual({
            id: ctx.actor.id,
            displayName: ctx.actor.displayName,
            type: ctx.actor.type,
          });

          // (2) The change was actually committed: the Task is retrievable and
          //     a `task`/`create` audit row was written within the txn.
          expect(db.tasks.has(task.id)).toBe(true);
          expect(db.tasks.get(task.id)?.title).toBe(title);
          const auditRow = db.changeLog.find(
            (e) => e.entity_type === 'task' && e.operation_type === 'create',
          );
          expect(auditRow).toBeDefined();
          expect(auditRow?.entity_id).toBe(task.id);
          expect(auditRow?.origin).toBe(ctx.origin);
          expect(auditRow?.actor_id).toBe(ctx.actor.id);

          if (mode === 'success') {
            // (3) On success the change IS emitted exactly once with the
            //     affected entity id + post-operation entity (Req 8.1).
            expect(harness.events).toHaveLength(1);
            const event = harness.events[0];
            expect(event.type).toBe('task.created');
            expect(event.entityId).toBe(task.id);
            expect(event.entity).toEqual(task);
            // No emission error occurred.
            expect(harness.errors).toHaveLength(0);
          } else {
            // (4) A failing emitter publishes nothing and, when an onEmitError
            //     hook is provided, the error is routed there — never thrown to
            //     the caller (proven by the awaited createTask above resolving).
            expect(harness.events).toHaveLength(0);
            if (provideOnEmitError) {
              expect(harness.errors).toHaveLength(1);
              expect(harness.errors[0].error).toBeInstanceOf(Error);
              expect(harness.errors[0].event.type).toBe('task.created');
              expect(harness.errors[0].event.entityId).toBe(task.id);
            } else {
              // Default no-op hook swallows the failure: nothing recorded.
              expect(harness.errors).toHaveLength(0);
            }
          }

          return true;
        },
      ),
      { numRuns: 200 },
    );
  });
});
