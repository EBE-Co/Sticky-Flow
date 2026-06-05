// StickyFlow (kanban-ai-agent-board) — Task_Store concrete implementation.
//
// `TaskStore` is the single business-logic write/read surface that BOTH the UI
// (REST) and the AI_Agent (MCP) paths go through, so validation, audit logging
// and Sync_Channel emission are applied identically regardless of Origin
// (design.md "Nguyên tắc kiến trúc"). It extends {@link TaskStoreBase}, reusing
// the foundation pipeline:
//
//   validate context (AUTH_FAILED if no Actor) → open ONE transaction → primary
//   write + Change_Log_Entry (atomic) → commit → best-effort Sync emission.
//
// Every mutating method runs through {@link TaskStoreBase.runWrite} so the
// primary write and its audit entry commit together (Req 22.5) and the
// post-commit Sync event is emitted best-effort (Req 8.1, 8.2). Reads use
// {@link withConnection}. Returned/affected Tasks are always assembled in full
// (scalars + subtasks + notes + tags) so method results and Sync `entity`
// payloads are complete domain Tasks.
//
// Operations implemented here:
//   * Columns (task 8.2):   listColumns, createColumn
//   * Task create (8.4):    createTask
//   * Task lifecycle (8.6): moveTask, completeTask, archiveTask
//   * Assignment (8.11):    assignTask
//   * Subtasks (9.1):       createSubtask, updateSubtaskStatus
//   * Notes (9.3):          addNote
//   * Tags (9.4):           listTags, createTag, addTagToTask, removeTagFromTask
//   * Audit read (9.7):     getChangeLog
//
// Requirements: 2.x, 3.x, 4.x, 5.x, 6.x, 10.x, 13.4/13.5, 14.x, 17.x, 21.x,
// 22.3, 23.x.

import {
  withConnection,
  selectColumns,
  selectColumnById,
  insertColumn,
  insertTask,
  updateTask,
  selectTaskRowById,
  selectTaskRows,
  insertSubtask,
  updateSubtaskStatus as dbUpdateSubtaskStatus,
  selectSubtaskRowById,
  selectSubtasksForTask,
  insertNote,
  selectNotesForTask,
  insertTag,
  selectTags,
  selectTagById,
  selectTagByName,
  insertTaskTag,
  deleteTaskTag,
  selectTagsForTask,
  selectChangeLogForTask,
  selectUserById,
  rowToTaskScalars,
  BASE_COLUMNS,
} from '../db/index.js';
import type { DbConnection, TaskRow } from '../db/index.js';
import {
  validationError,
  duplicateName,
  taskNotFound,
  columnNotFound,
  userNotFound,
  tagNotFound,
  subtaskNotFound,
  isValidTaskTitle,
  isValidSubtaskTitle,
  isValidNoteContent,
  isValidDescription,
  isValidCategory,
  normalizeTagName,
  isValidTagName,
} from '@kanban/domain';
import type {
  Assignee,
  BaseGroup,
  ChangeLogEntry,
  Column,
  Note,
  OperationContext,
  Subtask,
  SubtaskStatus,
  Tag,
  Task,
} from '@kanban/domain';
import { TaskStoreBase } from './taskStoreBase.js';

/** Scalar fields of a Task (relations are merged in separately). */
type TaskScalars = Omit<Task, 'subtasks' | 'notes' | 'tags'>;

/** Input accepted by {@link TaskStore.createTask}. */
export interface CreateTaskInput {
  /** Required title; 1..200 chars after trim (Req 2.1, 2.4). */
  title: string;
  /** Optional description; <= 2000 chars, defaults to '' (Req 2.7). */
  description?: string;
  /** Optional category; <= 50 chars, defaults to '' (Req 2.7). */
  category?: string;
  /** Optional assignee user id; must exist when provided (Req 2.7, 6.3). */
  assigneeId?: string | null;
  /** Optional UI target Column; omitted preserves the legacy To Do default. */
  columnId?: string;
  /** Optional UI target Board; currently accepted for forward-compatible routing. */
  boardId?: string;
}

/** The three valid Base_Groups a Column may belong to (Req 17.2). */
const VALID_BASE_GROUPS: ReadonlySet<string> = new Set<BaseGroup>([
  'To Do',
  'Doing',
  'Done',
]);

