// Board model helpers (pure, I/O-free).
//
// Turns the flat `Column[]` + `Task[]` returned by the API into the per-column
// card lists the board renders. Keeps the arrangement logic out of the React
// components so it is easy to unit-test (Req 1.2).

import type { Column, Creator, LaneId, Task, ViewMode } from '@kanban/domain';
import { resolveLane, rollupLane, SPEC_STAGES } from '@kanban/domain';

/** A Column paired with the (already ordered) Tasks shown inside it. */
export interface ColumnWithTasks {
  column: Column;
  tasks: Task[];
}

/** A Creator option (id + display name) for the Creator filter dropdown. */
export type CreatorOption = Pick<Creator, 'id' | 'displayName'>;

/** Columns sorted by ascending `position` (Req 1.1). Does not mutate input. */
export function sortColumns(columns: Column[]): Column[] {
  return [...columns].sort((a, b) => a.position - b.position);
}

/**
 * Compare two Tasks by `updatedAt` descending (most-recently-updated first).
 * ISO-8601 second-precision timestamps compare correctly as strings; ties fall
 * back to id so ordering is stable/deterministic.
 */
function byUpdatedAtDesc(a: Task, b: Task): number {
  if (a.updatedAt !== b.updatedAt) {
    return a.updatedAt < b.updatedAt ? 1 : -1;
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Arrange Tasks into their Columns for display (Req 1.2):
 *  - columns are returned in ascending `position` order,
 *  - only non-archived Tasks are placed,
 *  - each Task lands in the Column whose `id` matches its `status`,
 *  - cards within a Column are sorted by `updatedAt` descending.
 *
 * Tasks whose `status` does not match any known Column are dropped from the
 * board (they belong to no visible lane); this keeps the view consistent with
 * the Columns the server returned. Pure: inputs are not mutated.
 */
export function arrangeBoard(columns: Column[], tasks: Task[]): ColumnWithTasks[] {
  const visible = tasks.filter((task) => !task.archived);
  const byColumn = new Map<string, Task[]>();
  for (const task of visible) {
    const bucket = byColumn.get(task.status);
    if (bucket === undefined) {
      byColumn.set(task.status, [task]);
    } else {
      bucket.push(task);
    }
  }

  return sortColumns(columns).map((column) => {
    const columnTasks = (byColumn.get(column.id) ?? []).slice().sort(byUpdatedAtDesc);
    return { column, tasks: columnTasks };
  });
}

/** A Column whose `baseGroup` is "Done" — used for the completion indicator. */
export function isDoneColumn(column: Column): boolean {
  return column.baseGroup === 'Done';
}

/**
 * ISO-8601, second-precision "now" timestamp matching the domain convention
 * (`createdAt`/`updatedAt` are second-precision). Used to bump `updatedAt` on
 * an optimistic move so the card sorts to the top of its new Column (Req 1.2).
 */
export function nowIsoSeconds(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/**
 * Return a copy of `tasks` with the Task `taskId` moved to `columnId` (its
 * `status` set to the Column id) and `updatedAt` set to `updatedAt`. Pure: the
 * input array and its Tasks are not mutated. Tasks other than `taskId` are
 * returned unchanged (same reference). If `taskId` is absent, the list is
 * returned with the same contents.
 */
export function withTaskMoved(
  tasks: Task[],
  taskId: string,
  columnId: string,
  updatedAt: string,
): Task[] {
  return tasks.map((task) =>
    task.id === taskId ? { ...task, status: columnId, updatedAt } : task,
  );
}

/**
 * Return a copy of `tasks` with the Task sharing `replacement.id` replaced by
 * `replacement` (used to reconcile an optimistic move with the server's
 * authoritative Task, or to roll a Task back to its original state). Pure.
 */
export function withTaskReplaced(tasks: Task[], replacement: Task): Task[] {
  return tasks.map((task) => (task.id === replacement.id ? replacement : task));
}

// ── View_Mode lane layout (Req 18) ─────────────────────────────────────────
//
// In addition to the per-Column arrangement (`arrangeBoard`), the board can
// group Tasks into display *lanes* that depend on the active View_Mode:
//   • "Humanize"  → three base-group lanes: "To Do", "Doing", "Done".
//   • "Dev/Agent" → "To Do", the four Spec_Stage lanes (creating spec → code
//     design → task list → execute), then "Done".
// A Task's lane is decided by `resolveLane` (shared domain logic), so the
// Humanize↔Dev/Agent invariant (every Spec_Stage rolls up to "Doing") holds.

/** Ordered lanes shown in "Humanize" mode (Req 18.2). */
const HUMANIZE_LANES: readonly LaneId[] = ['To Do', 'Doing', 'Done'];

/** Ordered lanes shown in "Dev/Agent" mode: To Do, 4 Spec_Stage, Done (Req 18.3). */
const DEV_AGENT_LANES: readonly LaneId[] = ['To Do', ...SPEC_STAGES, 'Done'];

/** The ordered list of lanes displayed for a given View_Mode. */
export function lanesForMode(mode: ViewMode): readonly LaneId[] {
  return mode === 'Humanize' ? HUMANIZE_LANES : DEV_AGENT_LANES;
}

/**
 * The lane a Column itself maps to under `mode`. `resolveLane` only inspects a
 * Task's `status`, so a minimal stub keyed by the Column id is enough to reuse
 * the shared mapping (rather than re-deriving Spec_Stage logic here).
 */
function laneOfColumn(column: Column, columns: Column[], mode: ViewMode): LaneId {
  const stub = { status: column.id } as unknown as Task;
  return resolveLane(stub, columns, mode);
}

/** One display lane: a synthetic Column header + its (ordered) Tasks + drop target. */
export interface LaneView {
  /**
   * Synthetic Column describing the lane for rendering: `id` is the lane id
   * (unique, stable React key), `name` is the lane label, `baseGroup` is the
   * lane's rollup group, `position` is its display order.
   */
  column: Column;
  /** Visible Tasks placed in this lane, ordered by `updatedAt` descending. */
  tasks: Task[];
  /**
   * Real Column id a card should move into when dropped on this lane, or null
   * when no Column maps here (e.g. an empty Spec_Stage lane). The board uses
   * this to translate a lane drop into a `moveTask` request.
   */
  dropColumnId: string | null;
}

/**
 * Arrange (already filtered) Tasks into View_Mode lanes (Req 18.2–18.4):
 *  - lanes appear in the fixed order for `mode` (see {@link lanesForMode}),
 *  - each non-archived Task lands in the lane `resolveLane` assigns it,
 *  - Tasks whose `status` matches no known Column are dropped (consistent with
 *    {@link arrangeBoard}),
 *  - cards within a lane are sorted by `updatedAt` descending,
 *  - each lane records a representative real Column (first in position order to
 *    map to that lane) as its drop target.
 *
 * Pure: inputs are not mutated and no Task data/Status is changed (Req 18.6).
 */
export function arrangeLanes(columns: Column[], tasks: Task[], mode: ViewMode): LaneView[] {
  const knownColumnIds = new Set(columns.map((c) => c.id));
  const ordered = sortColumns(columns);

  // First Column (in position order) that maps to each lane becomes its drop
  // target. Empty lanes (no Column maps there) keep a null drop target.
  const repByLane = new Map<LaneId, Column>();
  for (const column of ordered) {
    const lane = laneOfColumn(column, columns, mode);
    if (!repByLane.has(lane)) {
      repByLane.set(lane, column);
    }
  }

  // Bucket visible Tasks by their resolved lane.
  const byLane = new Map<LaneId, Task[]>();
  for (const task of tasks) {
    if (task.archived || !knownColumnIds.has(task.status)) {
      continue;
    }
    const lane = resolveLane(task, columns, mode);
    const bucket = byLane.get(lane);
    if (bucket === undefined) {
      byLane.set(lane, [task]);
    } else {
      bucket.push(task);
    }
  }

  return lanesForMode(mode).map((lane, index) => {
    const laneTasks = (byLane.get(lane) ?? []).slice().sort(byUpdatedAtDesc);
    const column: Column = {
      id: lane,
      name: lane,
      position: index,
      baseGroup: rollupLane(lane),
    };
    return { column, tasks: laneTasks, dropColumnId: repByLane.get(lane)?.id ?? null };
  });
}

/**
 * Tasks that belong in the "Backlog" view: not-yet-started / unscheduled work
 * (Bug 3 — Active Sprint vs Backlog). A Task is in the backlog when the Column
 * matching its `status` rolls up to the "To Do" base group; tasks already in a
 * "Doing"/"Done" Column are part of the working board (Active Sprint) and are
 * excluded. Derived purely from the existing Column/Task data — no data-model
 * change. Tasks whose `status` matches no known Column are dropped (consistent
 * with {@link arrangeBoard}/{@link arrangeLanes}). Pure: inputs are not mutated.
 */
export function backlogTasks(columns: Column[], tasks: Task[]): Task[] {
  const todoColumnIds = new Set(
    columns.filter((column) => column.baseGroup === 'To Do').map((column) => column.id),
  );
  return tasks.filter((task) => todoColumnIds.has(task.status));
}

/**
 * Distinct Creators present in `tasks`, for the Creator filter dropdown
 * (Req 20.1). De-duplicated by Creator id and sorted by display name (then id)
 * for a stable option order. Pure: the input is not mutated.
 */
export function distinctCreators(tasks: Task[]): CreatorOption[] {
  const byId = new Map<string, CreatorOption>();
  for (const task of tasks) {
    const { id, displayName } = task.creator;
    if (!byId.has(id)) {
      byId.set(id, { id, displayName });
    }
  }
  return [...byId.values()].sort((a, b) => {
    if (a.displayName !== b.displayName) {
      return a.displayName < b.displayName ? -1 : 1;
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}
