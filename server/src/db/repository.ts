// StickyFlow (kanban-ai-agent-board) — MySQL repository layer (data tier).
//
// This module is the reusable persistence layer that Task_Store (task 8.x)
// composes. It provides:
//
//   1. `withTransaction(pool, fn)` — runs a callback inside a single MySQL
//      transaction (BEGIN → callback → COMMIT). On ANY error it ROLLBACKs,
//      releases the connection, and rethrows the failure wrapped as an
//      `AppError`. The promise only resolves *successfully after COMMIT*, so a
//      caller that awaits it can trust that everything (primary write AND the
//      Change_Log_Entry insert performed on the SAME connection) was durably
//      committed together — or nothing was (Req 9.1, 22.5, 22.6).
//
//   2. Prepared-statement (parameterized) primitives for every entity:
//      insert/update/select for column, task, subtask, note, tag, task_tag,
//      user and session, plus `appendChangeLogEntry` and read helpers. These
//      accept a connection so the caller decides the transaction boundary.
//
//   3. Error mapping: a generic DB failure surfaces as `PERSISTENCE_ERROR`
//      (Req 9.6, 10.4); a failure of the audit-log insert specifically surfaces
//      as `AUDIT_WRITE_ERROR` (Req 22.6). Because the audit insert runs inside
//      the same transaction, that failure forces a ROLLBACK, so no partial
//      write is ever persisted.
//
// Requirements: 9.1, 9.6, 10.4, 22.5, 22.6.

import type { FieldPacket } from 'mysql2/promise';
import {
  AppError,
  isAppError,
  persistenceError,
  auditWriteError,
} from '@kanban/domain';
import { sanitizeErrorMessage } from '../security/sanitizer.js';
import type {
  AccountStatus,
  ActorType,
  BaseGroup,
  ChangeEntityType,
  ChangeLogEntry,
  Column,
  Note,
  Origin,
  Session,
  Subtask,
  Board,
  Permission,
  Project,
  ProjectMember,
  Role,
  RolePermission,
  UserRole,
  ManagedUser,
  AiAgentIdentity,
  McpToken,
  AuditEvent,
  AuditFailureRecord,
  SubtaskStatus,
  Tag,
  Task,
  User,
} from '@kanban/domain';

// ---------------------------------------------------------------------------
// Minimal structural types over the mysql2 driver.
//
// We deliberately depend on small structural interfaces rather than the
// concrete `mysql2` classes so that (a) the repository is decoupled from the
// driver and (b) unit tests can pass a hand-rolled mock connection/pool whose
// methods are `vi.fn()`s. A real `mysql2/promise` `PoolConnection` is
// structurally assignable to {@link DbConnection}; a real `Pool` is assignable
// to {@link ConnectionPool}.
// ---------------------------------------------------------------------------

/** A connection that can run parameterized statements and drive a transaction. */
export interface DbConnection {
  execute(
    sql: string,
    values?: unknown,
  ): Promise<[unknown, FieldPacket[]]>;
  query(
    sql: string,
    values?: unknown,
  ): Promise<[unknown, FieldPacket[]]>;
  beginTransaction(): Promise<void>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
  release(): void;
}

/** Anything that can hand out a {@link DbConnection} (a real `Pool` qualifies). */
export interface ConnectionPool {
  getConnection(): Promise<DbConnection>;
}

/** The work performed inside a transaction; receives the active connection. */
export type TransactionWork<T> = (conn: DbConnection) => Promise<T>;

// ---------------------------------------------------------------------------
// Error mapping helpers.
// ---------------------------------------------------------------------------

/**
 * Normalizes an arbitrary thrown value into an {@link AppError}. Values that
 * are already {@link AppError}s (e.g. an `AUDIT_WRITE_ERROR` from
 * {@link appendChangeLogEntry}, or a validation error raised by the caller)
 * pass through unchanged so their specific `code` is preserved; everything
 * else is treated as a raw database failure and wrapped as `PERSISTENCE_ERROR`.
 */
function toAppError(err: unknown): AppError {
  if (isAppError(err)) {
    return err;
  }
  const detail = err instanceof Error ? err.message : String(err);
  return persistenceError(`Ghi/đọc Database thất bại: ${sanitizeErrorMessage(detail)}`, err);
}

/**
 * Runs `fn` inside one MySQL transaction on a freshly acquired connection.
 *
 * Sequence: acquire connection → `BEGIN` → `fn(conn)` → `COMMIT`. The returned
 * promise resolves with `fn`'s result ONLY after the COMMIT has completed
 * (Req 9.1). If `fn` throws, or BEGIN/COMMIT fail, the transaction is rolled
 * back so the database is left exactly as it was before the operation
 * (Req 9.6, 10.4, 22.5), the connection is released, and the original failure
 * is rethrown wrapped as an {@link AppError}. A failure while rolling back is
 * swallowed (the original error is the meaningful one), but the connection is
 * still released via `finally`.
 *
 * Because the callback performs BOTH the primary write and the
 * Change_Log_Entry insert on the SAME `conn`, the two are atomic: they commit
 * together or roll back together (Req 22.5, 22.6).
 */
export async function withTransaction<T>(
  pool: ConnectionPool,
  fn: TransactionWork<T>,
): Promise<T> {
  let conn: DbConnection;
  try {
    conn = await pool.getConnection();
  } catch (err) {
    // Could not even obtain a connection — nothing to release or roll back.
    throw toAppError(err);
  }

  try {
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (err) {
    try {
      await conn.rollback();
    } catch {
      // A rollback failure must not mask the original error; ignore it.
    }
    throw toAppError(err);
  } finally {
    conn.release();
  }
}

/**
 * Convenience for read-only work that still needs a connection but no
 * transaction. Acquires a connection, runs `fn`, and always releases. DB
 * failures surface as `PERSISTENCE_ERROR`.
 */
export async function withConnection<T>(
  pool: ConnectionPool,
  fn: TransactionWork<T>,
): Promise<T> {
  let conn: DbConnection;
  try {
    conn = await pool.getConnection();
  } catch (err) {
    throw toAppError(err);
  }
  try {
    return await fn(conn);
  } catch (err) {
    throw toAppError(err);
  } finally {
    conn.release();
  }
}

// ---------------------------------------------------------------------------
// DATETIME <-> ISO-8601 (second precision) conversion.
//
// The pool is configured with `dateStrings: true`, so MySQL DATETIME columns
// come back as `'YYYY-MM-DD HH:MM:SS'` strings (interpreted here as UTC). The
// domain uses ISO-8601 strings with second precision. These helpers keep the
// round-trip stable and free of timezone drift.
// ---------------------------------------------------------------------------

/** Converts a domain ISO-8601 instant to a MySQL `DATETIME` literal (UTC). */
export function isoToMysqlDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    throw persistenceError(`Giá trị thời điểm không hợp lệ: ${iso}`);
  }
  // 'YYYY-MM-DDTHH:MM:SS.sssZ' -> 'YYYY-MM-DD HH:MM:SS'
  return date.toISOString().slice(0, 19).replace('T', ' ');
}

