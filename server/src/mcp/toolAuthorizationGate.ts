// @kanban/server — MCP_Tool authorization gate (Task 5.2).
//
// Wraps the existing MCP_Tool catalog with:
//   1. Permission mapping: each tool → required PermissionKey
//   2. Project resolution: each tool → how to extract the project context
//   3. Tool discovery filter: token scope → visible tools only
//   4. Pre-execution gate: validate tool name, arguments, permission, and
//      project access before business logic runs.
//
// Requirements: 2.3, 2.4, 5.3, 5.4, 5.5, 7.3
//
// Design decision: the gate sits between the MCP protocol handler and the
// McpToolDispatcher. It does NOT embed authorization into the tool definitions
// themselves — the catalog remains static and decoupled. The gate uses the
// AuthorizationService to make decisions, keeping the authorization kernel
// unified across UI/API/MCP paths.

import type { McpToken, PermissionKey } from '@kanban/domain';
import type { McpToolDefinition } from './tools.js';
import { getMcpTool, MCP_TOOLS } from './tools.js';
import { validateToolArguments } from './schemaValidation.js';
import type { FieldValidationError } from './schemaValidation.js';
import type { AuthorizationService } from '../authz/authorizationService.js';

// ─── Tool-to-Permission Mapping ─────────────────────────────────────────────

/**
 * Classification of how a tool interacts with project-scoped data.
 *
 * - `'from-args'`: project is resolved from a task/entity argument (e.g. taskId).
 * - `'read-all'`: read operation that returns data filtered by token scope.
 * - `'none'`: tool does not reference a project directly (e.g. list_tags).
 */
export type ProjectResolutionRule = 'from-args' | 'read-all' | 'none';

/**
 * Authorization metadata for a single MCP_Tool.
 */
export interface ToolAuthorizationMapping {
  /** The permission required to invoke this tool. */
  readonly requiredPermission: PermissionKey;
  /** How to resolve the project context for authorization. */
  readonly projectResolution: ProjectResolutionRule;
}

/**
 * Static mapping of every MCP_Tool name to its authorization requirements.
 *
 * Tool classification (from design.md):
 * - Read tools (project:read): list_columns, list_tags
 * - Task mutation tools (task:write): create_task, assign_task, move_task_to_column,
 *   complete_task, archive_task, create_subtask, update_subtask_status, add_note,
 *   create_tag, add_tag_to_task, remove_tag_from_task
 * - Board/project management tools (project:manage): create_column
 */
export const TOOL_AUTHORIZATION_MAP: Readonly<Record<string, ToolAuthorizationMapping>> = Object.freeze({
  // ── Read tools ─────────────────────────────────────────────────────────
  list_columns: {
    requiredPermission: 'project:read',
    projectResolution: 'read-all',
  },
  list_tags: {
    requiredPermission: 'project:read',
    projectResolution: 'none',
  },

  // ── Task mutation tools ────────────────────────────────────────────────
  create_task: {
    requiredPermission: 'task:write',
    projectResolution: 'from-args',
  },
  assign_task: {
    requiredPermission: 'task:write',
    projectResolution: 'from-args',
  },
  move_task_to_column: {
    requiredPermission: 'task:write',
    projectResolution: 'from-args',
  },
  complete_task: {
    requiredPermission: 'task:write',
    projectResolution: 'from-args',
  },
  archive_task: {
    requiredPermission: 'task:write',
    projectResolution: 'from-args',
  },
  create_subtask: {
    requiredPermission: 'task:write',
    projectResolution: 'from-args',
  },
  update_subtask_status: {
    requiredPermission: 'task:write',
    projectResolution: 'from-args',
  },
  add_note: {
    requiredPermission: 'task:write',
    projectResolution: 'from-args',
  },
  create_tag: {
    requiredPermission: 'task:write',
    projectResolution: 'none',
  },
  add_tag_to_task: {
    requiredPermission: 'task:write',
    projectResolution: 'from-args',
  },
  remove_tag_from_task: {
    requiredPermission: 'task:write',
    projectResolution: 'from-args',
  },

  // ── Board/project management tools ─────────────────────────────────────
  create_column: {
    requiredPermission: 'project:manage',
    projectResolution: 'from-args',
  },
});

