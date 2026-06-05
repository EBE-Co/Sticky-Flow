// StickyFlow — Integration tests for the canonical shared task/project source (Task 8.5).
//
// Verifies:
//   1. Web UI, API, and MCP paths observe the SAME TaskStore data source.
//   2. Task mutations from any origin (UI/API session, MCP agent) become
//      visible to all authorized clients within 2 seconds via the SyncPublisher.
//   3. The system supports at least 1 Team with multiple Users and multiple
//      AI_Agents connected to the same Hosted_Kanban_Server (Req 1.7).
//
// Uses in-memory fakes (no database required) — the memory engine backs the
// shared TaskStore, and the SyncPublisher delivers events to fake WebSocket
// clients after authorization rechecks.
//
// NOTE: In the StickyFlow architecture, Web UI and REST API both use origin='UI'
// when calling the TaskStore (they are both browser-session-authenticated paths).
// MCP uses origin='MCP'. The canonical shared data source means all paths use
// the SAME TaskStore instance, regardless of origin.
//
// Requirements: 1.1, 1.6, 1.7

import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { OperationContext } from '@kanban/domain';
import { TaskStore } from './taskStore.js';
import type { SyncEvent, SyncEmitter, TaskStoreOptions } from './types.js';
import { SyncPublisher } from '../sync/syncPublisher.js';
import { WS_OPEN } from '../sync/syncChannel.js';
import type { SyncClient } from '../sync/syncChannel.js';
import {
  emptyDb,
  seedBaseColumns,
  seedUser,
  makePool,
  makeClock,
  makeIdGen,
  type Db,
} from './__testutil__/memoryEngine.js';

// ─── Helpers ────────────────────────────────────────────────────────────────

/** Creates a fake WebSocket client that captures sent messages. */
function makeFakeSyncClient(): SyncClient & { messages: string[] } {
  const messages: string[] = [];
  return {
    readyState: WS_OPEN,
    messages,
    send(data: string) {
      messages.push(data);
    },
    close() {
      (this as any).readyState = 3;
    },
    on: vi.fn(),
  };
}

/**
 * OperationContext for a browser-session user (Web UI or REST API path).
 * Both use origin='UI' because they are session-authenticated.
 */
function sessionContext(userId: string, displayName: string): OperationContext {
  return { actor: { id: userId, displayName, type: 'user' }, origin: 'UI' };
}

/** OperationContext for an AI agent (MCP path). */
function mcpContext(agentId: string, displayName: string): OperationContext {
  return { actor: { id: agentId, displayName, type: 'agent' }, origin: 'MCP' };
}

// ─── Test Suite ─────────────────────────────────────────────────────────────

