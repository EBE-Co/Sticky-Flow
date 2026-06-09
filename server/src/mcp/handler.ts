// @kanban/server — MCP_Server call-handling pipeline (Task 12.3).
//
// Implements the `tools/call` handling flow from design.md ("Luồng xác thực AI
// Agent qua MCP") wiring the static MCP_Tool catalog (`tools.ts`) to the
// Task_Store business surface:
//
//   authenticate (Req 7.8/7.9) → match tool name (Req 7.7) → validate args
//   against the tool's inputSchema, naming every offending field and executing
//   NOTHING on failure (Req 7.3, 7.5) → execute via Task_Store with
//   origin='MCP' (Req 7.4) → return { entityId, entityState } for the affected
//   entity (Req 7.6). Read tools (list_columns, list_tags) return the listing.
//
// The dispatcher depends only on small structural interfaces — an
// {@link McpAuthenticator} (satisfied by Auth_Service) and an
// {@link McpTaskStore} (satisfied by Task_Store) — so it is fully decoupled
// from the transport (the @modelcontextprotocol/sdk server) and the data tier,
// and is trivial to unit-test with fakes. Task 13.1 (server startup) and the
// MCP SDK server adapter both consume {@link createMcpToolDispatcher}.

import { toolNotFound, validationError, projectNotFound } from '@kanban/domain';
import type {
  BaseGroup,
  Column,
  Note,
  OperationContext,
  Subtask,
  SubtaskStatus,
  Tag,
  Task,
} from '@kanban/domain';
import { assertValidContext } from '../store/index.js';
import type { CreateTaskInput } from '../store/index.js';
import { getMcpTool } from './tools.js';
import {
  validateToolArguments,
  type FieldValidationError,
} from './schemaValidation.js';

/**
 * Minimal authentication surface the dispatcher needs. Satisfied by
 * Auth_Service's `authenticateAgent`, which verifies the MCP credential and
 * returns an {@link OperationContext} with `origin='MCP'` (Req 7.8, 7.9).
 */
export interface McpAuthenticator {
  authenticateAgent(credentials: string): Promise<OperationContext>;
}

/**
 * The Task_Store methods the dispatcher invokes. A structural subset of the
 * concrete `TaskStore`, declared here so the dispatcher stays decoupled and so
 * unit tests can supply a fake with `vi.fn()` methods.
 */
export interface McpTaskStore {
  listColumns(): Promise<Column[]>;
  listTags(): Promise<Tag[]>;
  createTask(input: CreateTaskInput, ctx: OperationContext): Promise<Task>;
  assignTask(
    taskId: string,
    assigneeId: string | null,
    ctx: OperationContext,
  ): Promise<Task>;
  moveTask(
    taskId: string,
    columnId: string,
    ctx: OperationContext,
  ): Promise<Task>;
  completeTask(taskId: string, ctx: OperationContext): Promise<Task>;
  archiveTask(taskId: string, ctx: OperationContext): Promise<Task>;
  createColumn(
    name: string,
    baseGroup: BaseGroup,
    ctx: OperationContext,
  ): Promise<Column>;
  createSubtask(
    taskId: string,
    title: string,
    ctx: OperationContext,
  ): Promise<Subtask>;
  updateSubtaskStatus(
    taskId: string,
    subtaskId: string,
    status: SubtaskStatus,
    ctx: OperationContext,
  ): Promise<Task>;
  addNote(
    taskId: string,
    content: string,
    ctx: OperationContext,
  ): Promise<Note>;
  createTag(name: string, ctx: OperationContext): Promise<Tag>;
  addTagToTask(
    taskId: string,
    tagId: string,
    ctx: OperationContext,
  ): Promise<Task>;
  removeTagFromTask(
    taskId: string,
    tagId: string,
    ctx: OperationContext,
  ): Promise<Task>;
}

/**
 * Result of a successful mutating tool call: the affected entity's id and its
 * post-operation state (Req 7.6).
 */
