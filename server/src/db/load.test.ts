import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { FieldPacket } from 'mysql2/promise';
import { AppError, ErrorCode } from '@kanban/domain';
import type {
  ColumnRow,
  TagRow,
  TaskRow,
  SubtaskRow,
  NoteRow,
  DbConnection,
  ConnectionPool,
} from './repository.js';
import { loadAllData } from './load.js';

// ---------------------------------------------------------------------------
// Mock connection / pool. loadAllData uses `withConnection` (read-only, no
// transaction), so we only need execute + release. The connection's `execute`
// dispatches on the SQL string + params to emulate each repository read.
// ---------------------------------------------------------------------------

interface MockConnection extends DbConnection {
  execute: ReturnType<typeof vi.fn>;
  query: ReturnType<typeof vi.fn>;
  beginTransaction: ReturnType<typeof vi.fn>;
  commit: ReturnType<typeof vi.fn>;
  rollback: ReturnType<typeof vi.fn>;
  release: ReturnType<typeof vi.fn>;
}

function wrap<T>(data: T[]): [unknown, FieldPacket[]] {
  return [data, [] as unknown as FieldPacket[]];
}

function makeConnection(): MockConnection {
  return {
    execute: vi.fn().mockResolvedValue(wrap([])),
    query: vi.fn().mockResolvedValue(wrap([])),
    beginTransaction: vi.fn().mockResolvedValue(undefined),
    commit: vi.fn().mockResolvedValue(undefined),
    rollback: vi.fn().mockResolvedValue(undefined),
    release: vi.fn(),
  };
}

function makePool(conn: MockConnection): ConnectionPool {
  return { getConnection: vi.fn().mockResolvedValue(conn) };
}

/** Fixture data the mock returns, keyed so per-task reads resolve correctly. */
interface Fixture {
  columns: ColumnRow[];
  tags: TagRow[];
  taskRows: TaskRow[];
  subtasksByTask: Record<string, SubtaskRow[]>;
  notesByTask: Record<string, NoteRow[]>;
  tagsByTask: Record<string, TagRow[]>;
}

/**
 * Installs an execute dispatcher that emulates each repository SELECT. Order of
 * checks matters: the `task_tag` JOIN also mentions `tag`, so it is matched
 * first by looking for `task_tag`.
 */
function install(conn: MockConnection, fx: Fixture): void {
  conn.execute.mockImplementation(
    async (sql: string, params?: Record<string, unknown>) => {
      if (/`task_tag`/.test(sql)) {
        const taskId = String(params?.taskId);
        return wrap(fx.tagsByTask[taskId] ?? []);
      }
      if (/FROM `subtask`/.test(sql)) {
        const taskId = String(params?.taskId);
        return wrap(fx.subtasksByTask[taskId] ?? []);
      }
      if (/FROM `note`/.test(sql)) {
        const taskId = String(params?.taskId);
        return wrap(fx.notesByTask[taskId] ?? []);
      }
      if (/FROM `task`/.test(sql)) {
        return wrap(fx.taskRows);
      }
      if (/FROM `column`/.test(sql)) {
        return wrap(fx.columns);
      }
      if (/FROM `tag`/.test(sql)) {
        return wrap(fx.tags);
      }
      return wrap([]);
    },
  );
}

