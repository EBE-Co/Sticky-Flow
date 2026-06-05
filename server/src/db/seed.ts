// StickyFlow (kanban-ai-agent-board) — default data seeding (startup).
//
// This module guarantees the board's invariant baseline exists in the
// Database every time the server starts:
//
//   * the THREE base Columns "To Do", "Doing", "Done" (Req 17.1) — each with a
//     matching Base_Group and a stable position (0, 1, 2), and
//   * the TWO default Tags "bug" and "feature" (Req 23.1).
//
// `seedDefaults` is IDEMPOTENT: it reads what already exists and inserts only
// the rows that are missing (matched by name, case-insensitively, the same way
// the DB enforces uniqueness). Running it on every startup is therefore safe —
// it never duplicates a base Column/Tag and never disturbs user-created ones.
//
// The whole seed runs inside ONE transaction (via `withTransaction`) so the
// baseline is applied atomically; any failure rolls back and surfaces as an
// `AppError` (PERSISTENCE_ERROR) without leaving a half-seeded board.
//
// Requirements: 17.1 (three base Columns always present),
// 23.1 (default "bug"/"feature" Tags seeded).

import type { Column, Tag } from '@kanban/domain';
import {
  withTransaction,
  selectColumns,
  insertColumn,
  selectTags,
  insertTag,
  type ConnectionPool,
} from './repository.js';

/**
 * The three base Columns the board must always have (Req 17.1). Their ids are
 * stable constants so the rest of the system (e.g. "create Task defaults to
 * To Do", Req 2.1) can reference them deterministically. Positions 0/1/2 fix
 * their left-to-right order; each `baseGroup` equals its own name.
 */
export const BASE_COLUMNS: readonly Column[] = [
  { id: 'col-todo', name: 'To Do', position: 0, baseGroup: 'To Do' },
  { id: 'col-doing', name: 'Doing', position: 1, baseGroup: 'Doing' },
  { id: 'col-done', name: 'Done', position: 2, baseGroup: 'Done' },
] as const;

/**
 * The two default Tags seeded on first startup (Req 23.1). Names are stored
 * lowercase to match Tag normalization (trim + lowercase). Their ids are
 * stable constants.
 */
export const DEFAULT_TAGS: readonly Tag[] = [
  { id: 'tag-bug', name: 'bug' },
  { id: 'tag-feature', name: 'feature' },
] as const;

/** What {@link seedDefaults} actually had to create on this run. */
export interface SeedResult {
  /** Base Columns that were missing and got inserted (empty if all existed). */
  insertedColumns: Column[];
  /** Default Tags that were missing and got inserted (empty if all existed). */
  insertedTags: Tag[];
}

/** Lowercase + trim a name for case-insensitive existence checks. */
function normalizeName(name: string): string {
  return name.trim().toLowerCase();
}

/**
 * Ensures the three base Columns and two default Tags exist, inserting only
 * the ones currently missing. Safe to call on every startup (idempotent).
 *
 * Existence is checked by name using a case-insensitive comparison, mirroring
 * the DB's unique indexes (`uq_column_name`, `uq_tag_name` under a
 * case-insensitive collation). This avoids duplicate-key errors when a base
 * row already exists under a differently-cased name.
 *
 * Runs inside a single transaction: either the full missing baseline is
 * committed or nothing is (errors surface as `PERSISTENCE_ERROR`).
 *
 * @returns the Columns/Tags that were actually inserted on this call.
 */
export async function seedDefaults(pool: ConnectionPool): Promise<SeedResult> {
  return withTransaction(pool, async (conn) => {
    // --- Base Columns (Req 17.1) ---
    const existingColumns = await selectColumns(conn);
    const existingColumnNames = new Set(
      existingColumns.map((column) => normalizeName(column.name)),
    );
    const insertedColumns: Column[] = [];
    for (const column of BASE_COLUMNS) {
      if (!existingColumnNames.has(normalizeName(column.name))) {
        await insertColumn(conn, column);
        insertedColumns.push(column);
      }
    }

    // --- Default Tags (Req 23.1) ---
    const existingTags = await selectTags(conn);
    const existingTagNames = new Set(
      existingTags.map((tag) => normalizeName(tag.name)),
    );
    const insertedTags: Tag[] = [];
    for (const tag of DEFAULT_TAGS) {
      if (!existingTagNames.has(normalizeName(tag.name))) {
        await insertTag(conn, tag);
        insertedTags.push(tag);
      }
    }

    return { insertedColumns, insertedTags };
  });
}