export interface McpEntityResult {
  readonly kind: 'entity';
  /** Identifier of the affected entity. */
  readonly entityId: string;
  /** Post-operation state of the affected entity. */
  readonly entityState: unknown;
}

/** Result of a successful read tool call (list_columns, list_tags). */
export interface McpListResult {
  readonly kind: 'list';
  /** The listed entities. */
  readonly entities: readonly unknown[];
}

/** What {@link McpToolDispatcher.dispatch} resolves to on success. */
export type McpToolCallResult = McpEntityResult | McpListResult;

/** A single `tools/call` request: credential + tool name + raw arguments. */
export interface McpToolCallRequest {
  /** The MCP credential presented by the AI_Agent. */
  readonly credentials: string;
  /** The tool name from `tools/call`. */
  readonly name: string;
  /** The raw argument object from `tools/call` (validated before use). */
  readonly args?: unknown;
}

/** Dependencies for {@link createMcpToolDispatcher}. */
export interface McpToolDispatcherDeps {
  /** Task_Store business surface (origin='MCP' writes go through here). */
  readonly store: McpTaskStore;
  /** Auth_Service used to verify the agent credential (Req 7.8, 7.9). */
  readonly authService: McpAuthenticator;
}

/** The MCP call-handling surface consumed by the SDK server / startup wiring. */
export interface McpToolDispatcher {
  /**
   * Verifies the agent credential and returns the resulting MCP
   * {@link OperationContext}. Throws `AUTH_FAILED` when the credential is
   * missing/invalid (Req 7.8, 7.9). MUST succeed before any tool runs.
   */
  authenticate(credentials: string): Promise<OperationContext>;
  /**
   * Matches `name` against the catalog, validates `args` against the tool's
   * schema, then executes the operation via Task_Store using `ctx`
   * (origin='MCP'). The `ctx` MUST be a valid, authenticated context (e.g. from
   * {@link authenticate}); an invalid/absent context is rejected with
   * `AUTH_FAILED` before any name matching or execution (Req 7.7, 7.3, 7.5,
   * 7.4, 7.6).
   */
  dispatch(
    name: string,
    args: unknown,
    ctx: OperationContext,
  ): Promise<McpToolCallResult>;
  /**
   * Convenience end-to-end handler: authenticate then dispatch. A failed
   * authentication rejects with `AUTH_FAILED` and executes nothing.
   */
  callTool(request: McpToolCallRequest): Promise<McpToolCallResult>;
}

/** Builds an {@link McpEntityResult} for a mutating tool. */
function entity(entityId: string, entityState: unknown): McpEntityResult {
  return { kind: 'entity', entityId, entityState };
}

/** Response detail level for Task-returning tools. */
type Verbosity = 'summary' | 'full';

/**
 * Compact, context-complete projection of a Task for `verbosity: 'summary'`.
 *
 * Preserves everything an agent needs to keep reasoning and acting after a
 * mutation — the task identity, its current column, progress, and every child
 * reference (subtask ids/titles/statuses, tag ids/names) — plus a short
 * preview of the latest note. It deliberately omits only verbose, derivable, or
 * agent-already-known fields: full note bodies, per-entity timestamps, the
 * creator object, and the long description. This typically cuts the response
 * size roughly in half without losing operational context.
 */
function summarizeTask(task: Task): unknown {
  const total = task.subtasks.length;
  const done = task.subtasks.filter((s) => s.status === 'done').length;
  const lastNote =
    task.notes.length > 0 ? task.notes[task.notes.length - 1] : null;
  return {
    id: task.id,
    title: task.title,
    columnId: task.status,
    archived: task.archived,
    category: task.category,
    assigneeId: task.assignee?.id ?? null,
    progress: { done, total },
    subtasks: task.subtasks.map((s) => ({
      id: s.id,
      title: s.title,
      status: s.status,
    })),
    tags: task.tags.map((t) => ({ id: t.id, name: t.name })),
    notes: {
      count: task.notes.length,
      latest:
        lastNote === null
          ? null
          : {
              authorName: lastNote.authorName,
              preview:
                lastNote.content.length > 80
                  ? `${lastNote.content.slice(0, 80)}…`
                  : lastNote.content,
            },
    },
  };
}

