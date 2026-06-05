import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { FieldPacket } from 'mysql2/promise';
import { AppError, ErrorCode } from '@kanban/domain';
import type { ChangeLogEntry, Task } from '@kanban/domain';
import {
  withTransaction,
  withConnection,
  appendChangeLogEntry,
  insertTask,
  insertColumn,
  selectUserByUsername,
  isoToMysqlDateTime,
  mysqlDateTimeToIso,
  rowToTaskScalars,
  rowToChangeLogEntry,
  type DbConnection,
  type ConnectionPool,
  type TaskRow,
  type ChangeLogEntryRow,
} from './repository.js';

// ---------------------------------------------------------------------------
// Mock connection / pool. A real mysql2 PoolConnection is structurally
// assignable to DbConnection; here every method is a vi.fn() so we can assert
// the exact call order (begin → commit → release vs. rollback → release).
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

function makeConnection(): MockConnection {
  return {
    execute: vi.fn().mockResolvedValue(emptyResult()),
    query: vi.fn().mockResolvedValue(emptyResult()),
    beginTransaction: vi.fn().mockResolvedValue(undefined),
    commit: vi.fn().mockResolvedValue(undefined),
    rollback: vi.fn().mockResolvedValue(undefined),
    release: vi.fn(),
  };
}

function makePool(conn: MockConnection): ConnectionPool & {
  getConnection: ReturnType<typeof vi.fn>;
} {
  return { getConnection: vi.fn().mockResolvedValue(conn) };
}

function sampleTask(): Task {
  return {
    id: 'task-1',
    title: 'Viết tài liệu',
    description: '',
    category: '',
    assignee: null,
    creator: { id: 'u-1', displayName: 'An', type: 'user' },
    status: 'col-todo',
    subtasks: [],
    notes: [],
    tags: [],
    archived: false,
    createdAt: '2024-01-02T03:04:05Z',
    updatedAt: '2024-01-02T03:04:05Z',
  };
}

