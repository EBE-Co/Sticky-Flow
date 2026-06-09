// board-mcp-i18n-fixes — Property 1: Bug Condition exploration (server-side).
//
// Covers the two server-side defects in the batch:
//   * Bug 1 — MCP `create_task` creates a task without resolving/verifying a
//     project (should reject with project-not-found after the fix).
//   * Bug 4 — MCP-originated changes are attributed to the token's free-text
//     `displayName` ("Kiro MCP Token") instead of the linked account's agent
//     name ("admin agent").
//
// These tests encode the EXPECTED (post-fix) behavior and MUST FAIL on the
// current unfixed code — each failure is a counterexample proving the bug
// exists. DO NOT fix production code or weaken these assertions to make them
// pass; that happens in the dedicated fix tasks.

import { describe, it, expect, vi } from 'vitest';
import Fastify from 'fastify';
import fc from 'fast-check';
import type {
  Column,
  McpToken,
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
  type McpToolCallResult,
} from './handler.js';
import { registerMcpHttpTransport } from './mcpHttpTransport.js';
import type { TokenService } from './tokenService.js';

// ─── Shared fakes ────────────────────────────────────────────────────────────

/** A valid authenticated MCP context (no project information attached). */
const MCP_CTX: OperationContext = {
  actor: { id: 'agent-admin', displayName: 'Kiro MCP Token', type: 'agent' },
  origin: 'MCP',
};

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: 'task-1',
    title: 'Demo',
    description: '',
    category: '',
    assignee: null,
    creator: { id: 'agent-admin', displayName: 'admin agent', type: 'agent' },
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

/** A fake Task_Store whose methods are all spies; createTask always succeeds. */
function makeFakeStore(): McpTaskStore & {
  [K in keyof McpTaskStore]: ReturnType<typeof vi.fn>;
} {
  const task = makeTask();
  const column: Column = { id: 'col-x', name: 'Extra', position: 3, baseGroup: 'Doing' };
  const subtask: Subtask = { id: 'sub-1', title: 'Sub', status: 'not done' };
  const note: Note = {
    id: 'note-1',
    content: 'Hi',
    authorId: 'agent-admin',
    authorName: 'admin agent',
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

/** Authenticator that returns a valid MCP context for any non-empty credential. */
function makeFakeAuth(): McpAuthenticator {
  return {
    authenticateAgent: vi.fn(async () => MCP_CTX),
  };
}

describe('board-mcp-i18n-fixes Property 1: Bug Condition - server defects (exploration)', () => {
  it('Bug 1: MCP create_task with no resolvable project is rejected and writes nothing', async () => {
    /** Validates: Requirements 1.1, 2.1 */
    const store = makeFakeStore();
    const dispatcher = createMcpToolDispatcher({ store, authService: makeFakeAuth() });

    // No project exists/resolves for this MCP create_task invocation. The fixed
    // behavior must reject with a project-not-found error before any write.
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          title: fc.string({ minLength: 1, maxLength: 50 }).filter((s) => s.trim().length > 0),
          description: fc.string({ maxLength: 100 }),
        }),
        async (args) => {
          store.createTask.mockClear();

          const result = await dispatcher
            .dispatch('create_task', args, MCP_CTX)
            .then(
              (entity: McpToolCallResult) => ({ rejected: false, entity }),
              (error: unknown) => ({ rejected: true, error }),
            );

          // Expected: rejected (project-not-found) AND no task created.
          expect(result.rejected).toBe(true);
          expect(store.createTask).not.toHaveBeenCalled();
        },
      ),
      { numRuns: 12, seed: 20241115 },
    );
  });

  it('Bug 4: an MCP-authenticated change is attributed to the token owner account name, not the token label', async () => {
    /** Validates: Requirements 1.4, 2.4 */

    // A token labelled "Kiro MCP Token" owned by the AI agent "admin agent".
    const token: McpToken = {
      id: 'tok-1',
      tokenHash: 'a'.repeat(64),
      displayName: 'Kiro MCP Token',
      ownerType: 'agent',
      ownerUserId: null,
      ownerAgentId: 'agent-admin',
      scope: { projectIds: ['project-1'], permissions: ['project:read', 'task:write'] },
      createdAt: '2024-01-01T00:00:00Z',
      expiresAt: null,
      revokedAt: null,
      revokedBy: null,
      lastUsedAt: null,
    };

    const tokenService = {
      authenticate: vi.fn(async () => ({ token })),
    } as unknown as TokenService;

    // Capture the OperationContext the transport builds and threads into dispatch.
    let capturedCtx: OperationContext | undefined;
    const dispatcher = {
      authenticate: vi.fn(async () => MCP_CTX),
      callTool: vi.fn(),
      dispatch: vi.fn(async (_name: string, _args: unknown, ctx: OperationContext) => {
        capturedCtx = ctx;
        return { kind: 'list', entities: [] } as McpToolCallResult;
      }),
    };

    const app = Fastify();
    registerMcpHttpTransport({
      app,
      dispatcher,
      tokenService,
      path: '/mcp',
    });
    await app.ready();

    try {
      await app.inject({
        method: 'POST',
        url: '/mcp',
        headers: {
          authorization: 'Bearer sftkn_kiro',
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        payload: {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'list_columns', arguments: {} },
        },
      });
    } finally {
      await app.close();
    }

    // The transport must have reached dispatch with a built context.
    expect(capturedCtx, 'transport did not reach dispatch — adjust harness').toBeDefined();
    // Expected: attribution resolves to the linked account's agent name.
    expect(capturedCtx?.actor.displayName).toBe('admin agent');
    // And NOT the token's free-text label.
    expect(capturedCtx?.actor.displayName).not.toBe('Kiro MCP Token');
  });
});