/** Converts a MySQL `DATETIME` string (UTC) back to an ISO-8601 instant. */
export function mysqlDateTimeToIso(value: string): string {
  const trimmed = value.trim();
  const isoish = trimmed.includes('T') ? trimmed : trimmed.replace(' ', 'T');
  const withZone = /[zZ]|[+-]\d\d:?\d\d$/.test(isoish) ? isoish : `${isoish}Z`;
  const date = new Date(withZone);
  if (Number.isNaN(date.getTime())) {
    throw persistenceError(`Giá trị DATETIME không hợp lệ từ Database: ${value}`);
  }
  return `${date.toISOString().slice(0, 19)}Z`;
}

// ---------------------------------------------------------------------------
// Row shapes (snake_case, as stored) and row <-> domain mappers.
//
// Each interface mirrors the corresponding table's columns. The mappers are
// the single place that translates between the relational representation and
// the camelCase domain objects from @kanban/domain. Tasks are assembled from
// several rows (task + subtasks + notes + tags) by Task_Store; here we map the
// individual pieces.
// ---------------------------------------------------------------------------

/** Row of the `column` table. */
export interface ColumnRow {
  id: string;
  name: string;
  position: number;
  base_group: BaseGroup;
}

/** Row of the `task` table (the scalar fields; relations live in other tables). */
export interface TaskRow {
  id: string;
  title: string;
  description: string;
  category: string;
  assignee_id: string | null;
  assignee_name: string | null;
  creator_id: string;
  creator_name: string;
  creator_type: ActorType;
  status: string;
  archived: number;
  created_at: string;
  updated_at: string;
}

/** Row of the `subtask` table. */
export interface SubtaskRow {
  id: string;
  task_id: string;
  title: string;
  status: SubtaskStatus;
  position: number;
}

/** Row of the `note` table. */
export interface NoteRow {
  id: string;
  task_id: string;
  content: string;
  author_id: string;
  author_name: string;
  created_at: string;
}

/** Row of the `tag` table. */
export interface TagRow {
  id: string;
  name: string;
}

/** Row of the `user` table. */
export interface UserRow {
  id: string;
  username: string;
  display_name: string;
  password_hash: string;
}

/** Row of the `session` table. */
export interface SessionRow {
  id: string;
  user_id: string;
  created_at: string;
  expires_at: string;
}

/** Row of the `change_log_entry` table. */
export interface ChangeLogEntryRow {
  id: string;
  entity_type: ChangeEntityType;
  entity_id: string;
  operation_type: string;
  field: string | null;
  old_value: string | null;
  new_value: string | null;
  actor_id: string;
  actor_name: string;
  origin: Origin;
  created_at: string;
}

/** Maps a `column` row to the domain {@link Column}. */
export function rowToColumn(row: ColumnRow): Column {
  return {
    id: row.id,
    name: row.name,
    position: row.position,
    baseGroup: row.base_group,
  };
}

/** Maps a `subtask` row to the domain {@link Subtask} (position is layout-only). */
export function rowToSubtask(row: SubtaskRow): Subtask {
  return { id: row.id, title: row.title, status: row.status };
}

/** Maps a `note` row to the domain {@link Note}. */
export function rowToNote(row: NoteRow): Note {
  return {
    id: row.id,
    content: row.content,
    authorId: row.author_id,
    authorName: row.author_name,
    createdAt: mysqlDateTimeToIso(row.created_at),
  };
}

/** Maps a `tag` row to the domain {@link Tag}. */
export function rowToTag(row: TagRow): Tag {
  return { id: row.id, name: row.name };
}

/** Maps a `user` row to the domain {@link User}. */
export function rowToUser(row: UserRow): User {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    passwordHash: row.password_hash,
  };
}

/** Maps a `session` row to the domain {@link Session}. */
export function rowToSession(row: SessionRow): Session {
  return {
    id: row.id,
    userId: row.user_id,
    createdAt: mysqlDateTimeToIso(row.created_at),
    expiresAt: mysqlDateTimeToIso(row.expires_at),
  };
}

/** Maps a `change_log_entry` row to the domain {@link ChangeLogEntry}. */
export function rowToChangeLogEntry(row: ChangeLogEntryRow): ChangeLogEntry {
  return {
    id: row.id,
    entityType: row.entity_type,
    entityId: row.entity_id,
    operationType: row.operation_type,
    field: row.field ?? undefined,
    oldValue: row.old_value,
    newValue: row.new_value,
    actorId: row.actor_id,
    actorName: row.actor_name,
    origin: row.origin,
    createdAt: mysqlDateTimeToIso(row.created_at),
  };
}

/**
 * Builds the scalar fields of a {@link Task} from its `task` row. Relations
 * (subtasks, notes, tags) are loaded separately and merged by Task_Store.
 */
export function rowToTaskScalars(
  row: TaskRow,
): Omit<Task, 'subtasks' | 'notes' | 'tags'> {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    category: row.category,
    assignee:
      row.assignee_id === null
        ? null
        : {
            id: row.assignee_id,
            displayName: row.assignee_name ?? row.assignee_id,
          },
    creator: {
      id: row.creator_id,
      displayName: row.creator_name,
      type: row.creator_type,
    },
    status: row.status,
    archived: row.archived !== 0,
    createdAt: mysqlDateTimeToIso(row.created_at),
    updatedAt: mysqlDateTimeToIso(row.updated_at),
  };
}

