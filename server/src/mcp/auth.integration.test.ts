import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ErrorCode } from '@kanban/domain';
import type {
  Column,
  Note,
  Subtask,
  Tag,
  Task,
} from '@kanban/domain';
import {
  createAuthService,
  AGENT_ACTOR_ID,
  DEFAULT_AGENT_DISPLAY_NAME,
  type AuthRepository,
  type AuthService,
} from '../auth/authService.js';
import { createMcpToolDispatcher, type McpTaskStore } from './handler.js';

// Integration test (Task 12.5): the MCP call-handling pipeline MUST authenticate
// an AI_Agent BEFORE any tool runs. Unlike handler.test.ts (which uses a fake
// authenticator), this test wires the dispatcher to the REAL Auth_Service so the
// genuine credential check (constant-time compare against the configured MCP
// token) is exercised end-to-end (Req 7.8, 7.9):
//
//   * a wrong credential  → AUTH_FAILED, Task_Store untouched (no execution);
//   * an empty credential → AUTH_FAILED, Task_Store untouched (no execution);
//   * the valid credential → authenticates, THEN dispatches to Task_Store with
//     origin='MCP' (proves auth happens before execution and a valid credential
//     permits the call);
//   * a direct dispatch() with no/invalid context → AUTH_FAILED before any tool
//     runs (defense-in-depth: auth required before any execution).

/** The MCP credential the real Auth_Service is configured to require. */
const MCP_TOKEN = 'configured-mcp-secret-token';

/** Session TTL is irrelevant to agent auth but required by the service deps. */
const TTL_SECONDS = 3600;

/** Minimal fully-formed Task used as the store's return value. */
function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: 'task-1',
    title: 'Demo',
    description: '',
    category: '',
    assignee: null,
    creator: { id: AGENT_ACTOR_ID, displayName: DEFAULT_AGENT_DISPLAY_NAME, type: 'agent' },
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
  const column: Column = { id: 'col-x', name: 'Extra', position: 3, baseGroup: 'Doing' };
  const subtask: Subtask = { id: 'sub-1', title: 'Sub', status: 'not done' };
  const note: Note = {
    id: 'note-1',
    content: 'Hi',
    authorId: AGENT_ACTOR_ID,
    authorName: DEFAULT_AGENT_DISPLAY_NAME,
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

/**
 * Builds a fake AuthRepository whose methods are all `vi.fn()` spies that
 * reject if ever called. Agent authentication only compares the credential
 * against the configured MCP token — it never touches the repository — so any
 * call here would indicate a wiring bug.
 */
function makeFakeRepo(): AuthRepository & {
  [K in keyof AuthRepository]: ReturnType<typeof vi.fn>;
} {
  const unexpected = (name: string) =>
    vi.fn(async () => {
      throw new Error(`AuthRepository.${name} must not be called for agent auth`);
    });
  return {
    findUserByUsername: unexpected('findUserByUsername'),
    findUserById: unexpected('findUserById'),
    createSession: unexpected('createSession'),
    findSessionById: unexpected('findSessionById'),
    deleteSession: unexpected('deleteSession'),
  } as never;
}

/** Asserts every Task_Store method spy was never invoked (nothing executed). */
function expectNoStoreCalls(store: ReturnType<typeof makeFakeStore>): void {
  for (const fn of Object.values(store)) {
    expect(fn).not.toHaveBeenCalled();
  }
}

describe('MCP authentication required before tool execution (Req 7.8, 7.9)', () => {
  let store: ReturnType<typeof makeFakeStore>;
  let authService: AuthService;

  beforeEach(() => {
    store = makeFakeStore();
    // The REAL Auth_Service, configured with a known MCP token and an
    // unused/empty repository (agent auth needs no DB access).
    authService = createAuthService({
      repository: makeFakeRepo(),
      sessionTtlSeconds: TTL_SECONDS,
      mcpAuthToken: MCP_TOKEN,
    });
  });

  it('rejects callTool with an INVALID credential and executes nothing', async () => {
    const dispatcher = createMcpToolDispatcher({ store, authService });

    await expect(
      dispatcher.callTool({
        credentials: 'wrong-token',
        name: 'complete_task',
        args: { taskId: 'task-1' },
      }),
    ).rejects.toMatchObject({ code: ErrorCode.AUTH_FAILED });

    expectNoStoreCalls(store);
  });

  it('rejects callTool with an EMPTY credential and executes nothing', async () => {
    const dispatcher = createMcpToolDispatcher({ store, authService });

    await expect(
      dispatcher.callTool({
        credentials: '',
        name: 'create_task',
        args: { title: 'Should not run' },
      }),
    ).rejects.toMatchObject({ code: ErrorCode.AUTH_FAILED });

    expectNoStoreCalls(store);
  });

  it('authenticates with the VALID configured credential, THEN dispatches to Task_Store with origin=MCP', async () => {
    const dispatcher = createMcpToolDispatcher({ store, authService });

    const result = await dispatcher.callTool({
      credentials: MCP_TOKEN,
      name: 'complete_task',
      args: { taskId: 'task-1' },
    });

    // The genuine credential check passed, so execution proceeded through the
    // real OperationContext (origin='MCP', agent Actor) — proving auth happens
    // before execution and a valid credential permits the call.
    expect(store.completeTask).toHaveBeenCalledTimes(1);
    const [taskId, ctx] = store.completeTask.mock.calls[0];
    expect(taskId).toBe('task-1');
    expect(ctx.origin).toBe('MCP');
    expect(ctx.actor).toMatchObject({ id: AGENT_ACTOR_ID, type: 'agent' });
    expect(result).toMatchObject({ kind: 'entity', entityId: 'task-1' });
  });

  it('rejects a direct dispatch() with an invalid context before any tool runs (defense-in-depth)', async () => {
    const dispatcher = createMcpToolDispatcher({ store, authService });
    const badCtx = { actor: null, origin: 'MCP' } as never;

    await expect(
      dispatcher.dispatch('complete_task', { taskId: 'task-1' }, badCtx),
    ).rejects.toMatchObject({ code: ErrorCode.AUTH_FAILED });

    expectNoStoreCalls(store);
  });
});