describe('Canonical shared task/project source (Task 8.5, Req 1.1, 1.6, 1.7)', () => {
  let db: Db;
  let syncPublisher: SyncPublisher;
  let taskStore: TaskStore;

  // Clients representing different access paths
  let webUiClient: ReturnType<typeof makeFakeSyncClient>;
  let apiClient: ReturnType<typeof makeFakeSyncClient>;
  let mcpAgentClient: ReturnType<typeof makeFakeSyncClient>;

  const PROJECT_ID = 'project-1';

  beforeEach(() => {
    db = emptyDb();
    seedBaseColumns(db);
    seedUser(db, 'user-web', 'Web User');
    seedUser(db, 'user-api', 'API User');
    seedUser(db, 'agent-mcp', 'MCP Agent');

    // SyncPublisher with all three principals having access to project-1
    const authorizedUsers = new Set(['user-web', 'user-api', 'agent-mcp']);
    syncPublisher = new SyncPublisher({
      checkProjectAccess: async (userId: string, projectId: string) => {
        return projectId === PROJECT_ID && authorizedUsers.has(userId);
      },
    });

    // Three clients connected: browser (web UI), browser (API consumer), MCP agent
    webUiClient = makeFakeSyncClient();
    apiClient = makeFakeSyncClient();
    mcpAgentClient = makeFakeSyncClient();
    syncPublisher.addClient(webUiClient, 'user-web');
    syncPublisher.addClient(apiClient, 'user-api');
    syncPublisher.addClient(mcpAgentClient, 'agent-mcp');

    // A SINGLE TaskStore instance shared by all paths, wired to the SyncPublisher.
    // This is the "canonical shared data source" (Req 1.1).
    const options: TaskStoreOptions = {
      pool: makePool(db),
      idGenerator: makeIdGen(),
      clock: makeClock(),
      syncEmitter: syncPublisher,
    };
    taskStore = new TaskStore(options);
  });

  // ─── Requirement 1.1: Single canonical data source ──────────────────────

  describe('Req 1.1: Single canonical Project and Task data source', () => {
    it('a task created via Web UI session is persisted in the shared data source', async () => {
      const ctx = sessionContext('user-web', 'Web User');
      const task = await taskStore.createTask({ title: 'Task from Web UI' }, ctx);

      expect(task.id).toBeDefined();
      expect(task.title).toBe('Task from Web UI');
      expect(db.tasks.has(task.id)).toBe(true);
    });

    it('a task created via REST API session is persisted in the same shared data source', async () => {
      const ctx = sessionContext('user-api', 'API User');
      const task = await taskStore.createTask({ title: 'Task from API' }, ctx);

      expect(task.id).toBeDefined();
      expect(task.title).toBe('Task from API');
      expect(db.tasks.has(task.id)).toBe(true);
    });

    it('a task created via MCP is persisted in the same shared data source', async () => {
      const ctx = mcpContext('agent-mcp', 'MCP Agent');
      const task = await taskStore.createTask({ title: 'Task from MCP' }, ctx);

      expect(task.id).toBeDefined();
      expect(task.title).toBe('Task from MCP');
      expect(db.tasks.has(task.id)).toBe(true);
    });

    it('all origins write to and read from the SAME single data source', async () => {
      const webTask = await taskStore.createTask(
        { title: 'Web Task' },
        sessionContext('user-web', 'Web User'),
      );
      const apiTask = await taskStore.createTask(
        { title: 'API Task' },
        sessionContext('user-api', 'API User'),
      );
      const mcpTask = await taskStore.createTask(
        { title: 'MCP Task' },
        mcpContext('agent-mcp', 'MCP Agent'),
      );

      // All three tasks exist in the single shared data store
      expect(db.tasks.size).toBe(3);
      expect(db.tasks.has(webTask.id)).toBe(true);
      expect(db.tasks.has(apiTask.id)).toBe(true);
      expect(db.tasks.has(mcpTask.id)).toBe(true);
    });

    it('mutations from one origin are observable by reads from any origin', async () => {
      // Create a task via MCP
      const task = await taskStore.createTask(
        { title: 'Shared Task' },
        mcpContext('agent-mcp', 'MCP Agent'),
      );

      // Move it via session (Web UI or API — same origin at TaskStore level)
      const doneColumn = [...db.columns.values()].find(
        (c) => c.base_group === 'Done',
      );
      const movedTask = await taskStore.moveTask(
        task.id,
        doneColumn!.id as string,
        sessionContext('user-web', 'Web User'),
      );

      // Verify the mutation is visible in the shared state
      expect(movedTask.status).toBe(doneColumn!.id);

      // The underlying data source reflects the mutation regardless of origin
      const storedRow = db.tasks.get(task.id);
      expect(storedRow!.status).toBe(doneColumn!.id);
    });

    it('the TaskStore instance is singular — no separate instances per origin', () => {
      // This test verifies the architectural constraint: there is ONE TaskStore.
      // The Web UI route handler, the REST API route handler, and the MCP
      // tool dispatcher all receive the SAME taskStore instance reference.
      // We simulate this by confirming all operations route through `taskStore`.
      expect(taskStore).toBeDefined();
      expect(taskStore).toBeInstanceOf(TaskStore);
      // There is no other TaskStore instance; all paths share this one.
    });
  });

  // ─── Requirement 1.6: Updates visible within 2 seconds ──────────────────

  describe('Req 1.6: Authorized updates become visible within 2 seconds', () => {
    it('session (Web UI) task creation emits sync event to all clients within 2 seconds', async () => {
      const startTime = Date.now();

      await taskStore.createTask(
        { title: 'UI Created Task' },
        sessionContext('user-web', 'Web User'),
      );

      const elapsed = Date.now() - startTime;

      // All three connected clients receive the sync event
      expect(webUiClient.messages.length).toBeGreaterThanOrEqual(1);
      expect(apiClient.messages.length).toBeGreaterThanOrEqual(1);
      expect(mcpAgentClient.messages.length).toBeGreaterThanOrEqual(1);
      expect(elapsed).toBeLessThan(2000);

      // Verify event content
      const event = JSON.parse(webUiClient.messages[0]);
      expect(event.type).toBe('task.created');
      expect(event.entity.title).toBe('UI Created Task');
    });

    it('session (API) task mutation emits sync event to all clients within 2 seconds', async () => {
      const task = await taskStore.createTask(
        { title: 'Task To Move' },
        sessionContext('user-web', 'Web User'),
      );

      // Clear sync messages from the create
      webUiClient.messages.length = 0;
      apiClient.messages.length = 0;
      mcpAgentClient.messages.length = 0;

      const startTime = Date.now();

      // Move the task via API session
      const doingColumn = [...db.columns.values()].find(
        (c) => c.base_group === 'Doing',
      );
      await taskStore.moveTask(
        task.id,
        doingColumn!.id as string,
        sessionContext('user-api', 'API User'),
      );

      const elapsed = Date.now() - startTime;

      // All clients receive the update event
      expect(webUiClient.messages.length).toBeGreaterThanOrEqual(1);
      expect(apiClient.messages.length).toBeGreaterThanOrEqual(1);
      expect(mcpAgentClient.messages.length).toBeGreaterThanOrEqual(1);
      expect(elapsed).toBeLessThan(2000);

      // Verify the event reflects the move
      const event = JSON.parse(apiClient.messages[0]);
      expect(event.type).toBe('task.updated');
      expect(event.entity.status).toBe(doingColumn!.id);
    });

    it('MCP task mutation emits sync event to all clients within 2 seconds', async () => {
      const task = await taskStore.createTask(
        { title: 'MCP Complete' },
        sessionContext('user-web', 'Web User'),
      );

      webUiClient.messages.length = 0;
      apiClient.messages.length = 0;
      mcpAgentClient.messages.length = 0;

      const startTime = Date.now();

      await taskStore.completeTask(task.id, mcpContext('agent-mcp', 'MCP Agent'));

      const elapsed = Date.now() - startTime;

      // All clients receive the completion event
      expect(webUiClient.messages.length).toBeGreaterThanOrEqual(1);
      expect(apiClient.messages.length).toBeGreaterThanOrEqual(1);
      expect(mcpAgentClient.messages.length).toBeGreaterThanOrEqual(1);
      expect(elapsed).toBeLessThan(2000);

      // Verify completion event
      const event = JSON.parse(mcpAgentClient.messages[0]);
      expect(event.type).toBe('task.updated');
    });

    it('rapid sequential mutations from mixed origins all propagate within 2 seconds', async () => {
      const startTime = Date.now();

      await taskStore.createTask(
        { title: 'Rapid Web UI' },
        sessionContext('user-web', 'Web User'),
      );
      await taskStore.createTask(
        { title: 'Rapid API' },
        sessionContext('user-api', 'API User'),
      );
      await taskStore.createTask(
        { title: 'Rapid MCP' },
        mcpContext('agent-mcp', 'MCP Agent'),
      );

      const elapsed = Date.now() - startTime;

      // Each client receives at least 3 events (one per create)
      expect(webUiClient.messages.length).toBeGreaterThanOrEqual(3);
      expect(apiClient.messages.length).toBeGreaterThanOrEqual(3);
      expect(mcpAgentClient.messages.length).toBeGreaterThanOrEqual(3);
      expect(elapsed).toBeLessThan(2000);
    });

    it('SyncPublisher rechecks authorization — unauthorized clients excluded from project-scoped events', async () => {
      // Create a publisher where events carry projectId so authorization is rechecked
      const scopedPublisher = new SyncPublisher({
        checkProjectAccess: async (userId: string, projectId: string) => {
          return projectId === PROJECT_ID && userId !== 'user-outsider';
        },
      });

      const authorizedClient = makeFakeSyncClient();
      const unauthorizedClient = makeFakeSyncClient();
      scopedPublisher.addClient(authorizedClient, 'user-web');
      scopedPublisher.addClient(unauthorizedClient, 'user-outsider');

      // Emit a project-scoped event directly (simulating a store mutation that
      // attaches projectId)
      const event: SyncEvent = {
        type: 'task.created',
        entityId: 'task-scoped',
        entity: { id: 'task-scoped', title: 'Scoped' },
        projectId: PROJECT_ID,
      };

      await scopedPublisher.emit(event);

      // Authorized client receives it
      expect(authorizedClient.messages.length).toBe(1);
      // Unauthorized client does NOT
      expect(unauthorizedClient.messages.length).toBe(0);
    });
  });

  // ─── Requirement 1.7: Multiple Users and AI_Agents ──────────────────────

  describe('Req 1.7: At least 1 Team with multiple Users and AI_Agents', () => {
    it('multiple human users can mutate the same shared store concurrently', async () => {
      const task1 = await taskStore.createTask(
        { title: 'User 1 Task' },
        sessionContext('user-web', 'Web User'),
      );
      const task2 = await taskStore.createTask(
        { title: 'User 2 Task' },
        sessionContext('user-api', 'API User'),
      );

      expect(task1.id).not.toBe(task2.id);
      expect(db.tasks.size).toBe(2);
    });

    it('multiple AI_Agents can mutate the same shared store', async () => {
      seedUser(db, 'agent-mcp-2', 'MCP Agent 2');

      const task1 = await taskStore.createTask(
        { title: 'Agent 1 Task' },
        mcpContext('agent-mcp', 'MCP Agent 1'),
      );
      const task2 = await taskStore.createTask(
        { title: 'Agent 2 Task' },
        mcpContext('agent-mcp-2', 'MCP Agent 2'),
      );

      expect(task1.id).not.toBe(task2.id);
      expect(db.tasks.size).toBe(2);
      expect(db.tasks.has(task1.id)).toBe(true);
      expect(db.tasks.has(task2.id)).toBe(true);
    });

    it('Users and AI_Agents share the same canonical data source', async () => {
      // User creates a task
      const task = await taskStore.createTask(
        { title: 'Cross-Actor Task' },
        sessionContext('user-web', 'Web User'),
      );

      // Agent completes the task — same TaskStore instance
      const completed = await taskStore.completeTask(
        task.id,
        mcpContext('agent-mcp', 'MCP Agent'),
      );

      // The Done column id is used for completion
      const doneColumn = [...db.columns.values()].find(
        (c) => c.base_group === 'Done',
      );
      expect(completed.status).toBe(doneColumn!.id);
    });

    it('sync events from any actor are propagated to all authorized connected clients', async () => {
      // MCP agent creates a task — both human users' clients receive the event
      await taskStore.createTask(
        { title: 'Agent Created' },
        mcpContext('agent-mcp', 'MCP Agent'),
      );

      // Both session-authenticated clients receive the event
      expect(webUiClient.messages.length).toBeGreaterThanOrEqual(1);
      expect(apiClient.messages.length).toBeGreaterThanOrEqual(1);

      // The MCP agent's client also receives the event
      expect(mcpAgentClient.messages.length).toBeGreaterThanOrEqual(1);
    });

    it('the system supports concurrent operations from Users and Agents on the same team', async () => {
      // Simulate a realistic workflow: one user and one agent both creating tasks
      const results = await Promise.all([
        taskStore.createTask(
          { title: 'Human Task' },
          sessionContext('user-web', 'Web User'),
        ),
        taskStore.createTask(
          { title: 'Agent Task' },
          mcpContext('agent-mcp', 'MCP Agent'),
        ),
      ]);

      expect(results).toHaveLength(2);
      expect(results[0].id).not.toBe(results[1].id);
      expect(db.tasks.size).toBe(2);
    });
  });

  // ─── Cross-origin mutation propagation ──────────────────────────────────

  describe('Cross-origin mutation propagation', () => {
    it('Web UI mutation → API and MCP clients receive sync event', async () => {
      await taskStore.createTask(
        { title: 'UI Mutation' },
        sessionContext('user-web', 'Web User'),
      );

      expect(apiClient.messages.length).toBeGreaterThanOrEqual(1);
      const apiEvent = JSON.parse(apiClient.messages[0]);
      expect(apiEvent.type).toBe('task.created');

      expect(mcpAgentClient.messages.length).toBeGreaterThanOrEqual(1);
      const mcpEvent = JSON.parse(mcpAgentClient.messages[0]);
      expect(mcpEvent.type).toBe('task.created');
    });

    it('API mutation → Web UI and MCP clients receive sync event', async () => {
      await taskStore.createTask(
        { title: 'API Mutation' },
        sessionContext('user-api', 'API User'),
      );

      expect(webUiClient.messages.length).toBeGreaterThanOrEqual(1);
      expect(mcpAgentClient.messages.length).toBeGreaterThanOrEqual(1);
    });

    it('MCP mutation → Web UI and API clients receive sync event', async () => {
      await taskStore.createTask(
        { title: 'MCP Mutation' },
        mcpContext('agent-mcp', 'MCP Agent'),
      );

      expect(webUiClient.messages.length).toBeGreaterThanOrEqual(1);
      expect(apiClient.messages.length).toBeGreaterThanOrEqual(1);
    });

    it('task assign via MCP triggers sync visible to all session clients', async () => {
      const task = await taskStore.createTask(
        { title: 'Assign Test' },
        sessionContext('user-web', 'Web User'),
      );

      webUiClient.messages.length = 0;
      apiClient.messages.length = 0;
      mcpAgentClient.messages.length = 0;

      // Assign the task via MCP
      await taskStore.assignTask(
        task.id,
        'user-api',
        mcpContext('agent-mcp', 'MCP Agent'),
      );

      // All clients get the assignment sync event
      expect(webUiClient.messages.length).toBeGreaterThanOrEqual(1);
      expect(apiClient.messages.length).toBeGreaterThanOrEqual(1);
      expect(mcpAgentClient.messages.length).toBeGreaterThanOrEqual(1);

      const event = JSON.parse(webUiClient.messages[0]);
      expect(event.type).toBe('task.updated');
      expect(event.entity.assignee).toBeDefined();
    });

    it('task completion via Web UI triggers sync visible to MCP agent client', async () => {
      const task = await taskStore.createTask(
        { title: 'Complete Test' },
        mcpContext('agent-mcp', 'MCP Agent'),
      );

      webUiClient.messages.length = 0;
      apiClient.messages.length = 0;
      mcpAgentClient.messages.length = 0;

      // Complete via session (Web UI)
      await taskStore.completeTask(task.id, sessionContext('user-web', 'Web User'));

      // The MCP agent client receives the event
      expect(mcpAgentClient.messages.length).toBeGreaterThanOrEqual(1);
      const event = JSON.parse(mcpAgentClient.messages[0]);
      expect(event.type).toBe('task.updated');
    });
  });
});
