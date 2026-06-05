import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { FieldPacket } from 'mysql2/promise';
import { AppError, ErrorCode } from '@kanban/domain';
import type { OperationContext } from '@kanban/domain';
import type { DbConnection, ConnectionPool } from '../db/index.js';
import { TaskStoreBase } from './taskStoreBase.js';
import type {
  SyncEmitter,
  SyncEvent,
  TaskStoreOptions,
  WriteWork,
} from './types.js';

// ---------------------------------------------------------------------------
// Mock connection / pool. A real mysql2 PoolConnection is structurally
// assignable to DbConnection; here every method is a vi.fn() so we can assert
// the exact ordering (begin → work → commit → release) and how many writes ran.
// ---------------------------------------------------------------------------

interface MockConnection extends DbConnection {
  execute: ReturnType<typeof vi.fn>;
  query: ReturnType<typeof vi.fn>;
  beginTransaction: ReturnType<typeof vi.fn>;
  commit: ReturnType<typeof vi.fn>;
  rollback: ReturnType<typeof vi.fn>;
  release: ReturnType<typeof vi.fn>;
}

function emptyResult(): [unknown, FieldPacket[]] {
  return [[], [] as unknown as FieldPacket[]];
}

function makeConnection(order?: string[]): MockConnection {
  const track = (label: string) => {
    if (order !== undefined) order.push(label);
  };
  return {
    execute: vi.fn().mockImplementation(async () => {
      track('execute');
      return emptyResult();
    }),
    query: vi.fn().mockResolvedValue(emptyResult()),
    beginTransaction: vi.fn().mockImplementation(async () => {
      track('begin');
    }),
    commit: vi.fn().mockImplementation(async () => {
      track('commit');
    }),
    rollback: vi.fn().mockImplementation(async () => {
      track('rollback');
    }),
    release: vi.fn().mockImplementation(() => {
      track('release');
    }),
  };
}

function makePool(conn: MockConnection): ConnectionPool & {
  getConnection: ReturnType<typeof vi.fn>;
} {
  return { getConnection: vi.fn().mockResolvedValue(conn) };
}

/** Capturing Sync emitter that records every event it is asked to publish. */
function makeEmitter(): SyncEmitter & {
  emit: ReturnType<typeof vi.fn>;
  events: SyncEvent[];
} {
  const events: SyncEvent[] = [];
  const emit = vi.fn().mockImplementation((event: SyncEvent) => {
    events.push(event);
  });
  return { emit, events };
}

/** Deterministic id generator: id-1, id-2, ... */
function makeIdGen(): () => string {
  let n = 0;
  return () => `id-${++n}`;
}

const FIXED_NOW = '2024-01-02T03:04:05Z';

function validCtx(): OperationContext {
  return {
    actor: { id: 'u-1', displayName: 'An', type: 'user' },
    origin: 'UI',
  };
}

/**
 * Concrete subclass that exposes `runWrite` so the protected core pipeline can
 * be exercised directly — exactly how tasks 8.2+/9.x will call it from real
 * business methods.
 */
class TestStore extends TaskStoreBase {
  run<T>(
    ctx: OperationContext | null | undefined,
    work: WriteWork<T>,
  ): Promise<T> {
    return this.runWrite<T>(ctx, work);
  }
}

function makeStore(
  overrides: Partial<TaskStoreOptions> = {},
): { store: TestStore; conn: MockConnection; order: string[] } {
  const order: string[] = [];
  const conn = makeConnection(order);
  const store = new TestStore({
    pool: makePool(conn),
    idGenerator: makeIdGen(),
    clock: () => FIXED_NOW,
    ...overrides,
  });
  return { store, conn, order };
}

beforeEach(() => {
  vi.clearAllMocks();
});

// ---------------------------------------------------------------------------
// Context validation (Req 21.5): AUTH_FAILED before any DB work.
// ---------------------------------------------------------------------------

