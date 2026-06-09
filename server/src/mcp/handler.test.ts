import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AppError, ErrorCode } from '@kanban/domain';
import type {
  Column,
  Note,
  OperationContext,
  Subtask,
  Tag,
  Task,
} from '@kanban/domain';
import {
  createMcpToolDispatcher,
  type McpAuthenticator,
  type McpTaskStore,
} from './handler.js';

// Unit tests for the MCP call-handling pipeline (Task 12.3): authenticate →
// match tool name → validate args → execute via Task_Store (origin='MCP') →
// return { entityId, entityState }. The dedicated param-validation property
// test (12.4) and the auth integration test (12.5) live elsewhere; these unit
// tests cover the wiring with a fake Task_Store + a fake Auth_Service.

/** A valid MCP OperationContext as returned by Auth_Service.authenticateAgent. */
const MCP_CTX: OperationContext = {
  actor: { id: 'agent', displayName: 'AI Agent', type: 'agent' },
  origin: 'MCP',
  // Token-scoped project(s) so the create_task project gate (Bug 1) resolves a
  // project; non-create tools forward this context unchanged.
  projectScope: ['project-1'],
};

/** Minimal fully-formed Task used as a store return value. */
function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: 'task-1',
    title: 'Demo',
    description: '',
    category: '',
    assignee: null,
    creator: { id: 'agent', displayName: 'AI Agent', type: 'agent' },
    status: 'col-todo',
    subtasks: [],
    notes: [],
    tags: [],
    archived: false,
    createdAt: '2024-01-01T00:00:00Z',
    updatedAt: '2024-01-01T00:00:00Z',
    ...overrides,
  };
}

/** Builds a fake Task_Store whose methods are all `vi.fn()` spies. */
function makeFakeStore(): McpTaskStore & {
  [K in keyof McpTaskStore]: ReturnType<typeof vi.fn>;
} {
  const task = makeTask();
  const column: Column = {
    id: 'col-x',
    name: 'Extra',
    position: 3,
    baseGroup: 'Doing',
  };
  const subtask: Subtask = { id: 'sub-1', title: 'Sub', status: 'not done' };
  const note: Note = {
    id: 'note-1',
    content: 'Hi',
    authorId: 'agent',
    authorName: 'AI Agent',
    createdAt: '2024-01-01T00:00:00Z',
  };
  const tag: Tag = { id: 'tag-1', name: 'bug' };

  return {
    listColumns: vi.fn(async () => [column]),
    listTags: vi.fn(async () => [tag]),
    createTask: vi.fn(async () => task),
    assignTask: vi.fn(async () => task),
    moveTask: vi.fn(async () => task),
    completeTask: vi.fn(async () => task),
    archiveTask: vi.fn(async () => task),
    createColumn: vi.fn(async () => column),
    createSubtask: vi.fn(async () => subtask),
    updateSubtaskStatus: vi.fn(async () => task),
    addNote: vi.fn(async () => note),
    createTag: vi.fn(async () => tag),
    addTagToTask: vi.fn(async () => task),
    removeTagFromTask: vi.fn(async () => task),
  } as never;
}

/** Builds a fake authenticator that accepts only the token 'secret'. */
function makeFakeAuth(): McpAuthenticator & {
  authenticateAgent: ReturnType<typeof vi.fn>;
} {
  return {
    authenticateAgent: vi.fn(async (credentials: string) => {
      if (credentials !== 'secret') {
        throw new AppError(ErrorCode.AUTH_FAILED, 'Xác thực Agent thất bại.');
      }
      return MCP_CTX;
    }),
  };
}

/** Asserts every store method spy was never invoked (nothing executed). */
function expectNoStoreCalls(store: ReturnType<typeof makeFakeStore>): void {
  for (const fn of Object.values(store)) {
    expect(fn).not.toHaveBeenCalled();
  }
}

