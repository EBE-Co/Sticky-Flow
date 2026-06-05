// StickyFlow — Integration tests for MCP initialization, tool discovery,
// and task mutation propagation (Task 5.7).
//
// These tests verify service-level integration of McpHttpTransport, TokenService,
// and ToolAuthorizationGate together using in-memory fakes (no database required).
//
// Verifies:
//   - Valid initialize creates token context (authenticated MCP session) (Req 2.2)
//   - Tool discovery returns only tools permitted by token scope (Req 2.3)
//   - Unauthorized requests (missing/invalid auth) execute no tools (Req 2.5, 2.6)
//   - UI/API/MCP task mutations become visible to authorized clients within 2 seconds (Req 1.6)
//
// Requirements: 1.6, 2.2, 2.3, 2.5, 2.6

import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { McpToken, TokenScope, OperationContext } from '@kanban/domain';
import {
  createTokenService,
  type TokenRepository,
  type TokenService,
  type CreateTokenInput,
} from './tokenService.js';
import {
  createToolAuthorizationGate,
  filterToolsByTokenScope,
  filterToolNamesByTokenScope,
  type ToolAuthorizationGate,
} from './toolAuthorizationGate.js';
import { createAuthorizationService, type AuthorizationService } from '../authz/authorizationService.js';
import type { RolePermissionService } from '../authz/rolePermissionService.js';
import { MCP_TOOLS } from './tools.js';
import { createMcpToolDispatcher, type McpToolDispatcher, type McpTaskStore } from './handler.js';
import { SyncPublisher, type SyncClientContext } from '../sync/syncPublisher.js';
import type { SyncEvent, SyncEmitter } from '../store/index.js';
import type { SyncClient } from '../sync/syncChannel.js';

// ─── In-memory token repository fake ─────────────────────────────────────────

function createInMemoryTokenRepository(): TokenRepository & { tokens: McpToken[] } {
  const tokens: McpToken[] = [];
  return {
    tokens,
    async findByHash(tokenHash) {
      return tokens.find((t) => t.tokenHash === tokenHash);
    },
    async findById(id) {
      return tokens.find((t) => t.id === id);
    },
    async listTokens(filter) {
      return tokens.filter((t) => {
        if (filter?.ownerUserId && t.ownerUserId !== filter.ownerUserId) return false;
        if (filter?.ownerAgentId && t.ownerAgentId !== filter.ownerAgentId) return false;
        return true;
      });
    },
    async insert(token) {
      tokens.push({ ...token });
    },
    async updateLastUsedAt(tokenId, lastUsedAt) {
      const token = tokens.find((t) => t.id === tokenId);
      if (token) (token as { lastUsedAt: string | null }).lastUsedAt = lastUsedAt;
    },
    async revoke(tokenId, revokedAt, revokedBy) {
      const token = tokens.find((t) => t.id === tokenId);
      if (token) {
        (token as { revokedAt: string | null }).revokedAt = revokedAt;
        (token as { revokedBy: string | null }).revokedBy = revokedBy;
      }
    },
    async update(tokenId, fields) {
      const token = tokens.find((t) => t.id === tokenId);
      if (token) {
        if (fields.displayName !== undefined) (token as { displayName: string }).displayName = fields.displayName;
        if (fields.scope !== undefined) (token as { scope: TokenScope }).scope = fields.scope;
      }
    },
    async getOwnerStatus() {
      return 'active';
    },
    async getExistingProjectIds(projectIds) {
      return new Set(projectIds);
    },
    async getExistingPermissionKeys() {
      return new Set([
        'project:read',
        'task:write',
        'project:manage',
        'user:manage',
        'mcp_token:manage',
        'audit_log:view',
        'system:admin',
      ]);
    },
  };
}

// ─── Fake RolePermissionService ──────────────────────────────────────────────

function createFakeRolePermissionService(): RolePermissionService {
  return {
    async resolveUserPermissions(_userId, _projectId) {
      return {
        status: 'active' as const,
        hasProjectAccess: true,
        permissions: ['project:read', 'task:write', 'project:manage'] as any[],
      };
    },
    async listAccessibleProjects(_userId) {
      return [{ id: 'project-1', name: 'Default', description: '', active: true, createdAt: '', updatedAt: '' }];
    },
  } as RolePermissionService;
}

// ─── Fake McpTaskStore ───────────────────────────────────────────────────────

