import { describe, it, expect, vi } from 'vitest';
import fc from 'fast-check';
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

// ───────────────────────────────────────────────────────────────────────────
// board-mcp-i18n-fixes — Property 2 (Preservation), server / MCP write path.
//
// OBSERVATION-FIRST baseline for req 3.2: every non-create MCP tool
// (move / complete / assign / archive / subtask / tag / note / column) MUST
// continue to route to its matching Task_Store method, forwarding the
// authenticated origin='MCP' OperationContext unchanged, and return the
// affected entity. The Bug 1 (create_task project gate) and Bug 4 (attribution)
// fixes are scoped to create_task and the transport's context-building, so
// these dispatch paths must remain byte-for-byte identical before and after.
//
// These tests are expected to PASS on the unfixed code and to keep passing
// after the eight fixes land (task 11).
// ───────────────────────────────────────────────────────────────────────────

/** A valid MCP OperationContext as returned by Auth_Service.authenticateAgent. */
const MCP_CTX: OperationContext = {
  actor: { id: 'agent', displayName: 'AI Agent', type: 'agent' },
  origin: 'MCP',
};

function makeTask(): Task {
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
  };
}

type FakeStore = McpTaskStore & {
  [K in keyof McpTaskStore]: ReturnType<typeof vi.fn>;
};