// ---------------------------------------------------------------------------
// Low-level query helpers.
//
// All writes/reads go through prepared statements (`conn.execute`) with named
// placeholders (the pool sets `namedPlaceholders: true`), so untrusted values
// are always parameterized — never string-interpolated — guarding against SQL
// injection. Helpers return typed rows; callers run them inside
// `withTransaction` (writes) or `withConnection` (reads).
// ---------------------------------------------------------------------------

/** Runs a parameterized SELECT and returns the rows typed as `T[]`. */
async function selectRows<T>(
  conn: DbConnection,
  sql: string,
  params?: Record<string, unknown>,
): Promise<T[]> {
  const [rows] = await conn.execute(sql, params);
  return rows as T[];
}

/** Runs a parameterized SELECT and returns the first row or `undefined`. */
async function selectOne<T>(
  conn: DbConnection,
  sql: string,
  params?: Record<string, unknown>,
): Promise<T | undefined> {
  const rows = await selectRows<T>(conn, sql, params);
  return rows.length > 0 ? rows[0] : undefined;
}

/** Runs a parameterized write (INSERT/UPDATE/DELETE). */
async function runWrite(
  conn: DbConnection,
  sql: string,
  params?: Record<string, unknown>,
): Promise<void> {
  await conn.execute(sql, params);
}

// ---------------------------------------------------------------------------
// Change_Log_Entry — append-only audit insert (Req 22).
// ---------------------------------------------------------------------------

/**
 * Appends one {@link ChangeLogEntry} to `change_log_entry` on the given
 * connection. MUST be called inside the SAME transaction as the primary write
 * it documents, so the two commit or roll back together (Req 22.5).
 *
 * A failure here is surfaced as `AUDIT_WRITE_ERROR` (Req 22.6) rather than the
 * generic `PERSISTENCE_ERROR`: the caller (or `withTransaction`) will roll the
 * transaction back, guaranteeing the audit record is never silently lost while
 * the primary write survives.
 */
export async function appendChangeLogEntry(
  conn: DbConnection,
  entry: ChangeLogEntry,
): Promise<void> {
  try {
    await runWrite(
      conn,
      `INSERT INTO \`change_log_entry\`
         (\`id\`, \`entity_type\`, \`entity_id\`, \`operation_type\`, \`field\`,
          \`old_value\`, \`new_value\`, \`actor_id\`, \`actor_name\`,
          \`origin\`, \`created_at\`)
       VALUES
         (:id, :entityType, :entityId, :operationType, :field,
          :oldValue, :newValue, :actorId, :actorName,
          :origin, :createdAt)`,
      {
        id: entry.id,
        entityType: entry.entityType,
        entityId: entry.entityId,
        operationType: entry.operationType,
        field: entry.field ?? null,
        oldValue: entry.oldValue ?? null,
        newValue: entry.newValue ?? null,
        actorId: entry.actorId,
        actorName: entry.actorName,
        origin: entry.origin,
        createdAt: isoToMysqlDateTime(entry.createdAt),
      },
    );
  } catch (err) {
    throw auditWriteError(
      `Ghi Change_Log_Entry thất bại cho ${entry.entityType}:${entry.entityId}`,
      err,
    );
  }
}

/**
 * Reads the audit log for one Task ordered newest-first (Req 22.3). Pass the
 * task id; only `entity_type = 'task'` rows are returned. Task_Store may
 * compose richer queries (e.g. including related subtask/note entries).
 */
export async function selectChangeLogForTask(
  conn: DbConnection,
  taskId: string,
): Promise<ChangeLogEntry[]> {
  const rows = await selectRows<ChangeLogEntryRow>(
    conn,
    `SELECT * FROM \`change_log_entry\`
      WHERE \`entity_type\` = 'task' AND \`entity_id\` = :taskId
      ORDER BY \`created_at\` DESC, \`id\` DESC`,
    { taskId },
  );
  return rows.map(rowToChangeLogEntry);
}

// ---------------------------------------------------------------------------
// Column primitives.
// ---------------------------------------------------------------------------

/** Inserts a new board column. */
export async function insertColumn(
  conn: DbConnection,
  column: Column,
): Promise<void> {
  await runWrite(
    conn,
    `INSERT INTO \`column\` (\`id\`, \`name\`, \`position\`, \`base_group\`)
     VALUES (:id, :name, :position, :baseGroup)`,
    {
      id: column.id,
      name: column.name,
      position: column.position,
      baseGroup: column.baseGroup,
    },
  );
}

/** Updates a column's mutable fields (name/position/base group). */
export async function updateColumn(
  conn: DbConnection,
  column: Column,
): Promise<void> {
  await runWrite(
    conn,
    `UPDATE \`column\`
        SET \`name\` = :name, \`position\` = :position, \`base_group\` = :baseGroup
      WHERE \`id\` = :id`,
    {
      id: column.id,
      name: column.name,
      position: column.position,
      baseGroup: column.baseGroup,
    },
  );
}

/** Returns all columns ordered by position. */
export async function selectColumns(conn: DbConnection): Promise<Column[]> {
  const rows = await selectRows<ColumnRow>(
    conn,
    'SELECT * FROM `column` ORDER BY `position` ASC, `id` ASC',
  );
  return rows.map(rowToColumn);
}

/** Returns one column by id, or `undefined` if absent. */
export async function selectColumnById(
  conn: DbConnection,
  id: string,
): Promise<Column | undefined> {
  const row = await selectOne<ColumnRow>(
    conn,
    'SELECT * FROM `column` WHERE `id` = :id',
    { id },
  );
  return row === undefined ? undefined : rowToColumn(row);
}

// ---------------------------------------------------------------------------
// Task primitives (scalar columns of the `task` table).
// ---------------------------------------------------------------------------