describe('createMcpToolDispatcher — authentication-first (Req 7.8, 7.9)', () => {
  let store: ReturnType<typeof makeFakeStore>;
  let auth: ReturnType<typeof makeFakeAuth>;

  beforeEach(() => {
    store = makeFakeStore();
    auth = makeFakeAuth();
  });

  it('rejects an unauthenticated callTool with AUTH_FAILED and executes nothing', async () => {
    const dispatcher = createMcpToolDispatcher({ store, authService: auth });

    await expect(
      dispatcher.callTool({
        credentials: 'wrong-token',
        name: 'complete_task',
        args: { taskId: 'task-1' },
      }),
    ).rejects.toMatchObject({ code: ErrorCode.AUTH_FAILED });

    expect(auth.authenticateAgent).toHaveBeenCalledWith('wrong-token');
    expectNoStoreCalls(store);
  });

  it('authenticate() returns the MCP OperationContext for a valid credential', async () => {
    const dispatcher = createMcpToolDispatcher({ store, authService: auth });
    const ctx = await dispatcher.authenticate('secret');
    expect(ctx).toEqual(MCP_CTX);
  });

  it('dispatch() with an invalid context rejects with AUTH_FAILED before matching', async () => {
    const dispatcher = createMcpToolDispatcher({ store, authService: auth });
    const badCtx = { actor: null, origin: 'MCP' } as unknown as OperationContext;

    await expect(
      dispatcher.dispatch('complete_task', { taskId: 'task-1' }, badCtx),
    ).rejects.toMatchObject({ code: ErrorCode.AUTH_FAILED });

    expectNoStoreCalls(store);
  });
});

describe('createMcpToolDispatcher — tool-name match (Req 7.7)', () => {
  it('rejects an unknown tool name with TOOL_NOT_FOUND and executes nothing', async () => {
    const store = makeFakeStore();
    const auth = makeFakeAuth();
    const dispatcher = createMcpToolDispatcher({ store, authService: auth });

    await expect(
      dispatcher.dispatch('does_not_exist', {}, MCP_CTX),
    ).rejects.toMatchObject({ code: ErrorCode.TOOL_NOT_FOUND });

    expectNoStoreCalls(store);
  });

  it('rejects an unknown tool name via callTool after a successful auth', async () => {
    const store = makeFakeStore();
    const auth = makeFakeAuth();
    const dispatcher = createMcpToolDispatcher({ store, authService: auth });

    await expect(
      dispatcher.callTool({ credentials: 'secret', name: 'nope', args: {} }),
    ).rejects.toMatchObject({ code: ErrorCode.TOOL_NOT_FOUND });

    expect(auth.authenticateAgent).toHaveBeenCalledOnce();
    expectNoStoreCalls(store);
  });
});

describe('createMcpToolDispatcher — parameter validation (Req 7.3, 7.5)', () => {
  let store: ReturnType<typeof makeFakeStore>;
  let auth: ReturnType<typeof makeFakeAuth>;

  beforeEach(() => {
    store = makeFakeStore();
    auth = makeFakeAuth();
  });

  it('rejects a missing required field, naming it, and executes nothing', async () => {
    const dispatcher = createMcpToolDispatcher({ store, authService: auth });

    await expect(
      dispatcher.dispatch('create_task', {}, MCP_CTX),
    ).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_ERROR,
      field: 'title',
    });

    expect(store.createTask).not.toHaveBeenCalled();
  });

  it('rejects a wrong-typed field, naming it, and executes nothing', async () => {
    const dispatcher = createMcpToolDispatcher({ store, authService: auth });

    const error = await dispatcher
      .dispatch('create_task', { title: 123 }, MCP_CTX)
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe(ErrorCode.VALIDATION_ERROR);
    expect((error as AppError).message).toContain('title');
    expect(store.createTask).not.toHaveBeenCalled();
  });

  it('rejects a bad enum value, naming it, and executes nothing', async () => {
    const dispatcher = createMcpToolDispatcher({ store, authService: auth });

    const error = await dispatcher
      .dispatch(
        'update_subtask_status',
        { taskId: 't', subtaskId: 's', status: 'bogus' },
        MCP_CTX,
      )
      .catch((e: unknown) => e);

    expect((error as AppError).code).toBe(ErrorCode.VALIDATION_ERROR);
    expect((error as AppError).message).toContain('status');
    expect(store.updateSubtaskStatus).not.toHaveBeenCalled();
  });

  it('rejects an unknown extra field, naming it, and executes nothing', async () => {
    const dispatcher = createMcpToolDispatcher({ store, authService: auth });

    const error = await dispatcher
      .dispatch('complete_task', { taskId: 't', extra: 'nope' }, MCP_CTX)
      .catch((e: unknown) => e);

    expect((error as AppError).code).toBe(ErrorCode.VALIDATION_ERROR);
    expect((error as AppError).message).toContain('extra');
    expect(store.completeTask).not.toHaveBeenCalled();
  });

  it('names every invalid field at once (no partial execution)', async () => {
    const dispatcher = createMcpToolDispatcher({ store, authService: auth });

    const error = await dispatcher
      .dispatch('create_column', { baseGroup: 'Nope', junk: 1 }, MCP_CTX)
      .catch((e: unknown) => e);

    const message = (error as AppError).message;
    // Missing required `name`, bad `baseGroup` enum, and unknown `junk`.
    expect(message).toContain('name');
    expect(message).toContain('baseGroup');
    expect(message).toContain('junk');
    expect(store.createColumn).not.toHaveBeenCalled();
  });
});

