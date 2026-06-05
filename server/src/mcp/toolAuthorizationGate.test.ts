// @kanban/server — Unit tests for MCP_Tool authorization gate (Task 5.2).
//
// Tests the permission mapping, tool discovery filtering, and pre-execution
// gate checking to validate that:
//   - Each tool maps to a required permission and project-resolution rule.
//   - Tool discovery respects token scope permissions.
//   - The gate validates tool name, arguments, permission, and project access.
//
// Requirements: 2.3, 2.4, 5.3, 5.4, 5.5, 7.3

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { McpToken, PermissionKey } from '@kanban/domain';
import { MCP_TOOLS, MCP_TOOL_NAMES } from './tools.js';
import {
  TOOL_AUTHORIZATION_MAP,
  filterToolsByTokenScope,
  filterToolNamesByTokenScope,
  getToolPermission,
  getToolProjectResolution,
  createToolAuthorizationGate,
  type ToolAuthorizationGate,
  type ToolAuthorizationGateDeps,
} from './toolAuthorizationGate.js';
import type { AuthorizationService } from '../authz/authorizationService.js';

// ─── Helpers ────────────────────────────────────────────────────────────────

function makeToken(overrides: Partial<McpToken> = {}): McpToken {
  return {
    id: 'tok-1',
    tokenHash: 'hash-abc',
    displayName: 'Test Token',
    ownerType: 'user',
    ownerUserId: 'user-1',
    ownerAgentId: null,
    scope: {
      projectIds: ['proj-1'],
      permissions: ['project:read', 'task:write'] as PermissionKey[],
    },
    createdAt: '2024-01-01T00:00:00Z',
    expiresAt: null,
    revokedAt: null,
    revokedBy: null,
    lastUsedAt: null,
    ...overrides,
  };
}

function makeAuthorizationService(overrides: Partial<AuthorizationService> = {}): AuthorizationService {
  return {
    authorizeUser: vi.fn().mockResolvedValue({ allowed: true }),
    authorizeToken: vi.fn().mockResolvedValue({ allowed: true }),
    filterProjectsForUser: vi.fn().mockResolvedValue([]),
    filterTasksForPrincipal: vi.fn().mockResolvedValue([]),
    ...overrides,
  };
}

function makeGateDeps(overrides: Partial<ToolAuthorizationGateDeps> = {}): ToolAuthorizationGateDeps {
  return {
    authorizationService: makeAuthorizationService(),
    resolveTaskProject: vi.fn().mockResolvedValue('proj-1'),
    ...overrides,
  };
}

// ─── Permission Mapping ─────────────────────────────────────────────────────

describe('TOOL_AUTHORIZATION_MAP', () => {
  it('maps every catalog tool to a permission and resolution rule', () => {
    for (const name of MCP_TOOL_NAMES) {
      const mapping = TOOL_AUTHORIZATION_MAP[name];
      expect(mapping).toBeDefined();
      expect(mapping.requiredPermission).toBeDefined();
      expect(typeof mapping.requiredPermission).toBe('string');
      expect(mapping.projectResolution).toBeDefined();
      expect(['from-args', 'read-all', 'none']).toContain(mapping.projectResolution);
    }
  });

  it('assigns project:read to list_columns and list_tags', () => {
    expect(TOOL_AUTHORIZATION_MAP.list_columns.requiredPermission).toBe('project:read');
    expect(TOOL_AUTHORIZATION_MAP.list_tags.requiredPermission).toBe('project:read');
  });

  it('assigns task:write to task mutation tools', () => {
    const taskMutationTools = [
      'create_task', 'assign_task', 'move_task_to_column',
      'complete_task', 'archive_task', 'create_subtask',
      'update_subtask_status', 'add_note', 'create_tag',
      'add_tag_to_task', 'remove_tag_from_task',
    ];
    for (const tool of taskMutationTools) {
      expect(TOOL_AUTHORIZATION_MAP[tool].requiredPermission).toBe('task:write');
    }
  });

  it('assigns project:manage to create_column', () => {
    expect(TOOL_AUTHORIZATION_MAP.create_column.requiredPermission).toBe('project:manage');
  });
});