/** Builds the named-parameter object shared by task insert/update. */
function taskWriteParams(
  task: Omit<Task, 'subtasks' | 'notes' | 'tags'>,
): Record<string, unknown> {
  return {
    id: task.id,
    title: task.title,
    description: task.description,
    category: task.category,
    assigneeId: task.assignee === null ? null : task.assignee.id,
    assigneeName: task.assignee === null ? null : task.assignee.displayName,
    creatorId: task.creator.id,
    creatorName: task.creator.displayName,
    creatorType: task.creator.type,
    status: task.status,
    archived: task.archived ? 1 : 0,
    createdAt: isoToMysqlDateTime(task.createdAt),
    updatedAt: isoToMysqlDateTime(task.updatedAt),
  };
}

/** Inserts the scalar fields of a task. Relations are written separately. */
export async function insertTask(
  conn: DbConnection,
  task: Omit<Task, 'subtasks' | 'notes' | 'tags'>,
): Promise<void> {
  await runWrite(
    conn,
    `INSERT INTO \`task\`
       (\`id\`, \`title\`, \`description\`, \`category\`, \`assignee_id\`,
        \`assignee_name\`, \`creator_id\`, \`creator_name\`, \`creator_type\`,
        \`status\`, \`archived\`, \`created_at\`, \`updated_at\`)
     VALUES
       (:id, :title, :description, :category, :assigneeId,
        :assigneeName, :creatorId, :creatorName, :creatorType,
        :status, :archived, :createdAt, :updatedAt)`,
    taskWriteParams(task),
  );
}

/** Updates the scalar fields of an existing task. */
export async function updateTask(
  conn: DbConnection,
  task: Omit<Task, 'subtasks' | 'notes' | 'tags'>,
): Promise<void> {
  await runWrite(
    conn,
    `UPDATE \`task\`
        SET \`title\` = :title,
            \`description\` = :description,
            \`category\` = :category,
            \`assignee_id\` = :assigneeId,
            \`assignee_name\` = :assigneeName,
            \`creator_id\` = :creatorId,
            \`creator_name\` = :creatorName,
            \`creator_type\` = :creatorType,
            \`status\` = :status,
            \`archived\` = :archived,
            \`created_at\` = :createdAt,
            \`updated_at\` = :updatedAt
      WHERE \`id\` = :id`,
    taskWriteParams(task),
  );
}

/** Returns the raw scalar row of one task, or `undefined`. */
export async function selectTaskRowById(
  conn: DbConnection,
  id: string,
): Promise<TaskRow | undefined> {
  return selectOne<TaskRow>(
    conn,
    'SELECT * FROM `task` WHERE `id` = :id',
    { id },
  );
}

/**
 * Returns the raw scalar rows of all tasks. By default archived tasks are
 * excluded; pass `includeArchived` to load everything (Req 9.2 startup load).
 */
export async function selectTaskRows(
  conn: DbConnection,
  opts: { includeArchived?: boolean } = {},
): Promise<TaskRow[]> {
  const sql = opts.includeArchived === true
    ? 'SELECT * FROM `task` ORDER BY `updated_at` DESC, `id` ASC'
    : 'SELECT * FROM `task` WHERE `archived` = 0 ORDER BY `updated_at` DESC, `id` ASC';
  return selectRows<TaskRow>(conn, sql);
}

// ---------------------------------------------------------------------------
// Subtask primitives.
// ---------------------------------------------------------------------------

/** Inserts a subtask under a task at the given display position. */
export async function insertSubtask(
  conn: DbConnection,
  taskId: string,
  subtask: Subtask,
  position: number,
): Promise<void> {
  await runWrite(
    conn,
    `INSERT INTO \`subtask\` (\`id\`, \`task_id\`, \`title\`, \`status\`, \`position\`)
     VALUES (:id, :taskId, :title, :status, :position)`,
    {
      id: subtask.id,
      taskId,
      title: subtask.title,
      status: subtask.status,
      position,
    },
  );
}

/** Updates a subtask's status (the field Actors mutate; Req 14). */
export async function updateSubtaskStatus(
  conn: DbConnection,
  subtaskId: string,
  status: SubtaskStatus,
): Promise<void> {
  await runWrite(
    conn,
    'UPDATE `subtask` SET `status` = :status WHERE `id` = :id',
    { id: subtaskId, status },
  );
}

/** Returns one subtask row by id, or `undefined`. */
export async function selectSubtaskRowById(
  conn: DbConnection,
  id: string,
): Promise<SubtaskRow | undefined> {
  return selectOne<SubtaskRow>(
    conn,
    'SELECT * FROM `subtask` WHERE `id` = :id',
    { id },
  );
}

/** Returns the subtasks of a task ordered by display position. */
export async function selectSubtasksForTask(
  conn: DbConnection,
  taskId: string,
): Promise<Subtask[]> {
  const rows = await selectRows<SubtaskRow>(
    conn,
    `SELECT * FROM \`subtask\`
      WHERE \`task_id\` = :taskId
      ORDER BY \`position\` ASC, \`id\` ASC`,
    { taskId },
  );
  return rows.map(rowToSubtask);
}

// ---------------------------------------------------------------------------
// Note primitives.
// ---------------------------------------------------------------------------

/** Inserts a note attached to a task. */
export async function insertNote(
  conn: DbConnection,
  taskId: string,
  note: Note,
): Promise<void> {
  await runWrite(
    conn,
    `INSERT INTO \`note\`
       (\`id\`, \`task_id\`, \`content\`, \`author_id\`, \`author_name\`, \`created_at\`)
     VALUES (:id, :taskId, :content, :authorId, :authorName, :createdAt)`,
    {
      id: note.id,
      taskId,
      content: note.content,
      authorId: note.authorId,
      authorName: note.authorName,
      createdAt: isoToMysqlDateTime(note.createdAt),
    },
  );
}

/** Returns the notes of a task ordered oldest-first by creation time. */
export async function selectNotesForTask(
  conn: DbConnection,
  taskId: string,
): Promise<Note[]> {
  const rows = await selectRows<NoteRow>(
    conn,
    `SELECT * FROM \`note\`
      WHERE \`task_id\` = :taskId
      ORDER BY \`created_at\` ASC, \`id\` ASC`,
    { taskId },
  );
  return rows.map(rowToNote);
}