function sampleEntry(): ChangeLogEntry {
  return {
    id: 'log-1',
    entityType: 'task',
    entityId: 'task-1',
    operationType: 'create',
    actorId: 'u-1',
    actorName: 'An',
    origin: 'UI',
    createdAt: '2024-01-02T03:04:05Z',
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('withTransaction — success path', () => {
  it('runs beginTransaction → work → commit → release in order and resolves the result', async () => {
    const conn = makeConnection();
    const pool = makePool(conn);
    const order: string[] = [];
    conn.beginTransaction.mockImplementation(async () => {
      order.push('begin');
    });
    conn.commit.mockImplementation(async () => {
      order.push('commit');
    });
    conn.release.mockImplementation(() => {
      order.push('release');
    });

    const result = await withTransaction(pool, async (c) => {
      order.push('work');
      // primary write + audit insert share the SAME connection.
      await insertTask(c, sampleTask());
      await appendChangeLogEntry(c, sampleEntry());
      return 'ok';
    });

    expect(result).toBe('ok');
    expect(order).toEqual(['begin', 'work', 'commit', 'release']);
    expect(conn.rollback).not.toHaveBeenCalled();
    // Two prepared-statement writes ran (task + change log).
    expect(conn.execute).toHaveBeenCalledTimes(2);
  });

  it('only resolves success after COMMIT completes (Req 9.1)', async () => {
    const conn = makeConnection();
    const pool = makePool(conn);
    let committed = false;
    conn.commit.mockImplementation(async () => {
      committed = true;
    });

    await withTransaction(pool, async () => undefined);
    expect(committed).toBe(true);
  });
});

describe('withTransaction — error path', () => {
  it('rolls back and releases when the work throws, then rethrows an AppError', async () => {
    const conn = makeConnection();
    const pool = makePool(conn);
    const order: string[] = [];
    conn.rollback.mockImplementation(async () => {
      order.push('rollback');
    });
    conn.release.mockImplementation(() => {
      order.push('release');
    });

    const boom = new Error('write failed');
    await expect(
      withTransaction(pool, async () => {
        throw boom;
      }),
    ).rejects.toBeInstanceOf(AppError);

    expect(conn.commit).not.toHaveBeenCalled();
    expect(order).toEqual(['rollback', 'release']);
  });

  it('wraps a raw DB failure as PERSISTENCE_ERROR (Req 9.6, 10.4)', async () => {
    const conn = makeConnection();
    const pool = makePool(conn);
    conn.execute.mockRejectedValueOnce(new Error('ER_DUP_ENTRY'));

    const err = await withTransaction(pool, async (c) => {
      await insertColumn(c, {
        id: 'col-1',
        name: 'To Do',
        position: 0,
        baseGroup: 'To Do',
      });
    }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe(ErrorCode.PERSISTENCE_ERROR);
    expect(conn.rollback).toHaveBeenCalledTimes(1);
    expect(conn.release).toHaveBeenCalledTimes(1);
  });

  it('preserves a thrown AppError code (e.g. validation) without rewrapping', async () => {
    const conn = makeConnection();
    const pool = makePool(conn);
    const original = new AppError(ErrorCode.TASK_NOT_FOUND, 'không tìm thấy');

    const err = await withTransaction(pool, async () => {
      throw original;
    }).catch((e: unknown) => e);

    expect(err).toBe(original);
    expect(conn.rollback).toHaveBeenCalledTimes(1);
  });

  it('rolls back when COMMIT itself fails', async () => {
    const conn = makeConnection();
    const pool = makePool(conn);
    conn.commit.mockRejectedValueOnce(new Error('commit lost connection'));

    const err = await withTransaction(pool, async () => undefined).catch(
      (e: unknown) => e,
    );

    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe(ErrorCode.PERSISTENCE_ERROR);
    expect(conn.rollback).toHaveBeenCalledTimes(1);
    expect(conn.release).toHaveBeenCalledTimes(1);
  });

  it('still releases the connection even if rollback throws', async () => {
    const conn = makeConnection();
    const pool = makePool(conn);
    conn.rollback.mockRejectedValueOnce(new Error('rollback failed'));

    await expect(
      withTransaction(pool, async () => {
        throw new Error('boom');
      }),
    ).rejects.toBeInstanceOf(AppError);

    expect(conn.release).toHaveBeenCalledTimes(1);
  });

  it('wraps a getConnection failure as PERSISTENCE_ERROR and never releases', async () => {
    const pool: ConnectionPool = {
      getConnection: vi.fn().mockRejectedValue(new Error('pool exhausted')),
    };

    const err = await withTransaction(pool, async () => undefined).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe(ErrorCode.PERSISTENCE_ERROR);
  });
});

describe('appendChangeLogEntry — audit write error mapping (Req 22.6)', () => {
  it('throws AUDIT_WRITE_ERROR when the change-log insert fails', async () => {
    const conn = makeConnection();
    conn.execute.mockRejectedValueOnce(new Error('disk full'));

    const err = await appendChangeLogEntry(conn, sampleEntry()).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe(ErrorCode.AUDIT_WRITE_ERROR);
  });

  it('inside a transaction, a failed audit insert forces rollback and surfaces AUDIT_WRITE_ERROR', async () => {
    const conn = makeConnection();
    const pool = makePool(conn);
    // First execute (primary write) succeeds; second (audit) fails.
    conn.execute
      .mockResolvedValueOnce(emptyResult())
      .mockRejectedValueOnce(new Error('audit table locked'));

    const err = await withTransaction(pool, async (c) => {
      await insertTask(c, sampleTask());
      await appendChangeLogEntry(c, sampleEntry());
    }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe(ErrorCode.AUDIT_WRITE_ERROR);
    expect(conn.commit).not.toHaveBeenCalled();
    expect(conn.rollback).toHaveBeenCalledTimes(1);
    expect(conn.release).toHaveBeenCalledTimes(1);
  });

  it('uses a parameterized INSERT with the entry fields', async () => {
    const conn = makeConnection();
    await appendChangeLogEntry(conn, sampleEntry());
    expect(conn.execute).toHaveBeenCalledTimes(1);
    const [sql, params] = conn.execute.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ];
    expect(sql).toContain('INSERT INTO `change_log_entry`');
    expect(params.id).toBe('log-1');
    expect(params.entityType).toBe('task');
    expect(params.origin).toBe('UI');
    // Optional fields default to null rather than undefined.
    expect(params.field).toBeNull();
    expect(params.oldValue).toBeNull();
    expect(params.createdAt).toBe('2024-01-02 03:04:05');
  });
});

describe('withConnection — read helper', () => {
  it('acquires, runs and releases without a transaction', async () => {
    const conn = makeConnection();
    const pool = makePool(conn);
    const result = await withConnection(pool, async () => 42);
    expect(result).toBe(42);
    expect(conn.beginTransaction).not.toHaveBeenCalled();
    expect(conn.commit).not.toHaveBeenCalled();
    expect(conn.release).toHaveBeenCalledTimes(1);
  });

  it('releases and wraps failures as AppError', async () => {
    const conn = makeConnection();
    const pool = makePool(conn);
    const err = await withConnection(pool, async () => {
      throw new Error('select failed');
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe(ErrorCode.PERSISTENCE_ERROR);
    expect(conn.release).toHaveBeenCalledTimes(1);
  });
});

describe('DATETIME conversion round-trips', () => {
  it('converts ISO-8601 to a MySQL DATETIME literal (UTC, second precision)', () => {
    expect(isoToMysqlDateTime('2024-01-02T03:04:05Z')).toBe(
      '2024-01-02 03:04:05',
    );
  });

  it('converts a MySQL DATETIME string back to ISO-8601', () => {
    expect(mysqlDateTimeToIso('2024-01-02 03:04:05')).toBe(
      '2024-01-02T03:04:05Z',
    );
  });

  it('round-trips ISO -> MySQL -> ISO without drift', () => {
    const iso = '2024-06-15T23:59:59Z';
    expect(mysqlDateTimeToIso(isoToMysqlDateTime(iso))).toBe(iso);
  });

  it('throws PERSISTENCE_ERROR on an invalid instant', () => {
    const err = (() => {
      try {
        isoToMysqlDateTime('not-a-date');
      } catch (e) {
        return e;
      }
      return undefined;
    })();
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe(ErrorCode.PERSISTENCE_ERROR);
  });
});

describe('row mappers', () => {
  it('maps a task row to domain scalar fields, including a null assignee', () => {
    const row: TaskRow = {
      id: 'task-9',
      title: 'X',
      description: 'desc',
      category: 'cat',
      assignee_id: null,
      assignee_name: null,
      creator_id: 'u-2',
      creator_name: 'Bình',
      creator_type: 'agent',
      status: 'col-doing',
      archived: 1,
      created_at: '2024-03-04 05:06:07',
      updated_at: '2024-03-04 05:06:08',
    };
    const scalars = rowToTaskScalars(row);
    expect(scalars.assignee).toBeNull();
    expect(scalars.creator).toEqual({
      id: 'u-2',
      displayName: 'Bình',
      type: 'agent',
    });
    expect(scalars.archived).toBe(true);
    expect(scalars.createdAt).toBe('2024-03-04T05:06:07Z');
    expect(scalars.updatedAt).toBe('2024-03-04T05:06:08Z');
  });

  it('maps a task row with an assignee', () => {
    const row: TaskRow = {
      id: 'task-9',
      title: 'X',
      description: '',
      category: '',
      assignee_id: 'u-3',
      assignee_name: 'Châu',
      creator_id: 'u-2',
      creator_name: 'Bình',
      creator_type: 'user',
      status: 'col-doing',
      archived: 0,
      created_at: '2024-03-04 05:06:07',
      updated_at: '2024-03-04 05:06:08',
    };
    expect(rowToTaskScalars(row).assignee).toEqual({
      id: 'u-3',
      displayName: 'Châu',
    });
  });

  it('maps a change-log row to domain, normalizing null field to undefined', () => {
    const row: ChangeLogEntryRow = {
      id: 'log-2',
      entity_type: 'subtask',
      entity_id: 's-1',
      operation_type: 'status',
      field: null,
      old_value: 'not done',
      new_value: 'done',
      actor_id: 'u-1',
      actor_name: 'An',
      origin: 'MCP',
      created_at: '2024-03-04 05:06:07',
    };
    const entry = rowToChangeLogEntry(row);
    expect(entry.field).toBeUndefined();
    expect(entry.oldValue).toBe('not done');
    expect(entry.newValue).toBe('done');
    expect(entry.origin).toBe('MCP');
    expect(entry.createdAt).toBe('2024-03-04T05:06:07Z');
  });
});


describe('management repository primitives', () => {
  it('looks up visible projects by owner, membership, or public visibility', async () => {
    const conn = makeConnection();
    conn.execute.mockResolvedValueOnce([[{
      id: 'project-1', name: 'Visible', description: '', visibility: 'members', owner_id: 'u-1', created_at: '2024-01-02 03:04:05', updated_at: '2024-01-02 03:04:05', deleted_at: null,
    }], []]);

    const { selectVisibleProjectsForUser } = await import('./repository.js');
    const projects = await selectVisibleProjectsForUser(conn, 'u-1');

    expect(projects).toHaveLength(1);
    expect(projects[0]?.ownerId).toBe('u-1');
    const [sql, params] = conn.execute.mock.calls[0] as [string, Record<string, unknown>];
    expect(sql).toContain('LEFT JOIN `project_member`');
    expect(sql).toContain('deleted_at` IS NULL');
    expect(params.userId).toBe('u-1');
  });

  it('looks up project membership by project and user composite key', async () => {
    const conn = makeConnection();
    conn.execute.mockResolvedValueOnce([[{ project_id: 'p-1', user_id: 'u-2', role_id: 'role-user', added_by: 'u-1', created_at: '2024-01-02 03:04:05' }], []]);
    const { selectProjectMembership } = await import('./repository.js');

    const membership = await selectProjectMembership(conn, 'p-1', 'u-2');

    expect(membership).toEqual({ projectId: 'p-1', userId: 'u-2', roleId: 'role-user', addedBy: 'u-1', createdAt: '2024-01-02T03:04:05Z' });
    expect(conn.execute.mock.calls[0]?.[1]).toEqual({ projectId: 'p-1', userId: 'u-2' });
  });

  it('returns boards scoped to a project association', async () => {
    const conn = makeConnection();
    conn.execute.mockResolvedValueOnce([[{ id: 'b-1', project_id: 'p-1', name: 'Sprint', created_by: 'u-1', created_at: '2024-01-02 03:04:05', updated_at: '2024-01-02 03:04:06' }], []]);
    const { selectBoardsForProject } = await import('./repository.js');

    const boards = await selectBoardsForProject(conn, 'p-1');

    expect(boards[0]).toMatchObject({ id: 'b-1', projectId: 'p-1', name: 'Sprint' });
    expect(conn.execute.mock.calls[0]?.[0]).toContain('WHERE `project_id` = :projectId');
  });

  it('uses the database unique username lookup path before account writes', async () => {
    const conn = makeConnection();
    conn.execute.mockResolvedValueOnce([[{ id: 'u-1', username: 'admin', display_name: 'Admin', password_hash: 'hash' }], []]);

    const user = await selectUserByUsername(conn, 'admin');

    expect(user?.username).toBe('admin');
    expect(conn.execute.mock.calls[0]?.[0]).toContain('WHERE `username` = :username');
  });

  it('rolls back project, membership, and board writes atomically on failure', async () => {
    const conn = makeConnection();
    const pool = makePool(conn);
    conn.execute.mockResolvedValueOnce(emptyResult()).mockResolvedValueOnce(emptyResult()).mockRejectedValueOnce(new Error('board insert failed'));
    const { insertProject, insertProjectMember, insertBoard } = await import('./repository.js');

    const err = await withTransaction(pool, async (c) => {
      await insertProject(c, { id: 'p-1', name: 'Project', description: '', visibility: 'members', ownerId: 'u-1', createdAt: '2024-01-02T03:04:05Z', updatedAt: '2024-01-02T03:04:05Z', deletedAt: null });
      await insertProjectMember(c, { projectId: 'p-1', userId: 'u-1', roleId: 'role-admin', addedBy: null, createdAt: '2024-01-02T03:04:05Z' });
      await insertBoard(c, { id: 'b-1', projectId: 'p-1', name: 'Board', createdBy: 'u-1', createdAt: '2024-01-02T03:04:05Z', updatedAt: '2024-01-02T03:04:05Z' });
    }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AppError);
    expect(conn.commit).not.toHaveBeenCalled();
    expect(conn.rollback).toHaveBeenCalledTimes(1);
    expect(conn.execute).toHaveBeenCalledTimes(3);
  });
});