describe('getToolPermission / getToolProjectResolution', () => {
  it('returns the permission for known tools', () => {
    expect(getToolPermission('list_columns')).toBe('project:read');
    expect(getToolPermission('create_task')).toBe('task:write');
    expect(getToolPermission('create_column')).toBe('project:manage');
  });

  it('returns undefined for unknown tools', () => {
    expect(getToolPermission('nonexistent_tool')).toBeUndefined();
    expect(getToolProjectResolution('nonexistent_tool')).toBeUndefined();
  });

  it('returns from-args for task mutation tools that reference a task', () => {
    expect(getToolProjectResolution('assign_task')).toBe('from-args');
    expect(getToolProjectResolution('complete_task')).toBe('from-args');
  });

  it('returns read-all for list_columns', () => {
    expect(getToolProjectResolution('list_columns')).toBe('read-all');
  });

  it('returns none for list_tags', () => {
    expect(getToolProjectResolution('list_tags')).toBe('none');
  });
});

// ─── Tool Discovery Filter ──────────────────────────────────────────────────

describe('filterToolsByTokenScope', () => {
  it('returns all tools when token has all permissions', () => {
    const token = makeToken({
      scope: {
        projectIds: ['proj-1'],
        permissions: ['project:read', 'task:write', 'project:manage'],
      },
    });
    const visible = filterToolsByTokenScope(token);
    expect(visible).toHaveLength(MCP_TOOLS.length);
  });

  it('returns only read tools for read-only scope (Req 5.5)', () => {
    const token = makeToken({
      scope: {
        projectIds: ['proj-1'],
        permissions: ['project:read'],
      },
    });
    const visible = filterToolsByTokenScope(token);
    const names = visible.map((t) => t.name);
    expect(names).toContain('list_columns');
    expect(names).toContain('list_tags');
    expect(names).not.toContain('create_task');
    expect(names).not.toContain('create_column');
  });

  it('returns read + task-write tools for task:write scope', () => {
    const token = makeToken({
      scope: {
        projectIds: ['proj-1'],
        permissions: ['project:read', 'task:write'],
      },
    });
    const visible = filterToolsByTokenScope(token);
    const names = visible.map((t) => t.name);
    expect(names).toContain('list_columns');
    expect(names).toContain('create_task');
    expect(names).not.toContain('create_column');
  });

  it('returns empty array when token has no relevant permissions', () => {
    const token = makeToken({
      scope: {
        projectIds: ['proj-1'],
        permissions: ['user:manage'],
      },
    });
    const visible = filterToolsByTokenScope(token);
    expect(visible).toHaveLength(0);
  });

  it('filterToolNamesByTokenScope returns names only', () => {
    const token = makeToken({
      scope: {
        projectIds: ['proj-1'],
        permissions: ['project:read'],
      },
    });
    const names = filterToolNamesByTokenScope(token);
    expect(names).toEqual(expect.arrayContaining(['list_columns', 'list_tags']));
    expect(names.every((n) => typeof n === 'string')).toBe(true);
  });
});

// ─── Authorization Gate ─────────────────────────────────────────────────────