// ---------------------------------------------------------------------------
// Tag + task_tag primitives.
// ---------------------------------------------------------------------------

/** Inserts a new tag. Name uniqueness is enforced by the DB unique index. */
export async function insertTag(conn: DbConnection, tag: Tag): Promise<void> {
  await runWrite(
    conn,
    'INSERT INTO `tag` (`id`, `name`) VALUES (:id, :name)',
    { id: tag.id, name: tag.name },
  );
}

/** Returns all tags ordered by name. */
export async function selectTags(conn: DbConnection): Promise<Tag[]> {
  const rows = await selectRows<TagRow>(
    conn,
    'SELECT * FROM `tag` ORDER BY `name` ASC, `id` ASC',
  );
  return rows.map(rowToTag);
}

/** Returns one tag by id, or `undefined`. */
export async function selectTagById(
  conn: DbConnection,
  id: string,
): Promise<Tag | undefined> {
  const row = await selectOne<TagRow>(
    conn,
    'SELECT * FROM `tag` WHERE `id` = :id',
    { id },
  );
  return row === undefined ? undefined : rowToTag(row);
}

/** Returns one tag by normalized (case-insensitive) name, or `undefined`. */
export async function selectTagByName(
  conn: DbConnection,
  name: string,
): Promise<Tag | undefined> {
  const row = await selectOne<TagRow>(
    conn,
    'SELECT * FROM `tag` WHERE `name` = :name',
    { name },
  );
  return row === undefined ? undefined : rowToTag(row);
}

/**
 * Links a tag to a task. Uses `INSERT IGNORE` so re-linking an already-present
 * tag is a no-op rather than a duplicate-key error, supporting the idempotent
 * add-tag behavior (Req 23.6); the composite PK guarantees at-most-once.
 */
export async function insertTaskTag(
  conn: DbConnection,
  taskId: string,
  tagId: string,
): Promise<void> {
  await runWrite(
    conn,
    'INSERT IGNORE INTO `task_tag` (`task_id`, `tag_id`) VALUES (:taskId, :tagId)',
    { taskId, tagId },
  );
}

/** Removes the link between a tag and a task (no error if absent). */
export async function deleteTaskTag(
  conn: DbConnection,
  taskId: string,
  tagId: string,
): Promise<void> {
  await runWrite(
    conn,
    'DELETE FROM `task_tag` WHERE `task_id` = :taskId AND `tag_id` = :tagId',
    { taskId, tagId },
  );
}

/** Returns the tags linked to a task ordered by name. */
export async function selectTagsForTask(
  conn: DbConnection,
  taskId: string,
): Promise<Tag[]> {
  const rows = await selectRows<TagRow>(
    conn,
    `SELECT t.\`id\` AS \`id\`, t.\`name\` AS \`name\`
       FROM \`tag\` t
       JOIN \`task_tag\` tt ON tt.\`tag_id\` = t.\`id\`
      WHERE tt.\`task_id\` = :taskId
      ORDER BY t.\`name\` ASC, t.\`id\` ASC`,
    { taskId },
  );
  return rows.map(rowToTag);
}

// ---------------------------------------------------------------------------
// User + session primitives (Auth_Service data tier).
// ---------------------------------------------------------------------------

/** Inserts a user (password stored only as a bcrypt hash). */
export async function insertUser(conn: DbConnection, user: User): Promise<void> {
  await runWrite(
    conn,
    `INSERT INTO \`user\` (\`id\`, \`username\`, \`display_name\`, \`password_hash\`)
     VALUES (:id, :username, :displayName, :passwordHash)`,
    {
      id: user.id,
      username: user.username,
      displayName: user.displayName,
      passwordHash: user.passwordHash,
    },
  );
}

/** Returns one user by id, or `undefined`. */
export async function selectUserById(
  conn: DbConnection,
  id: string,
): Promise<User | undefined> {
  const row = await selectOne<UserRow>(
    conn,
    'SELECT * FROM `user` WHERE `id` = :id',
    { id },
  );
  return row === undefined ? undefined : rowToUser(row);
}

/** Returns one user by username, or `undefined`. */
export async function selectUserByUsername(
  conn: DbConnection,
  username: string,
): Promise<User | undefined> {
  const row = await selectOne<UserRow>(
    conn,
    'SELECT * FROM `user` WHERE `username` = :username',
    { username },
  );
  return row === undefined ? undefined : rowToUser(row);
}

/** Inserts a server-side session. */
export async function insertSession(
  conn: DbConnection,
  session: Session,
): Promise<void> {
  await runWrite(
    conn,
    `INSERT INTO \`session\` (\`id\`, \`user_id\`, \`created_at\`, \`expires_at\`)
     VALUES (:id, :userId, :createdAt, :expiresAt)`,
    {
      id: session.id,
      userId: session.userId,
      createdAt: isoToMysqlDateTime(session.createdAt),
      expiresAt: isoToMysqlDateTime(session.expiresAt),
    },
  );
}

/** Returns one session by id, or `undefined`. */
export async function selectSessionById(
  conn: DbConnection,
  id: string,
): Promise<Session | undefined> {
  const row = await selectOne<SessionRow>(
    conn,
    'SELECT * FROM `session` WHERE `id` = :id',
    { id },
  );
  return row === undefined ? undefined : rowToSession(row);
}

/** Deletes a session by id (logout). No error if the session is absent. */
export async function deleteSession(
  conn: DbConnection,
  id: string,
): Promise<void> {
  await runWrite(conn, 'DELETE FROM `session` WHERE `id` = :id', { id });
}


// ---------------------------------------------------------------------------
// Management model primitives: roles, permissions, projects, boards.
// ---------------------------------------------------------------------------

export interface RoleRow { id: string; key: string; name: string; description: string; editable: number; }
export interface PermissionRow { id: string; key: string; description: string; }
export interface ProjectRow { id: string; name: string; description: string; active: number; visibility: Project['visibility']; owner_id: string; created_at: string; updated_at: string; deleted_at: string | null; }
export interface BoardRow { id: string; project_id: string; name: string; created_by: string; created_at: string; updated_at: string; }
export interface ProjectMemberRow { project_id: string; user_id: string; project_role_id: string; role_id: string | null; added_by: string | null; created_at: string; }

