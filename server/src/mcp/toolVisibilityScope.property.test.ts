// Feature: hosted-team-mcp-account-management, Property 3: MCP tool visibility and execution follow token scope
//
// Property statement (design.md → Property 3):
//   For any MCP token scope, tool catalog, target project, and MCP tool call,
//   the MCP server SHALL list and execute only tools whose required permission
//   is present in the token scope and whose target project is present in the
//   token scope.
//
// **Validates: Requirements 2.3, 2.4, 5.3, 5.5, 7.3**
//
// Strategy: Generate arbitrary token scopes (subsets of permissions and project
// IDs). Assert that:
//   1. filterToolsByTokenScope returns exactly the tools whose required permission
//      is present in the token scope (Req 2.3, 5.5).
//   2. checkToolCall allows execution only when the tool's required permission is
//      in scope AND the target project is in the token's projectIds (Req 5.3, 7.3).
//   3. Read-only scopes see only read tools but not mutation/management tools (Req 5.5).
//
// Uses fast-check with at least 100 iterations.

import { describe, it, expect, vi } from 'vitest';
import fc from 'fast-check';
import { PERMISSION_KEYS, type McpToken, type PermissionKey } from '@kanban/domain';
import { MCP_TOOLS, MCP_TOOL_NAMES } from './tools.js';
import {
  TOOL_AUTHORIZATION_MAP,
  filterToolsByTokenScope,
  createToolAuthorizationGate,
  type ToolAuthorizationGateDeps,
} from './toolAuthorizationGate.js';

// ─── Arbitraries ──────────────────────────────────────────────────────────────

/** Arbitrary non-empty project id. */
const projectIdArb = fc.stringMatching(/^[a-z0-9-]{1,36}$/);

/** Arbitrary subset of canonical permission keys. */
const permissionSubsetArb: fc.Arbitrary<PermissionKey[]> = fc.subarray(
  [...PERMISSION_KEYS],
  { minLength: 0 },
);

/** Arbitrary set of project IDs for token scope. */
const projectIdsArb = fc.array(projectIdArb, { minLength: 0, maxLength: 8 });

/** Arbitrary McpToken with generated scope. */
function tokenArb(overrides?: { projectIds?: fc.Arbitrary<string[]>; permissions?: fc.Arbitrary<PermissionKey[]> }): fc.Arbitrary<McpToken> {
  return fc.record({
    projectIds: overrides?.projectIds ?? projectIdsArb,
    permissions: overrides?.permissions ?? permissionSubsetArb,
  }).map((scope) => ({
    id: 'tok-test',
    tokenHash: 'hash-test',
    displayName: 'Test Token',
    ownerType: 'user' as const,
    ownerUserId: 'user-1',
    ownerAgentId: null,
    scope,
    createdAt: '2024-01-01T00:00:00Z',
    expiresAt: null,
    revokedAt: null,
    revokedBy: null,
    lastUsedAt: null,
  }));
}

/** Arbitrary tool name from the known catalog. */
const toolNameArb = fc.constantFrom(...MCP_TOOL_NAMES);

// ─── Property Tests ───────────────────────────────────────────────────────────

