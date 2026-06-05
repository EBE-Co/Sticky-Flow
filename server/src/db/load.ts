// StickyFlow (kanban-ai-agent-board) — startup data load.
//
// On startup (including after a server restart), Task_Store must load the FULL
// persisted board state from MySQL (Req 9.2):
//
//   * ALL Columns,
//   * ALL Tasks INCLUDING archived ones, and for each Task its Subtasks, Notes
//     and Tags assembled into a complete domain `Task`, and
//   * ALL Tags.
//
// `loadAllData` performs this read inside a single pooled connection (no
// transaction needed — it is read-only) and assembles each Task from its parts
// using the existing repository helpers. Because it only reads, it can never
// lose data; on ANY failure it surfaces a clear `AppError`
// (PERSISTENCE_ERROR) describing the cause, leaving the stored data untouched
// (Req 9.7).
//
// Requirements: 9.2 (load all Tasks incl. archived + Columns + Subtasks on
// startup), 9.7 (load failure ⇒ clear error, no data loss).

import type { Column, Tag, Task } from '@kanban/domain';
import {
  withConnection,
  selectColumns,
  selectTags,
  selectTaskRows,
  selectSubtasksForTask,
  selectNotesForTask,
  selectTagsForTask,
  rowToTaskScalars,
  type ConnectionPool,
  type DbConnection,
} from './repository.js';

/**
 * The complete board state read from the Database at startup. This is the
 * in-memory snapshot Task_Store is initialized from.
 */
export interface BoardSnapshot {
  /** All Columns, ordered by position ascending. */
  columns: Column[];
  /** All Tasks, INCLUDING archived ones, each fully assembled. */
  tasks: Task[];
  /** All Tags, ordered by name. */
  tags: Tag[];
}

/**
 * Assembles one complete domain {@link Task} from its scalar row plus its
 * related Subtasks, Notes and Tags loaded from their respective tables.
 *
 * The three relation reads are independent, so they run concurrently.
 */
async function assembleTask(
  conn: DbConnection,
  scalars: ReturnType<typeof rowToTaskScalars>,
): Promise<Task> {
  const [subtasks, notes, tags] = await Promise.all([
    selectSubtasksForTask(conn, scalars.id),
    selectNotesForTask(conn, scalars.id),
    selectTagsForTask(conn, scalars.id),
  ]);
  return { ...scalars, subtasks, notes, tags };
}

/**
 * Loads the full board state from the Database (Req 9.2).
 *
 * Reads every Column, every Tag, and every Task — archived included
 * (`selectTaskRows` with `includeArchived: true`) — then assembles each Task
 * together with its Subtasks, Notes and Tags into a complete domain object.
 *
 * This is a read-only operation: it acquires a single connection via
 * `withConnection`, which guarantees the connection is always released and
 * wraps any driver failure as a `PERSISTENCE_ERROR` (Req 9.7). Since nothing is
 * written, a failure cannot lose or alter stored data.
 *
 * @returns a {@link BoardSnapshot} with `columns`, `tasks` and `tags`.
 */
export async function loadAllData(pool: ConnectionPool): Promise<BoardSnapshot> {
  return withConnection(pool, async (conn) => {
    const [columns, tags, taskRows] = await Promise.all([
      selectColumns(conn),
      selectTags(conn),
      selectTaskRows(conn, { includeArchived: true }),
    ]);

    const tasks = await Promise.all(
      taskRows.map((row) => assembleTask(conn, rowToTaskScalars(row))),
    );

    return { columns, tasks, tags };
  });
}
