// @kanban/server — AuthorizedRepository (Task 3.3).
//
// Gates the existing task and project repositories through authorization checks.
// This wrapper ensures:
//   1. Project context is required for task reads and mutations.
//   2. Global project/task listing returns only authorized-union results.
//   3. Rejected UI/API/MCP actions never invoke mutating repositories.
//
// The AuthorizedRepository sits between transport layers (HTTP routes, MCP handler)
// and the underlying TaskStore/loadTasks, enforcing the AuthorizationService
// decisions before any data access or mutation occurs.
//
// Requirements: 1.1, 1.3, 1.5, 7.5, 9.6

import type {
  Column,
  OperationContext,
  PermissionKey,
  Project,
  Task,
  McpToken,
} from '@kanban/domain';
import { authFailed } from '@kanban/domain';
import type { AuthorizationService, Principal } from './authorizationService.js';

// ─── Types ──────────────────────────────────────────────────────────────────

/** Task extended with optional project context for authorization filtering. */
export interface TaskWithProject extends Task {
  projectId?: string | null;
}

/**
 * Represents the caller principal — either a session user or an MCP token.
 * The MCP token case carries the full token object for scope-based filtering.
 */
export type RepositoryPrincipal =
  | { type: 'user'; userId: string }
  | { type: 'token'; token: McpToken };

/**
 * The minimal task store surface that the authorized repository wraps.
 * Matches the methods exposed by TaskStore that need authorization gating.
 */
export interface GatedTaskStore {
  createTask(input: unknown, ctx: OperationContext): Promise<Task>;
  moveTask(taskId: string, columnId: string, ctx: OperationContext): Promise<Task>;
  completeTask(taskId: string, ctx: OperationContext): Promise<Task>;
  archiveTask(taskId: string, ctx: OperationContext): Promise<Task>;
  assignTask(taskId: string, assigneeId: string | null, ctx: OperationContext): Promise<Task>;
  createSubtask(taskId: string, title: string, ctx: OperationContext): Promise<Task | { id: string }>;
  updateSubtaskStatus(taskId: string, subtaskId: string, status: string, ctx: OperationContext): Promise<Task>;
  addNote(taskId: string, content: string, ctx: OperationContext): Promise<{ id: string }>;
  createTag(name: string, ctx: OperationContext): Promise<{ id: string }>;
  addTagToTask(taskId: string, tagId: string, ctx: OperationContext): Promise<Task>;
  removeTagFromTask(taskId: string, tagId: string, ctx: OperationContext): Promise<Task>;
  createColumn(name: string, baseGroup: string, ctx: OperationContext): Promise<Column>;
  listColumns(): Promise<Column[]>;
  listTags(): Promise<{ id: string; name: string }[]>;
}

/**
 * A function that loads all tasks from the data source (e.g. loadAllData(pool).tasks).
 * Tasks may have an optional `projectId` field if they've been linked to a project.
 */
export type TaskLoader = () => Promise<TaskWithProject[]>;

/** A function that loads all projects from the data source. */
export type ProjectLoader = (userId: string) => Promise<Project[]>;

/**
 * Resolves the project id for a given task id.
 * Returns undefined/null if the task has no project context.
 */
export type TaskProjectResolver = (taskId: string) => Promise<string | null | undefined>;

/** The authorized repository interface. */
export interface AuthorizedRepository {
  /**
   * Lists tasks visible to the principal (authorized-union behavior).
   * Returns only tasks belonging to projects the principal can access.
   * Requirement 9.6: global task list returns only authorized projects/tasks.
   */
  listTasks(principal: RepositoryPrincipal): Promise<Task[]>;

  /**
   * Lists projects visible to the user.
   * Requirement 1.2: only projects with access permission.
   */
  listProjects(userId: string): Promise<Project[]>;

  /**
   * Gates a task mutation: checks authorization BEFORE calling the store.
   * Rejects with AUTH_FAILED if the principal lacks required permission or
   * project access. Requirement 7.5: rejected actions don't invoke mutating repos.
   */
  authorizeTaskMutation(
    principal: RepositoryPrincipal,
    taskId: string,
    requiredPermission: PermissionKey,
  ): Promise<void>;