/**
 * Builds an entity result for a Task, returning either the full object or the
 * compact {@link summarizeTask} projection depending on `verbosity`.
 */
function taskEntity(task: Task, verbosity: Verbosity): McpEntityResult {
  return entity(task.id, verbosity === 'summary' ? summarizeTask(task) : task);
}

/** Builds an {@link McpListResult} for a read tool. */
function list(entities: readonly unknown[]): McpListResult {
  return { kind: 'list', entities };
}

/**
 * Turns the collected per-field validation failures into a single
 * `VALIDATION_ERROR` whose message NAMES every offending field (Req 7.5). The
 * first offending field is also attached as `field` for callers/edges that
 * surface a single field.
 */
function toValidationError(errors: readonly FieldValidationError[]): Error {
  const named = errors
    .map((e) => e.field)
    .filter((f) => f.length > 0);
  const detail = errors.map((e) => e.message).join('; ');
  const fieldList = named.length > 0 ? ` (${named.join(', ')})` : '';
  return validationError(`Tham số không hợp lệ${fieldList}: ${detail}`, named[0]);
}

/**
 * Resolves the target project for an MCP `create_task` call (Bug 1).
 *
 * Unlike the REST/UI create path — which always carries a board/project
 * context — the MCP path historically created an unscoped task with no project
 * gating. The fix requires a project to be resolvable BEFORE any write:
 *
 *   1. an explicit `projectId` argument on the call, if present and non-blank;
 *   2. otherwise the authenticated context's `projectScope`, populated from the
 *      MCP token's `scope.projectIds` by the transport.
 *
 * Returns the resolved project id, or `null` when none resolves. The dispatcher
 * rejects a `null` result with `PROJECT_NOT_FOUND` so no task row and no
 * Change_Log_Entry are ever written.
 */
function resolveCreateTaskProject(
  args: Record<string, unknown>,
  ctx: OperationContext,
): string | null {
  const explicit = args.projectId;
  if (typeof explicit === 'string' && explicit.trim().length > 0) {
    return explicit;
  }
  const scope = ctx.projectScope;
  if (scope !== undefined) {
    const resolved = scope.find((id) => typeof id === 'string' && id.trim().length > 0);
    if (resolved !== undefined) {
      return resolved;
    }
  }
  return null;
}

/**
 * Creates the MCP_Tool dispatcher. The returned object exposes
 * `authenticate`, `dispatch`, and an end-to-end `callTool` so the MCP SDK
 * server can wire the pieces as it prefers while keeping the pipeline order
 * (auth → match → validate → execute) centralized here.
 */