export function rowToRole(row: RoleRow): Role { return { id: row.id, key: row.key, name: row.name, description: row.description, editable: row.editable !== 0 }; }
export function rowToPermission(row: PermissionRow): Permission { return { id: row.id, key: row.key, description: row.description }; }
export function rowToProject(row: ProjectRow): Project {
  return { id: row.id, name: row.name, description: row.description, active: row.active !== 0, visibility: row.visibility, ownerId: row.owner_id, createdAt: mysqlDateTimeToIso(row.created_at), updatedAt: mysqlDateTimeToIso(row.updated_at), deletedAt: row.deleted_at === null ? null : mysqlDateTimeToIso(row.deleted_at) };
}
export function rowToBoard(row: BoardRow): Board { return { id: row.id, projectId: row.project_id, name: row.name, createdBy: row.created_by, createdAt: mysqlDateTimeToIso(row.created_at), updatedAt: mysqlDateTimeToIso(row.updated_at) }; }
export function rowToProjectMember(row: ProjectMemberRow): ProjectMember { return { projectId: row.project_id, userId: row.user_id, projectRoleId: row.project_role_id, roleId: row.role_id, addedBy: row.added_by, createdAt: mysqlDateTimeToIso(row.created_at) }; }

export async function insertRole(conn: DbConnection, role: Role): Promise<void> {
  await runWrite(conn, 'INSERT INTO `role` (`id`, `key`, `name`, `description`, `editable`) VALUES (:id, :key, :name, :description, :editable)', { id: role.id, key: role.key, name: role.name, description: role.description, editable: role.editable ? 1 : 0 });
}

export async function insertPermission(conn: DbConnection, permission: Permission): Promise<void> {
  await runWrite(conn, 'INSERT INTO `permission` (`id`, `key`, `description`) VALUES (:id, :key, :description)', permission as unknown as Record<string, unknown>);
}

export async function insertRolePermission(conn: DbConnection, link: RolePermission): Promise<void> {
  await runWrite(conn, 'INSERT INTO `role_permission` (`role_id`, `permission_id`) VALUES (:roleId, :permissionId)', { roleId: link.roleId, permissionId: link.permissionId });
}

export async function insertUserRole(conn: DbConnection, link: UserRole): Promise<void> {
  await runWrite(conn, 'INSERT INTO `user_role` (`user_id`, `role_id`) VALUES (:userId, :roleId)', { userId: link.userId, roleId: link.roleId });
}

export async function insertProject(conn: DbConnection, project: Project): Promise<void> {
  await runWrite(conn, `INSERT INTO \`project\` (\`id\`, \`name\`, \`description\`, \`active\`, \`visibility\`, \`owner_id\`, \`created_at\`, \`updated_at\`, \`deleted_at\`) VALUES (:id, :name, :description, :active, :visibility, :ownerId, :createdAt, :updatedAt, :deletedAt)`, { id: project.id, name: project.name, description: project.description, active: project.active ? 1 : 0, visibility: project.visibility ?? 'members', ownerId: project.ownerId ?? '', createdAt: isoToMysqlDateTime(project.createdAt), updatedAt: isoToMysqlDateTime(project.updatedAt), deletedAt: project.deletedAt == null ? null : isoToMysqlDateTime(project.deletedAt) });
}

export async function insertProjectMember(conn: DbConnection, member: ProjectMember): Promise<void> {
  await runWrite(conn, `INSERT INTO \`project_member\` (\`project_id\`, \`user_id\`, \`project_role_id\`, \`role_id\`, \`added_by\`, \`created_at\`) VALUES (:projectId, :userId, :projectRoleId, :roleId, :addedBy, :createdAt)`, { projectId: member.projectId, userId: member.userId, projectRoleId: member.projectRoleId, roleId: member.roleId ?? member.projectRoleId, addedBy: member.addedBy, createdAt: isoToMysqlDateTime(member.createdAt) });
}

export async function insertBoard(conn: DbConnection, board: Board): Promise<void> {
  await runWrite(conn, `INSERT INTO \`board\` (\`id\`, \`project_id\`, \`name\`, \`created_by\`, \`created_at\`, \`updated_at\`) VALUES (:id, :projectId, :name, :createdBy, :createdAt, :updatedAt)`, { id: board.id, projectId: board.projectId, name: board.name, createdBy: board.createdBy, createdAt: isoToMysqlDateTime(board.createdAt), updatedAt: isoToMysqlDateTime(board.updatedAt) });
}

export async function selectPermissionsForUser(conn: DbConnection, userId: string): Promise<Permission[]> {
  const rows = await selectRows<PermissionRow>(conn, `SELECT DISTINCT p.* FROM \`permission\` p JOIN \`role_permission\` rp ON rp.\`permission_id\` = p.\`id\` JOIN \`user_role\` ur ON ur.\`role_id\` = rp.\`role_id\` WHERE ur.\`user_id\` = :userId ORDER BY p.\`key\` ASC`, { userId });
  return rows.map(rowToPermission);
}

export async function selectVisibleProjectsForUser(conn: DbConnection, userId: string): Promise<Project[]> {
  const rows = await selectRows<ProjectRow>(conn, `SELECT DISTINCT p.* FROM \`project\` p LEFT JOIN \`project_member\` pm ON pm.\`project_id\` = p.\`id\` AND pm.\`user_id\` = :userId WHERE p.\`deleted_at\` IS NULL AND (p.\`visibility\` = 'public' OR p.\`owner_id\` = :userId OR pm.\`user_id\` IS NOT NULL) ORDER BY p.\`updated_at\` DESC, p.\`id\` ASC`, { userId });
  return rows.map(rowToProject);
}

export async function selectProjectMembership(conn: DbConnection, projectId: string, userId: string): Promise<ProjectMember | undefined> {
  const row = await selectOne<ProjectMemberRow>(conn, 'SELECT * FROM `project_member` WHERE `project_id` = :projectId AND `user_id` = :userId', { projectId, userId });
  return row === undefined ? undefined : rowToProjectMember(row);
}

