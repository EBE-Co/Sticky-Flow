// Sync_Channel event application (pure, I/O-free).
//
// The server's Sync_Channel broadcasts JSON change notifications shaped as
// `{ type, entityId, entity }` (Req 8.1, 8.3-8.6); `type` is a dotted name
// (`task.created` / `task.updated` / `task.archived` / `column.created`) and
// `entity` is the post-operation state of the affected entity.
//
// These helpers turn an incoming event into the next Task / Column list the
// board renders, with no side effects so they are trivial to unit-test:
//   • task.updated  → update the matching card's fields, keeping a non-archived
//     card visible (Req 8.3),
//   • task.created  → add the new card (Req 8.4),
//   • task.archived → hide the card from every column (Req 8.5),
//   • column.created → add the new column at its position (Req 8.6).

import type { Column, Task } from '@kanban/domain';

/** Parsed Sync_Channel message: the design's `{ type, entityId, entity }` shape. */
export interface SyncEventMessage {
  /** Dotted event name, e.g. `'task.created'`, `'task.updated'`. */
  type: string;
  /** Identifier of the affected entity. */
  entityId: string;
  /** Post-operation state of the affected entity (validated by callers). */
  entity: unknown;
}

/**
 * Parse a raw WebSocket message payload into a {@link SyncEventMessage}.
 * Returns null for anything that is not a well-formed event (non-string data,
 * invalid JSON, or missing `type`/`entityId`) so malformed frames are ignored
 * rather than crashing the board.
 */
export function parseSyncMessage(data: unknown): SyncEventMessage | null {
  if (typeof data !== 'string') {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return null;
  }
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.type !== 'string' || typeof obj.entityId !== 'string') {
    return null;
  }
  return { type: obj.type, entityId: obj.entityId, entity: obj.entity };
}

/** Narrow an event `entity` to a Task (minimal structural check). */
function asTask(entity: unknown): Task | null {
  if (typeof entity !== 'object' || entity === null) {
    return null;
  }
  const candidate = entity as Partial<Task>;
  return typeof candidate.id === 'string' ? (entity as Task) : null;
}

/** Narrow an event `entity` to a Column (minimal structural check). */
function asColumn(entity: unknown): Column | null {
  if (typeof entity !== 'object' || entity === null) {
    return null;
  }
  const candidate = entity as Partial<Column>;
  return typeof candidate.id === 'string' && typeof candidate.position === 'number'
    ? (entity as Column)
    : null;
}

/**
 * Apply a `task.*` Sync event to the board's Task list (Req 8.3-8.5). Pure:
 * the input array and its Tasks are not mutated. Non-task events return the
 * list unchanged.
 *
 *  - `task.created` / `task.updated`: replace the matching Task with the event
 *    entity (keeping a non-archived card visible — Req 8.3); if the Task is not
 *    on the board yet, append it so a card created elsewhere shows up (Req 8.4).
 *  - `task.archived`: mark the matching Task archived so it drops out of every
 *    lane (the board's arrange logic hides archived Tasks — Req 8.5).
 */
export function applyTaskEvent(tasks: Task[], event: SyncEventMessage): Task[] {
  switch (event.type) {
    case 'task.created':
    case 'task.updated': {
      const task = asTask(event.entity);
      if (task === null) {
        return tasks;
      }
      if (tasks.some((t) => t.id === task.id)) {
        return tasks.map((t) => (t.id === task.id ? task : t));
      }
      return [...tasks, task];
    }
    case 'task.archived': {
      const task = asTask(event.entity);
      return tasks.map((t) =>
        t.id === event.entityId ? (task ?? { ...t, archived: true }) : t,
      );
    }
    default:
      return tasks;
  }
}

/**
 * Apply a `column.created` Sync event to the board's Column list (Req 8.6).
 * Pure: the input array and its Columns are not mutated. A Column already on
 * the board is replaced (so a re-broadcast reconciles), otherwise it is
 * appended; the board sorts Columns by `position` for display, so the new
 * Column lands at its declared position.
 */
export function applyColumnEvent(columns: Column[], event: SyncEventMessage): Column[] {
  if (event.type !== 'column.created') {
    return columns;
  }
  const column = asColumn(event.entity);
  if (column === null) {
    return columns;
  }
  if (columns.some((c) => c.id === column.id)) {
    return columns.map((c) => (c.id === column.id ? column : c));
  }
  return [...columns, column];
}