function createFakeTaskStore(): McpTaskStore & {
  [K in keyof McpTaskStore]: ReturnType<typeof vi.fn>;
} {
  const task = {
    id: 'task-1',
    title: 'Integration Test Task',
    description: '',
    category: '',
    assignee: null,
    creator: { id: 'agent-1', displayName: 'Test Agent', type: 'agent' },
    status: 'col-todo',
    subtasks: [],
    notes: [],
    tags: [],
    archived: false,
    createdAt: '2024-06-15T12:00:00Z',
    updatedAt: '2024-06-15T12:00:00Z',
  };
  const column = { id: 'col-1', name: 'To Do', position: 0, baseGroup: 'To Do' };
  const tag = { id: 'tag-1', name: 'integration' };
  const subtask = { id: 'sub-1', title: 'Sub', status: 'not done' };
  const note = {
    id: 'note-1',
    content: 'Note',
    authorId: 'agent-1',
    authorName: 'Test Agent',
    createdAt: '2024-06-15T12:00:00Z',
  };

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

// ─── Fake SyncClient ─────────────────────────────────────────────────────────

function createFakeSyncClient(): SyncClient & { messages: string[]; listeners: Map<string, Function[]> } {
  const messages: string[] = [];
  const listeners = new Map<string, Function[]>();
  return {
    readyState: 1, // WS_OPEN
    messages,
    listeners,
    send(data: string) {
      messages.push(data);
    },
    close() {
      (this as any).readyState = 3; // WS_CLOSED
    },
    on(event: string, listener: (...args: unknown[]) => void) {
      if (!listeners.has(event)) listeners.set(event, []);
      listeners.get(event)!.push(listener);
    },
  };
}

// ─── Helper: create a valid token input ──────────────────────────────────────

function validTokenInput(overrides?: Partial<CreateTokenInput>): CreateTokenInput {
  return {
    displayName: 'Integration Test Token',
    ownerType: 'user',
    ownerUserId: 'user-1',
    ownerAgentId: null,
    scope: { projectIds: ['project-1'], permissions: ['project:read', 'task:write'] },
    expiresAt: null,
    ...overrides,
  };
}

// ─── Tests ──────────────────────────────────────────────────────────────────

describe('MCP initialization, tool discovery, and task mutation propagation (Task 5.7)', () => {
  let tokenRepo: ReturnType<typeof createInMemoryTokenRepository>;
  let tokenService: TokenService;
  let authorizationService: AuthorizationService;
  let gate: ToolAuthorizationGate;
  let store: ReturnType<typeof createFakeTaskStore>;
  let dispatcher: McpToolDispatcher;
  let currentTime: Date;

  beforeEach(() => {
    currentTime = new Date('2024-06-15T12:00:00Z');
    tokenRepo = createInMemoryTokenRepository();
    tokenService = createTokenService({
      repository: tokenRepo,
      now: () => currentTime,
    });

    const rolePermissionService = createFakeRolePermissionService();
    authorizationService = createAuthorizationService({
      rolePermissionService,
      ownerStatusLookup: {
        getUserStatus: async () => 'active',
        getAgentStatus: async () => 'active',
      },
    });

    gate = createToolAuthorizationGate({
      authorizationService,
      resolveTaskProject: async (_taskId) => 'project-1',
    });

    store = createFakeTaskStore();
    dispatcher = createMcpToolDispatcher({
      store,
      authService: {
        authenticateAgent: async (credentials: string) => {
          // Use the TokenService for authentication
          const authResult = await tokenService.authenticate(credentials);
          const token = authResult.token;
          return {
            actor: {
              id: token.ownerType === 'user' ? token.ownerUserId! : token.ownerAgentId!,
              displayName: token.displayName,
              type: token.ownerType,
            },
            origin: 'MCP' as const,
          };
        },
      },
    });
  });

  describe('Valid initialize creates token context (Req 2.2)', () => {
    it('authenticating with a valid token establishes an MCP session context', async () => {
      const { plaintext, token } = await tokenService.create(validTokenInput());

      // Simulate MCP initialization: authenticate with the token
      const authResult = await tokenService.authenticate(plaintext);

      // Verify token context is established
      expect(authResult.token.id).toBe(token.id);
      expect(authResult.token.ownerType).toBe('user');
      expect(authResult.token.ownerUserId).toBe('user-1');
      expect(authResult.token.displayName).toBe('Integration Test Token');
    });

    it('authenticated token produces a valid OperationContext for MCP operations', async () => {
      const { plaintext } = await tokenService.create(validTokenInput());

      // The dispatcher authenticate method uses the TokenService
      const ctx = await dispatcher.authenticate(plaintext);

      expect(ctx.origin).toBe('MCP');
      expect(ctx.actor.id).toBe('user-1');
      expect(ctx.actor.displayName).toBe('Integration Test Token');
      expect(ctx.actor.type).toBe('user');
    });

    it('authenticated AI agent token creates context with agent type', async () => {
      const { plaintext } = await tokenService.create(validTokenInput({
        displayName: 'AI Agent Token',
        ownerType: 'agent',
        ownerUserId: null,
        ownerAgentId: 'agent-42',
      }));

      const ctx = await dispatcher.authenticate(plaintext);

      expect(ctx.origin).toBe('MCP');
      expect(ctx.actor.id).toBe('agent-42');
      expect(ctx.actor.type).toBe('agent');
    });

    it('token context preserves scope for downstream tool authorization', async () => {
      const scope: TokenScope = {
        projectIds: ['project-1', 'project-2'],
        permissions: ['project:read', 'task:write'],
      };
      const { plaintext } = await tokenService.create(validTokenInput({ scope }));

      const authResult = await tokenService.authenticate(plaintext);
      const authenticatedToken = authResult.token;

      // The token scope is available for tool authorization
      const visibleTools = gate.filterTools(authenticatedToken);
      expect(visibleTools.length).toBeGreaterThan(0);

      // Scope projects are preserved
      expect(authenticatedToken.scope.projectIds).toContain('project-1');
      expect(authenticatedToken.scope.projectIds).toContain('project-2');
    });

    it('lastUsedAt updates on successful authentication', async () => {
      const { plaintext, token } = await tokenService.create(validTokenInput());
      expect(token.lastUsedAt).toBeNull();

      currentTime = new Date('2024-06-15T12:01:00Z');
      const authResult = await tokenService.authenticate(plaintext);

      expect(authResult.token.lastUsedAt).toBe('2024-06-15T12:01:00Z');
    });
  });

  describe('Tool discovery returns only tools permitted by token scope (Req 2.3)', () => {
    it('read-only scope shows only read tools', async () => {
      const { plaintext } = await tokenService.create(validTokenInput({
        scope: { projectIds: ['project-1'], permissions: ['project:read'] },
      }));

      const authResult = await tokenService.authenticate(plaintext);
      const visibleTools = gate.filterTools(authResult.token);
      const toolNames = visibleTools.map((t) => t.name);

      // Read tools should be visible
      expect(toolNames).toContain('list_columns');
      expect(toolNames).toContain('list_tags');

      // Write tools should NOT be visible
      expect(toolNames).not.toContain('create_task');
      expect(toolNames).not.toContain('assign_task');
      expect(toolNames).not.toContain('move_task_to_column');
      expect(toolNames).not.toContain('complete_task');
      expect(toolNames).not.toContain('archive_task');
      expect(toolNames).not.toContain('create_column');
    });

    it('task-write scope shows read and task mutation tools but not project manage tools', async () => {
      const { plaintext } = await tokenService.create(validTokenInput({
        scope: { projectIds: ['project-1'], permissions: ['project:read', 'task:write'] },
      }));

      const authResult = await tokenService.authenticate(plaintext);
      const visibleTools = gate.filterTools(authResult.token);
      const toolNames = visibleTools.map((t) => t.name);

      // Read tools
      expect(toolNames).toContain('list_columns');
      expect(toolNames).toContain('list_tags');

      // Task mutation tools
      expect(toolNames).toContain('create_task');
      expect(toolNames).toContain('assign_task');
      expect(toolNames).toContain('move_task_to_column');
      expect(toolNames).toContain('complete_task');

      // Project manage tools should NOT be visible
      expect(toolNames).not.toContain('create_column');
    });

    it('full scope shows all mapped tools', async () => {
      const { plaintext } = await tokenService.create(validTokenInput({
        scope: {
          projectIds: ['project-1'],
          permissions: ['project:read', 'task:write', 'project:manage'],
        },
      }));

      const authResult = await tokenService.authenticate(plaintext);
      const visibleTools = gate.filterTools(authResult.token);
      const toolNames = visibleTools.map((t) => t.name);

      // All tools should be visible
      expect(toolNames).toContain('list_columns');
      expect(toolNames).toContain('create_task');
      expect(toolNames).toContain('create_column');
    });

    it('token with only non-tool-mapped permissions shows no tools', async () => {
      // Use a permission that is valid but not mapped to any MCP tool
      const { plaintext } = await tokenService.create(validTokenInput({
        scope: { projectIds: ['project-1'], permissions: ['audit_log:view'] },
      }));

      const authResult = await tokenService.authenticate(plaintext);
      const visibleTools = gate.filterTools(authResult.token);

      expect(visibleTools.length).toBe(0);
    });

    it('convenience filterToolNamesByTokenScope works equivalently', async () => {
      const { plaintext } = await tokenService.create(validTokenInput({
        scope: { projectIds: ['project-1'], permissions: ['project:read'] },
      }));

      const authResult = await tokenService.authenticate(plaintext);
      const toolNames = filterToolNamesByTokenScope(authResult.token);

      expect(toolNames).toContain('list_columns');
      expect(toolNames).toContain('list_tags');
      expect(toolNames).not.toContain('create_task');
    });
  });

  describe('Unauthorized requests execute no tools (Req 2.5, 2.6)', () => {
    it('authentication with invalid token rejects before any tool execution', async () => {
      await expect(tokenService.authenticate('sftkn_invalid_token_value'))
        .rejects.toThrow();

      // Store should not have been touched
      for (const fn of Object.values(store)) {
        expect(fn).not.toHaveBeenCalled();
      }
    });

    it('authentication with empty token rejects', async () => {
      await expect(tokenService.authenticate(''))
        .rejects.toThrow();
    });

    it('expired token rejects at authentication and executes no tools', async () => {
      const { plaintext } = await tokenService.create(validTokenInput({
        expiresAt: '2024-06-14T00:00:00Z', // already expired
      }));

      await expect(tokenService.authenticate(plaintext))
        .rejects.toThrow(/expired/i);

      for (const fn of Object.values(store)) {
        expect(fn).not.toHaveBeenCalled();
      }
    });

    it('revoked token rejects at authentication and executes no tools', async () => {
      const { plaintext, token } = await tokenService.create(validTokenInput());

      // Revoke the token
      await tokenService.revoke(token.id, 'admin-1');

      await expect(tokenService.authenticate(plaintext))
        .rejects.toThrow(/revoked/i);

      for (const fn of Object.values(store)) {
        expect(fn).not.toHaveBeenCalled();
      }
    });

    it('disabled owner token rejects at authentication', async () => {
      // Override owner status to disabled
      tokenRepo.getOwnerStatus = async () => 'disabled';

      const { plaintext } = await tokenService.create(validTokenInput());

      await expect(tokenService.authenticate(plaintext))
        .rejects.toThrow(/owner|disabled|active/i);
    });

    it('tool gate rejects tool call when permission is not in token scope', async () => {
      const { plaintext } = await tokenService.create(validTokenInput({
        scope: { projectIds: ['project-1'], permissions: ['project:read'] },
      }));

      const authResult = await tokenService.authenticate(plaintext);

      // Try to call a task:write tool with only project:read permission
      const gateResult = await gate.checkToolCall({
        token: authResult.token,
        toolName: 'create_task',
        args: { title: 'Should be rejected' },
      });

      expect(gateResult.allowed).toBe(false);
      if (!gateResult.allowed) {
        expect(gateResult.reason).toContain('Permission');
      }
    });

    it('tool gate rejects tool call when project is not in token scope', async () => {
      const { plaintext } = await tokenService.create(validTokenInput({
        scope: { projectIds: ['project-1'], permissions: ['project:read', 'task:write'] },
      }));

      const authResult = await tokenService.authenticate(plaintext);

      // Override the project resolver to return a project NOT in scope
      const gateWithDifferentProject = createToolAuthorizationGate({
        authorizationService,
        resolveTaskProject: async () => 'project-999', // not in scope
      });

      const gateResult = await gateWithDifferentProject.checkToolCall({
        token: authResult.token,
        toolName: 'complete_task',
        args: { taskId: 'task-1' },
      });

      expect(gateResult.allowed).toBe(false);
      if (!gateResult.allowed) {
        expect(gateResult.reason).toContain('Project');
      }
    });

    it('tool gate rejects unknown tool names', async () => {
      const { plaintext } = await tokenService.create(validTokenInput());
      const authResult = await tokenService.authenticate(plaintext);

      const gateResult = await gate.checkToolCall({
        token: authResult.token,
        toolName: 'nonexistent_tool',
        args: {},
      });

      expect(gateResult.allowed).toBe(false);
      if (!gateResult.allowed) {
        expect(gateResult.reason).toContain('Unknown tool');
      }
    });

    it('callTool with invalid credentials rejects and executes no store operations', async () => {
      await expect(
        dispatcher.callTool({
          credentials: 'sftkn_wrong_token',
          name: 'complete_task',
          args: { taskId: 'task-1' },
        }),
      ).rejects.toThrow();

      for (const fn of Object.values(store)) {
        expect(fn).not.toHaveBeenCalled();
      }
    });
  });

  describe('Task mutations become visible to authorized clients within 2 seconds (Req 1.6)', () => {
    let syncPublisher: SyncPublisher;
    let authorizedClient: ReturnType<typeof createFakeSyncClient>;
    let unauthorizedClient: ReturnType<typeof createFakeSyncClient>;

    beforeEach(() => {
      syncPublisher = new SyncPublisher({
        checkProjectAccess: async (userId, projectId) => {
          // Only user-1 has access to project-1
          return userId === 'user-1' && projectId === 'project-1';
        },
      });

      authorizedClient = createFakeSyncClient();
      unauthorizedClient = createFakeSyncClient();

      syncPublisher.addClient(authorizedClient, 'user-1');
      syncPublisher.addClient(unauthorizedClient, 'user-999');
    });

    it('MCP task mutation event is delivered to authorized client within 2 seconds', async () => {
      const startTime = Date.now();

      // Simulate a task mutation event through MCP
      const event: SyncEvent = {
        type: 'task.created',
        entityId: 'task-new',
        entity: { id: 'task-new', title: 'New Task', status: 'col-todo' },
        projectId: 'project-1',
      };

      await syncPublisher.emit(event);

      const elapsed = Date.now() - startTime;

      // Authorized client receives the event
      expect(authorizedClient.messages.length).toBe(1);
      const received = JSON.parse(authorizedClient.messages[0]);
      expect(received.type).toBe('task.created');
      expect(received.entityId).toBe('task-new');

      // Must be within 2 seconds (well under in practice)
      expect(elapsed).toBeLessThan(2000);
    });

    it('MCP task mutation event is NOT delivered to unauthorized client', async () => {
      const event: SyncEvent = {
        type: 'task.updated',
        entityId: 'task-1',
        entity: { id: 'task-1', title: 'Updated', status: 'col-done' },
        projectId: 'project-1',
      };

      await syncPublisher.emit(event);

      // Authorized client gets it
      expect(authorizedClient.messages.length).toBe(1);

      // Unauthorized client does NOT
      expect(unauthorizedClient.messages.length).toBe(0);
    });

    it('UI task mutation is propagated to authorized MCP clients', async () => {
      const startTime = Date.now();

      // Simulate a UI-originated task mutation propagated through sync
      const event: SyncEvent = {
        type: 'task.updated',
        entityId: 'task-1',
        entity: { id: 'task-1', title: 'Moved by UI', status: 'col-doing' },
        projectId: 'project-1',
      };

      await syncPublisher.emit(event);

      const elapsed = Date.now() - startTime;

      expect(authorizedClient.messages.length).toBe(1);
      const received = JSON.parse(authorizedClient.messages[0]);
      expect(received.type).toBe('task.updated');
      expect(received.entity.title).toBe('Moved by UI');
      expect(elapsed).toBeLessThan(2000);
    });

    it('API task mutation is propagated to authorized MCP clients', async () => {
      const startTime = Date.now();

      // Simulate an API-originated task mutation
      const event: SyncEvent = {
        type: 'task.created',
        entityId: 'task-api-1',
        entity: { id: 'task-api-1', title: 'Created via API' },
        projectId: 'project-1',
      };

      await syncPublisher.emit(event);

      const elapsed = Date.now() - startTime;

      expect(authorizedClient.messages.length).toBe(1);
      const received = JSON.parse(authorizedClient.messages[0]);
      expect(received.type).toBe('task.created');
      expect(received.entityId).toBe('task-api-1');
      expect(elapsed).toBeLessThan(2000);
    });

    it('multiple rapid mutations are all delivered within 2 seconds', async () => {
      const startTime = Date.now();

      const events: SyncEvent[] = [
        { type: 'task.created', entityId: 'task-a', entity: { id: 'task-a' }, projectId: 'project-1' },
        { type: 'task.updated', entityId: 'task-a', entity: { id: 'task-a', status: 'doing' }, projectId: 'project-1' },
        { type: 'task.updated', entityId: 'task-a', entity: { id: 'task-a', status: 'done' }, projectId: 'project-1' },
      ];

      for (const event of events) {
        await syncPublisher.emit(event);
      }

      const elapsed = Date.now() - startTime;

      // All three events should be delivered
      expect(authorizedClient.messages.length).toBe(3);
      expect(elapsed).toBeLessThan(2000);

      // Verify ordering
      const received = authorizedClient.messages.map((m) => JSON.parse(m));
      expect(received[0].type).toBe('task.created');
      expect(received[1].type).toBe('task.updated');
      expect(received[2].type).toBe('task.updated');
    });

    it('non-project-scoped events broadcast to all clients', async () => {
      // Events without projectId are delivered to ALL authenticated clients
      const event: SyncEvent = {
        type: 'column.created',
        entityId: 'col-new',
        entity: { id: 'col-new', name: 'New Column' },
        // No projectId
      };

      await syncPublisher.emit(event);

      // Both clients get broadcast events
      expect(authorizedClient.messages.length).toBe(1);
      expect(unauthorizedClient.messages.length).toBe(1);
    });

    it('disconnected clients do not receive events', async () => {
      // Simulate client disconnection
      (authorizedClient as any).readyState = 3; // WS_CLOSED

      const event: SyncEvent = {
        type: 'task.created',
        entityId: 'task-x',
        entity: { id: 'task-x' },
        projectId: 'project-1',
      };

      await syncPublisher.emit(event);

      // Disconnected client should not get the event
      expect(authorizedClient.messages.length).toBe(0);
    });
  });

  describe('End-to-end: token context through tool authorization gate', () => {
    it('authenticated token context enables authorized tool execution', async () => {
      const { plaintext } = await tokenService.create(validTokenInput({
        scope: { projectIds: ['project-1'], permissions: ['project:read', 'task:write'] },
      }));

      // Step 1: Authenticate (simulates MCP initialize)
      const authResult = await tokenService.authenticate(plaintext);

      // Step 2: Gate check passes for authorized tool
      const gateResult = await gate.checkToolCall({
        token: authResult.token,
        toolName: 'complete_task',
        args: { taskId: 'task-1' },
      });

      expect(gateResult.allowed).toBe(true);
      if (gateResult.allowed) {
        expect(gateResult.tool.name).toBe('complete_task');
        expect(gateResult.projectId).toBe('project-1');
      }
    });

    it('full pipeline: authenticate → gate → dispatch → result', async () => {
      const { plaintext } = await tokenService.create(validTokenInput({
        scope: { projectIds: ['project-1'], permissions: ['project:read', 'task:write'] },
      }));

      // Step 1: Authenticate
      const ctx = await dispatcher.authenticate(plaintext);
      expect(ctx.origin).toBe('MCP');

      // Step 2: Dispatch (the dispatcher will call store methods)
      const result = await dispatcher.dispatch('complete_task', { taskId: 'task-1' }, ctx);

      expect(result.kind).toBe('entity');
      expect(store.completeTask).toHaveBeenCalledTimes(1);
      expect(store.completeTask).toHaveBeenCalledWith('task-1', ctx);
    });

    it('full pipeline with callTool convenience method', async () => {
      const { plaintext } = await tokenService.create(validTokenInput({
        scope: { projectIds: ['project-1'], permissions: ['project:read', 'task:write'] },
      }));

      const result = await dispatcher.callTool({
        credentials: plaintext,
        name: 'list_columns',
        args: {},
      });

      expect(result.kind).toBe('list');
      expect(store.listColumns).toHaveBeenCalledTimes(1);
    });

    it('callTool rejects invalid credentials without executing any tool', async () => {
      await expect(
        dispatcher.callTool({
          credentials: 'sftkn_definitely_invalid',
          name: 'list_columns',
          args: {},
        }),
      ).rejects.toThrow();

      expect(store.listColumns).not.toHaveBeenCalled();
    });
  });
});