// ─── Tool Discovery Filter ──────────────────────────────────────────────────

/**
 * Returns the subset of the MCP_Tool catalog that a token is permitted to see.
 *
 * A tool is visible if and only if:
 *   - Its required permission is present in the token's scope permissions.
 *
 * Requirement 2.3: tool list returns only tools permitted by Token_Scope.
 * Requirement 5.5: read-only scopes see read tools but not mutation tools.
 */
export function filterToolsByTokenScope(token: McpToken): readonly McpToolDefinition[] {
  const scopePermissions = new Set(token.scope.permissions);
  return MCP_TOOLS.filter((tool) => {
    const mapping = TOOL_AUTHORIZATION_MAP[tool.name];
    if (mapping === undefined) {
      // Unmapped tools are hidden for safety (defense in depth).
      return false;
    }
    return scopePermissions.has(mapping.requiredPermission);
  });
}

/**
 * Returns the tool names visible to a token (convenience for testing).
 */
export function filterToolNamesByTokenScope(token: McpToken): readonly string[] {
  return filterToolsByTokenScope(token).map((t) => t.name);
}

// ─── Authorization Gate ─────────────────────────────────────────────────────

/**
 * Resolves the project id that a tool call targets.
 * For task-referencing tools this looks up the task's project.
 * Returns null when the tool does not target a specific project.
 */
export type ProjectResolver = (taskId: string) => Promise<string | null>;

/**
 * Dependencies for the MCP tool authorization gate.
 */
export interface ToolAuthorizationGateDeps {
  /** The shared authorization kernel. */
  authorizationService: AuthorizationService;
  /** Resolves a task id to its project id (may return null for unlinked tasks). */
  resolveTaskProject: ProjectResolver;
}

/**
 * Result of a successful gate check — the caller may proceed with execution.
 */
export interface GatePassResult {
  readonly allowed: true;
  /** The resolved tool definition (already validated). */
  readonly tool: McpToolDefinition;
  /** The resolved project id (null when non-project-scoped). */
  readonly projectId: string | null;
}

/**
 * Result of a failed gate check — the caller must reject the request.
 */
export interface GateRejectResult {
  readonly allowed: false;
  readonly reason: string;
}

export type GateResult = GatePassResult | GateRejectResult;

/**
 * Input for a gate check before tool execution.
 */
export interface GateCheckInput {
  /** The authenticated MCP token. */
  token: McpToken;
  /** The tool name from the tools/call request. */
  toolName: string;
  /** The raw arguments from the tools/call request. */
  args: unknown;
}

/**
 * The MCP tool authorization gate interface.
 *
 * Usage flow:
 *   1. Protocol handler authenticates the token.
 *   2. For tool discovery: call `filterTools(token)`.
 *   3. For tool execution: call `checkToolCall(input)`.
 *      - If allowed, proceed to business logic.
 *      - If rejected, return the error to the client.
 */
export interface ToolAuthorizationGate {
  /**
   * Filter the tool catalog for discovery — returns only tools the token
   * is permitted to see (Req 2.3, 5.5).
   */
  filterTools(token: McpToken): readonly McpToolDefinition[];

  /**
   * Full pre-execution gate check:
   *   1. Validate tool name exists (Req 2.4).
   *   2. Validate arguments against schema (Req 2.4).
   *   3. Check token has required permission (Req 5.3, 7.3).
   *   4. Check token has access to the target project (Req 5.4, 7.3).
   *
   * Returns a GatePassResult if all checks pass, or a GateRejectResult
   * with the reason for denial.
   */
  checkToolCall(input: GateCheckInput): Promise<GateResult>;
}

