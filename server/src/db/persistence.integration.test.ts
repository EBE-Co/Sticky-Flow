// StickyFlow (kanban-ai-agent-board) — durable-persistence integration test.
//
// Task 6.4: integration-style coverage of the MySQL persistence layer's
// durability + startup-load guarantees, exercising the REAL repository code
// (`withTransaction`, `loadAllData`, `seedDefaults`, and the insert/select
// primitives) against an in-memory fake that emulates a mysql2
// Pool / PoolConnection with realistic transaction semantics:
//
//   * writes performed inside a transaction are BUFFERED on a per-connection
//     working copy and only become visible to other connections AFTER COMMIT
//     (Req 9.1),
//   * ROLLBACK (explicit, or implicit because the callback threw or a write
//     failed) discards the buffered writes, leaving the pre-operation
//     committed state intact (Req 9.6),
//   * a fresh `loadAllData` re-reads the full committed board state — all
//     Columns, all Tasks INCLUDING archived ones, with their Subtasks, Notes
//     and Tags assembled (Req 9.2),
//   * a simulated driver failure during a read surfaces as a clear
//     PERSISTENCE_ERROR while leaving stored data untouched (Req 9.7), and a
//     simulated write failure rolls the transaction back and surfaces
//     PERSISTENCE_ERROR (Req 9.6).
//
// The fake is deliberately driven by the SAME SQL the repository emits (matched
// by table name + statement type), so the test flows through the production
// query strings rather than around them.
//
// Requirements: 9.1, 9.2, 9.6, 9.7.

import { describe, it, expect } from 'vitest';
import type { FieldPacket } from 'mysql2/promise';
import { AppError, ErrorCode } from '@kanban/domain';
import type { Note, Subtask, Tag, Task } from '@kanban/domain';
import {
  withTransaction,
  insertColumn,
  insertTask,
  insertSubtask,
  insertNote,
  insertTag,
  insertTaskTag,
  type ConnectionPool,
  type DbConnection,
  type ColumnRow,
  type TaskRow,
  type SubtaskRow,
  type NoteRow,
  type TagRow,
  type ChangeLogEntryRow,
} from './repository.js';
import { loadAllData } from './load.js';

// ---------------------------------------------------------------------------
// In-memory fake "database".
//
// `Tables` holds the committed rows (one Map per table, keyed by primary key;
// `task_tag` is a link array). A transaction clones the committed Tables into a
// per-connection working copy; COMMIT swaps it in, ROLLBACK throws it away.
// Because every write replaces a whole row object (never mutates in place), a
// shallow Map clone fully isolates the working copy from committed state.
// ---------------------------------------------------------------------------

interface Tables {
  column: Map<string, ColumnRow>;
  task: Map<string, TaskRow>;
  subtask: Map<string, SubtaskRow>;
  note: Map<string, NoteRow>;
  tag: Map<string, TagRow>;
  task_tag: Array<{ task_id: string; tag_id: string }>;
  change_log_entry: Map<string, ChangeLogEntryRow>;
}

function emptyTables(): Tables {
  return {
    column: new Map(),
    task: new Map(),
    subtask: new Map(),
    note: new Map(),
    tag: new Map(),
    task_tag: [],
    change_log_entry: new Map(),
  };
}

function cloneTables(src: Tables): Tables {
  return {
    column: new Map(src.column),
    task: new Map(src.task),
    subtask: new Map(src.subtask),
    note: new Map(src.note),
    tag: new Map(src.tag),
    task_tag: src.task_tag.map((row) => ({ ...row })),
    change_log_entry: new Map(src.change_log_entry),
  };
}

type Params = Record<string, unknown> | undefined;
/** Predicate used to simulate a driver failure for matching statements. */
type FailurePredicate = (sql: string, params: Params) => boolean;

function num(value: unknown): number {
  return typeof value === 'number' ? value : Number(value);
}

/** A `[result, fields]` tuple shaped like mysql2's return value. */
function wrap(data: unknown): [unknown, FieldPacket[]] {
  return [data, [] as unknown as FieldPacket[]];
}