  /**
   * Gates a project-level action (e.g. creating a task in a project).
   * Checks the principal has the required permission for the target project.
   */
  authorizeProjectAction(
    principal: RepositoryPrincipal,
    projectId: string | null,
    requiredPermission: PermissionKey,
  ): Promise<void>;

  /**
   * Filters a pre-loaded task array to only include tasks the principal is
   * authorized to see. Used by board/listing routes that already have tasks loaded.
   */
  filterTasksForPrincipal(principal: RepositoryPrincipal, tasks: TaskWithProject[]): Promise<Task[]>;
}

// ─── Dependencies ───────────────────────────────────────────────────────────

export interface AuthorizedRepositoryDeps {
  authorizationService: AuthorizationService;
  /** Resolves the project id associated with a task (via board or direct link). */
  resolveTaskProject: TaskProjectResolver;
  /** Loads all projects the user can access (from RolePermissionService). */
  projectLoader: ProjectLoader;
  /** Loads all tasks from the database. */
  taskLoader: TaskLoader;
}

// ─── Implementation ─────────────────────────────────────────────────────────

/**
 * Creates the AuthorizedRepository that gates data access through authorization.
 *
 * Design decision: authorization checks run BEFORE any repository call. If the
 * check fails, the mutating repository is never invoked, ensuring no side effects
 * from unauthorized actions (Req 7.5: rejected actions persist no data change).
 */
export function createAuthorizedRepository(
  deps: AuthorizedRepositoryDeps,
): AuthorizedRepository {
  const { authorizationService, resolveTaskProject, projectLoader, taskLoader } = deps;

  return {
    async listTasks(principal) {
      // Load all tasks, then filter through authorization (authorized-union).
      // Requirement 9.6: return only tasks from authorized projects.
      const allTasks = await taskLoader();
      return authorizationService.filterTasksForPrincipal(
        toPrincipal(principal),
        allTasks,
      );
    },

    async listProjects(userId) {
      // Requirement 1.2: display only projects with access permission.
      return projectLoader(userId);
    },

    async authorizeTaskMutation(principal, taskId, requiredPermission) {
      // Resolve which project the task belongs to (project context required).
      const projectId = await resolveTaskProject(taskId);

      if (principal.type === 'user') {
        const decision = await authorizationService.authorizeUser({
          userId: principal.userId,
          requiredPermission,
          projectId: projectId ?? null,
        });
        if (!decision.allowed) {
          throw authFailed(decision.reason ?? 'Không có quyền thực hiện thao tác này.');
        }
      } else {
        const decision = await authorizationService.authorizeToken({
          token: principal.token,
          requiredPermission,
          projectId: projectId ?? null,
        });
        if (!decision.allowed) {
          throw authFailed(decision.reason ?? 'Token không có quyền thực hiện thao tác này.');
        }
      }
    },

    async authorizeProjectAction(principal, projectId, requiredPermission) {
      if (principal.type === 'user') {
        const decision = await authorizationService.authorizeUser({
          userId: principal.userId,
          requiredPermission,
          projectId,
        });
        if (!decision.allowed) {
          throw authFailed(decision.reason ?? 'Không có quyền thực hiện thao tác này.');
        }
      } else {
        const decision = await authorizationService.authorizeToken({
          token: principal.token,
          requiredPermission,
          projectId,
        });
        if (!decision.allowed) {
          throw authFailed(decision.reason ?? 'Token không có quyền thực hiện thao tác này.');
        }
      }
    },

    async filterTasksForPrincipal(principal, tasks) {
      return authorizationService.filterTasksForPrincipal(
        toPrincipal(principal),
        tasks,
      );
    },
  };
}

// ─── Helpers ────────────────────────────────────────────────────────────────

/** Convert RepositoryPrincipal to the AuthorizationService Principal type. */
function toPrincipal(rp: RepositoryPrincipal): Principal {
  if (rp.type === 'user') {
    return { type: 'user', userId: rp.userId };
  }
  return { type: 'token', token: rp.token };
}