describe('runWrite — context validation (Req 21.5)', () => {
  const invalidContexts: Array<[string, OperationContext | null | undefined]> = [
    ['null context', null],
    ['undefined context', undefined],
    [
      'missing actor',
      { origin: 'UI' } as unknown as OperationContext,
    ],
    [
      'blank actor id',
      {
        actor: { id: '   ', displayName: 'An', type: 'user' },
        origin: 'UI',
      },
    ],
    [
      'blank actor displayName',
      {
        actor: { id: 'u-1', displayName: '', type: 'user' },
        origin: 'UI',
      },
    ],
    [
      'invalid actor type',
      {
        actor: {
          id: 'u-1',
          displayName: 'An',
          type: 'robot' as unknown as 'user',
        },
        origin: 'UI',
      },
    ],
    [
      'invalid origin',
      {
        actor: { id: 'u-1', displayName: 'An', type: 'user' },
        origin: 'API' as unknown as 'UI',
      },
    ],
  ];

  for (const [label, ctx] of invalidContexts) {
    it(`rejects ${label} with AUTH_FAILED before touching the DB or emitter`, async () => {
      const emitter = makeEmitter();
      const { store, conn } = makeStore({ syncEmitter: emitter });
      const work = vi.fn();

      const err = await store
        .run(ctx, work as never)
        .catch((e: unknown) => e);

      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).code).toBe(ErrorCode.AUTH_FAILED);
      // No transaction was ever opened and the work never ran.
      expect(work).not.toHaveBeenCalled();
      expect(conn.beginTransaction).not.toHaveBeenCalled();
      expect(conn.execute).not.toHaveBeenCalled();
      expect(conn.commit).not.toHaveBeenCalled();
      expect(emitter.emit).not.toHaveBeenCalled();
    });
  }

  it('does not even acquire a connection for an invalid context', async () => {
    const order: string[] = [];
    const conn = makeConnection(order);
    const pool = makePool(conn);
    const store = new TestStore({ pool, clock: () => FIXED_NOW });

    await store
      .run(null, (async () => ({ value: 1 })) as never)
      .catch(() => undefined);

    expect(pool.getConnection).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Successful write: primary + audit in one transaction, then a single emit.
// ---------------------------------------------------------------------------

describe('runWrite — successful write (Req 22.1, 22.5, 8.1)', () => {
  it('commits primary write + audit entry in one transaction, then emits once', async () => {
    const emitter = makeEmitter();
    const { store, conn, order } = makeStore({ syncEmitter: emitter });

    const result = await store.run(validCtx(), async (c, recorder) => {
      // Primary write (simulated) on the transaction connection.
      await c.execute('UPDATE `task` SET `title` = :t WHERE `id` = :id', {
        t: 'x',
        id: 'task-1',
      });
      // Audit entry recorded on the SAME connection / transaction.
      await recorder.record({
        entityType: 'task',
        entityId: 'task-1',
        operationType: 'update',
        field: 'title',
        oldValue: 'old',
        newValue: 'x',
      });
      const event: SyncEvent = {
        type: 'task.updated',
        entityId: 'task-1',
        entity: { id: 'task-1', title: 'x' },
      };
      return { value: 'done', events: [event] };
    });

    expect(result).toBe('done');
    // Two execute() calls inside the txn: the primary write + the audit insert.
    expect(conn.execute).toHaveBeenCalledTimes(2);
    // Emission happened exactly once, AFTER commit.
    expect(emitter.emit).toHaveBeenCalledTimes(1);
    expect(emitter.events[0]).toEqual({
      type: 'task.updated',
      entityId: 'task-1',
      entity: { id: 'task-1', title: 'x' },
    });
    // Order: begin → (primary write, audit insert) → commit → release → emit.
    expect(order).toEqual([
      'begin',
      'execute',
      'execute',
      'commit',
      'release',
    ]);
    const emitCallOrder = emitter.emit.mock.invocationCallOrder[0];
    const commitCallOrder = conn.commit.mock.invocationCallOrder[0];
    expect(emitCallOrder).toBeGreaterThan(commitCallOrder);
    expect(conn.rollback).not.toHaveBeenCalled();
  });

  it('records an audit entry built from context, clock and id generator (Req 22.1)', async () => {
    const { store, conn } = makeStore();
    let captured: unknown;

    await store.run(
      { actor: { id: 'agent-7', displayName: 'Aria', type: 'agent' }, origin: 'MCP' },
      async (_c, recorder) => {
        captured = await recorder.record({
          entityType: 'task',
          entityId: 'task-9',
          operationType: 'create',
        });
        return { value: undefined };
      },
    );

    expect(captured).toMatchObject({
      id: 'id-1',
      entityType: 'task',
      entityId: 'task-9',
      operationType: 'create',
      actorId: 'agent-7',
      actorName: 'Aria',
      origin: 'MCP',
      createdAt: FIXED_NOW,
      // Optional values normalize to null when omitted.
      oldValue: null,
      newValue: null,
    });
    // The audit insert ran as a parameterized statement on the connection.
    const auditCall = conn.execute.mock.calls.find(([sql]) =>
      String(sql).includes('change_log_entry'),
    );
    expect(auditCall).toBeDefined();
  });

  it('supports an operation that emits no events (no emit call)', async () => {
    const emitter = makeEmitter();
    const { store, conn } = makeStore({ syncEmitter: emitter });

    const value = await store.run(validCtx(), async () => ({ value: 42 }));

    expect(value).toBe(42);
    expect(conn.commit).toHaveBeenCalledTimes(1);
    expect(emitter.emit).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Best-effort emission (Req 8.2): a throwing emitter must not fail the op.
// ---------------------------------------------------------------------------

describe('runWrite — best-effort Sync emission (Req 8.2)', () => {
  it('does NOT fail the committed operation when the emitter throws', async () => {
    const emitter: SyncEmitter = {
      emit: vi.fn().mockImplementation(() => {
        throw new Error('socket closed');
      }),
    };
    const onEmitError = vi.fn();
    const { store, conn } = makeStore({ syncEmitter: emitter, onEmitError });

    const value = await store.run(validCtx(), async () => ({
      value: 'committed',
      events: [{ type: 'task.created', entityId: 't-1', entity: {} }],
    }));

    // Operation still succeeds with its committed value.
    expect(value).toBe('committed');
    expect(conn.commit).toHaveBeenCalledTimes(1);
    // The emission error was routed to the hook, not thrown to the caller.
    expect(onEmitError).toHaveBeenCalledTimes(1);
    expect(onEmitError.mock.calls[0][0]).toBeInstanceOf(Error);
  });

  it('does NOT fail when the emitter rejects asynchronously', async () => {
    const emitter: SyncEmitter = {
      emit: vi.fn().mockRejectedValue(new Error('async emit failed')),
    };
    const { store } = makeStore({ syncEmitter: emitter });

    await expect(
      store.run(validCtx(), async () => ({
        value: 'ok',
        events: [{ type: 'task.updated', entityId: 't-1', entity: {} }],
      })),
    ).resolves.toBe('ok');
  });

  it('isolates a failing event so later events still emit', async () => {
    const seen: string[] = [];
    const emitter: SyncEmitter = {
      emit: vi.fn().mockImplementation((event: SyncEvent) => {
        if (event.entityId === 'bad') throw new Error('boom');
        seen.push(event.entityId);
      }),
    };
    const { store } = makeStore({ syncEmitter: emitter });

    await store.run(validCtx(), async () => ({
      value: undefined,
      events: [
        { type: 'task.updated', entityId: 'bad', entity: {} },
        { type: 'task.updated', entityId: 'good', entity: {} },
      ],
    }));

    expect(seen).toEqual(['good']);
  });
});

// ---------------------------------------------------------------------------
// Failed transaction (Req 22.5/22.6): rollback and NO emission.
// ---------------------------------------------------------------------------

describe('runWrite — failed transaction emits nothing (Req 22.5)', () => {
  it('rolls back and does not emit when the primary write throws', async () => {
    const emitter = makeEmitter();
    const { store, conn } = makeStore({ syncEmitter: emitter });
    // Simulate the primary write failing at the driver level.
    conn.execute.mockRejectedValueOnce(new Error('ER_LOCK_DEADLOCK'));

    const err = await store
      .run(validCtx(), async (c) => {
        await c.execute('UPDATE `task` SET `title` = :t', { t: 'x' });
        return { value: 'unreachable', events: [{ type: 'task.updated', entityId: 't-1', entity: {} }] };
      })
      .catch((e: unknown) => e);

    // execute rejects → withTransaction wraps as AppError and rolls back.
    expect(err).toBeInstanceOf(AppError);
    expect(emitter.emit).not.toHaveBeenCalled();
    expect(conn.rollback).toHaveBeenCalledTimes(1);
    expect(conn.commit).not.toHaveBeenCalled();
  });

  it('does not emit when the audit write fails (AUDIT_WRITE_ERROR, Req 22.6)', async () => {
    const emitter = makeEmitter();
    const order: string[] = [];
    const conn = makeConnection(order);
    // Primary write succeeds, audit insert (2nd execute) fails.
    conn.execute
      .mockImplementationOnce(async () => {
        order.push('execute');
        return emptyResult();
      })
      .mockImplementationOnce(async () => {
        order.push('execute');
        throw new Error('audit table locked');
      });
    const store = new TestStore({
      pool: makePool(conn),
      idGenerator: makeIdGen(),
      clock: () => FIXED_NOW,
      syncEmitter: emitter,
    });

    const err = await store
      .run(validCtx(), async (c, recorder) => {
        await c.execute('UPDATE `task` SET `title` = :t', { t: 'x' });
        await recorder.record({
          entityType: 'task',
          entityId: 'task-1',
          operationType: 'update',
        });
        return { value: 'x', events: [{ type: 'task.updated', entityId: 'task-1', entity: {} }] };
      })
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe(ErrorCode.AUDIT_WRITE_ERROR);
    expect(conn.commit).not.toHaveBeenCalled();
    expect(conn.rollback).toHaveBeenCalledTimes(1);
    expect(emitter.emit).not.toHaveBeenCalled();
  });

  it('propagates AUTH_FAILED without emitting (invalid context)', async () => {
    const emitter = makeEmitter();
    const { store } = makeStore({ syncEmitter: emitter });

    await store
      .run(undefined, (async () => ({ value: 1 })) as never)
      .catch(() => undefined);

    expect(emitter.emit).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Defaults: no emitter / default id+clock still work end-to-end.
// ---------------------------------------------------------------------------

describe('TaskStoreBase — defaults', () => {
  it('uses a no-op emitter when none is supplied (no throw on emit)', async () => {
    const conn = makeConnection();
    const store = new TestStore({ pool: makePool(conn) });

    await expect(
      store.run(validCtx(), async () => ({
        value: 'ok',
        events: [{ type: 'task.created', entityId: 't-1', entity: {} }],
      })),
    ).resolves.toBe('ok');
    expect(conn.commit).toHaveBeenCalledTimes(1);
  });

  it('generates ISO-8601 second-precision timestamps with the default clock', async () => {
    const conn = makeConnection();
    const store = new TestStore({ pool: makePool(conn) });
    let createdAt = '';

    await store.run(validCtx(), async (_c, recorder) => {
      const entry = await recorder.record({
        entityType: 'task',
        entityId: 't-1',
        operationType: 'create',
      });
      createdAt = entry.createdAt;
      return { value: undefined };
    });

    expect(createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  });

  it('generates unique ids with the default id generator', async () => {
    const conn = makeConnection();
    const store = new TestStore({ pool: makePool(conn) });
    const ids = new Set<string>();

    for (let i = 0; i < 3; i++) {
      // eslint-disable-next-line no-await-in-loop
      await store.run(validCtx(), async (_c, recorder) => {
        const entry = await recorder.record({
          entityType: 'task',
          entityId: 't-1',
          operationType: 'create',
        });
        ids.add(entry.id);
        return { value: undefined };
      });
    }

    expect(ids.size).toBe(3);
  });
});
