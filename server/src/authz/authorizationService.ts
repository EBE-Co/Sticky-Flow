// @kanban/server — AuthorizationService (Task 3.2).
//
// Single authorization kernel for UI/API and MCP principals.
// Combines role permissions, project membership, token scope, and account status
// into a unified decision before repositories mutate data.
//
// Requirements: 1.2, 1.4, 1.5, 5.3, 5.4, 7.2, 7.3, 7.5, 9.6

import type {
  McpToken,
  PermissionKey,
  Project,
  Task,
} from '@kanban/domain';
import type { RolePermissionService } from './rolePermissionService.js';

// ─── Request/Decision Types ─────────────────────────────────────────────────

/** Principal type for authorization filtering. */
export type Principal =
  | { type: 'user'; userId: string }
  | { type: 'token'; token: McpToken };

/** Input for authorizing a UI/API user action. */
export interface UserAuthorizationRequest {
  userId: string;
  /** The permission key required for the action. */
  requiredPermission: PermissionKey;
  /** Target project id (null for global/non-project-scoped actions). */
  projectId: string | null;
}

/** Input for authorizing an MCP token action. */
export interface TokenAuthorizationRequest {
  /** The resolved MCP token (already authenticated). */
  token: McpToken;
  /** The permission key the tool requires. */
  requiredPermission: PermissionKey;
  /** Target project id for the action (null for non-project-scoped). */
  projectId: string | null;
  /** Optional: the MCP tool name being invoked. */
  toolName?: string;
}

/** The result of an authorization check. */
export interface AuthorizationDecision {
  /** Whether the action is allowed. */
  allowed: boolean;
  /** Reason for denial (undefined when allowed). */
  reason?: string;
}

// ─── Interface ──────────────────────────────────────────────────────────────

export interface AuthorizationService {
  /** Authorize a UI/API user action using role + project membership. */
  authorizeUser(input: UserAuthorizationRequest): Promise<AuthorizationDecision>;

  /** Authorize an MCP token action using token permissions, scoped projects, and owner status. */
  authorizeToken(input: TokenAuthorizationRequest): Promise<AuthorizationDecision>;

  /** Filter projects to exactly the user's authorized project set. */
  filterProjectsForUser(userId: string, projects: Project[]): Promise<Project[]>;

  /** Filter tasks to exactly the principal's authorized project set. */
  filterTasksForPrincipal(principal: Principal, tasks: Task[]): Promise<Task[]>;
}

// ─── Token owner status lookup ──────────────────────────────────────────────

/**
 * Minimal interface for checking the owner's account status.
 * Satisfied by the repositories or a simple lookup function.
 */
export interface OwnerStatusLookup {
  getUserStatus(userId: string): Promise<'active' | 'disabled' | 'deleted' | undefined>;
  getAgentStatus(agentId: string): Promise<'active' | 'disabled' | 'deleted' | undefined>;
}

// ─── Dependencies ───────────────────────────────────────────────────────────

export interface AuthorizationServiceDeps {
  rolePermissionService: RolePermissionService;
  ownerStatusLookup: OwnerStatusLookup;
}

// ─── Implementation ─────────────────────────────────────────────────────────

/**
 * Creates the shared AuthorizationService used by UI, API, and MCP pathways.
 *
 * Design decision: this service sits between the transport layer and the
 * repository layer. It MUST be called before any mutation repository call.
 */
