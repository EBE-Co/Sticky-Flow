import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FieldPacket } from 'mysql2/promise';
import { AppError, ErrorCode } from '@kanban/domain';
import type { OperationContext } from '@kanban/domain';
import type { DbConnection, ConnectionPool } from '../db/index.js';
import { BASE_COLUMNS, DEFAULT_TAGS } from '../db/index.js';
import { TaskStore } from './taskStore.js';
import type { SyncEmitter, SyncEvent, TaskStoreOptions } from './types.js';

// ---------------------------------------------------------------------------
// In-memory MySQL engine.
//
// Rather than mocking each repository call, we run the repository's REAL
// parameterized SQL against a tiny in-memory engine. This exercises the actual
// repository primitives (and their ISO<->DATETIME conversions, INSERT IGNORE
// idempotence, ordering, etc.) while staying free of a live database. The mock
// connection's `execute` dispatches on the SQL text; every connection handed
// out by the pool shares the same `Db` state (just like a real pool).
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
  if (s.startsWith('INSERT INTO `column`')) {
    db.columns.set(params.id as string, {
      id: params.id,
      name: params.name,
      position: params.position,
      base_group: params.baseGroup,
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
  if (s.startsWith('INSERT INTO `subtask`')) {
    db.subtasks.set(params.id as string, {
      id: params.id,
      task_id: params.taskId,
      title: params.title,
      status: params.status,
      position: params.position,
    });
    return [];
  }
  if (s.startsWith('INSERT INTO `note`')) {
    db.notes.push({
      id: params.id,
      task_id: params.taskId,
      content: params.content,
      author_id: params.authorId,
      author_name: params.authorName,
      created_at: params.createdAt,
    });
    return [];
  }
  if (s.startsWith('INSERT INTO `tag`')) {
    db.tags.set(params.id as string, { id: params.id, name: params.name });
    return [];
  }
  if (s.startsWith('INSERT IGNORE INTO `task_tag`')) {
    const exists = db.taskTags.some(
      (tt) => tt.task_id === params.taskId && tt.tag_id === params.tagId,
    );
    if (!exists) {
      db.taskTags.push({
        task_id: params.taskId as string,
        tag_id: params.tagId as string,
      });
    }
    return [];
  }

  // --- DELETES ---
  if (s.startsWith('DELETE FROM `task_tag`')) {
    db.taskTags = db.taskTags.filter(
      (tt) => !(tt.task_id === params.taskId && tt.tag_id === params.tagId),
    );
    return [];
  }

  // --- UPDATES ---
  if (s.startsWith('UPDATE `task`')) {
    const existing = db.tasks.get(params.id as string);
    if (existing !== undefined) {
      db.tasks.set(params.id as string, {
        ...existing,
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
    }
    return [];
  }
  if (s.startsWith('UPDATE `subtask` SET `status`')) {
    const existing = db.subtasks.get(params.id as string);
    if (existing !== undefined) {
      existing.status = params.status;
    }
    return [];
  }

  // --- SELECTS ---
  if (s.startsWith('SELECT * FROM `column` WHERE `id`')) {
    const row = db.columns.get(params.id as string);
    return row === undefined ? [] : [row];
  }
  if (s.startsWith('SELECT * FROM `column`')) {
    return [...db.columns.values()].sort(
      (a, b) => (a.position as number) - (b.position as number),
    );
  }
  if (s.startsWith('SELECT * FROM `task` WHERE `id`')) {
    const row = db.tasks.get(params.id as string);
    return row === undefined ? [] : [row];
  }
  if (s.startsWith('SELECT * FROM `task` ORDER BY')) {
    return [...db.tasks.values()].sort((a, b) =>
      a.updated_at === b.updated_at
        ? String(a.id).localeCompare(String(b.id))
        : String(b.updated_at).localeCompare(String(a.updated_at)),
    );
  }
  if (s.startsWith('SELECT * FROM `subtask` WHERE `id`')) {
    const row = db.subtasks.get(params.id as string);
    return row === undefined ? [] : [row];
  }
  if (s.startsWith('SELECT * FROM `subtask` WHERE `task_id`')) {
    return [...db.subtasks.values()]
      .filter((r) => r.task_id === params.taskId)
      .sort((a, b) => (a.position as number) - (b.position as number));
  }
  if (s.startsWith('SELECT * FROM `note` WHERE `task_id`')) {
    return db.notes
      .filter((r) => r.task_id === params.taskId)
      .sort((a, b) =>
        String(a.created_at).localeCompare(String(b.created_at)),
      );
  }
  if (s.startsWith('SELECT * FROM `tag` WHERE `id`')) {
    const row = db.tags.get(params.id as string);
    return row === undefined ? [] : [row];
  }
  if (s.startsWith('SELECT * FROM `tag` WHERE `name`')) {
    const found = [...db.tags.values()].find((r) => r.name === params.name);
    return found === undefined ? [] : [found];
  }
  if (s.startsWith('SELECT * FROM `tag`')) {
    return [...db.tags.values()].sort((a, b) =>
      String(a.name).localeCompare(String(b.name)),
    );
  }
  if (s.startsWith('SELECT t.`id`')) {
    // selectTagsForTask: join tag with task_tag.
    const tagIds = db.taskTags
      .filter((tt) => tt.task_id === params.taskId)
      .map((tt) => tt.tag_id);
    return [...db.tags.values()]
      .filter((t) => tagIds.includes(t.id as string))
      .sort((a, b) => String(a.name).localeCompare(String(b.name)));
  }
  if (s.startsWith('SELECT * FROM `change_log_entry`')) {
    return db.changeLog
      .filter(
        (r) => r.entity_type === 'task' && r.entity_id === params.taskId,
      )
      .sort((a, b) => {
        const byTime = String(b.created_at).localeCompare(
          String(a.created_at),
        );
        return byTime !== 0
          ? byTime
          : String(b.id).localeCompare(String(a.id));
      });
  }
  if (s.startsWith('SELECT * FROM `user` WHERE `id`')) {
    const row = db.users.get(params.id as string);
    return row === undefined ? [] : [row];
  }

  throw new Error(`Unhandled SQL in mock: ${s}`);
}

function makeConnection(db: Db): DbConnection {
  return {
    execute: vi.fn(async (sql: string, params?: unknown) => {
      const rows = exec(db, sql, (params as Params) ?? {});
      return [rows, [] as unknown as FieldPacket[]] as [unknown, FieldPacket[]];
    }),
    query: vi.fn(async () => [[], [] as unknown as FieldPacket[]] as [unknown, FieldPacket[]]),
    beginTransaction: vi.fn(async () => undefined),
    commit: vi.fn(async () => undefined),
    rollback: vi.fn(async () => undefined),
    release: vi.fn(() => undefined),
  };
}

function makePool(db: Db): ConnectionPool {
  return { getConnection: vi.fn(async () => makeConnection(db)) };
}

/** Capturing Sync emitter recording every event published. */
function makeEmitter(): SyncEmitter & { events: SyncEvent[] } {
  const events: SyncEvent[] = [];
  return {
    emit: (event: SyncEvent) => {
      events.push(event);
    },
    events,
  };
}

/** Monotonic clock: ISO-8601 second precision, advances 1s per call. */
function makeClock(): () => string {
  let n = 0;
  return () => {
    const d = new Date(Date.UTC(2024, 0, 2, 3, 4, 0) + n * 1000);
    n += 1;
    return `${d.toISOString().slice(0, 19)}Z`;
  };
}

/** Deterministic id generator: id-1, id-2, ... */
function makeIdGen(): () => string {
  let n = 0;
  return () => `id-${++n}`;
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

function seedUser(db: Db, id: string, displayName: string): void {
  db.users.set(id, {
    id,
    username: id,
    display_name: displayName,
    password_hash: 'x',
  });
}

const ctx: OperationContext = {
  actor: { id: 'u-1', displayName: 'An', type: 'user' },
  origin: 'UI',
};

const agentCtx: OperationContext = {
  actor: { id: 'agent-7', displayName: 'Aria', type: 'agent' },
  origin: 'MCP',
};

function makeStore(db: Db, emitter?: SyncEmitter): TaskStore {
  const options: TaskStoreOptions = {
    pool: makePool(db),
    idGenerator: makeIdGen(),
    clock: makeClock(),
    ...(emitter === undefined ? {} : { syncEmitter: emitter }),
  };
  return new TaskStore(options);
}

let db: Db;

beforeEach(() => {
  db = emptyDb();
  seedBaseColumns(db);
  seedDefaultTags(db);
});

// ---------------------------------------------------------------------------
// Columns (task 8.2).
// ---------------------------------------------------------------------------

describe('listColumns (Req 17.4)', () => {
  it('returns all columns ordered by position with all fields, incl. base columns', async () => {
    const store = makeStore(db);
    const columns = await store.listColumns();

    expect(columns.map((c) => c.id)).toEqual([
      'col-todo',
      'col-doing',
      'col-done',
    ]);
    expect(columns).toContainEqual({
      id: 'col-todo',
      name: 'To Do',
      position: 0,
      baseGroup: 'To Do',
    });
    // Sorted by ascending position.
    const positions = columns.map((c) => c.position);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });
});

describe('createColumn (Req 17.2, 17.3)', () => {
  it('creates a column after the last position and emits column.created', async () => {
    const emitter = makeEmitter();
    const store = makeStore(db, emitter);

    const column = await store.createColumn('In Review', 'Doing', ctx);

    expect(column).toMatchObject({
      id: 'id-1',
      name: 'In Review',
      position: 3, // after base columns at 0,1,2
      baseGroup: 'Doing',
    });
    expect(emitter.events).toHaveLength(1);
    expect(emitter.events[0]).toMatchObject({
      type: 'column.created',
      entityId: 'id-1',
    });
    // An audit entry was recorded for the column.
    expect(
      db.changeLog.some(
        (e) => e.entity_type === 'column' && e.operation_type === 'create',
      ),
    ).toBe(true);
  });

  it('rejects a duplicate name case-insensitively with DUPLICATE_NAME', async () => {
    const store = makeStore(db);
    const err = await store
      .createColumn('to do', 'To Do', ctx)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe(ErrorCode.DUPLICATE_NAME);
  });

  it('rejects a blank name with VALIDATION_ERROR', async () => {
    const store = makeStore(db);
    const err = await store
      .createColumn('   ', 'To Do', ctx)
      .catch((e: unknown) => e);
    expect((err as AppError).code).toBe(ErrorCode.VALIDATION_ERROR);
    expect((err as AppError).field).toBe('name');
  });

  it('rejects a name longer than 50 chars with VALIDATION_ERROR', async () => {
    const store = makeStore(db);
    const err = await store
      .createColumn('x'.repeat(51), 'To Do', ctx)
      .catch((e: unknown) => e);
    expect((err as AppError).code).toBe(ErrorCode.VALIDATION_ERROR);
  });

  it('rejects an invalid base group with VALIDATION_ERROR', async () => {
    const store = makeStore(db);
    const err = await store
      .createColumn('Blocked', 'Nope' as never, ctx)
      .catch((e: unknown) => e);
    expect((err as AppError).code).toBe(ErrorCode.VALIDATION_ERROR);
    expect((err as AppError).field).toBe('baseGroup');
  });
});

// ---------------------------------------------------------------------------
// createTask (task 8.4).
// ---------------------------------------------------------------------------

describe('createTask (Req 2.1, 2.2, 2.3, 2.7, 21.4)', () => {
  it('applies defaults and sets Creator = Actor with createdAt === updatedAt', async () => {
    const emitter = makeEmitter();
    const store = makeStore(db, emitter);

    const task = await store.createTask({ title: 'Build login' }, agentCtx);

    expect(task.status).toBe('col-todo');
    expect(task.archived).toBe(false);
    expect(task.description).toBe('');
    expect(task.category).toBe('');
    expect(task.assignee).toBeNull();
    expect(task.subtasks).toEqual([]);
    expect(task.notes).toEqual([]);
    expect(task.tags).toEqual([]);
    expect(task.creator).toEqual({
      id: 'agent-7',
      displayName: 'Aria',
      type: 'agent',
    });
    expect(task.createdAt).toBe(task.updatedAt);
    expect(task.id).toBe('id-1');
    // Emitted task.created and recorded an audit entry.
    expect(emitter.events[0]).toMatchObject({
      type: 'task.created',
      entityId: 'id-1',
    });
    const entry = db.changeLog.find((e) => e.entity_type === 'task');
    expect(entry).toMatchObject({
      operation_type: 'create',
      actor_id: 'agent-7',
      actor_name: 'Aria',
      origin: 'MCP',
    });
  });

  it('resolves an existing assignee and stores id + display name', async () => {
    seedUser(db, 'u-2', 'Bình');
    const store = makeStore(db);

    const task = await store.createTask(
      { title: 'Task', assigneeId: 'u-2' },
      ctx,
    );

    expect(task.assignee).toEqual({ id: 'u-2', displayName: 'Bình' });
  });

  it('rejects a whitespace-only title with VALIDATION_ERROR and writes nothing', async () => {
    const store = makeStore(db);
    const err = await store
      .createTask({ title: '   ' }, ctx)
      .catch((e: unknown) => e);
    expect((err as AppError).code).toBe(ErrorCode.VALIDATION_ERROR);
    expect((err as AppError).field).toBe('title');
    expect(db.tasks.size).toBe(0);
    expect(db.changeLog).toHaveLength(0);
  });

  it('rejects an unknown assigneeId with USER_NOT_FOUND', async () => {
    const store = makeStore(db);
    const err = await store
      .createTask({ title: 'Task', assigneeId: 'ghost' }, ctx)
      .catch((e: unknown) => e);
    expect((err as AppError).code).toBe(ErrorCode.USER_NOT_FOUND);
    expect(db.tasks.size).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// moveTask / completeTask / archiveTask (task 8.6).
// ---------------------------------------------------------------------------

describe('moveTask (Req 3.2, 3.3, 3.7, 10.3, 17.7, 17.8)', () => {
  it('moves a task to an existing column and bumps updatedAt', async () => {
    const store = makeStore(db);
    const created = await store.createTask({ title: 'T' }, ctx);

    const moved = await store.moveTask(created.id, 'col-doing', ctx);

    expect(moved.status).toBe('col-doing');
    expect(moved.updatedAt).not.toBe(created.updatedAt);
    const entry = db.changeLog.find((e) => e.operation_type === 'move');
    expect(entry).toMatchObject({
      field: 'status',
      old_value: 'col-todo',
      new_value: 'col-doing',
    });
  });

  it('is an idempotent no-op when target equals current column (no updatedAt change, no event)', async () => {
    const emitter = makeEmitter();
    const store = makeStore(db, emitter);
    const created = await store.createTask({ title: 'T' }, ctx);
    emitter.events.length = 0;
    const beforeMoves = db.changeLog.length;

    const result = await store.moveTask(created.id, 'col-todo', ctx);

    expect(result.status).toBe('col-todo');
    expect(result.updatedAt).toBe(created.updatedAt);
    expect(emitter.events).toHaveLength(0);
    expect(db.changeLog).toHaveLength(beforeMoves);
  });

  it('rejects an unknown target column with COLUMN_NOT_FOUND and keeps status', async () => {
    const store = makeStore(db);
    const created = await store.createTask({ title: 'T' }, ctx);

    const err = await store
      .moveTask(created.id, 'col-ghost', ctx)
      .catch((e: unknown) => e);

    expect((err as AppError).code).toBe(ErrorCode.COLUMN_NOT_FOUND);
    expect(db.tasks.get(created.id)?.status).toBe('col-todo');
  });

  it('rejects an unknown task with TASK_NOT_FOUND', async () => {
    const store = makeStore(db);
    const err = await store
      .moveTask('ghost', 'col-doing', ctx)
      .catch((e: unknown) => e);
    expect((err as AppError).code).toBe(ErrorCode.TASK_NOT_FOUND);
  });
});

describe('completeTask (Req 4.1, 4.2, 4.4, 10.2)', () => {
  it('sets status to the Done column', async () => {
    const store = makeStore(db);
    const created = await store.createTask({ title: 'T' }, ctx);

    const done = await store.completeTask(created.id, ctx);

    expect(done.status).toBe('col-done');
    expect(done.updatedAt).not.toBe(created.updatedAt);
  });

  it('is idempotent when already done (no change incl. updatedAt)', async () => {
    const store = makeStore(db);
    const created = await store.createTask({ title: 'T' }, ctx);
    const first = await store.completeTask(created.id, ctx);
    const before = db.changeLog.length;

    const second = await store.completeTask(created.id, ctx);

    expect(second.status).toBe('col-done');
    expect(second.updatedAt).toBe(first.updatedAt);
    expect(db.changeLog).toHaveLength(before);
  });

  it('rejects an unknown task with TASK_NOT_FOUND', async () => {
    const store = makeStore(db);
    const err = await store.completeTask('ghost', ctx).catch((e: unknown) => e);
    expect((err as AppError).code).toBe(ErrorCode.TASK_NOT_FOUND);
  });
});

describe('archiveTask (Req 5.1, 5.5, 10.1)', () => {
  it('sets archived=true preserving other fields', async () => {
    const store = makeStore(db);
    const created = await store.createTask(
      { title: 'T', description: 'd', category: 'c' },
      ctx,
    );

    const archived = await store.archiveTask(created.id, ctx);

    expect(archived.archived).toBe(true);
    expect(archived.title).toBe('T');
    expect(archived.description).toBe('d');
    expect(archived.category).toBe('c');
    expect(archived.status).toBe(created.status);
  });

  it('is idempotent when already archived (no change incl. updatedAt)', async () => {
    const emitter = makeEmitter();
    const store = makeStore(db, emitter);
    const created = await store.createTask({ title: 'T' }, ctx);
    const first = await store.archiveTask(created.id, ctx);
    emitter.events.length = 0;
    const before = db.changeLog.length;

    const second = await store.archiveTask(created.id, ctx);

    expect(second.archived).toBe(true);
    expect(second.updatedAt).toBe(first.updatedAt);
    expect(emitter.events).toHaveLength(0);
    expect(db.changeLog).toHaveLength(before);
  });

  it('rejects an unknown task with TASK_NOT_FOUND', async () => {
    const store = makeStore(db);
    const err = await store.archiveTask('ghost', ctx).catch((e: unknown) => e);
    expect((err as AppError).code).toBe(ErrorCode.TASK_NOT_FOUND);
  });
});

// ---------------------------------------------------------------------------
// assignTask (task 8.11).
// ---------------------------------------------------------------------------

describe('assignTask (Req 6.1, 6.3, 6.4, 6.5)', () => {
  it('assigns an existing user, storing id + display name and bumping updatedAt', async () => {
    seedUser(db, 'u-2', 'Bình');
    const store = makeStore(db);
    const created = await store.createTask({ title: 'T' }, ctx);

    const assigned = await store.assignTask(created.id, 'u-2', ctx);

    expect(assigned.assignee).toEqual({ id: 'u-2', displayName: 'Bình' });
    expect(assigned.updatedAt).not.toBe(created.updatedAt);
  });

  it('rejects an unknown user with USER_NOT_FOUND and keeps current assignee', async () => {
    seedUser(db, 'u-2', 'Bình');
    const store = makeStore(db);
    const created = await store.createTask(
      { title: 'T', assigneeId: 'u-2' },
      ctx,
    );

    const err = await store
      .assignTask(created.id, 'ghost', ctx)
      .catch((e: unknown) => e);

    expect((err as AppError).code).toBe(ErrorCode.USER_NOT_FOUND);
    expect(db.tasks.get(created.id)?.assignee_id).toBe('u-2');
  });

  it('clears the assignee when given null', async () => {
    seedUser(db, 'u-2', 'Bình');
    const store = makeStore(db);
    const created = await store.createTask(
      { title: 'T', assigneeId: 'u-2' },
      ctx,
    );

    const cleared = await store.assignTask(created.id, null, ctx);

    expect(cleared.assignee).toBeNull();
  });

  it('rejects an unknown task with TASK_NOT_FOUND', async () => {
    const store = makeStore(db);
    const err = await store
      .assignTask('ghost', null, ctx)
      .catch((e: unknown) => e);
    expect((err as AppError).code).toBe(ErrorCode.TASK_NOT_FOUND);
  });
});

// ---------------------------------------------------------------------------
// Subtasks (task 9.1).
// ---------------------------------------------------------------------------

describe('createSubtask (Req 14.1, 14.2, 14.8)', () => {
  it('creates a subtask with default status "not done" and bumps task updatedAt', async () => {
    const emitter = makeEmitter();
    const store = makeStore(db, emitter);
    const created = await store.createTask({ title: 'T' }, ctx);
    emitter.events.length = 0;

    const subtask = await store.createSubtask(created.id, 'Step 1', ctx);

    expect(subtask).toMatchObject({ title: 'Step 1', status: 'not done' });
    expect(db.tasks.get(created.id)?.updated_at).not.toBe(created.updatedAt);
    expect(emitter.events[0]).toMatchObject({
      type: 'task.updated',
      entityId: created.id,
    });
    // The emitted entity is the full parent Task containing the new subtask.
    const entity = emitter.events[0].entity as { subtasks: unknown[] };
    expect(entity.subtasks).toHaveLength(1);
  });

  it('rejects a whitespace-only title with VALIDATION_ERROR', async () => {
    const store = makeStore(db);
    const created = await store.createTask({ title: 'T' }, ctx);
    const err = await store
      .createSubtask(created.id, '   ', ctx)
      .catch((e: unknown) => e);
    expect((err as AppError).code).toBe(ErrorCode.VALIDATION_ERROR);
    expect(db.subtasks.size).toBe(0);
  });

  it('rejects an unknown task with TASK_NOT_FOUND', async () => {
    const store = makeStore(db);
    const err = await store
      .createSubtask('ghost', 'Step', ctx)
      .catch((e: unknown) => e);
    expect((err as AppError).code).toBe(ErrorCode.TASK_NOT_FOUND);
  });
});

describe('updateSubtaskStatus (Req 14.4, 14.5, 14.8, 14.10)', () => {
  it('updates a subtask status to a valid value and returns the full task', async () => {
    const store = makeStore(db);
    const created = await store.createTask({ title: 'T' }, ctx);
    const subtask = await store.createSubtask(created.id, 'Step', ctx);

    const task = await store.updateSubtaskStatus(
      created.id,
      subtask.id,
      'doing',
      ctx,
    );

    expect(task.subtasks.find((s) => s.id === subtask.id)?.status).toBe(
      'doing',
    );
    const entry = db.changeLog.find(
      (e) => e.entity_type === 'subtask' && e.operation_type === 'status',
    );
    expect(entry).toMatchObject({ old_value: 'not done', new_value: 'doing' });
  });

  it('does not change other subtasks', async () => {
    const store = makeStore(db);
    const created = await store.createTask({ title: 'T' }, ctx);
    const a = await store.createSubtask(created.id, 'A', ctx);
    const b = await store.createSubtask(created.id, 'B', ctx);

    await store.updateSubtaskStatus(created.id, a.id, 'done', ctx);

    expect(db.subtasks.get(b.id)?.status).toBe('not done');
  });

  it('rejects an invalid status with VALIDATION_ERROR and keeps current status', async () => {
    const store = makeStore(db);
    const created = await store.createTask({ title: 'T' }, ctx);
    const subtask = await store.createSubtask(created.id, 'Step', ctx);

    const err = await store
      .updateSubtaskStatus(created.id, subtask.id, 'paused' as never, ctx)
      .catch((e: unknown) => e);

    expect((err as AppError).code).toBe(ErrorCode.VALIDATION_ERROR);
    expect((err as AppError).field).toBe('status');
    expect(db.subtasks.get(subtask.id)?.status).toBe('not done');
  });

  it('rejects an unknown subtask with SUBTASK_NOT_FOUND', async () => {
    const store = makeStore(db);
    const created = await store.createTask({ title: 'T' }, ctx);
    const err = await store
      .updateSubtaskStatus(created.id, 'ghost', 'doing', ctx)
      .catch((e: unknown) => e);
    expect((err as AppError).code).toBe(ErrorCode.SUBTASK_NOT_FOUND);
  });

  it('rejects an unknown task with TASK_NOT_FOUND', async () => {
    const store = makeStore(db);
    const err = await store
      .updateSubtaskStatus('ghost', 'sub', 'doing', ctx)
      .catch((e: unknown) => e);
    expect((err as AppError).code).toBe(ErrorCode.TASK_NOT_FOUND);
  });
});

// ---------------------------------------------------------------------------
// Notes (task 9.3).
// ---------------------------------------------------------------------------

describe('addNote (Req 13.4, 13.5)', () => {
  it('stores a note with the context Actor as author and bumps task updatedAt', async () => {
    const store = makeStore(db);
    const created = await store.createTask({ title: 'T' }, agentCtx);

    const note = await store.addNote(created.id, 'Looks good', agentCtx);

    expect(note).toMatchObject({
      content: 'Looks good',
      authorId: 'agent-7',
      authorName: 'Aria',
    });
    expect(db.tasks.get(created.id)?.updated_at).not.toBe(created.updatedAt);
  });

  it('rejects whitespace-only content with VALIDATION_ERROR', async () => {
    const store = makeStore(db);
    const created = await store.createTask({ title: 'T' }, ctx);
    const err = await store
      .addNote(created.id, '   ', ctx)
      .catch((e: unknown) => e);
    expect((err as AppError).code).toBe(ErrorCode.VALIDATION_ERROR);
    expect(db.notes).toHaveLength(0);
  });

  it('rejects an unknown task with TASK_NOT_FOUND', async () => {
    const store = makeStore(db);
    const err = await store
      .addNote('ghost', 'note', ctx)
      .catch((e: unknown) => e);
    expect((err as AppError).code).toBe(ErrorCode.TASK_NOT_FOUND);
  });
});

// ---------------------------------------------------------------------------
// Tags (task 9.4).
// ---------------------------------------------------------------------------

describe('listTags (Req 23.4)', () => {
  it('returns all tags including the seeded defaults', async () => {
    const store = makeStore(db);
    const tags = await store.listTags();
    expect(tags.map((t) => t.name).sort()).toEqual(['bug', 'feature']);
  });
});

describe('createTag (Req 23.2, 23.3)', () => {
  it('normalizes the name (trim + lowercase) and stores it', async () => {
    const store = makeStore(db);
    const tag = await store.createTag('  Urgent  ', ctx);
    expect(tag.name).toBe('urgent');
    expect(db.tags.get(tag.id)?.name).toBe('urgent');
  });

  it('rejects a duplicate normalized name with DUPLICATE_NAME', async () => {
    const store = makeStore(db);
    const err = await store.createTag('BUG', ctx).catch((e: unknown) => e);
    expect((err as AppError).code).toBe(ErrorCode.DUPLICATE_NAME);
  });

  it('rejects a blank name with VALIDATION_ERROR', async () => {
    const store = makeStore(db);
    const err = await store.createTag('   ', ctx).catch((e: unknown) => e);
    expect((err as AppError).code).toBe(ErrorCode.VALIDATION_ERROR);
  });

  it('rejects a name longer than 30 chars with VALIDATION_ERROR', async () => {
    const store = makeStore(db);
    const err = await store
      .createTag('x'.repeat(31), ctx)
      .catch((e: unknown) => e);
    expect((err as AppError).code).toBe(ErrorCode.VALIDATION_ERROR);
  });
});

describe('addTagToTask / removeTagFromTask (Req 23.5, 23.6, 23.7, 23.8, 23.9)', () => {
  it('adds a tag to a task and bumps updatedAt', async () => {
    const store = makeStore(db);
    const created = await store.createTask({ title: 'T' }, ctx);

    const task = await store.addTagToTask(created.id, 'tag-bug', ctx);

    expect(task.tags.map((t) => t.id)).toEqual(['tag-bug']);
    expect(task.updatedAt).not.toBe(created.updatedAt);
  });

  it('is idempotent: re-adding the same tag does not duplicate it', async () => {
    const emitter = makeEmitter();
    const store = makeStore(db, emitter);
    const created = await store.createTask({ title: 'T' }, ctx);
    const afterFirst = await store.addTagToTask(created.id, 'tag-bug', ctx);
    emitter.events.length = 0;

    const afterSecond = await store.addTagToTask(created.id, 'tag-bug', ctx);

    expect(afterSecond.tags).toHaveLength(1);
    expect(db.taskTags.filter((tt) => tt.tag_id === 'tag-bug')).toHaveLength(1);
    // Idempotent re-add does not change updatedAt or emit an event.
    expect(afterSecond.updatedAt).toBe(afterFirst.updatedAt);
    expect(emitter.events).toHaveLength(0);
  });

  it('add then remove restores the tag list to empty', async () => {
    const store = makeStore(db);
    const created = await store.createTask({ title: 'T' }, ctx);
    await store.addTagToTask(created.id, 'tag-bug', ctx);

    const task = await store.removeTagFromTask(created.id, 'tag-bug', ctx);

    expect(task.tags).toEqual([]);
    expect(db.taskTags).toHaveLength(0);
  });

  it('rejects an unknown tag with TAG_NOT_FOUND', async () => {
    const store = makeStore(db);
    const created = await store.createTask({ title: 'T' }, ctx);
    const err = await store
      .addTagToTask(created.id, 'ghost', ctx)
      .catch((e: unknown) => e);
    expect((err as AppError).code).toBe(ErrorCode.TAG_NOT_FOUND);
  });

  it('rejects an unknown task with TASK_NOT_FOUND', async () => {
    const store = makeStore(db);
    const err = await store
      .addTagToTask('ghost', 'tag-bug', ctx)
      .catch((e: unknown) => e);
    expect((err as AppError).code).toBe(ErrorCode.TASK_NOT_FOUND);
  });
});

// ---------------------------------------------------------------------------
// getChangeLog (task 9.7).
// ---------------------------------------------------------------------------

describe('getChangeLog (Req 22.3)', () => {
  it('returns task entries ordered by recorded time descending (newest first)', async () => {
    seedUser(db, 'u-2', 'Bình');
    const store = makeStore(db);
    const created = await store.createTask({ title: 'T' }, ctx); // create
    await store.moveTask(created.id, 'col-doing', ctx); // move
    await store.assignTask(created.id, 'u-2', ctx); // assign

    const log = await store.getChangeLog(created.id);

    expect(log.map((e) => e.operationType)).toEqual([
      'assign',
      'move',
      'create',
    ]);
    // Strictly non-increasing timestamps.
    for (let i = 1; i < log.length; i += 1) {
      expect(
        log[i - 1].createdAt >= log[i].createdAt,
      ).toBe(true);
    }
  });

  it('returns an empty list for a task with no log', async () => {
    const store = makeStore(db);
    const log = await store.getChangeLog('none');
    expect(log).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Origin + Actor recording (Req 21.1, 21.2, 21.3) and context rejection (21.5).
// ---------------------------------------------------------------------------

describe('Origin/Actor recording and context validation (Req 21)', () => {
  it('records Origin and Actor from the context on a write', async () => {
    const store = makeStore(db);
    await store.createTask({ title: 'T' }, agentCtx);
    const entry = db.changeLog.find((e) => e.entity_type === 'task');
    expect(entry).toMatchObject({
      actor_id: 'agent-7',
      actor_name: 'Aria',
      origin: 'MCP',
    });
  });

  it('rejects an invalid context with AUTH_FAILED and writes nothing', async () => {
    const store = makeStore(db);
    const err = await store
      .createTask({ title: 'T' }, null as never)
      .catch((e: unknown) => e);
    expect((err as AppError).code).toBe(ErrorCode.AUTH_FAILED);
    expect(db.tasks.size).toBe(0);
  });
});

it('creates a UI-targeted task in the requested column after existing column tasks while preserving default create semantics', async () => {
  const store = makeStore(db);
  const first = await store.createTask({ title: 'First', columnId: 'col-doing' }, ctx);
  const second = await store.createTask({ title: 'Second', columnId: 'col-doing' }, ctx);
  const legacy = await store.createTask({ title: 'Legacy default' }, ctx);

  expect(first.status).toBe('col-doing');
  expect(second.status).toBe('col-doing');
  expect(legacy.status).toBe('col-todo');
  expect(second.updatedAt < first.updatedAt).toBe(true);
});