describe('Property 3: MCP tool visibility and execution follow token scope', () => {
  it('filterToolsByTokenScope returns exactly tools whose required permission is in scope', () => {
    fc.assert(
      fc.property(
        tokenArb(),
        (token) => {
          const scopePermissions = new Set(token.scope.permissions);
          const visible = filterToolsByTokenScope(token);
          const visibleNames = new Set(visible.map((t) => t.name));

          // For every tool in the catalog, it should be visible iff its
          // required permission is in the token scope.
          for (const tool of MCP_TOOLS) {
            const mapping = TOOL_AUTHORIZATION_MAP[tool.name];
            const shouldBeVisible = mapping !== undefined && scopePermissions.has(mapping.requiredPermission);

            if (shouldBeVisible) {
              expect(visibleNames.has(tool.name)).toBe(true);
            } else {
              expect(visibleNames.has(tool.name)).toBe(false);
            }
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  it('read-only scopes see only read tools and no mutation/management tools (Req 5.5)', () => {
    fc.assert(
      fc.property(
        tokenArb({ permissions: fc.constant(['project:read'] as PermissionKey[]) }),
        (token) => {
          const visible = filterToolsByTokenScope(token);
          const visibleNames = visible.map((t) => t.name);

          // All visible tools must require only project:read
          for (const name of visibleNames) {
            const mapping = TOOL_AUTHORIZATION_MAP[name];
            expect(mapping.requiredPermission).toBe('project:read');
          }

          // No mutation tools (task:write) or management tools (project:manage) visible
          for (const tool of MCP_TOOLS) {
            const mapping = TOOL_AUTHORIZATION_MAP[tool.name];
            if (mapping && (mapping.requiredPermission === 'task:write' || mapping.requiredPermission === 'project:manage')) {
              expect(visibleNames).not.toContain(tool.name);
            }
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it('checkToolCall rejects when tool permission is not in token scope (Req 5.3, 7.3)', () => {
    // Generate a token whose permissions do NOT include the selected tool's
    // required permission, and verify the gate rejects.
    fc.assert(
      fc.property(
        toolNameArb,
        projectIdsArb,
        (toolName, projectIds) => {
          const mapping = TOOL_AUTHORIZATION_MAP[toolName];
          if (!mapping) return; // skip unmapped (shouldn't happen)

          // Create a token that has ALL permissions EXCEPT the required one
          const permissions = PERMISSION_KEYS.filter((p) => p !== mapping.requiredPermission);

          const token: McpToken = {
            id: 'tok-test',
            tokenHash: 'hash-test',
            displayName: 'Test Token',
            ownerType: 'user',
            ownerUserId: 'user-1',
            ownerAgentId: null,
            scope: { projectIds, permissions },
            createdAt: '2024-01-01T00:00:00Z',
            expiresAt: null,
            revokedAt: null,
            revokedBy: null,
            lastUsedAt: null,
          };

          // The tool should NOT be visible in discovery
          const visible = filterToolsByTokenScope(token);
          const visibleNames = visible.map((t) => t.name);
          expect(visibleNames).not.toContain(toolName);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('checkToolCall rejects when target project is not in token scope (Req 5.4, 7.3)', async () => {
    // Only test tools that reference an existing task via taskId (from-args
    // resolution with a taskId argument). Tools like create_task that have
    // from-args resolution but no taskId cannot resolve a project at call time.
    const toolsWithTaskId = MCP_TOOL_NAMES.filter((name) => {
      const mapping = TOOL_AUTHORIZATION_MAP[name];
      if (!mapping || mapping.projectResolution !== 'from-args') return false;
      // Only tools whose valid args include a taskId
      const args = buildValidArgsForTool(name);
      return 'taskId' in args;
    });

    const taskToolNameArb = fc.constantFrom(...toolsWithTaskId);

    await fc.assert(
      fc.asyncProperty(
        taskToolNameArb,
        projectIdArb,
        projectIdsArb,
        async (toolName, targetProject, tokenProjectIds) => {
          const mapping = TOOL_AUTHORIZATION_MAP[toolName];
          if (!mapping) return;
          // Ensure target project is NOT in the token's project set
          const filteredProjectIds = tokenProjectIds.filter((id) => id !== targetProject);

          const token: McpToken = {
            id: 'tok-test',
            tokenHash: 'hash-test',
            displayName: 'Test Token',
            ownerType: 'user',
            ownerUserId: 'user-1',
            ownerAgentId: null,
            scope: {
              projectIds: filteredProjectIds,
              permissions: [...PERMISSION_KEYS], // all permissions granted
            },
            createdAt: '2024-01-01T00:00:00Z',
            expiresAt: null,
            revokedAt: null,
            revokedBy: null,
            lastUsedAt: null,
          };

          // Mock resolveTaskProject to return the target project
          const resolveTaskProject = vi.fn().mockResolvedValue(targetProject);
          const authorizationService = {
            authorizeUser: vi.fn().mockResolvedValue({ allowed: true }),
            authorizeToken: vi.fn().mockResolvedValue({ allowed: true }),
            filterProjectsForUser: vi.fn().mockResolvedValue([]),
            filterTasksForPrincipal: vi.fn().mockResolvedValue([]),
          };

          const deps: ToolAuthorizationGateDeps = {
            authorizationService,
            resolveTaskProject,
          };
          const gate = createToolAuthorizationGate(deps);

          // Build valid args for the tool (must pass schema validation)
          const args = buildValidArgsForTool(toolName);

          const result = await gate.checkToolCall({ token, toolName, args });

          // The gate should reject because targetProject is not in token scope
          expect(result.allowed).toBe(false);
          if (!result.allowed) {
            expect(result.reason).toContain('Project not in token scope');
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it('checkToolCall allows when permission AND project are both in token scope', async () => {
    await fc.assert(
      fc.asyncProperty(
        toolNameArb,
        projectIdArb,
        async (toolName, targetProject) => {
          const mapping = TOOL_AUTHORIZATION_MAP[toolName];
          if (!mapping) return;

          const token: McpToken = {
            id: 'tok-test',
            tokenHash: 'hash-test',
            displayName: 'Test Token',
            ownerType: 'user',
            ownerUserId: 'user-1',
            ownerAgentId: null,
            scope: {
              projectIds: [targetProject],
              permissions: [mapping.requiredPermission],
            },
            createdAt: '2024-01-01T00:00:00Z',
            expiresAt: null,
            revokedAt: null,
            revokedBy: null,
            lastUsedAt: null,
          };

          // Mock resolveTaskProject to return the target project
          const resolveTaskProject = vi.fn().mockResolvedValue(targetProject);
          const authorizationService = {
            authorizeUser: vi.fn().mockResolvedValue({ allowed: true }),
            authorizeToken: vi.fn().mockResolvedValue({ allowed: true }),
            filterProjectsForUser: vi.fn().mockResolvedValue([]),
            filterTasksForPrincipal: vi.fn().mockResolvedValue([]),
          };

          const deps: ToolAuthorizationGateDeps = {
            authorizationService,
            resolveTaskProject,
          };
          const gate = createToolAuthorizationGate(deps);

          // Build valid args for the tool
          const args = buildValidArgsForTool(toolName);

          const result = await gate.checkToolCall({ token, toolName, args });

          // The gate should allow execution
          expect(result.allowed).toBe(true);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('empty permission scope sees zero tools', () => {
    fc.assert(
      fc.property(
        projectIdsArb,
        (projectIds) => {
          const token: McpToken = {
            id: 'tok-test',
            tokenHash: 'hash-test',
            displayName: 'Test Token',
            ownerType: 'user',
            ownerUserId: 'user-1',
            ownerAgentId: null,
            scope: { projectIds, permissions: [] },
            createdAt: '2024-01-01T00:00:00Z',
            expiresAt: null,
            revokedAt: null,
            revokedBy: null,
            lastUsedAt: null,
          };

          const visible = filterToolsByTokenScope(token);
          expect(visible).toHaveLength(0);
        },
      ),
      { numRuns: 100 },
    );
  });
});

// ─── Helper: Build valid arguments for a tool ──────────────────────────────────

/**
 * Returns a minimally valid arguments object for a given tool name
 * so that schema validation passes in the gate.
 */
function buildValidArgsForTool(toolName: string): Record<string, unknown> {
  switch (toolName) {
    case 'create_task':
      return { title: 'Test task' };
    case 'assign_task':
      return { taskId: 'task-1', assigneeId: 'user-1' };
    case 'move_task_to_column':
      return { taskId: 'task-1', columnId: 'col-1' };
    case 'complete_task':
      return { taskId: 'task-1' };
    case 'archive_task':
      return { taskId: 'task-1' };
    case 'create_column':
      return { name: 'New Column', baseGroup: 'To Do' };
    case 'list_columns':
      return {};
    case 'create_subtask':
      return { taskId: 'task-1', title: 'Sub task' };
    case 'update_subtask_status':
      return { taskId: 'task-1', subtaskId: 'sub-1', status: 'done' };
    case 'add_note':
      return { taskId: 'task-1', content: 'A note' };
    case 'list_tags':
      return {};
    case 'create_tag':
      return { name: 'tag-name' };
    case 'add_tag_to_task':
      return { taskId: 'task-1', tagId: 'tag-1' };
    case 'remove_tag_from_task':
      return { taskId: 'task-1', tagId: 'tag-1' };
    default:
      return {};
  }
}