export function createAuthorizationService(
  deps: AuthorizationServiceDeps,
): AuthorizationService {
  const { rolePermissionService, ownerStatusLookup } = deps;

  return {
    async authorizeUser(input) {
      const { userId, requiredPermission, projectId } = input;

      // Resolve effective permissions through global roles and project membership.
      const resolution = await rolePermissionService.resolveUserPermissions(userId, projectId);

      // Disabled or deleted users have no permissions (Req 7.5).
      if (resolution.status !== 'active') {
        return { allowed: false, reason: 'Account is not active.' };
      }

      // For project-scoped actions, verify project access (Req 1.2, 1.4, 1.5).
      if (projectId !== null && !resolution.hasProjectAccess) {
        return { allowed: false, reason: 'No access to the target project.' };
      }

      // Check the required permission (Req 7.2).
      if (!resolution.permissions.includes(requiredPermission)) {
        return { allowed: false, reason: 'Insufficient permissions.' };
      }

      return { allowed: true };
    },

    async authorizeToken(input) {
      const { token, requiredPermission, projectId } = input;

      // Check token revocation status (Req 5.3, 5.4).
      if (token.revokedAt !== null) {
        return { allowed: false, reason: 'Token has been revoked.' };
      }

      // Check token expiration.
      if (token.expiresAt !== null) {
        const expiresAtMs = Date.parse(token.expiresAt);
        if (!Number.isNaN(expiresAtMs) && expiresAtMs <= Date.now()) {
          return { allowed: false, reason: 'Token has expired.' };
        }
      }

      // Check owner account status (disabled owner → reject).
      const ownerStatus = token.ownerType === 'user' && token.ownerUserId
        ? await ownerStatusLookup.getUserStatus(token.ownerUserId)
        : token.ownerType === 'agent' && token.ownerAgentId
          ? await ownerStatusLookup.getAgentStatus(token.ownerAgentId)
          : undefined;

      if (ownerStatus !== 'active') {
        return { allowed: false, reason: 'Token owner account is not active.' };
      }

      // Check token scope permissions (Req 5.3, 7.3).
      if (!token.scope.permissions.includes(requiredPermission)) {
        return { allowed: false, reason: 'Permission not in token scope.' };
      }

      // Check token scope project access (Req 5.4, 7.3).
      if (projectId !== null && !token.scope.projectIds.includes(projectId)) {
        return { allowed: false, reason: 'Project not in token scope.' };
      }

      return { allowed: true };
    },

    async filterProjectsForUser(userId, projects) {
      // Get the full list of projects the user has access to (Req 1.2, 9.6).
      const accessibleProjects = await rolePermissionService.listAccessibleProjects(userId);
      const accessibleIds = new Set(accessibleProjects.map((p) => p.id));

      // Return only the intersection: projects both in the input set AND accessible.
      return projects.filter((p) => accessibleIds.has(p.id));
    },

    async filterTasksForPrincipal(principal, tasks) {
      if (principal.type === 'user') {
        // Get accessible project ids for the user.
        const accessibleProjects = await rolePermissionService.listAccessibleProjects(principal.userId);
        const accessibleProjectIds = new Set(accessibleProjects.map((p) => p.id));

        return tasks.filter((task) => {
          // Tasks with a project scope must belong to an accessible project.
          // Tasks without project context (legacy) are included if user has global access.
          const taskProjectId = (task as TaskWithProject).projectId;
          if (taskProjectId === undefined || taskProjectId === null) {
            // Legacy tasks without project scope — include for users with project:manage or system:admin
            // resolved via accessible projects containing them. For safety, include them
            // only if the user has at least one accessible project (backward-compat).
            return accessibleProjectIds.size > 0;
          }
          return accessibleProjectIds.has(taskProjectId);
        });
      }

      // Token principal: use token scope project ids directly.
      const { token } = principal;
      const scopeProjectIds = new Set(token.scope.projectIds);

      return tasks.filter((task) => {
        const taskProjectId = (task as TaskWithProject).projectId;
        if (taskProjectId === undefined || taskProjectId === null) {
          // Legacy tasks without project assignment — include only if token has
          // broad scope (at least one project).
          return scopeProjectIds.size > 0;
        }
        return scopeProjectIds.has(taskProjectId);
      });
    },
  };
}

// ─── Internal helper type ───────────────────────────────────────────────────

/** Task may have an optional projectId field added by the hosted-team schema. */
interface TaskWithProject extends Task {
  projectId?: string | null;
}
