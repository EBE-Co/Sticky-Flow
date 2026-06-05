// StickyFlow (kanban-ai-agent-board) — shared in-memory MySQL engine for
// Task_Store property/unit tests.
//
// This module factors out the reusable in-memory engine first written inline
// in `taskStore.test.ts`. Rather than mocking each repository call, it runs the
// repository's REAL parameterized SQL against a tiny in-memory engine. This
// exercises the actual repository primitives (ISO<->DATETIME conversions,
// INSERT IGNORE idempotence, ordering, ...) while staying free of a live
// database. Every connection handed out by the pool shares the same `Db` state
// (just like a real pool).
//
// NOTE: this is a `.ts` (not `.test.ts`) helper, so the Vitest `src/**/*.test.ts`
// include pattern never treats it as a suite; it is imported by the property
// test files under `server/src/store/*.property.test.ts`.

import { vi } from 'vitest';
import type { FieldPacket } from 'mysql2/promise';
import type { OperationContext } from '@kanban/domain';
import type { DbConnection, ConnectionPool } from '../../db/index.js';
import { BASE_COLUMNS, DEFAULT_TAGS } from '../../db/index.js';
import { TaskStore } from '../taskStore.js';
import type { SyncEmitter, SyncEvent, TaskStoreOptions } from '../types.js';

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

export function makeConnection(db: Db): DbConnection {
  return {
    execute: vi.fn(async (sql: string, params?: unknown) => {
      const rows = exec(db, sql, (params as Params) ?? {});
      return [rows, [] as unknown as FieldPacket[]] as [unknown, FieldPacket[]];
    }),
    query: vi.fn(
      async () =>
        [[], [] as unknown as FieldPacket[]] as [unknown, FieldPacket[]],
    ),
    beginTransaction: vi.fn(async () => undefined),
    commit: vi.fn(async () => undefined),
    rollback: vi.fn(async () => undefined),
    release: vi.fn(() => undefined),
  };
}

export function makePool(db: Db): ConnectionPool {
  return { getConnection: vi.fn(async () => makeConnection(db)) };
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

export function seedDefaultTags(db: Db): void {
  for (const t of DEFAULT_TAGS) {
    db.tags.set(t.id, { id: t.id, name: t.name });
  }
}

export function seedUser(db: Db, id: string, displayName: string): void {
  db.users.set(id, {
    id,
    username: id,
    display_name: displayName,
    password_hash: 'x',
  });
}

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