export async function selectBoardsForProject(conn: DbConnection, projectId: string): Promise<Board[]> {
  const rows = await selectRows<BoardRow>(conn, 'SELECT * FROM `board` WHERE `project_id` = :projectId ORDER BY `created_at` ASC, `id` ASC', { projectId });
  return rows.map(rowToBoard);
}

// ---------------------------------------------------------------------------
// Hosted team account/MCP table mappings.
// ---------------------------------------------------------------------------

export interface ManagedUserRow {
  id: string;
  username: string;
  email: string;
  display_name: string;
  password_hash: string;
  status: ManagedUser['status'];
  created_at: string;
  updated_at: string;
  last_login_at: string | null;
  deleted_at: string | null;
}

export interface AiAgentRow {
  id: string;
  display_name: string;
  description: string;
  status: AiAgentIdentity['status'];
  created_at: string;
  updated_at: string;
}

export interface McpTokenRow {
  id: string;
  token_hash: string;
  display_name: string;
  owner_type: McpToken['ownerType'];
  owner_user_id: string | null;
  owner_agent_id: string | null;
  scope: string;
  created_at: string;
  expires_at: string | null;
  revoked_at: string | null;
  revoked_by: string | null;
  last_used_at: string | null;
}

export interface AuditEventRow {
  id: string;
  actor_id: string;
  actor_display_name: string;
  actor_type: AuditEvent['actorType'];
  origin: AuditEvent['origin'];
  mcp_token_id: string | null;
  project_id: string | null;
  action: string;
  target_type: AuditEvent['targetType'];
  target_id: string;
  result: AuditEvent['result'];
  metadata: string;
  created_at: string;
}

export interface AuditFailureRecordRow {
  id: string;
  operation_id: string;
  origin: AuditFailureRecord['origin'];
  target_type: string;
  target_id: string;
  sanitized_error: string;
  created_at: string;
}

export interface SessionInvalidationRow {
  user_id: string;
  invalidated_at: string;
  reason: string;
}

function parseJsonObject(value: string): Record<string, unknown> {
  const parsed = JSON.parse(value) as unknown;
  return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
    ? parsed as Record<string, unknown>
    : {};
}

export function rowToManagedUser(row: ManagedUserRow): ManagedUser {
  return {
    id: row.id,
    username: row.username,
    email: row.email,
    displayName: row.display_name,
    passwordHash: row.password_hash,
    status: row.status,
    createdAt: mysqlDateTimeToIso(row.created_at),
    updatedAt: mysqlDateTimeToIso(row.updated_at),
    lastLoginAt: row.last_login_at === null ? null : mysqlDateTimeToIso(row.last_login_at),
    deletedAt: row.deleted_at === null ? null : mysqlDateTimeToIso(row.deleted_at),
  };
}

export function rowToAiAgent(row: AiAgentRow): AiAgentIdentity {
  return {
    id: row.id,
    displayName: row.display_name,
    description: row.description,
    status: row.status,
    createdAt: mysqlDateTimeToIso(row.created_at),
    updatedAt: mysqlDateTimeToIso(row.updated_at),
  };
}

export function rowToMcpToken(row: McpTokenRow): McpToken {
  return {
    id: row.id,
    tokenHash: row.token_hash,
    displayName: row.display_name,
    ownerType: row.owner_type,
    ownerUserId: row.owner_user_id,
    ownerAgentId: row.owner_agent_id,
    scope: (typeof row.scope === 'string' ? JSON.parse(row.scope) : row.scope) as McpToken['scope'],
    createdAt: mysqlDateTimeToIso(row.created_at),
    expiresAt: row.expires_at === null ? null : mysqlDateTimeToIso(row.expires_at),
    revokedAt: row.revoked_at === null ? null : mysqlDateTimeToIso(row.revoked_at),
    revokedBy: row.revoked_by,
    lastUsedAt: row.last_used_at === null ? null : mysqlDateTimeToIso(row.last_used_at),
  };
}

export function rowToAuditEvent(row: AuditEventRow): AuditEvent {
  return {
    id: row.id,
    actorId: row.actor_id,
    actorDisplayName: row.actor_display_name,
    actorType: row.actor_type,
    origin: row.origin,
    mcpTokenId: row.mcp_token_id,
    projectId: row.project_id,
    action: row.action,
    targetType: row.target_type,
    targetId: row.target_id,
    result: row.result,
    metadata: parseJsonObject(row.metadata),
    createdAt: mysqlDateTimeToIso(row.created_at),
  };
}

export function rowToAuditFailureRecord(row: AuditFailureRecordRow): AuditFailureRecord {
  return {
    id: row.id,
    operationId: row.operation_id,
    origin: row.origin,
    targetType: row.target_type,
    targetId: row.target_id,
    sanitizedError: row.sanitized_error,
    createdAt: mysqlDateTimeToIso(row.created_at),
  };
}

export async function insertManagedUser(conn: DbConnection, user: ManagedUser): Promise<void> {
  await runWrite(conn, `INSERT INTO \`user\` (\`id\`, \`username\`, \`email\`, \`display_name\`, \`password_hash\`, \`status\`, \`created_at\`, \`updated_at\`, \`last_login_at\`, \`deleted_at\`) VALUES (:id, :username, :email, :displayName, :passwordHash, :status, :createdAt, :updatedAt, :lastLoginAt, :deletedAt)`, {
    id: user.id,
    username: user.username,
    email: user.email,
    displayName: user.displayName,
    passwordHash: user.passwordHash,
    status: user.status,
    createdAt: isoToMysqlDateTime(user.createdAt),
    updatedAt: isoToMysqlDateTime(user.updatedAt),
    lastLoginAt: user.lastLoginAt === null ? null : isoToMysqlDateTime(user.lastLoginAt),
    deletedAt: user.deletedAt === null ? null : isoToMysqlDateTime(user.deletedAt),
  });
}

/** Returns one AI agent by id, or `undefined`. Used to resolve MCP attribution. */
export async function selectAiAgentById(
  conn: DbConnection,
  id: string,
): Promise<AiAgentIdentity | undefined> {
  const row = await selectOne<AiAgentRow>(
    conn,
    'SELECT * FROM `ai_agent` WHERE `id` = :id',
    { id },
  );
  return row === undefined ? undefined : rowToAiAgent(row);
}