/** The five valid Subtask_Status values (Req 14.4, 14.5). */
const VALID_SUBTASK_STATUSES: ReadonlySet<string> = new Set<SubtaskStatus>([
  'not done',
  'doing',
  'waiting for input',
  'done',
  'disabled',
]);

/** Column name bounds after trim (Req 17.2). */
const COLUMN_NAME_MIN = 1;
const COLUMN_NAME_MAX = 50;

/** Id of the base "To Do" column — default Status of a new Task (Req 2.1). */
const TODO_COLUMN_ID = BASE_COLUMNS.find((c) => c.baseGroup === 'To Do')!.id;
/** Id of the base "Done" column — target of completeTask (Req 4.1). */
const DONE_COLUMN_ID = BASE_COLUMNS.find((c) => c.baseGroup === 'Done')!.id;

function appendTimestampForColumn(rows: TaskRow[], columnId: string, fallback: string): string {
  const oldest = rows
    .filter((row) => row.status === columnId && row.archived === 0)
    .reduce<string | null>(
      (min, row) => (min === null || row.updated_at < min ? row.updated_at : min),
      null,
    );
  if (oldest === null) {
    return fallback;
  }
  return new Date(Date.parse(oldest) - 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/**
 * Concrete Task_Store. Construct with at least a connection pool (built from
 * Environment_Config); inject a deterministic clock / id generator / capturing
 * Sync emitter in tests via {@link TaskStoreOptions}.
 */
export class TaskStore extends TaskStoreBase {
  // -------------------------------------------------------------------------
  // Reads.
  // -------------------------------------------------------------------------

  /**
   * Returns all Columns ordered by `position` ascending with every field
   * (Req 17.4, Property 7). The three base Columns are always present because
   * they are seeded on startup and cannot be deleted (Req 17.1).
   */
  async listColumns(): Promise<Column[]> {
    return withConnection(this.pool, (conn) => selectColumns(conn));
  }

  /** Returns all Tags (Req 23.4). */
  async listTags(): Promise<Tag[]> {
    return withConnection(this.pool, (conn) => selectTags(conn));
  }

  /**
   * Returns a Task's Change_Log_Entry list ordered by recorded time descending
   * (newest first), per Req 22.3.
   */
  async getChangeLog(taskId: string): Promise<ChangeLogEntry[]> {
    return withConnection(this.pool, (conn) =>
      selectChangeLogForTask(conn, taskId),
    );
  }

  // -------------------------------------------------------------------------
  // Columns (task 8.2).
  // -------------------------------------------------------------------------

  /**
   * Creates a new Column at the end of the board (Req 17.2). Validates the name
   * (1..50 after trim, unique case-insensitively else DUPLICATE_NAME) and the
   * Base_Group; records a `column`/`create` audit entry; emits `column.created`.
   */
  async createColumn(
    name: string,
    baseGroup: BaseGroup,
    ctx: OperationContext,
  ): Promise<Column> {
    const validCtx = this.assertContext(ctx);
    const trimmed = name.trim();
    if (trimmed.length < COLUMN_NAME_MIN || trimmed.length > COLUMN_NAME_MAX) {
      throw validationError(
        'Tên Column phải dài từ 1 đến 50 ký tự sau khi loại bỏ khoảng trắng',
        'name',
      );
    }
    if (!VALID_BASE_GROUPS.has(baseGroup as string)) {
      throw validationError(
        'Base_Group phải thuộc tập {"To Do", "Doing", "Done"}',
        'baseGroup',
      );
    }

    return this.runWrite(validCtx, async (conn, recorder) => {
      const columns = await selectColumns(conn);
      const lowered = trimmed.toLowerCase();
      const clash = columns.some((c) => c.name.trim().toLowerCase() === lowered);
      if (clash) {
        throw duplicateName(`Tên Column đã tồn tại: ${trimmed}`, 'name');
      }
      const maxPosition = columns.reduce(
        (max, c) => (c.position > max ? c.position : max),
        -1,
      );
      const column: Column = {
        id: this.newId(),
        name: trimmed,
        position: maxPosition + 1,
        baseGroup,
      };
      await insertColumn(conn, column);
      await recorder.record({
        entityType: 'column',
        entityId: column.id,
        operationType: 'create',
      });
      return {
        value: column,
        events: [
          { type: 'column.created', entityId: column.id, entity: column },
        ],
      };
    });
  }

  // -------------------------------------------------------------------------
  // Task creation (task 8.4).
  // -------------------------------------------------------------------------

  /**
   * Creates a Task with the documented defaults (Req 2.1, 2.2, 2.3, 2.7, 21.4):
   * unique id, Status = base "To Do" column, `archived=false`, Creator = the
   * context Actor, `createdAt === updatedAt`, and unsupplied optional fields
   * defaulted (description='', category='', assignee=null). A provided
   * `assigneeId` must reference an existing user (else USER_NOT_FOUND).
   */
  async createTask(
    input: CreateTaskInput,
    ctx: OperationContext,
  ): Promise<Task> {
    const validCtx = this.assertContext(ctx);

    if (!isValidTaskTitle(input.title)) {
      throw validationError(
        'Tiêu đề Task phải dài từ 1 đến 200 ký tự sau khi loại bỏ khoảng trắng',
        'title',
      );
    }
    const description = input.description ?? '';
    if (!isValidDescription(description)) {
      throw validationError('Mô tả không được vượt quá 2000 ký tự', 'description');
    }
    const category = input.category ?? '';
    if (!isValidCategory(category)) {
      throw validationError('Nhãn phân loại không được vượt quá 50 ký tự', 'category');
    }

    return this.runWrite(validCtx, async (conn, recorder) => {
      let assignee: Assignee | null = null;
      if (input.assigneeId !== undefined && input.assigneeId !== null) {
        const user = await selectUserById(conn, input.assigneeId);
        if (user === undefined) {
          throw userNotFound(input.assigneeId);
        }
        assignee = { id: user.id, displayName: user.displayName };
      }

      const targetColumnId = input.columnId ?? TODO_COLUMN_ID;
      if (input.columnId !== undefined) {
        const target = await selectColumnById(conn, input.columnId);
        if (target === undefined) {
          throw columnNotFound(input.columnId);
        }
      }

      const timestamp = this.now();
      const createdAt =
        input.columnId === undefined
          ? timestamp
          : appendTimestampForColumn(await selectTaskRows(conn, { includeArchived: true }), targetColumnId, timestamp);
      const scalars: TaskScalars = {
        id: this.newId(),
        title: input.title,
        description,
        category,
        assignee,
        creator: {
          id: validCtx.actor.id,
          displayName: validCtx.actor.displayName,
          type: validCtx.actor.type,
        },
        status: targetColumnId,
        archived: false,
        createdAt,
        updatedAt: createdAt,
      };
      await insertTask(conn, scalars);
      await recorder.record({
        entityType: 'task',
        entityId: scalars.id,
        operationType: 'create',
      });
      const task: Task = { ...scalars, subtasks: [], notes: [], tags: [] };
      return {
        value: task,
        events: [{ type: 'task.created', entityId: task.id, entity: task }],
      };
    });
  }

  // -------------------------------------------------------------------------
  // Task lifecycle (task 8.6).
  // -------------------------------------------------------------------------

  /**
   * Moves a Task to another Column (Req 3.2, 3.3, 3.7, 17.6, 17.7, 17.8). The
   * Task is checked first (TASK_NOT_FOUND) BEFORE the target Column (Req 17.7).
   * Moving to the Task's current Column is an idempotent no-op that performs no
   * write and leaves `updatedAt` unchanged (Req 3.7, 10.3). Otherwise the
   * target Column must exist (else COLUMN_NOT_FOUND); on success Status and
   * `updatedAt` change, a `move` audit entry is recorded and `task.updated` is
   * emitted.
   */
  async moveTask(
    taskId: string,
    columnId: string,
    ctx: OperationContext,
  ): Promise<Task> {
    const validCtx = this.assertContext(ctx);

    const row = await this.loadTaskRowOrThrow(taskId);
    const scalars = rowToTaskScalars(row);

    // Idempotent move to the same Column: no write, no updatedAt change.
    if (scalars.status === columnId) {
      return withConnection(this.pool, (conn) =>
        this.assembleTaskFromRow(conn, row),
      );
    }

    return this.runWrite(validCtx, async (conn, recorder) => {
      const target = await selectColumnById(conn, columnId);
      if (target === undefined) {
        throw columnNotFound(columnId);
      }
      const previousStatus = scalars.status;
      await updateTask(conn, {
        ...scalars,
        status: columnId,
        updatedAt: this.now(),
      });
      await recorder.record({
        entityType: 'task',
        entityId: taskId,
        operationType: 'move',
        field: 'status',
        oldValue: previousStatus,
        newValue: columnId,
      });
      const task = await this.assembleTask(conn, taskId);
      return {
        value: task,
        events: [{ type: 'task.updated', entityId: taskId, entity: task }],
      };
    });
  }

  /**
   * Marks a Task complete by setting its Status to the base "Done" Column
   * (Req 4.1, 4.2, 4.5, 10.2). Idempotent: a Task already in "Done" is returned
   * unchanged with no write and no `updatedAt` change.
   */
  async completeTask(taskId: string, ctx: OperationContext): Promise<Task> {
    const validCtx = this.assertContext(ctx);

    const row = await this.loadTaskRowOrThrow(taskId);
    const scalars = rowToTaskScalars(row);

    if (scalars.status === DONE_COLUMN_ID) {
      return withConnection(this.pool, (conn) =>
        this.assembleTaskFromRow(conn, row),
      );
    }

    return this.runWrite(validCtx, async (conn, recorder) => {
      const previousStatus = scalars.status;
      await updateTask(conn, {
        ...scalars,
        status: DONE_COLUMN_ID,
        updatedAt: this.now(),
      });
      await recorder.record({
        entityType: 'task',
        entityId: taskId,
        operationType: 'complete',
        field: 'status',
        oldValue: previousStatus,
        newValue: DONE_COLUMN_ID,
      });
      const task = await this.assembleTask(conn, taskId);
      return {
        value: task,
        events: [{ type: 'task.updated', entityId: taskId, entity: task }],
      };
    });
  }

  /**
   * Archives a Task by setting `archived=true`, preserving every other field
   * (Req 5.1, 5.5, 5.7, 10.1). Idempotent: an already-archived Task is returned
   * unchanged with no write and no `updatedAt` change. Emits `task.archived`.
   */
  async archiveTask(taskId: string, ctx: OperationContext): Promise<Task> {
    const validCtx = this.assertContext(ctx);

    const row = await this.loadTaskRowOrThrow(taskId);
    const scalars = rowToTaskScalars(row);

    if (scalars.archived) {
      return withConnection(this.pool, (conn) =>
        this.assembleTaskFromRow(conn, row),
      );
    }

    return this.runWrite(validCtx, async (conn, recorder) => {
      await updateTask(conn, {
        ...scalars,
        archived: true,
        updatedAt: this.now(),
      });
      await recorder.record({
        entityType: 'task',
        entityId: taskId,
        operationType: 'archive',
        field: 'archived',
        oldValue: 'false',
        newValue: 'true',
      });
      const task = await this.assembleTask(conn, taskId);
      return {
        value: task,
        events: [{ type: 'task.archived', entityId: taskId, entity: task }],
      };
    });
  }

  // -------------------------------------------------------------------------
  // Assignment (task 8.11).
  // -------------------------------------------------------------------------

  /**
   * Assigns (or clears, when `assigneeId === null`) a Task's assignee
   * (Req 6.1, 6.3, 6.4, 6.5). The Task is checked first (TASK_NOT_FOUND); a
   * non-null `assigneeId` must reference an existing user (else USER_NOT_FOUND),
   * leaving the current assignee untouched. On success `updatedAt` is bumped, an
   * `assign` audit entry is recorded and `task.updated` is emitted.
   */
  async assignTask(
    taskId: string,
    assigneeId: string | null,
    ctx: OperationContext,
  ): Promise<Task> {
    const validCtx = this.assertContext(ctx);

    const row = await this.loadTaskRowOrThrow(taskId);
    const scalars = rowToTaskScalars(row);

    return this.runWrite(validCtx, async (conn, recorder) => {
      let assignee: Assignee | null = null;
      if (assigneeId !== null) {
        const user = await selectUserById(conn, assigneeId);
        if (user === undefined) {
          throw userNotFound(assigneeId);
        }
        assignee = { id: user.id, displayName: user.displayName };
      }
      const previousAssigneeId = scalars.assignee?.id ?? null;
      await updateTask(conn, { ...scalars, assignee, updatedAt: this.now() });
      await recorder.record({
        entityType: 'task',
        entityId: taskId,
        operationType: 'assign',
        field: 'assignee',
        oldValue: previousAssigneeId,
        newValue: assigneeId,
      });
      const task = await this.assembleTask(conn, taskId);
      return {
        value: task,
        events: [{ type: 'task.updated', entityId: taskId, entity: task }],
      };
    });
  }

  // -------------------------------------------------------------------------
  // Subtasks (task 9.1).
  // -------------------------------------------------------------------------

  /**
   * Creates a Subtask under an existing Task (Req 14.1). The Task must exist
   * (TASK_NOT_FOUND); the title must be valid (1..200 after trim, else
   * VALIDATION_ERROR). The new Subtask gets a unique id, default status
   * `not done`, and a position after the last existing Subtask. The parent
   * Task's `updatedAt` is bumped, a `subtask`/`create` audit entry is recorded,
   * and `task.updated` is emitted with the full parent Task. Returns the
   * created Subtask.
   */
  async createSubtask(
    taskId: string,
    title: string,
    ctx: OperationContext,
  ): Promise<Subtask> {
    const validCtx = this.assertContext(ctx);
    if (!isValidSubtaskTitle(title)) {
      throw validationError(
        'Tiêu đề công việc con phải dài từ 1 đến 200 ký tự sau khi loại bỏ khoảng trắng',
        'title',
      );
    }

    return this.runWrite(validCtx, async (conn, recorder) => {
      const row = await selectTaskRowById(conn, taskId);
      if (row === undefined) {
        throw taskNotFound(taskId);
      }
      const existing = await selectSubtasksForTask(conn, taskId);
      const subtask: Subtask = {
        id: this.newId(),
        title,
        status: 'not done',
      };
      await insertSubtask(conn, taskId, subtask, existing.length);
      await updateTask(conn, {
        ...rowToTaskScalars(row),
        updatedAt: this.now(),
      });
      await recorder.record({
        entityType: 'subtask',
        entityId: subtask.id,
        operationType: 'create',
      });
      const task = await this.assembleTask(conn, taskId);
      return {
        value: subtask,
        events: [{ type: 'task.updated', entityId: taskId, entity: task }],
      };
    });
  }

  /**
   * Updates a Subtask's status to one of the five valid values (Req 14.4-14.8,
   * 14.10, 14.11). The Task and Subtask must both exist (TASK_NOT_FOUND /
   * SUBTASK_NOT_FOUND); a value outside the valid set is rejected with
   * VALIDATION_ERROR leaving the current status unchanged. No other Subtask is
   * touched (Req 14.10). The parent Task's `updatedAt` is bumped, a
   * `subtask`/`status` audit entry is recorded, and `task.updated` is emitted.
   * Returns the full parent Task.
   */
  async updateSubtaskStatus(
    taskId: string,
    subtaskId: string,
    status: SubtaskStatus,
    ctx: OperationContext,
  ): Promise<Task> {
    const validCtx = this.assertContext(ctx);
    if (!VALID_SUBTASK_STATUSES.has(status as string)) {
      throw validationError(
        'Subtask_Status phải thuộc tập {"not done", "doing", "waiting for input", "done", "disabled"}',
        'status',
      );
    }

    return this.runWrite(validCtx, async (conn, recorder) => {
      const row = await selectTaskRowById(conn, taskId);
      if (row === undefined) {
        throw taskNotFound(taskId);
      }
      const subtaskRow = await selectSubtaskRowById(conn, subtaskId);
      if (subtaskRow === undefined || subtaskRow.task_id !== taskId) {
        throw subtaskNotFound(subtaskId);
      }
      const previousStatus = subtaskRow.status;
      await dbUpdateSubtaskStatus(conn, subtaskId, status);
      await updateTask(conn, {
        ...rowToTaskScalars(row),
        updatedAt: this.now(),
      });
      await recorder.record({
        entityType: 'subtask',
        entityId: subtaskId,
        operationType: 'status',
        field: 'status',
        oldValue: previousStatus,
        newValue: status,
      });
      const task = await this.assembleTask(conn, taskId);
      return {
        value: task,
        events: [{ type: 'task.updated', entityId: taskId, entity: task }],
      };
    });
  }

  // -------------------------------------------------------------------------
  // Notes (task 9.3).
  // -------------------------------------------------------------------------

  /**
   * Adds a Note to an existing Task (Req 13.4, 13.5). The Task must exist
   * (TASK_NOT_FOUND); content must be valid (1..2000 after trim, else
   * VALIDATION_ERROR). The Note records the context Actor as author and the
   * current time. The parent Task's `updatedAt` is bumped, a `note`/`create`
   * audit entry is recorded, and `task.updated` is emitted. Returns the Note.
   */
  async addNote(
    taskId: string,
    content: string,
    ctx: OperationContext,
  ): Promise<Note> {
    const validCtx = this.assertContext(ctx);
    if (!isValidNoteContent(content)) {
      throw validationError(
        'Nội dung ghi chú phải dài từ 1 đến 2000 ký tự sau khi loại bỏ khoảng trắng',
        'content',
      );
    }

    return this.runWrite(validCtx, async (conn, recorder) => {
      const row = await selectTaskRowById(conn, taskId);
      if (row === undefined) {
        throw taskNotFound(taskId);
      }
      const note: Note = {
        id: this.newId(),
        content,
        authorId: validCtx.actor.id,
        authorName: validCtx.actor.displayName,
        createdAt: this.now(),
      };
      await insertNote(conn, taskId, note);
      await updateTask(conn, {
        ...rowToTaskScalars(row),
        updatedAt: this.now(),
      });
      await recorder.record({
        entityType: 'note',
        entityId: note.id,
        operationType: 'create',
      });
      const task = await this.assembleTask(conn, taskId);
      return {
        value: note,
        events: [{ type: 'task.updated', entityId: taskId, entity: task }],
      };
    });
  }

  // -------------------------------------------------------------------------
  // Tags (task 9.4).
  // -------------------------------------------------------------------------

  /**
   * Creates a Tag (Req 23.2, 23.3). The name must be valid (1..30 after trim,
   * else VALIDATION_ERROR); it is normalized (trim + lowercase) and must be
   * unique by normalized name (else DUPLICATE_NAME). The normalized name is
   * stored. Records a `tag`/`create` audit entry; emits `tag.created`.
   */
  async createTag(name: string, ctx: OperationContext): Promise<Tag> {
    const validCtx = this.assertContext(ctx);
    if (!isValidTagName(name)) {
      throw validationError(
        'Tên nhãn phải dài từ 1 đến 30 ký tự sau khi loại bỏ khoảng trắng',
        'name',
      );
    }
    const normalized = normalizeTagName(name);

    return this.runWrite(validCtx, async (conn, recorder) => {
      const existing = await selectTagByName(conn, normalized);
      if (existing !== undefined) {
        throw duplicateName(`Tên nhãn đã tồn tại: ${normalized}`, 'name');
      }
      const tag: Tag = { id: this.newId(), name: normalized };
      await insertTag(conn, tag);
      await recorder.record({
        entityType: 'tag',
        entityId: tag.id,
        operationType: 'create',
      });
      return {
        value: tag,
        events: [{ type: 'tag.created', entityId: tag.id, entity: tag }],
      };
    });
  }

  /**
   * Links a Tag to a Task (Req 23.5, 23.6, 23.8, 23.9). Both the Task
   * (TASK_NOT_FOUND) and Tag (TAG_NOT_FOUND) must exist. Idempotent: if the Tag
   * is already linked, the Task is returned unchanged with no `updatedAt` bump,
   * no audit entry and no event (Req 23.6). When newly added, the link is
   * created, `updatedAt` is bumped, a `task`/`tag_add` audit entry is recorded,
   * and `task.updated` is emitted. Returns the full Task.
   */
  async addTagToTask(
    taskId: string,
    tagId: string,
    ctx: OperationContext,
  ): Promise<Task> {
    const validCtx = this.assertContext(ctx);

    return this.runWrite(validCtx, async (conn, recorder) => {
      const row = await selectTaskRowById(conn, taskId);
      if (row === undefined) {
        throw taskNotFound(taskId);
      }
      const tag = await selectTagById(conn, tagId);
      if (tag === undefined) {
        throw tagNotFound(tagId);
      }
      const currentTags = await selectTagsForTask(conn, taskId);
      const alreadyLinked = currentTags.some((t) => t.id === tagId);
      if (alreadyLinked) {
        // Idempotent re-add: no duplicate, no change (Req 23.6).
        const task = await this.assembleTaskFromRow(conn, row);
        return { value: task };
      }

      await insertTaskTag(conn, taskId, tagId);
      await updateTask(conn, {
        ...rowToTaskScalars(row),
        updatedAt: this.now(),
      });
      await recorder.record({
        entityType: 'task',
        entityId: taskId,
        operationType: 'tag_add',
        field: 'tags',
        newValue: tagId,
      });
      const task = await this.assembleTask(conn, taskId);
      return {
        value: task,
        events: [{ type: 'task.updated', entityId: taskId, entity: task }],
      };
    });
  }

  /**
   * Removes a Tag link from a Task (Req 23.7, 23.8, 23.9). The Task
   * (TASK_NOT_FOUND) and Tag (TAG_NOT_FOUND) must exist; removing a link that is
   * absent is not an error. `updatedAt` is bumped, a `task`/`tag_remove` audit
   * entry is recorded, and `task.updated` is emitted. Returns the full Task.
   */
  async removeTagFromTask(
    taskId: string,
    tagId: string,
    ctx: OperationContext,
  ): Promise<Task> {
    const validCtx = this.assertContext(ctx);

    return this.runWrite(validCtx, async (conn, recorder) => {
      const row = await selectTaskRowById(conn, taskId);
      if (row === undefined) {
        throw taskNotFound(taskId);
      }
      const tag = await selectTagById(conn, tagId);
      if (tag === undefined) {
        throw tagNotFound(tagId);
      }
      await deleteTaskTag(conn, taskId, tagId);
      await updateTask(conn, {
        ...rowToTaskScalars(row),
        updatedAt: this.now(),
      });
      await recorder.record({
        entityType: 'task',
        entityId: taskId,
        operationType: 'tag_remove',
        field: 'tags',
        oldValue: tagId,
      });
      const task = await this.assembleTask(conn, taskId);
      return {
        value: task,
        events: [{ type: 'task.updated', entityId: taskId, entity: task }],
      };
    });
  }

  // -------------------------------------------------------------------------
  // Internal helpers.
  // -------------------------------------------------------------------------

  /**
   * Reads a Task's scalar row, throwing TASK_NOT_FOUND when absent. Used by the
   * lifecycle/assign methods to enforce the "check Task exists first" ordering
   * (Req 17.7) before any further work.
   */
  private async loadTaskRowOrThrow(taskId: string): Promise<TaskRow> {
    const row = await withConnection(this.pool, (conn) =>
      selectTaskRowById(conn, taskId),
    );
    if (row === undefined) {
      throw taskNotFound(taskId);
    }
    return row;
  }

  /**
   * Assembles a complete domain {@link Task} (scalars + subtasks + notes +
   * tags) for the given id on the supplied connection. Throws TASK_NOT_FOUND if
   * the Task disappeared.
   */
  private async assembleTask(conn: DbConnection, taskId: string): Promise<Task> {
    const row = await selectTaskRowById(conn, taskId);
    if (row === undefined) {
      throw taskNotFound(taskId);
    }
    return this.assembleTaskFromRow(conn, row);
  }

  /**
   * Assembles a complete domain {@link Task} from an already-loaded scalar row,
   * loading its relations on the supplied connection. Relation reads run
   * sequentially because a single DB connection cannot multiplex queries.
   */
  private async assembleTaskFromRow(
    conn: DbConnection,
    row: TaskRow,
  ): Promise<Task> {
    const scalars = rowToTaskScalars(row);
    const subtasks = await selectSubtasksForTask(conn, row.id);
    const notes = await selectNotesForTask(conn, row.id);
    const tags = await selectTagsForTask(conn, row.id);
    return { ...scalars, subtasks, notes, tags };
  }
}