/**
 * Creates the MCP tool authorization gate.
 *
 * This gate wraps the existing tool catalog with permission, schema, and
 * project gates. It does NOT execute business logic — it only decides whether
 * execution should proceed.
 */
export function createToolAuthorizationGate(
  deps: ToolAuthorizationGateDeps,
): ToolAuthorizationGate {
  const { authorizationService, resolveTaskProject } = deps;

  function filterTools(token: McpToken): readonly McpToolDefinition[] {
    return filterToolsByTokenScope(token);
  }

  async function checkToolCall(input: GateCheckInput): Promise<GateResult> {
    const { token, toolName, args } = input;

    // 1. Validate tool name exists in the catalog (Req 2.4).
    const tool = getMcpTool(toolName);
    if (tool === undefined) {
      return { allowed: false, reason: `Unknown tool: ${toolName}` };
    }

    // 2. Get the authorization mapping for the tool.
    const mapping = TOOL_AUTHORIZATION_MAP[toolName];
    if (mapping === undefined) {
      // Unmapped tools cannot be executed (defense in depth).
      return { allowed: false, reason: `Tool not authorized for MCP execution: ${toolName}` };
    }

    // 3. Validate arguments against the tool's input schema (Req 2.4).
    const validation = validateToolArguments(tool.inputSchema, args);
    if (!validation.valid) {
      const fieldMessages = validation.errors
        .map((e: FieldValidationError) => e.message)
        .join('; ');
      return { allowed: false, reason: `Validation failed: ${fieldMessages}` };
    }

    // 4. Check token has the required permission (Req 5.3, 7.3).
    //    Before even resolving the project, check the permission is in scope.
    if (!token.scope.permissions.includes(mapping.requiredPermission)) {
      return {
        allowed: false,
        reason: `Permission '${mapping.requiredPermission}' not in token scope.`,
      };
    }

    // 5. Resolve project context and check project access (Req 5.4, 7.3).
    let projectId: string | null = null;

    if (mapping.projectResolution === 'from-args') {
      // Extract the task/entity id from args to resolve the project.
      const a = (args ?? {}) as Record<string, unknown>;
      const taskId = (a.taskId ?? null) as string | null;

      if (taskId !== null) {
        // Resolve the project for this task.
        projectId = await resolveTaskProject(taskId);
      }
      // For create_task without existing taskId, projectId might come from
      // the project context of the board — treated as null (legacy) which
      // passes if token has at least one project in scope.
    }

    // For project-scoped actions, verify project is in token scope.
    if (projectId !== null && !token.scope.projectIds.includes(projectId)) {
      return {
        allowed: false,
        reason: 'Project not in token scope.',
      };
    }

    // Use the full authorization service for a comprehensive check
    // (covers revocation, expiration, owner status).
    const decision = await authorizationService.authorizeToken({
      token,
      requiredPermission: mapping.requiredPermission,
      projectId,
      toolName,
    });

    if (!decision.allowed) {
      return { allowed: false, reason: decision.reason ?? 'Authorization denied.' };
    }

    return { allowed: true, tool, projectId };
  }

  return { filterTools, checkToolCall };
}

// ─── Utility Exports ────────────────────────────────────────────────────────

/**
 * Gets the required permission for a tool by name.
 * Returns undefined if the tool is not in the authorization map.
 */
export function getToolPermission(toolName: string): PermissionKey | undefined {
  return TOOL_AUTHORIZATION_MAP[toolName]?.requiredPermission;
}

/**
 * Gets the project resolution rule for a tool by name.
 * Returns undefined if the tool is not in the authorization map.
 */
export function getToolProjectResolution(toolName: string): ProjectResolutionRule | undefined {
  return TOOL_AUTHORIZATION_MAP[toolName]?.projectResolution;
}
