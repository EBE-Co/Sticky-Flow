// StickyFlow (kanban-ai-agent-board) — in-memory MySQL harness for the
// Task_Store property tests covering tasks 9.2 / 9.5 / 9.6 / 9.8 / 9.9 / 9.10.
//
// This is a SELF-CONTAINED, uniquely-named harness (NOT shared with the 8.x
// group's `__testutil__/memoryEngine.ts`) so the two can evolve independently.
// Like that engine, it runs the repository's REAL parameterized SQL against a
// tiny in-memory engine rather than mocking individual repository calls: this
// exercises the actual repository primitives (ISO<->DATETIME conversions,
// INSERT IGNORE idempotence, ordering, ...) without a live database. Every
// connection handed out by the pool shares the same `Db` state, just like a
// real pool, so writes inside a transaction are visible to later reads.
//
// It deliberately uses plain async functions (no `vitest` mocks) so it stays a
// dependency-light, non-test `.ts` module. The Vitest `src/**/*.test.ts`
// include pattern never treats it as a suite; it is imported by the property
// test files under `server/src/store/*.property.test.ts`.

import type { FieldPacket } from 'mysql2/promise';
import type { OperationContext } from '@kanban/domain';
import type { DbConnection, ConnectionPool } from '../../db/index.js';
import { BASE_COLUMNS, DEFAULT_TAGS } from '../../db/index.js';
import { TaskStore } from '../taskStore.js';
import type { SyncEmitter, SyncEvent, TaskStoreOptions } from '../types.js';

/** In-memory mirror of the persistence tables Task_Store writes to. */
export interface Db {
  columns: Map<string, Record<string, unknown>>;
  tasks: Map<string, Record<string, unknown>>;
  subtasks: Map<string, Record<string, unknown>>;
  notes: Array<Record<string, unknown>>;
  tags: Map<string, Record<string, unknown>>;
  taskTags: Array<{ task_id: string; tag_id: string }>;
  users: Map<string, Record<string, unknown>>;
  changeLog: Array<Record<string, unknown>>;
}

/** A fresh, empty database. */
export function emptyDb(): Db {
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
      .filter((r) => r.entity_type === 'task' && r.entity_id === params.taskId)
      .sort((a, b) => {
        const byTime = String(b.created_at).localeCompare(String(a.created_at));
        return byTime !== 0 ? byTime : String(b.id).localeCompare(String(a.id));
      });
  }
  if (s.startsWith('SELECT * FROM `user` WHERE `id`')) {
    const row = db.users.get(params.id as string);
    return row === undefined ? [] : [row];
  }

  throw new Error(`Unhandled SQL in harness: ${s}`);
}

/** A plain (non-mock) {@link DbConnection} backed by the shared {@link Db}. */
export function makeConnection(db: Db): DbConnection {
  const ok = async (): Promise<void> => undefined;
  return {
    execute: async (sql: string, params?: unknown) => {
      const rows = exec(db, sql, (params as Params) ?? {});
      return [rows, [] as unknown as FieldPacket[]] as [unknown, FieldPacket[]];
    },
    query: async () =>
      [[], [] as unknown as FieldPacket[]] as [unknown, FieldPacket[]],
    beginTransaction: ok,
    commit: ok,
    rollback: ok,
    release: () => undefined,
  };
}

/** A pool whose every connection shares the same {@link Db} state. */
export function makePool(db: Db): ConnectionPool {
  return { getConnection: async () => makeConnection(db) };
}

/** Capturing Sync emitter recording every event published. */
export function makeEmitter(): SyncEmitter & { events: SyncEvent[] } {
  const events: SyncEvent[] = [];
  return {
    emit: (event: SyncEvent) => {
      events.push(event);
    },
    events,
  };
}

/** Monotonic clock: ISO-8601 second precision, advances 1s per call. */
export function makeClock(): () => string {
  let n = 0;
  return () => {
    const d = new Date(Date.UTC(2024, 0, 2, 3, 4, 0) + n * 1000);
    n += 1;
    return `${d.toISOString().slice(0, 19)}Z`;
  };
}

/** Deterministic id generator: id-1, id-2, ... */
export function makeIdGen(): () => string {
  let n = 0;
  return () => `id-${++n}`;
}

/** Seeds the three base Columns (col-todo / col-doing / col-done). */
export function seedBaseColumns(db: Db): void {
  for (const c of BASE_COLUMNS) {
    db.columns.set(c.id, {
      id: c.id,
      name: c.name,
      position: c.position,
      base_group: c.baseGroup,
    });
  }
}

/** Seeds the two default Tags (tag-bug / tag-feature). */
export function seedDefaultTags(db: Db): void {
  for (const t of DEFAULT_TAGS) {
    db.tags.set(t.id, { id: t.id, name: t.name });
  }
}

/** Seeds a User row so assignee resolution succeeds. */
export function seedUser(db: Db, id: string, displayName: string): void {
  db.users.set(id, {
    id,
    username: id,
    display_name: displayName,
    password_hash: 'x',
  });
}

/** Builds a fresh Db with the base Columns and default Tags already seeded. */
export function seededDb(): Db {
  const db = emptyDb();
  seedBaseColumns(db);
  seedDefaultTags(db);
  return db;
}

/** Constructs a TaskStore over the in-memory engine with deterministic deps. */
export function makeStore(db: Db, emitter?: SyncEmitter): TaskStore {
  const options: TaskStoreOptions = {
    pool: makePool(db),
    idGenerator: makeIdGen(),
    clock: makeClock(),
    ...(emitter === undefined ? {} : { syncEmitter: emitter }),
  };
  return new TaskStore(options);
}

/** A representative user OperationContext (Origin = "UI"). */
export const userCtx: OperationContext = {
  actor: { id: 'u-1', displayName: 'An', type: 'user' },
  origin: 'UI',
};

/** A representative AI agent OperationContext (Origin = "MCP"). */
export const agentCtx: OperationContext = {
  actor: { id: 'agent-7', displayName: 'Aria', type: 'agent' },
  origin: 'MCP',
};

/** The three base Column ids. */
export const BASE_COLUMN_IDS = ['col-todo', 'col-doing', 'col-done'] as const;