export async function insertAiAgent(conn: DbConnection, agent: AiAgentIdentity): Promise<void> {
  await runWrite(conn, `INSERT INTO \`ai_agent\` (\`id\`, \`display_name\`, \`description\`, \`status\`, \`created_at\`, \`updated_at\`) VALUES (:id, :displayName, :description, :status, :createdAt, :updatedAt)`, {
    id: agent.id,
    displayName: agent.displayName,
    description: agent.description,
    status: agent.status,
    createdAt: isoToMysqlDateTime(agent.createdAt),
    updatedAt: isoToMysqlDateTime(agent.updatedAt),
  });
}

export async function insertMcpToken(conn: DbConnection, token: McpToken): Promise<void> {
  await runWrite(conn, `INSERT INTO \`mcp_token\` (\`id\`, \`token_hash\`, \`display_name\`, \`owner_type\`, \`owner_user_id\`, \`owner_agent_id\`, \`scope\`, \`created_at\`, \`expires_at\`, \`revoked_at\`, \`revoked_by\`, \`last_used_at\`) VALUES (:id, :tokenHash, :displayName, :ownerType, :ownerUserId, :ownerAgentId, :scope, :createdAt, :expiresAt, :revokedAt, :revokedBy, :lastUsedAt)`, {
    id: token.id,
    tokenHash: token.tokenHash,
    displayName: token.displayName,
    ownerType: token.ownerType,
    ownerUserId: token.ownerUserId,
    ownerAgentId: token.ownerAgentId,
    scope: JSON.stringify(token.scope),
    createdAt: isoToMysqlDateTime(token.createdAt),
    expiresAt: token.expiresAt === null ? null : isoToMysqlDateTime(token.expiresAt),
    revokedAt: token.revokedAt === null ? null : isoToMysqlDateTime(token.revokedAt),
    revokedBy: token.revokedBy,
    lastUsedAt: token.lastUsedAt === null ? null : isoToMysqlDateTime(token.lastUsedAt),
  });
}

export async function appendAuditEvent(conn: DbConnection, event: AuditEvent): Promise<void> {
  await runWrite(conn, `INSERT INTO \`audit_event\` (\`id\`, \`actor_id\`, \`actor_display_name\`, \`actor_type\`, \`origin\`, \`mcp_token_id\`, \`project_id\`, \`action\`, \`target_type\`, \`target_id\`, \`result\`, \`metadata\`, \`created_at\`) VALUES (:id, :actorId, :actorDisplayName, :actorType, :origin, :mcpTokenId, :projectId, :action, :targetType, :targetId, :result, :metadata, :createdAt)`, {
    id: event.id,
    actorId: event.actorId,
    actorDisplayName: event.actorDisplayName,
    actorType: event.actorType,
    origin: event.origin,
    mcpTokenId: event.mcpTokenId,
    projectId: event.projectId,
    action: event.action,
    targetType: event.targetType,
    targetId: event.targetId,
    result: event.result,
    metadata: JSON.stringify(event.metadata),
    createdAt: isoToMysqlDateTime(event.createdAt),
  });
}

export async function insertAuditFailureRecord(conn: DbConnection, record: AuditFailureRecord): Promise<void> {
  await runWrite(conn, `INSERT INTO \`audit_failure_record\` (\`id\`, \`operation_id\`, \`origin\`, \`target_type\`, \`target_id\`, \`sanitized_error\`, \`created_at\`) VALUES (:id, :operationId, :origin, :targetType, :targetId, :sanitizedError, :createdAt)`, {
    id: record.id,
    operationId: record.operationId,
    origin: record.origin,
    targetType: record.targetType,
    targetId: record.targetId,
    sanitizedError: record.sanitizedError,
    createdAt: isoToMysqlDateTime(record.createdAt),
  });
}

export async function upsertSessionInvalidation(conn: DbConnection, row: SessionInvalidationRow): Promise<void> {
  await runWrite(conn, `INSERT INTO \`session_invalidation\` (\`user_id\`, \`invalidated_at\`, \`reason\`) VALUES (:userId, :invalidatedAt, :reason) ON DUPLICATE KEY UPDATE \`invalidated_at\` = VALUES(\`invalidated_at\`), \`reason\` = VALUES(\`reason\`)`, {
    userId: row.user_id,
    invalidatedAt: isoToMysqlDateTime(row.invalidated_at),
    reason: row.reason,
  });
}

/** Returns hosted account status for a user, defaulting legacy rows to active when status is absent. */
export async function selectUserStatusById(
  conn: DbConnection,
  id: string,
): Promise<AccountStatus | undefined> {
  const row = await selectOne<{ status?: AccountStatus | null }>(
    conn,
    'SELECT `status` FROM `user` WHERE `id` = :id',
    { id },
  );
  if (row === undefined) return undefined;
  return row.status ?? 'active';
}

/** Updates last successful login metadata with second-precision UTC input. */
export async function updateUserLastLoginAt(
  conn: DbConnection,
  userId: string,
  lastLoginAt: string,
): Promise<void> {
  await runWrite(
    conn,
    'UPDATE `user` SET `last_login_at` = :lastLoginAt, `updated_at` = :lastLoginAt WHERE `id` = :userId',
    { userId, lastLoginAt: isoToMysqlDateTime(lastLoginAt) },
  );
}

/** Replaces a user's stored bcrypt password hash. */
export async function updateUserPasswordHash(
  conn: DbConnection,
  userId: string,
  passwordHash: string,
): Promise<void> {
  const now = isoToMysqlDateTime(`${new Date().toISOString().slice(0, 19)}Z`);
  await runWrite(
    conn,
    'UPDATE `user` SET `password_hash` = :passwordHash, `updated_at` = :updatedAt WHERE `id` = :userId',
    { userId, passwordHash, updatedAt: now },
  );
}

/** Deletes every server-side session for one user. */
export async function deleteSessionsByUserId(
  conn: DbConnection,
  userId: string,
): Promise<number | void> {
  await runWrite(conn, 'DELETE FROM `session` WHERE `user_id` = :userId', { userId });
}