function taskRow(overrides: Partial<TaskRow> & Pick<TaskRow, 'id'>): TaskRow {
  return {
    id: overrides.id,
    title: overrides.title ?? 'T',
    description: overrides.description ?? '',
    category: overrides.category ?? '',
    assignee_id: overrides.assignee_id ?? null,
    assignee_name: overrides.assignee_name ?? null,
    creator_id: overrides.creator_id ?? 'u-1',
    creator_name: overrides.creator_name ?? 'An',
    creator_type: overrides.creator_type ?? 'user',
    status: overrides.status ?? 'col-todo',
    archived: overrides.archived ?? 0,
    created_at: overrides.created_at ?? '2024-01-02 03:04:05',
    updated_at: overrides.updated_at ?? '2024-01-02 03:04:05',
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('loadAllData — full snapshot (Req 9.2)', () => {
  it('returns columns, tags and assembled tasks', async () => {
    const conn = makeConnection();
    const pool = makePool(conn);
    install(conn, {
      columns: [
        { id: 'col-todo', name: 'To Do', position: 0, base_group: 'To Do' },
        { id: 'col-done', name: 'Done', position: 2, base_group: 'Done' },
      ],
      tags: [
        { id: 'tag-bug', name: 'bug' },
        { id: 'tag-feature', name: 'feature' },
      ],
      taskRows: [taskRow({ id: 'task-1', status: 'col-todo' })],
      subtasksByTask: {
        'task-1': [
          { id: 's-1', task_id: 'task-1', title: 'Sub A', status: 'done', position: 0 },
          { id: 's-2', task_id: 'task-1', title: 'Sub B', status: 'not done', position: 1 },
        ],
      },
      notesByTask: {
        'task-1': [
          {
            id: 'n-1',
            task_id: 'task-1',
            content: 'hello',
            author_id: 'u-1',
            author_name: 'An',
            created_at: '2024-01-02 03:04:05',
          },
        ],
      },
      tagsByTask: { 'task-1': [{ id: 'tag-bug', name: 'bug' }] },
    });

    const snapshot = await loadAllData(pool);

    expect(snapshot.columns.map((c) => c.id)).toEqual(['col-todo', 'col-done']);
    expect(snapshot.tags.map((t) => t.name)).toEqual(['bug', 'feature']);
    expect(snapshot.tasks).toHaveLength(1);

    const task = snapshot.tasks[0];
    expect(task.id).toBe('task-1');
    // Subtasks assembled (position stripped to domain shape).
    expect(task.subtasks).toEqual([
      { id: 's-1', title: 'Sub A', status: 'done' },
      { id: 's-2', title: 'Sub B', status: 'not done' },
    ]);
    // Notes assembled with ISO timestamp.
    expect(task.notes).toEqual([
      {
        id: 'n-1',
        content: 'hello',
        authorId: 'u-1',
        authorName: 'An',
        createdAt: '2024-01-02T03:04:05Z',
      },
    ]);
    // Tags assembled.
    expect(task.tags).toEqual([{ id: 'tag-bug', name: 'bug' }]);
    expect(conn.release).toHaveBeenCalledTimes(1);
  });

  it('includes archived tasks in the snapshot', async () => {
    const conn = makeConnection();
    const pool = makePool(conn);
    install(conn, {
      columns: [],
      tags: [],
      taskRows: [
        taskRow({ id: 'task-active', archived: 0 }),
        taskRow({ id: 'task-archived', archived: 1, status: 'col-done' }),
      ],
      subtasksByTask: {},
      notesByTask: {},
      tagsByTask: {},
    });

    const snapshot = await loadAllData(pool);

    const archived = snapshot.tasks.find((t) => t.id === 'task-archived');
    expect(archived).toBeDefined();
    expect(archived?.archived).toBe(true);
    expect(snapshot.tasks.find((t) => t.id === 'task-active')?.archived).toBe(false);

    // The task read must request archived rows too (Req 9.2).
    const taskSelect = conn.execute.mock.calls
      .map((call) => call[0] as string)
      .find((sql) => /FROM `task`/.test(sql));
    expect(taskSelect).toBeDefined();
    expect(taskSelect).not.toContain('`archived` = 0');
  });

  it('assembles a task with no relations as empty arrays', async () => {
    const conn = makeConnection();
    const pool = makePool(conn);
    install(conn, {
      columns: [],
      tags: [],
      taskRows: [taskRow({ id: 'lonely' })],
      subtasksByTask: {},
      notesByTask: {},
      tagsByTask: {},
    });

    const snapshot = await loadAllData(pool);
    expect(snapshot.tasks[0].subtasks).toEqual([]);
    expect(snapshot.tasks[0].notes).toEqual([]);
    expect(snapshot.tasks[0].tags).toEqual([]);
  });
});

describe('loadAllData — failure handling (Req 9.7)', () => {
  it('surfaces PERSISTENCE_ERROR and releases the connection on a read failure', async () => {
    const conn = makeConnection();
    const pool = makePool(conn);
    conn.execute.mockRejectedValue(new Error('connection reset'));

    const err = await loadAllData(pool).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe(ErrorCode.PERSISTENCE_ERROR);
    // Read-only: never opens a transaction, always releases (no data loss).
    expect(conn.beginTransaction).not.toHaveBeenCalled();
    expect(conn.release).toHaveBeenCalledTimes(1);
  });
});