describe('createToolAuthorizationGate', () => {
  let gate: ToolAuthorizationGate;
  let deps: ToolAuthorizationGateDeps;

  beforeEach(() => {
    deps = makeGateDeps();
    gate = createToolAuthorizationGate(deps);
  });

  describe('filterTools', () => {
    it('delegates to filterToolsByTokenScope', () => {
      const token = makeToken({
        scope: { projectIds: ['proj-1'], permissions: ['project:read'] },
      });
      const visible = gate.filterTools(token);
      expect(visible.map((t) => t.name)).toContain('list_columns');
      expect(visible.map((t) => t.name)).not.toContain('create_task');
    });
  });

  describe('checkToolCall', () => {
    it('rejects unknown tool names (Req 2.4)', async () => {
      const token = makeToken();
      const result = await gate.checkToolCall({
        token,
        toolName: 'nonexistent_tool',
        args: {},
      });
      expect(result.allowed).toBe(false);
      if (!result.allowed) {
        expect(result.reason).toContain('Unknown tool');
      }
    });

    it('rejects invalid arguments (Req 2.4)', async () => {
      const token = makeToken();
      const result = await gate.checkToolCall({
        token,
        toolName: 'create_task',
        args: {}, // missing required 'title'
      });
      expect(result.allowed).toBe(false);
      if (!result.allowed) {
        expect(result.reason).toContain('Validation failed');
      }
    });

    it('rejects when permission is not in token scope (Req 5.3, 7.3)', async () => {
      const token = makeToken({
        scope: { projectIds: ['proj-1'], permissions: ['project:read'] },
      });
      const result = await gate.checkToolCall({
        token,
        toolName: 'create_task',
        args: { title: 'Test task' },
      });
      expect(result.allowed).toBe(false);
      if (!result.allowed) {
        expect(result.reason).toContain('not in token scope');
      }
    });

    it('rejects when project is not in token scope (Req 5.4)', async () => {
      const resolveTaskProject = vi.fn().mockResolvedValue('proj-unauthorized');
      deps = makeGateDeps({ resolveTaskProject });
      gate = createToolAuthorizationGate(deps);

      const token = makeToken({
        scope: { projectIds: ['proj-1'], permissions: ['task:write'] },
      });
      const result = await gate.checkToolCall({
        token,
        toolName: 'complete_task',
        args: { taskId: 'task-1' },
      });
      expect(result.allowed).toBe(false);
      if (!result.allowed) {
        expect(result.reason).toContain('Project not in token scope');
      }
    });

    it('rejects when authorization service denies', async () => {
      const authorizationService = makeAuthorizationService({
        authorizeToken: vi.fn().mockResolvedValue({ allowed: false, reason: 'Token expired.' }),
      });
      deps = makeGateDeps({ authorizationService });
      gate = createToolAuthorizationGate(deps);

      const token = makeToken();
      const result = await gate.checkToolCall({
        token,
        toolName: 'create_task',
        args: { title: 'Test' },
      });
      expect(result.allowed).toBe(false);
      if (!result.allowed) {
        expect(result.reason).toBe('Token expired.');
      }
    });

    it('allows valid tool calls with proper scope and project access', async () => {
      const token = makeToken({
        scope: { projectIds: ['proj-1'], permissions: ['task:write'] },
      });
      const result = await gate.checkToolCall({
        token,
        toolName: 'complete_task',
        args: { taskId: 'task-1' },
      });
      expect(result.allowed).toBe(true);
      if (result.allowed) {
        expect(result.tool.name).toBe('complete_task');
        expect(result.projectId).toBe('proj-1');
      }
    });

    it('allows read tools without project resolution', async () => {
      const token = makeToken({
        scope: { projectIds: ['proj-1'], permissions: ['project:read'] },
      });
      const result = await gate.checkToolCall({
        token,
        toolName: 'list_tags',
        args: {},
      });
      expect(result.allowed).toBe(true);
    });

    it('allows list_columns without specific project check', async () => {
      const token = makeToken({
        scope: { projectIds: ['proj-1'], permissions: ['project:read'] },
      });
      const result = await gate.checkToolCall({
        token,
        toolName: 'list_columns',
        args: {},
      });
      expect(result.allowed).toBe(true);
      if (result.allowed) {
        expect(result.projectId).toBeNull();
      }
    });

    it('resolves project from taskId argument for mutation tools', async () => {
      const resolveTaskProject = vi.fn().mockResolvedValue('proj-1');
      deps = makeGateDeps({ resolveTaskProject });
      gate = createToolAuthorizationGate(deps);

      const token = makeToken({
        scope: { projectIds: ['proj-1'], permissions: ['task:write'] },
      });
      await gate.checkToolCall({
        token,
        toolName: 'assign_task',
        args: { taskId: 'task-42', assigneeId: 'user-2' },
      });
      expect(resolveTaskProject).toHaveBeenCalledWith('task-42');
    });

    it('passes null projectId when task has no project (legacy)', async () => {
      const resolveTaskProject = vi.fn().mockResolvedValue(null);
      const authorizationService = makeAuthorizationService();
      deps = makeGateDeps({ resolveTaskProject, authorizationService });
      gate = createToolAuthorizationGate(deps);

      const token = makeToken({
        scope: { projectIds: ['proj-1'], permissions: ['task:write'] },
      });
      const result = await gate.checkToolCall({
        token,
        toolName: 'complete_task',
        args: { taskId: 'legacy-task' },
      });
      expect(result.allowed).toBe(true);
      if (result.allowed) {
        expect(result.projectId).toBeNull();
      }
    });

    it('handles create_task which has no taskId to resolve', async () => {
      const resolveTaskProject = vi.fn();
      deps = makeGateDeps({ resolveTaskProject });
      gate = createToolAuthorizationGate(deps);

      const token = makeToken({
        scope: { projectIds: ['proj-1'], permissions: ['task:write'] },
      });
      const result = await gate.checkToolCall({
        token,
        toolName: 'create_task',
        args: { title: 'New task' },
      });
      // create_task has no taskId so resolveTaskProject is not called
      expect(resolveTaskProject).not.toHaveBeenCalled();
      expect(result.allowed).toBe(true);
    });
  });
});