describe('createMcpToolDispatcher — execution (Req 7.4, 7.6)', () => {
  let store: ReturnType<typeof makeFakeStore>;
  let auth: ReturnType<typeof makeFakeAuth>;

  beforeEach(() => {
    store = makeFakeStore();
    auth = makeFakeAuth();
  });

  it('dispatches create_task to the store with origin=MCP and returns { entityId, entityState }', async () => {
    const dispatcher = createMcpToolDispatcher({ store, authService: auth });

    const result = await dispatcher.dispatch(
      'create_task',
      { title: 'New', description: 'desc', category: 'cat' },
      MCP_CTX,
    );

    expect(store.createTask).toHaveBeenCalledWith(
      { title: 'New', description: 'desc', category: 'cat', assigneeId: undefined },
      MCP_CTX,
    );
    expect(result).toEqual({
      kind: 'entity',
      entityId: 'task-1',
      entityState: expect.objectContaining({ id: 'task-1' }),
    });
    // The context carried origin 'MCP'.
    expect(store.createTask.mock.calls[0][1].origin).toBe('MCP');
  });

  it('accepts null assigneeId for assign_task (unassign)', async () => {
    const dispatcher = createMcpToolDispatcher({ store, authService: auth });

    const result = await dispatcher.dispatch(
      'assign_task',
      { taskId: 'task-1', assigneeId: null },
      MCP_CTX,
    );

    expect(store.assignTask).toHaveBeenCalledWith('task-1', null, MCP_CTX);
    expect(result).toMatchObject({ kind: 'entity', entityId: 'task-1' });
  });

  it('accepts a string assigneeId for assign_task', async () => {
    const dispatcher = createMcpToolDispatcher({ store, authService: auth });

    await dispatcher.dispatch(
      'assign_task',
      { taskId: 'task-1', assigneeId: 'user-9' },
      MCP_CTX,
    );

    expect(store.assignTask).toHaveBeenCalledWith('task-1', 'user-9', MCP_CTX);
  });

  it('dispatches move_task_to_column and returns the moved task', async () => {
    const dispatcher = createMcpToolDispatcher({ store, authService: auth });
    const result = await dispatcher.dispatch(
      'move_task_to_column',
      { taskId: 'task-1', columnId: 'col-x' },
      MCP_CTX,
    );
    expect(store.moveTask).toHaveBeenCalledWith('task-1', 'col-x', MCP_CTX);
    expect(result).toMatchObject({ kind: 'entity', entityId: 'task-1' });
  });

  it('dispatches create_column and returns the new column id/state', async () => {
    const dispatcher = createMcpToolDispatcher({ store, authService: auth });
    const result = await dispatcher.dispatch(
      'create_column',
      { name: 'Extra', baseGroup: 'Doing' },
      MCP_CTX,
    );
    expect(store.createColumn).toHaveBeenCalledWith('Extra', 'Doing', MCP_CTX);
    expect(result).toEqual({
      kind: 'entity',
      entityId: 'col-x',
      entityState: expect.objectContaining({ id: 'col-x' }),
    });
  });

  it('dispatches update_subtask_status with a valid enum value', async () => {
    const dispatcher = createMcpToolDispatcher({ store, authService: auth });
    await dispatcher.dispatch(
      'update_subtask_status',
      { taskId: 'task-1', subtaskId: 'sub-1', status: 'doing' },
      MCP_CTX,
    );
    expect(store.updateSubtaskStatus).toHaveBeenCalledWith(
      'task-1',
      'sub-1',
      'doing',
      MCP_CTX,
    );
  });

  it('dispatches create_subtask and returns the subtask id/state', async () => {
    const dispatcher = createMcpToolDispatcher({ store, authService: auth });
    const result = await dispatcher.dispatch(
      'create_subtask',
      { taskId: 'task-1', title: 'Sub' },
      MCP_CTX,
    );
    expect(store.createSubtask).toHaveBeenCalledWith('task-1', 'Sub', MCP_CTX);
    expect(result).toMatchObject({ kind: 'entity', entityId: 'sub-1' });
  });

  it('dispatches add_note and returns the note id/state', async () => {
    const dispatcher = createMcpToolDispatcher({ store, authService: auth });
    const result = await dispatcher.dispatch(
      'add_note',
      { taskId: 'task-1', content: 'Hi' },
      MCP_CTX,
    );
    expect(store.addNote).toHaveBeenCalledWith('task-1', 'Hi', MCP_CTX);
    expect(result).toMatchObject({ kind: 'entity', entityId: 'note-1' });
  });

  it('dispatches create_tag and returns the tag id/state', async () => {
    const dispatcher = createMcpToolDispatcher({ store, authService: auth });
    const result = await dispatcher.dispatch(
      'create_tag',
      { name: 'bug' },
      MCP_CTX,
    );
    expect(store.createTag).toHaveBeenCalledWith('bug', MCP_CTX);
    expect(result).toMatchObject({ kind: 'entity', entityId: 'tag-1' });
  });

  it('dispatches add_tag_to_task and remove_tag_from_task', async () => {
    const dispatcher = createMcpToolDispatcher({ store, authService: auth });

    await dispatcher.dispatch(
      'add_tag_to_task',
      { taskId: 'task-1', tagId: 'tag-1' },
      MCP_CTX,
    );
    expect(store.addTagToTask).toHaveBeenCalledWith('task-1', 'tag-1', MCP_CTX);

    await dispatcher.dispatch(
      'remove_tag_from_task',
      { taskId: 'task-1', tagId: 'tag-1' },
      MCP_CTX,
    );
    expect(store.removeTagFromTask).toHaveBeenCalledWith(
      'task-1',
      'tag-1',
      MCP_CTX,
    );
  });

  it('dispatches complete_task and archive_task', async () => {
    const dispatcher = createMcpToolDispatcher({ store, authService: auth });

    await dispatcher.dispatch('complete_task', { taskId: 'task-1' }, MCP_CTX);
    expect(store.completeTask).toHaveBeenCalledWith('task-1', MCP_CTX);

    await dispatcher.dispatch('archive_task', { taskId: 'task-1' }, MCP_CTX);
    expect(store.archiveTask).toHaveBeenCalledWith('task-1', MCP_CTX);
  });

  it('returns the listing for read tools (list_columns, list_tags) with no args', async () => {
    const dispatcher = createMcpToolDispatcher({ store, authService: auth });

    const columns = await dispatcher.dispatch('list_columns', undefined, MCP_CTX);
    expect(store.listColumns).toHaveBeenCalledOnce();
    expect(columns).toEqual({ kind: 'list', entities: [expect.any(Object)] });

    const tags = await dispatcher.dispatch('list_tags', {}, MCP_CTX);
    expect(store.listTags).toHaveBeenCalledOnce();
    expect(tags).toMatchObject({ kind: 'list' });
  });

  it('end-to-end callTool authenticates then dispatches with the MCP context', async () => {
    const dispatcher = createMcpToolDispatcher({ store, authService: auth });

    const result = await dispatcher.callTool({
      credentials: 'secret',
      name: 'complete_task',
      args: { taskId: 'task-1' },
    });

    expect(auth.authenticateAgent).toHaveBeenCalledWith('secret');
    expect(store.completeTask).toHaveBeenCalledWith('task-1', MCP_CTX);
    expect(result).toMatchObject({ kind: 'entity', entityId: 'task-1' });
  });
});

