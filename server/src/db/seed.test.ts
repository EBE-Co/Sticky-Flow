import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { FieldPacket } from 'mysql2/promise';
import { AppError, ErrorCode } from '@kanban/domain';
import type { Column, Tag } from '@kanban/domain';
import type { ColumnRow, TagRow, DbConnection, ConnectionPool } from './repository.js';
import { seedDefaults, BASE_COLUMNS, DEFAULT_TAGS } from './seed.js';

// ---------------------------------------------------------------------------
// Mock connection / pool. seedDefaults runs through `withTransaction`, so the
// mock must support beginTransaction/commit/rollback/release. We drive its
// reads (selectColumns / selectTags) by what `query`/`execute` returns; the
// repository's select helpers use `conn.execute`.
// ---------------------------------------------------------------------------

interface MockConnection extends DbConnection {
  execute: ReturnType<typeof vi.fn>;
  query: ReturnType<typeof vi.fn>;
  beginTransaction: ReturnType<typeof vi.fn>;
  commit: ReturnType<typeof vi.fn>;
  rollback: ReturnType<typeof vi.fn>;
  release: ReturnType<typeof vi.fn>;
}

function rows<T>(data: T[]): [unknown, FieldPacket[]] {
  return [data, [] as unknown as FieldPacket[]];
}

function makeConnection(): MockConnection {
  return {
    execute: vi.fn().mockResolvedValue(rows([])),
    query: vi.fn().mockResolvedValue(rows([])),
    beginTransaction: vi.fn().mockResolvedValue(undefined),
    commit: vi.fn().mockResolvedValue(undefined),
    rollback: vi.fn().mockResolvedValue(undefined),
    release: vi.fn(),
  };
}

function makePool(conn: MockConnection): ConnectionPool {
  return { getConnection: vi.fn().mockResolvedValue(conn) };
}

/** Maps a domain Column to its snake_case DB row (what a SELECT returns). */
function columnRow(column: Column): ColumnRow {
  return {
    id: column.id,
    name: column.name,
    position: column.position,
    base_group: column.baseGroup,
  };
}

/** Maps a domain Tag to its DB row. */
function tagRow(tag: Tag): TagRow {
  return { id: tag.id, name: tag.name };
}

/**
 * Configures the connection's `execute` so the first SELECT returns the given
 * column rows and the second SELECT returns the given tag rows. seedDefaults
 * reads columns first (selectColumns), then tags (selectTags); the remaining
 * execute calls are INSERTs which resolve to an empty result.
 */
function primeReads(
  conn: MockConnection,
  columnRows: ColumnRow[],
  tagRows: TagRow[],
): void {
  conn.execute.mockImplementation(async (sql: string) => {
    if (/FROM `column`/.test(sql)) {
      return rows(columnRows);
    }
    if (/FROM `tag`/.test(sql)) {
      return rows(tagRows);
    }
    // INSERT statements.
    return rows([]);
  });
}

/** Returns the SQL of every INSERT call made on the connection. */
function insertSqls(conn: MockConnection): string[] {
  return conn.execute.mock.calls
    .map((call) => call[0] as string)
    .filter((sql) => /^INSERT/.test(sql.trim()));
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('seedDefaults — exposed defaults', () => {
  it('declares exactly the three base columns with matching baseGroup and positions 0,1,2', () => {
    expect(BASE_COLUMNS.map((c) => c.name)).toEqual(['To Do', 'Doing', 'Done']);
    expect(BASE_COLUMNS.map((c) => c.position)).toEqual([0, 1, 2]);
    for (const column of BASE_COLUMNS) {
      expect(column.baseGroup).toBe(column.name);
    }
  });

  it('declares exactly the two default tags bug and feature', () => {
    expect(DEFAULT_TAGS.map((t) => t.name)).toEqual(['bug', 'feature']);
  });
});

describe('seedDefaults — empty database (Req 17.1, 23.1)', () => {
  it('inserts all three base columns and both default tags when none exist', async () => {
    const conn = makeConnection();
    const pool = makePool(conn);
    primeReads(conn, [], []);

    const result = await seedDefaults(pool);

    expect(result.insertedColumns).toEqual([...BASE_COLUMNS]);
    expect(result.insertedTags).toEqual([...DEFAULT_TAGS]);
    // Two SELECTs (columns, tags) + 3 column inserts + 2 tag inserts = 5 inserts.
    expect(insertSqls(conn)).toHaveLength(5);
    expect(conn.commit).toHaveBeenCalledTimes(1);
    expect(conn.rollback).not.toHaveBeenCalled();
  });
});

describe('seedDefaults — idempotency (safe on every startup)', () => {
  it('inserts nothing when all base columns and default tags already exist', async () => {
    const conn = makeConnection();
    const pool = makePool(conn);
    primeReads(
      conn,
      BASE_COLUMNS.map(columnRow),
      DEFAULT_TAGS.map(tagRow),
    );

    const result = await seedDefaults(pool);

    expect(result.insertedColumns).toEqual([]);
    expect(result.insertedTags).toEqual([]);
    expect(insertSqls(conn)).toHaveLength(0);
    expect(conn.commit).toHaveBeenCalledTimes(1);
  });

  it('matches existing names case-insensitively (no duplicate inserts)', async () => {
    const conn = makeConnection();
    const pool = makePool(conn);
    primeReads(
      conn,
      [{ id: 'x', name: 'TO DO', position: 0, base_group: 'To Do' }],
      [{ id: 'y', name: 'BUG' }],
    );

    const result = await seedDefaults(pool);

    // "To Do" and "bug" already present (different case) ⇒ not re-inserted.
    expect(result.insertedColumns.map((c) => c.name)).toEqual(['Doing', 'Done']);
    expect(result.insertedTags.map((t) => t.name)).toEqual(['feature']);
  });

  it('inserts only the missing base columns/tags when some exist', async () => {
    const conn = makeConnection();
    const pool = makePool(conn);
    primeReads(
      conn,
      // Only "To Do" exists, plus an unrelated user column that must be untouched.
      [
        columnRow(BASE_COLUMNS[0]),
        { id: 'col-review', name: 'Review', position: 5, base_group: 'Doing' },
      ],
      [tagRow(DEFAULT_TAGS[1])], // only "feature" exists
    );

    const result = await seedDefaults(pool);

    expect(result.insertedColumns.map((c) => c.name)).toEqual(['Doing', 'Done']);
    expect(result.insertedTags.map((t) => t.name)).toEqual(['bug']);
  });
});

describe('seedDefaults — failure handling (Req 9.6)', () => {
  it('rolls back and surfaces PERSISTENCE_ERROR if an insert fails', async () => {
    const conn = makeConnection();
    const pool = makePool(conn);
    conn.execute.mockImplementation(async (sql: string) => {
      if (/FROM `column`/.test(sql)) return rows([]);
      if (/FROM `tag`/.test(sql)) return rows([]);
      throw new Error('disk full');
    });

    const err = await seedDefaults(pool).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe(ErrorCode.PERSISTENCE_ERROR);
    expect(conn.rollback).toHaveBeenCalledTimes(1);
    expect(conn.release).toHaveBeenCalledTimes(1);
  });
});