/** Builds a fake Task_Store whose methods are all `vi.fn()` spies. */
function makeFakeStore(): FakeStore {
  const task = makeTask();
  const column: Column = { id: 'col-x', name: 'Extra', position: 3, baseGroup: 'Doing' };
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

function makeFakeAuth(): McpAuthenticator {
  return { authenticateAgent: vi.fn(async () => MCP_CTX) };
}

/** A schema-valid, non-empty identifier/text arbitrary. */
const idArb = fc
  .string({ minLength: 1, maxLength: 24 })
  .filter((s) => s.trim().length > 0);

const SUBTASK_STATUSES = ['not done', 'doing', 'waiting for input', 'done', 'disabled'] as const;
const BASE_GROUPS = ['To Do', 'Doing', 'Done'] as const;

describe('Property 2 Preservation - MCP non-create tools route unchanged with origin=MCP (req 3.2)', () => {
  it('move_task_to_column forwards (taskId, columnId, ctx) to store.moveTask', async () => {
    await fc.assert(
      fc.asyncProperty(idArb, idArb, async (taskId, columnId) => {
        const store = makeFakeStore();
        const dispatcher = createMcpToolDispatcher({ store, authService: makeFakeAuth() });

        const result = await dispatcher.dispatch('move_task_to_column', { taskId, columnId }, MCP_CTX);

        expect(store.moveTask).toHaveBeenCalledTimes(1);
        expect(store.moveTask).toHaveBeenCalledWith(taskId, columnId, MCP_CTX);
        expect(store.moveTask.mock.calls[0][2].origin).toBe('MCP');
        expect(result).toMatchObject({ kind: 'entity', entityId: 'task-1' });
      }),
      { numRuns: 20 },
    );
  });

  it('complete_task forwards (taskId, ctx) to store.completeTask', async () => {
    await fc.assert(
      fc.asyncProperty(idArb, async (taskId) => {
        const store = makeFakeStore();
        const dispatcher = createMcpToolDispatcher({ store, authService: makeFakeAuth() });

        const result = await dispatcher.dispatch('complete_task', { taskId }, MCP_CTX);

        expect(store.completeTask).toHaveBeenCalledWith(taskId, MCP_CTX);
        expect(result).toMatchObject({ kind: 'entity', entityId: 'task-1' });
      }),
      { numRuns: 20 },
    );
  });

  it('archive_task forwards (taskId, ctx) to store.archiveTask', async () => {
    await fc.assert(
      fc.asyncProperty(idArb, async (taskId) => {
        const store = makeFakeStore();
        const dispatcher = createMcpToolDispatcher({ store, authService: makeFakeAuth() });

        await dispatcher.dispatch('archive_task', { taskId }, MCP_CTX);

        expect(store.archiveTask).toHaveBeenCalledWith(taskId, MCP_CTX);
      }),
      { numRuns: 20 },
    );
  });

  it('assign_task forwards (taskId, assigneeId|null, ctx) to store.assignTask', async () => {
    await fc.assert(
      fc.asyncProperty(idArb, fc.option(idArb, { nil: null }), async (taskId, assigneeId) => {
        const store = makeFakeStore();
        const dispatcher = createMcpToolDispatcher({ store, authService: makeFakeAuth() });

        await dispatcher.dispatch('assign_task', { taskId, assigneeId }, MCP_CTX);

        expect(store.assignTask).toHaveBeenCalledWith(taskId, assigneeId, MCP_CTX);
      }),
      { numRuns: 20 },
    );
  });

  it('create_subtask forwards (taskId, title, ctx) to store.createSubtask', async () => {
    await fc.assert(
      fc.asyncProperty(idArb, idArb, async (taskId, title) => {
        const store = makeFakeStore();
        const dispatcher = createMcpToolDispatcher({ store, authService: makeFakeAuth() });

        const result = await dispatcher.dispatch('create_subtask', { taskId, title }, MCP_CTX);

        expect(store.createSubtask).toHaveBeenCalledWith(taskId, title, MCP_CTX);
        expect(result).toMatchObject({ kind: 'entity', entityId: 'sub-1' });
      }),
      { numRuns: 20 },
    );
  });

  it('update_subtask_status forwards (taskId, subtaskId, status, ctx) to store.updateSubtaskStatus', async () => {
    await fc.assert(
      fc.asyncProperty(idArb, idArb, fc.constantFrom(...SUBTASK_STATUSES), async (taskId, subtaskId, status) => {
        const store = makeFakeStore();
        const dispatcher = createMcpToolDispatcher({ store, authService: makeFakeAuth() });

        await dispatcher.dispatch('update_subtask_status', { taskId, subtaskId, status }, MCP_CTX);

        expect(store.updateSubtaskStatus).toHaveBeenCalledWith(taskId, subtaskId, status, MCP_CTX);
      }),
      { numRuns: 20 },
    );
  });

  it('add_note forwards (taskId, content, ctx) to store.addNote', async () => {
    await fc.assert(
      fc.asyncProperty(idArb, idArb, async (taskId, content) => {
        const store = makeFakeStore();
        const dispatcher = createMcpToolDispatcher({ store, authService: makeFakeAuth() });

        const result = await dispatcher.dispatch('add_note', { taskId, content }, MCP_CTX);

        expect(store.addNote).toHaveBeenCalledWith(taskId, content, MCP_CTX);
        expect(result).toMatchObject({ kind: 'entity', entityId: 'note-1' });
      }),
      { numRuns: 20 },
    );
  });

  it('create_tag forwards (name, ctx) to store.createTag', async () => {
    await fc.assert(
      fc.asyncProperty(idArb, async (name) => {
        const store = makeFakeStore();
        const dispatcher = createMcpToolDispatcher({ store, authService: makeFakeAuth() });

        const result = await dispatcher.dispatch('create_tag', { name }, MCP_CTX);

        expect(store.createTag).toHaveBeenCalledWith(name, MCP_CTX);
        expect(result).toMatchObject({ kind: 'entity', entityId: 'tag-1' });
      }),
      { numRuns: 20 },
    );
  });

  it('add_tag_to_task and remove_tag_from_task forward (taskId, tagId, ctx) to the store', async () => {
    await fc.assert(
      fc.asyncProperty(idArb, idArb, async (taskId, tagId) => {
        const store = makeFakeStore();
        const dispatcher = createMcpToolDispatcher({ store, authService: makeFakeAuth() });

        await dispatcher.dispatch('add_tag_to_task', { taskId, tagId }, MCP_CTX);
        expect(store.addTagToTask).toHaveBeenCalledWith(taskId, tagId, MCP_CTX);

        await dispatcher.dispatch('remove_tag_from_task', { taskId, tagId }, MCP_CTX);
        expect(store.removeTagFromTask).toHaveBeenCalledWith(taskId, tagId, MCP_CTX);
      }),
      { numRuns: 20 },
    );
  });

  it('create_column forwards (name, baseGroup, ctx) to store.createColumn', async () => {
    await fc.assert(
      fc.asyncProperty(idArb, fc.constantFrom(...BASE_GROUPS), async (name, baseGroup) => {
        const store = makeFakeStore();
        const dispatcher = createMcpToolDispatcher({ store, authService: makeFakeAuth() });

        const result = await dispatcher.dispatch('create_column', { name, baseGroup }, MCP_CTX);

        expect(store.createColumn).toHaveBeenCalledWith(name, baseGroup, MCP_CTX);
        expect(result).toMatchObject({ kind: 'entity', entityId: 'col-x' });
      }),
      { numRuns: 20 },
    );
  });

  it('does not invoke create_task for any non-create tool dispatch', async () => {
    await fc.assert(
      fc.asyncProperty(idArb, async (taskId) => {
        const store = makeFakeStore();
        const dispatcher = createMcpToolDispatcher({ store, authService: makeFakeAuth() });

        await dispatcher.dispatch('complete_task', { taskId }, MCP_CTX);

        // The project-gate fix targets create_task only; unrelated tools never
        // reach the create path.
        expect(store.createTask).not.toHaveBeenCalled();
      }),
      { numRuns: 10 },
    );
  });
});
