// StickyFlow (kanban-ai-agent-board) — REST API dependency contracts (task 13.1).
//
// The HTTP layer is wired from a small set of INJECTABLE dependencies so the
// Fastify app can be built either for production (backed by the real
// Auth_Service + Task_Store + MySQL pool) or for tests (backed by in-memory
// fakes), and so the integration suite in task 13.2 can extend it without a
// real database. `buildApp` (see `server.ts`) takes exactly one
// {@link HttpAppDeps} and registers every route against it.

import type { AuthService } from '../auth/index.js';
import type { ManagementService } from '../management/index.js';
import type { AccountManagementService } from '../management/accountManagementService.js';
import type { TokenService, LegacyTokenConversionService } from '../mcp/index.js';
import type { AuditLogService } from '../audit/index.js';
import type { RoleWithPermissions } from './adminRoutes.js';
import type { AuthorizedRepository } from '../authz/index.js';
import type { CreateTaskInput } from '../store/index.js';
import type {
  BaseGroup,
  ChangeLogEntry,
  Column,
  Note,
  OperationContext,
  Subtask,
  SubtaskStatus,
  Tag,
  Task,
} from '@kanban/domain';

/**
 * Display-safe view of an authenticated user returned by the auth/session
 * endpoints. The password hash never crosses the wire (Req 11.5, 12.x).
 */
export interface SessionUser {
  id: string;
  username: string;
  displayName: string;
}

/**
 * The Task_Store business surface the REST routes invoke. This is a structural
 * subset of the concrete `TaskStore`, declared here so (a) the routes stay
 * decoupled from the data tier and (b) tests can pass a fake with `vi.fn()`
 * methods. The real `TaskStore` is structurally assignable to this type.
 *
 * Note `listTasks` is intentionally NOT part of this interface (the concrete
 * `TaskStore` does not implement it); the board-data route reads tasks through
 * {@link HttpAppDeps.loadTasks} instead.
 */
export interface HttpTaskStore {
  listColumns(): Promise<Column[]>;
  listTags(): Promise<Tag[]>;
  getChangeLog(taskId: string): Promise<ChangeLogEntry[]>;
  createTask(input: CreateTaskInput, ctx: OperationContext): Promise<Task>;
  moveTask(taskId: string, columnId: string, ctx: OperationContext): Promise<Task>;
  completeTask(taskId: string, ctx: OperationContext): Promise<Task>;
  archiveTask(taskId: string, ctx: OperationContext): Promise<Task>;
  assignTask(
    taskId: string,
    assigneeId: string | null,
    ctx: OperationContext,
  ): Promise<Task>;
  createColumn(
    name: string,
    baseGroup: BaseGroup,
    ctx: OperationContext,
  ): Promise<Column>;
  createSubtask(
    taskId: string,
    title: string,
    ctx: OperationContext,
  ): Promise<Subtask>;
  updateSubtaskStatus(
    taskId: string,
    subtaskId: string,
    status: SubtaskStatus,
    ctx: OperationContext,
  ): Promise<Task>;
  addNote(taskId: string, content: string, ctx: OperationContext): Promise<Note>;
  createTag(name: string, ctx: OperationContext): Promise<Tag>;
  addTagToTask(taskId: string, tagId: string, ctx: OperationContext): Promise<Task>;
  removeTagFromTask(
    taskId: string,
    tagId: string,
    ctx: OperationContext,
  ): Promise<Task>;
}

/** Everything {@link buildApp} needs to register and serve the REST routes. */
export interface HttpAppDeps {
  /** Auth_Service: login / session validation / logout (Req 12.x). */
  readonly authService: AuthService;
  /** Task_Store business surface for board mutations and reads. */
  readonly store: HttpTaskStore;
  /**
   * Loads ALL Tasks (archived included). The board-data route filters this by
   * the `archived` query flag (Req 1.2 non-archived board, Req 5.6 archived
   * view). Backed in production by `loadAllData(pool)`.
   */
  readonly loadTasks: () => Promise<Task[]>;
  /**
   * Resolves a user id to its display-safe identity (for the login/session
   * response). Returns `undefined` when the user no longer exists.
   */
  readonly findUserById: (id: string) => Promise<SessionUser | undefined>;
  /** Project, board, account, password, and authorization service. */
  readonly managementService?: ManagementService;
  /** Authorized repository for filtering projects/tasks by principal access. */
  readonly authorizedRepository?: AuthorizedRepository;
  /** Token administration service for MCP token management (Req 11.x). */
  readonly tokenService?: TokenService;
  /** Legacy token conversion service for migration (Req 12.x). */
  readonly legacyTokenService?: LegacyTokenConversionService;
  /** Permission check function for admin route authorization. */
  readonly hasPermission?: (userId: string, permission: string) => Promise<boolean>;
  /** Account management service for admin user CRUD (Req 6.x). */
  readonly accountManagementService?: AccountManagementService;
  /** Audit log service for admin audit queries (Req 8.6). */
  readonly auditLogService?: AuditLogService;
  /** Lists all roles with their permissions for the admin roles endpoint. */
  readonly listRoles?: () => Promise<RoleWithPermissions[]>;
  /** Updates role permissions for the admin roles endpoint. */
  readonly updateRolePermissions?: (roleId: string, permissions: string[]) => Promise<RoleWithPermissions>;
  /**
   * Called after role permissions are updated so authorization caches are
   * invalidated and changes affect subsequent requests within 5 seconds (Req 7.8).
   */
  readonly onRolePermissionChange?: () => void;
  /** Mark the session cookie `Secure` (HTTPS-only). Defaults to `false`. */
  readonly cookieSecure?: boolean;
  /** Trusted browser origins allowed for credentialed CORS. Empty allows reflected dev origins. */
  readonly trustedCorsOrigins?: readonly string[];
  /** Clock injection point for cookie max-age computation (tests). */
  readonly now?: () => Date;
}