/** Stable string comparator (ascending). */
function byString(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

class FakeDatabase {
  /** The durable, committed state. */
  readonly committed: Tables = emptyTables();
  /** Optional driver-failure injection (simulates write/load failures). */
  failure: FailurePredicate | undefined;

  // Observability counters — let tests assert lifecycle invariants.
  getConnections = 0;
  begins = 0;
  commits = 0;
  rollbacks = 0;
  releases = 0;

  /** A `ConnectionPool` (a real mysql2 Pool is structurally assignable). */
  pool(): ConnectionPool {
    return {
      getConnection: async (): Promise<DbConnection> => {
        this.getConnections += 1;
        return new FakeConnection(this);
      },
    };
  }

  failOn(predicate: FailurePredicate): void {
    this.failure = predicate;
  }

  clearFailure(): void {
    this.failure = undefined;
  }
}

class FakeConnection implements DbConnection {
  /** Non-null only while a transaction is open (the buffered writes). */
  private working: Tables | null = null;

  constructor(private readonly db: FakeDatabase) {}

  /** Tables that reads/writes currently see: the tx buffer, else committed. */
  private get active(): Tables {
    return this.working ?? this.db.committed;
  }

  async beginTransaction(): Promise<void> {
    this.db.begins += 1;
    this.working = cloneTables(this.db.committed);
  }

  async commit(): Promise<void> {
    this.db.commits += 1;
    if (this.working !== null) {
      // Atomically publish the buffered writes as the new committed state.
      const next = this.working;
      this.working = null;
      this.db.committed.column = next.column;
      this.db.committed.task = next.task;
      this.db.committed.subtask = next.subtask;
      this.db.committed.note = next.note;
      this.db.committed.tag = next.tag;
      this.db.committed.task_tag = next.task_tag;
      this.db.committed.change_log_entry = next.change_log_entry;
    }
  }

  async rollback(): Promise<void> {
    this.db.rollbacks += 1;
    this.working = null; // discard buffered writes — committed state untouched.
  }

  release(): void {
    this.db.releases += 1;
  }

  query(sql: string, values?: unknown): Promise<[unknown, FieldPacket[]]> {
    return this.execute(sql, values);
  }

  async execute(
    sql: string,
    values?: unknown,
  ): Promise<[unknown, FieldPacket[]]> {
    const params = values as Params;
    if (this.db.failure?.(sql, params)) {
      throw new Error(`simulated driver failure: ${sql.slice(0, 32)}`);
    }
    if (/^\s*SELECT/i.test(sql)) {
      return wrap(this.runSelect(sql, params));
    }
    this.runWrite(sql, params);
    return wrap({ affectedRows: 1 });
  }

  // -- reads ----------------------------------------------------------------

  private runSelect(sql: string, params: Params): unknown[] {
    const t = this.active;
    const taskId = params?.taskId as string | undefined;

    // task_tag JOIN must be checked first: it also mentions `tag`.
    if (/`task_tag`/.test(sql)) {
      const ids = new Set(
        t.task_tag.filter((l) => l.task_id === taskId).map((l) => l.tag_id),
      );
      return [...t.tag.values()]
        .filter((row) => ids.has(row.id))
        .sort((a, b) => byString(a.name, b.name) || byString(a.id, b.id));
    }
    if (/FROM `subtask`/.test(sql)) {
      if (/WHERE `id`/.test(sql)) {
        const row = t.subtask.get(params?.id as string);
        return row === undefined ? [] : [row];
      }
      return [...t.subtask.values()]
        .filter((row) => row.task_id === taskId)
        .sort((a, b) => a.position - b.position || byString(a.id, b.id));
    }
    if (/FROM `note`/.test(sql)) {
      return [...t.note.values()]
        .filter((row) => row.task_id === taskId)
        .sort(
          (a, b) =>
            byString(a.created_at, b.created_at) || byString(a.id, b.id),
        );
    }
    if (/FROM `change_log_entry`/.test(sql)) {
      return [...t.change_log_entry.values()]
        .filter((row) => row.entity_type === 'task' && row.entity_id === taskId)
        .sort(
          (a, b) =>
            byString(b.created_at, a.created_at) || byString(b.id, a.id),
        );
    }
    if (/FROM `task`/.test(sql)) {
      if (/WHERE `id`/.test(sql)) {
        const row = t.task.get(params?.id as string);
        return row === undefined ? [] : [row];
      }
      const includeArchived = !/`archived` = 0/.test(sql);
      return [...t.task.values()]
        .filter((row) => includeArchived || row.archived === 0)
        .sort(
          (a, b) =>
            byString(b.updated_at, a.updated_at) || byString(a.id, b.id),
        );
    }
    if (/FROM `column`/.test(sql)) {
      if (/WHERE `id`/.test(sql)) {
        const row = t.column.get(params?.id as string);
        return row === undefined ? [] : [row];
      }
      return [...t.column.values()].sort(
        (a, b) => a.position - b.position || byString(a.id, b.id),
      );
    }
    if (/FROM `tag`/.test(sql)) {
      if (/WHERE `id`/.test(sql)) {
        const row = t.tag.get(params?.id as string);
        return row === undefined ? [] : [row];
      }
      if (/WHERE `name`/.test(sql)) {
        const name = params?.name as string;
        const row = [...t.tag.values()].find((r) => r.name === name);
        return row === undefined ? [] : [row];
      }
      return [...t.tag.values()].sort(
        (a, b) => byString(a.name, b.name) || byString(a.id, b.id),
      );
    }
    return [];
  }

  // -- writes ---------------------------------------------------------------

  private runWrite(sql: string, params: Params): void {
    const t = this.active;
    const p = params ?? {};

    if (/^\s*INSERT/i.test(sql)) {
      if (/INTO `column`/.test(sql)) {
        const id = p.id as string;
        t.column.set(id, {
          id,
          name: p.name as string,
          position: num(p.position),
          base_group: p.baseGroup as ColumnRow['base_group'],
        });
        return;
      }
      if (/INTO `task_tag`/.test(sql)) {
        const link = { task_id: p.taskId as string, tag_id: p.tagId as string };
        const exists = t.task_tag.some(
          (l) => l.task_id === link.task_id && l.tag_id === link.tag_id,
        );
        if (!exists) t.task_tag.push(link); // INSERT IGNORE semantics
        return;
      }
      if (/INTO `task`/.test(sql)) {
        t.task.set(p.id as string, taskRowFromParams(p));
        return;
      }
      if (/INTO `subtask`/.test(sql)) {
        const id = p.id as string;
        t.subtask.set(id, {
          id,
          task_id: p.taskId as string,
          title: p.title as string,
          status: p.status as SubtaskRow['status'],
          position: num(p.position),
        });
        return;
      }
      if (/INTO `note`/.test(sql)) {
        const id = p.id as string;
        t.note.set(id, {
          id,
          task_id: p.taskId as string,
          content: p.content as string,
          author_id: p.authorId as string,
          author_name: p.authorName as string,
          created_at: p.createdAt as string,
        });
        return;
      }
      if (/INTO `tag`/.test(sql)) {
        const id = p.id as string;
        t.tag.set(id, { id, name: p.name as string });
        return;
      }
      if (/INTO `change_log_entry`/.test(sql)) {
        const id = p.id as string;
        t.change_log_entry.set(id, {
          id,
          entity_type: p.entityType as ChangeLogEntryRow['entity_type'],
          entity_id: p.entityId as string,
          operation_type: p.operationType as string,
          field: (p.field as string | null) ?? null,
          old_value: (p.oldValue as string | null) ?? null,
          new_value: (p.newValue as string | null) ?? null,
          actor_id: p.actorId as string,
          actor_name: p.actorName as string,
          origin: p.origin as ChangeLogEntryRow['origin'],
          created_at: p.createdAt as string,
        });
        return;
      }
      return;
    }

    if (/^\s*UPDATE/i.test(sql)) {
      if (/UPDATE `column`/.test(sql)) {
        const id = p.id as string;
        if (t.column.has(id)) {
          t.column.set(id, {
            id,
            name: p.name as string,
            position: num(p.position),
            base_group: p.baseGroup as ColumnRow['base_group'],
          });
        }
        return;
      }
      if (/UPDATE `task`/.test(sql)) {
        const id = p.id as string;
        if (t.task.has(id)) t.task.set(id, taskRowFromParams(p));
        return;
      }
      if (/UPDATE `subtask`/.test(sql)) {
        const id = p.id as string;
        const existing = t.subtask.get(id);
        if (existing !== undefined) {
          t.subtask.set(id, {
            ...existing,
            status: p.status as SubtaskRow['status'],
          });
        }
        return;
      }
      return;
    }

    if (/^\s*DELETE/i.test(sql)) {
      if (/FROM `task_tag`/.test(sql)) {
        t.task_tag = t.task_tag.filter(
          (l) => !(l.task_id === p.taskId && l.tag_id === p.tagId),
        );
      }
      return;
    }
  }
}

/** Builds a {@link TaskRow} from the repository's named insert/update params. */
function taskRowFromParams(p: Record<string, unknown>): TaskRow {
  return {
    id: p.id as string,
    title: p.title as string,
    description: p.description as string,
    category: p.category as string,
    assignee_id: (p.assigneeId as string | null) ?? null,
    assignee_name: (p.assigneeName as string | null) ?? null,
    creator_id: p.creatorId as string,
    creator_name: p.creatorName as string,
    creator_type: p.creatorType as TaskRow['creator_type'],
    status: p.status as string,
    archived: num(p.archived),
    created_at: p.createdAt as string,
    updated_at: p.updatedAt as string,
  };
}

// ---------------------------------------------------------------------------
// Domain fixtures.
// ---------------------------------------------------------------------------

type TaskScalars = Omit<Task, 'subtasks' | 'notes' | 'tags'>;

function makeTaskScalars(overrides: Partial<TaskScalars> & { id: string }): TaskScalars {
  return {
    id: overrides.id,
    title: overrides.title ?? 'Công việc',
    description: overrides.description ?? '',
    category: overrides.category ?? '',
    assignee: overrides.assignee ?? null,
    creator: overrides.creator ?? { id: 'u-1', displayName: 'An', type: 'user' },
    status: overrides.status ?? 'col-todo',
    archived: overrides.archived ?? false,
    createdAt: overrides.createdAt ?? '2024-01-02T03:04:05Z',
    updatedAt: overrides.updatedAt ?? '2024-01-02T03:04:05Z',
  };
}

const COL_TODO = { id: 'col-todo', name: 'To Do', position: 0, baseGroup: 'To Do' } as const;
const COL_DOING = { id: 'col-doing', name: 'Doing', position: 1, baseGroup: 'Doing' } as const;
const COL_DONE = { id: 'col-done', name: 'Done', position: 2, baseGroup: 'Done' } as const;

/** Persists a representative board (incl. an archived task) via real primitives. */
async function seedBoard(db: FakeDatabase): Promise<void> {
  const pool = db.pool();
  await withTransaction(pool, async (conn) => {
    await insertColumn(conn, COL_TODO);
    await insertColumn(conn, COL_DOING);
    await insertColumn(conn, COL_DONE);

    await insertTag(conn, { id: 'tag-bug', name: 'bug' });
    await insertTag(conn, { id: 'tag-feature', name: 'feature' });

    // Active task with two subtasks, a note and one tag.
    await insertTask(
      conn,
      makeTaskScalars({ id: 'task-active', title: 'Đang làm', status: 'col-todo' }),
    );
    const subA: Subtask = { id: 's-1', title: 'Sub A', status: 'done' };
    const subB: Subtask = { id: 's-2', title: 'Sub B', status: 'not done' };
    await insertSubtask(conn, 'task-active', subA, 0);
    await insertSubtask(conn, 'task-active', subB, 1);
    const note: Note = {
      id: 'n-1',
      content: 'ghi chú',
      authorId: 'u-1',
      authorName: 'An',
      createdAt: '2024-01-02T03:04:05Z',
    };
    await insertNote(conn, 'task-active', note);
    await insertTaskTag(conn, 'task-active', 'tag-feature');

    // Archived task with one subtask and one tag.
    await insertTask(
      conn,
      makeTaskScalars({
        id: 'task-archived',
        title: 'Đã lưu trữ',
        status: 'col-done',
        archived: true,
        updatedAt: '2024-01-03T03:04:05Z',
      }),
    );
    await insertSubtask(
      conn,
      'task-archived',
      { id: 's-3', title: 'Sub C', status: 'done' },
      0,
    );
    await insertTaskTag(conn, 'task-archived', 'tag-bug');
  });
}

// ---------------------------------------------------------------------------
// Tests.
// ---------------------------------------------------------------------------

describe('persistence integration — commit visibility (Req 9.1)', () => {
  it('exposes written data only after COMMIT, not mid-transaction', async () => {
    const db = new FakeDatabase();
    const pool = db.pool();

    let snapshotMidTx: Awaited<ReturnType<typeof loadAllData>> | undefined;
    await withTransaction(pool, async (conn) => {
      await insertColumn(conn, COL_TODO);
      await insertTask(conn, makeTaskScalars({ id: 'task-1' }));
      // A concurrent reader (separate pooled connection, no open transaction)
      // must NOT observe the uncommitted writes yet.
      snapshotMidTx = await loadAllData(pool);
    });

    // Before COMMIT the reader saw nothing…
    expect(snapshotMidTx?.columns).toHaveLength(0);
    expect(snapshotMidTx?.tasks).toHaveLength(0);

    // …and only after withTransaction resolves (i.e. after COMMIT) is it durable.
    const snapshotAfter = await loadAllData(pool);
    expect(snapshotAfter.columns.map((c) => c.id)).toEqual(['col-todo']);
    expect(snapshotAfter.tasks.map((t) => t.id)).toEqual(['task-1']);

    // Lifecycle invariants: the write tx committed (never rolled back), and
    // every acquired connection was released.
    expect(db.commits).toBe(1);
    expect(db.rollbacks).toBe(0);
    expect(db.begins).toBe(db.commits + db.rollbacks);
    expect(db.releases).toBe(db.getConnections);
  });

  it('rolls back so no partial writes persist when the callback throws (Req 9.6)', async () => {
    const db = new FakeDatabase();
    const pool = db.pool();

    const err = await withTransaction(pool, async (conn) => {
      await insertColumn(conn, COL_TODO);
      await insertTask(conn, makeTaskScalars({ id: 'task-1' }));
      throw new Error('lỗi giữa giao dịch');
    }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AppError);

    // Nothing from the aborted transaction survived.
    const snapshot = await loadAllData(pool);
    expect(snapshot.columns).toHaveLength(0);
    expect(snapshot.tasks).toHaveLength(0);

    expect(db.commits).toBe(0);
    expect(db.rollbacks).toBe(1);
    expect(db.releases).toBe(db.getConnections);
  });
});

describe('persistence integration — startup reload (Req 9.2)', () => {
  it('reloads all columns, tags and tasks INCLUDING archived ones, fully assembled', async () => {
    const db = new FakeDatabase();
    await seedBoard(db);

    const snapshot = await loadAllData(db.pool());

    // Columns ordered by position; tags ordered by name.
    expect(snapshot.columns.map((c) => c.id)).toEqual([
      'col-todo',
      'col-doing',
      'col-done',
    ]);
    expect(snapshot.tags.map((t) => t.name)).toEqual(['bug', 'feature']);

    // Both tasks present — archived included (Req 9.2).
    const ids = snapshot.tasks.map((t) => t.id).sort();
    expect(ids).toEqual(['task-active', 'task-archived']);

    const active = snapshot.tasks.find((t) => t.id === 'task-active');
    expect(active?.archived).toBe(false);
    expect(active?.subtasks).toEqual([
      { id: 's-1', title: 'Sub A', status: 'done' },
      { id: 's-2', title: 'Sub B', status: 'not done' },
    ]);
    expect(active?.notes).toEqual([
      {
        id: 'n-1',
        content: 'ghi chú',
        authorId: 'u-1',
        authorName: 'An',
        createdAt: '2024-01-02T03:04:05Z',
      },
    ]);
    expect(active?.tags).toEqual([{ id: 'tag-feature', name: 'feature' }]);

    // The archived task is fully assembled too.
    const archived = snapshot.tasks.find((t) => t.id === 'task-archived');
    expect(archived).toBeDefined();
    expect(archived?.archived).toBe(true);
    expect(archived?.status).toBe('col-done');
    expect(archived?.subtasks).toEqual([
      { id: 's-3', title: 'Sub C', status: 'done' },
    ]);
    expect(archived?.tags).toEqual([{ id: 'tag-bug', name: 'bug' }]);
  });

  it('survives a server "restart": a brand-new pool over the same data reloads it', async () => {
    const db = new FakeDatabase();
    await seedBoard(db);

    // Simulate a restart by building a fresh pool against the same committed
    // store and loading from scratch — data must still be there.
    const reloaded = await loadAllData(db.pool());
    expect(reloaded.tasks.map((t) => t.id).sort()).toEqual([
      'task-active',
      'task-archived',
    ]);
  });
});

describe('persistence integration — failure handling (Req 9.6, 9.7)', () => {
  it('surfaces PERSISTENCE_ERROR on a load failure without losing stored data (Req 9.7)', async () => {
    const db = new FakeDatabase();
    await seedBoard(db);

    // Inject a driver failure on the Task read performed by loadAllData.
    db.failOn((sql) => /SELECT \* FROM `task`/.test(sql));

    const err = await loadAllData(db.pool()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe(ErrorCode.PERSISTENCE_ERROR);

    // No transaction was opened for the read, and the connection was released.
    expect(db.begins).toBe(1); // only the seed transaction ever began
    expect(db.releases).toBe(db.getConnections);

    // Clearing the fault and reloading proves nothing was lost (Req 9.7).
    db.clearFailure();
    const reloaded = await loadAllData(db.pool());
    expect(reloaded.tasks.map((t) => t.id).sort()).toEqual([
      'task-active',
      'task-archived',
    ]);
    expect(reloaded.columns).toHaveLength(3);
    expect(reloaded.tags).toHaveLength(2);
  });

  it('rolls back and surfaces PERSISTENCE_ERROR on a write failure mid-transaction (Req 9.6)', async () => {
    const db = new FakeDatabase();
    // Pre-seed a baseline so we can prove the failed write left it untouched.
    await withTransaction(db.pool(), async (conn) => {
      await insertColumn(conn, COL_TODO);
    });

    // Fail the task INSERT specifically; the preceding column insert succeeds
    // on the working copy but must be discarded by the rollback.
    db.failOn((sql) => /INSERT INTO `task`/.test(sql));

    const beforeRollbacks = db.rollbacks;
    const err = await withTransaction(db.pool(), async (conn) => {
      await insertColumn(conn, COL_DOING);
      await insertTask(conn, makeTaskScalars({ id: 'task-x', status: 'col-doing' }));
    }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe(ErrorCode.PERSISTENCE_ERROR);
    expect(db.rollbacks).toBe(beforeRollbacks + 1);

    // The committed state is exactly the pre-operation baseline: the extra
    // column and the task from the aborted transaction never persisted.
    db.clearFailure();
    const snapshot = await loadAllData(db.pool());
    expect(snapshot.columns.map((c) => c.id)).toEqual(['col-todo']);
    expect(snapshot.tasks).toHaveLength(0);
    expect(db.releases).toBe(db.getConnections);
  });
});