export function createMcpToolDispatcher(
  deps: McpToolDispatcherDeps,
): McpToolDispatcher {
  const { store, authService } = deps;

  async function dispatch(
    name: string,
    args: unknown,
    ctx: OperationContext,
  ): Promise<McpToolCallResult> {
    // Authentication-first: a missing/invalid context means the call is
    // unauthenticated; reject with AUTH_FAILED before matching or executing
    // anything (Req 7.8, 7.9). This guards direct dispatch callers too.
    const validCtx = assertValidContext(ctx);

    // Tool-name match: an unknown name is rejected with TOOL_NOT_FOUND and
    // executes nothing (Req 7.7).
    const tool = getMcpTool(name);
    if (tool === undefined) {
      throw toolNotFound(name);
    }

    // Parameter validation: on ANY violation do not execute, do not mutate
    // Task_Store, and name each invalid field (Req 7.3, 7.5).
    const outcome = validateToolArguments(tool.inputSchema, args);
    if (!outcome.valid) {
      throw toValidationError(outcome.errors);
    }

    // All arguments conform to the schema; dispatch to the matching Task_Store
    // method with origin='MCP' (Req 7.4) and return the affected entity's id +
    // post-operation state (Req 7.6). Read tools return the listing.
    const a = (args ?? {}) as Record<string, unknown>;
    const verbosity: Verbosity = a.verbosity === 'summary' ? 'summary' : 'full';

    switch (name) {
      case 'create_task': {
        // Bug 1 — project gate. The MCP create path must resolve an existing
        // project (from the token scope and/or an explicit project argument)
        // before any write. When none resolves, reject with PROJECT_NOT_FOUND
        // BEFORE calling Task_Store so no task row and no Change_Log_Entry are
        // written. The REST/UI create path is unaffected (it does not go
        // through this dispatcher).
        const projectId = resolveCreateTaskProject(a, validCtx);
        if (projectId === null) {
          throw projectNotFound();
        }
        const task = await store.createTask(
          {
            title: a.title as string,
            description: a.description as string | undefined,
            category: a.category as string | undefined,
            assigneeId: a.assigneeId as string | undefined,
          },
          validCtx,
        );
        return taskEntity(task, verbosity);
      }
      case 'assign_task': {
        const task = await store.assignTask(
          a.taskId as string,
          a.assigneeId as string | null,
          validCtx,
        );
        return taskEntity(task, verbosity);
      }
      case 'move_task_to_column': {
        const task = await store.moveTask(
          a.taskId as string,
          a.columnId as string,
          validCtx,
        );
        return taskEntity(task, verbosity);
      }
      case 'complete_task': {
        const task = await store.completeTask(a.taskId as string, validCtx);
        return taskEntity(task, verbosity);
      }
      case 'archive_task': {
        const task = await store.archiveTask(a.taskId as string, validCtx);
        return taskEntity(task, verbosity);
      }
      case 'create_column': {
        const column = await store.createColumn(
          a.name as string,
          a.baseGroup as BaseGroup,
          validCtx,
        );
        return entity(column.id, column);
      }
      case 'list_columns': {
        const columns = await store.listColumns();
        return list(columns);
      }
      case 'create_subtask': {
        const subtask = await store.createSubtask(
          a.taskId as string,
          a.title as string,
          validCtx,
        );
        return entity(subtask.id, subtask);
      }
      case 'update_subtask_status': {
        const task = await store.updateSubtaskStatus(
          a.taskId as string,
          a.subtaskId as string,
          a.status as SubtaskStatus,
          validCtx,
        );
        return taskEntity(task, verbosity);
      }
      case 'add_note': {
        const note = await store.addNote(
          a.taskId as string,
          a.content as string,
          validCtx,
        );
        return entity(note.id, note);
      }
      case 'list_tags': {
        const tags = await store.listTags();
        return list(tags);
      }
      case 'create_tag': {
        const tag = await store.createTag(a.name as string, validCtx);
        return entity(tag.id, tag);
      }
      case 'add_tag_to_task': {
        const task = await store.addTagToTask(
          a.taskId as string,
          a.tagId as string,
          validCtx,
        );
        return taskEntity(task, verbosity);
      }
      case 'remove_tag_from_task': {
        const task = await store.removeTagFromTask(
          a.taskId as string,
          a.tagId as string,
          validCtx,
        );
        return taskEntity(task, verbosity);
      }
      default:
        // Unreachable: `getMcpTool` already guaranteed a known catalog name.
        // Kept exhaustive so adding a catalog entry without a dispatch case is
        // a visible TOOL_NOT_FOUND rather than a silent no-op.
        throw toolNotFound(name);
    }
  }

  async function authenticate(
    credentials: string,
  ): Promise<OperationContext> {
    return authService.authenticateAgent(credentials);
  }

  async function callTool(
    request: McpToolCallRequest,
  ): Promise<McpToolCallResult> {
    const ctx = await authenticate(request.credentials);
    return dispatch(request.name, request.args, ctx);
  }

  return { authenticate, dispatch, callTool };
}