describe('createMcpToolDispatcher — verbosity: summary projection', () => {
  /** A richer task so the projection has something to compact. */
  function makeRichTask(): Task {
    return makeTask({
      id: 'task-7',
      title: 'Rich task',
      description: 'A long description the summary should drop',
      category: 'feature',
      assignee: { id: 'user-9', displayName: 'Dev', type: 'user' },
      status: 'col-doing',
      subtasks: [
        { id: 'sub-a', title: 'Design', status: 'done' },
        { id: 'sub-b', title: 'Build', status: 'doing' },
      ],
      notes: [
        { id: 'n1', content: 'first', authorId: 'agent', authorName: 'AI Agent', createdAt: '2024-01-01T00:00:00Z' },
        { id: 'n2', content: 'x'.repeat(120), authorId: 'agent', authorName: 'AI Agent', createdAt: '2024-01-02T00:00:00Z' },
      ],
      tags: [{ id: 'tag-1', name: 'bug' }],
    });
  }

  it('defaults to the full task when verbosity is omitted', async () => {
    const task = makeRichTask();
    const store = makeFakeStore();
    store.completeTask = vi.fn(async () => task) as never;
    const dispatcher = createMcpToolDispatcher({ store, authService: makeFakeAuth() });

    const result = await dispatcher.dispatch('complete_task', { taskId: 'task-7' }, MCP_CTX);
    expect(result).toMatchObject({ kind: 'entity', entityId: 'task-7' });
    // Full mode returns the verbatim task (incl. description + full notes).
    expect((result as { entityState: Task }).entityState).toEqual(task);
  });

  it('returns a compact but context-complete projection for verbosity=summary', async () => {
    const task = makeRichTask();
    const store = makeFakeStore();
    store.completeTask = vi.fn(async () => task) as never;
    const dispatcher = createMcpToolDispatcher({ store, authService: makeFakeAuth() });

    const result = await dispatcher.dispatch(
      'complete_task',
      { taskId: 'task-7', verbosity: 'summary' },
      MCP_CTX,
    );
    const state = (result as { entityState: Record<string, unknown> }).entityState;

    // Identity + location + state preserved.
    expect(state.id).toBe('task-7');
    expect(state.title).toBe('Rich task');
    expect(state.columnId).toBe('col-doing');
    expect(state.archived).toBe(false);
    expect(state.assigneeId).toBe('user-9');
    expect(state.progress).toEqual({ done: 1, total: 2 });

    // Actionable child references retained (ids + titles + statuses, names).
    expect(state.subtasks).toEqual([
      { id: 'sub-a', title: 'Design', status: 'done' },
      { id: 'sub-b', title: 'Build', status: 'doing' },
    ]);
    expect(state.tags).toEqual([{ id: 'tag-1', name: 'bug' }]);

    // Notes reduced to a count + truncated latest preview.
    expect((state.notes as { count: number }).count).toBe(2);
    const latest = (state.notes as { latest: { authorName: string; preview: string } }).latest;
    expect(latest.authorName).toBe('AI Agent');
    expect(latest.preview.endsWith('…')).toBe(true);
    expect(latest.preview.length).toBeLessThanOrEqual(81);

    // Verbose/derivable fields dropped to save tokens.
    expect(state.description).toBeUndefined();
    expect(state.createdAt).toBeUndefined();
    expect(state.creator).toBeUndefined();
  });

  it('passes verbosity through validation without forwarding it to the store', async () => {
    const task = makeRichTask();
    const store = makeFakeStore();
    store.moveTask = vi.fn(async () => task) as never;
    const dispatcher = createMcpToolDispatcher({ store, authService: makeFakeAuth() });

    await dispatcher.dispatch(
      'move_task_to_column',
      { taskId: 'task-7', columnId: 'col-doing', verbosity: 'summary' },
      MCP_CTX,
    );
    // The store receives only its declared args — verbosity is response-only.
    expect(store.moveTask).toHaveBeenCalledWith('task-7', 'col-doing', MCP_CTX);
  });
});
