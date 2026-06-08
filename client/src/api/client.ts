// Kanban_Board REST API client.
//
// Thin, well-typed wrapper around the backend REST API. Every request is sent
// with `credentials: 'include'` so the server-issued session cookie (Req 12.2)
// rides along, keeping authenticated state on the server. The client treats a
// 401 response as "unauthenticated" and surfaces it as an `AppError` with code
// `AUTH_FAILED` (Req 12.6) so callers (e.g. `<App>`) can redirect to login
// (Req 12.8).
//
// The backend REST routes are implemented in task 13.1; this module is written
// defensively against that contract so it compiles and is unit-testable now
// (tests mock `fetch`).

import {
  AppError,
  ErrorCode,
  authFailed,
  type ChangeLogEntry,
  type Column,
  type Note,
  type Tag,
  type Task,
  type User,
} from '@kanban/domain';

/**
 * Authenticated user identity returned by the session/auth-status endpoint.
 * Excludes the password hash — only safe, display-oriented fields cross the
 * wire to the browser.
 */
export type SessionUser = Pick<User, 'id' | 'username' | 'displayName'>;

/** Result of querying the current auth status (`GET /api/auth/session`). */
export type AccountRole = 'admin' | 'user' | string;

export interface RoleAwareAccountMetadata {
  roles: AccountRole[];
  permissions: string[];
  isAdmin: boolean;
}

export type RoleAwareSessionUser = SessionUser & Partial<RoleAwareAccountMetadata>;

/** Result of querying the current auth status (`GET /api/auth/session`). */
export interface AuthStatus {
  /** True when the request carried a valid, unexpired session (Req 12.5). */
  authenticated: boolean;
  /** The signed-in user when `authenticated`, otherwise null. */
  user: RoleAwareSessionUser | null;
}

export interface Project {
  id: string;
  name: string;
  description?: string;
  archived?: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface ProjectInput {
  name: string;
  description?: string;
}

export type ProjectUpdateInput = Partial<ProjectInput>;

export interface ProjectMember {
  userId: string;
  username?: string;
  displayName?: string;
  role?: string;
  addedAt?: string;
}

export interface AddProjectMemberInput {
  userId: string;
  role?: string;
}

export interface Board {
  id: string;
  projectId?: string | null;
  name: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface CreateBoardInput {
  name: string;
  projectId?: string | null;
}

export interface CreateTaskInput {
  title: string;
  description?: string;
  category?: string;
  assigneeId?: string | null;
  columnId?: string;
  boardId?: string;
}

export interface ChangePasswordInput {
  currentPassword: string;
  newPassword: string;
}

// ---------------------------------------------------------------------------
// Admin API types
// ---------------------------------------------------------------------------

/** Paginated response wrapper for admin list endpoints. */
export interface PaginatedResponse<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

/** User record as returned by admin user management endpoints. */
export interface AdminUser {
  id: string;
  username: string;
  email: string;
  displayName: string;
  roles: { id: string; key: string; name: string }[];
  status: 'active' | 'disabled' | 'deleted';
  createdAt: string;
  updatedAt: string;
  lastLoginAt: string | null;
}

/** Input for creating a user via admin API. */
export interface AdminCreateUserInput {
  username: string;
  email: string;
  displayName: string;
  password: string;
  roleIds: string[];
}

/** Input for updating a user via admin API. */
export interface AdminUpdateUserInput {
  email?: string;
  displayName?: string;
  roleIds?: string[];
}

/** Input for resetting a user password via admin API. */
export interface AdminResetPasswordInput {
  newPassword: string;
}

/** Role record as returned by admin role endpoints. */
export interface AdminRole {
  id: string;
  key: string;
  name: string;
  description: string;
  editable: boolean;
  permissions: string[];
}

/** Input for updating role permissions. */
export interface AdminUpdateRolePermissionsInput {
  permissions: string[];
}

/** MCP token record as returned by admin token endpoints. */
export interface AdminMcpToken {
  id: string;
  displayName: string;
  ownerType: 'user' | 'agent';
  ownerUserId: string | null;
  ownerAgentId: string | null;
  scope: { projectIds: string[]; permissions: string[] };
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  revokedBy: string | null;
  lastUsedAt: string | null;
}

/** Response when creating or rotating a token (includes plaintext once). */
export interface AdminMcpTokenCreateResponse extends AdminMcpToken {
  plaintext: string;
}

/** Input for creating an MCP token via admin API. */
export interface AdminCreateMcpTokenInput {
  displayName: string;
  ownerType: 'user' | 'agent';
  ownerId: string;
  scope: { projectIds: string[]; permissions: string[] };
  expiresAt?: string | null;
}

/** Input for updating an MCP token via admin API. */
export interface AdminUpdateMcpTokenInput {
  displayName?: string;
  scope?: { projectIds: string[]; permissions: string[] };
}

/** Audit event record as returned by admin audit-log endpoint. */
export interface AdminAuditEvent {
  id: string;
  actorId: string;
  actorDisplayName: string;
  actorType: 'user' | 'agent';
  origin: 'UI' | 'API' | 'MCP';
  mcpTokenId: string | null;
  projectId: string | null;
  action: string;
  targetType: string;
  targetId: string;
  result: 'success' | 'failure' | 'rejected';
  metadata: Record<string, unknown>;
  createdAt: string;
}

/** Filters for the audit log query. */
export interface AuditLogFilters {
  startTime?: string;
  endTime?: string;
  actorId?: string;
  origin?: string;
  projectId?: string;
  action?: string;
  targetType?: string;
  targetId?: string;
  page?: number;
  pageSize?: number;
}

/** Legacy token status as returned by the admin endpoint. */
export interface LegacyTokenStatus {
  mode: 'disabled' | 'conversion-only' | 'enabled-with-warning';
  converted: boolean;
  tokenId?: string | null;
}

export interface CreateAccountInput {
  username: string;
  displayName: string;
  password: string;
  roles: AccountRole[];
}

export type CreatedAccount = SessionUser & RoleAwareAccountMetadata;

/** Shape of a coded error body returned by the REST API on failure. */
interface ApiErrorBody {
  error?: {
    code?: string;
    message?: string;
    field?: string;
  };
}

/** Base URL for the REST API. Empty string ⇒ same-origin requests. */
const API_BASE_URL: string = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/$/, '');

/** Build a fully-qualified API URL from a leading-slash path. */
function apiUrl(path: string): string {
  return `${API_BASE_URL}${path}`;
}

/** Narrow an unknown JSON value to the coded-error body shape. */
function readErrorBody(body: unknown): ApiErrorBody['error'] | undefined {
  if (typeof body !== 'object' || body === null) {
    return undefined;
  }
  const maybe = (body as ApiErrorBody).error;
  return typeof maybe === 'object' && maybe !== null ? maybe : undefined;
}

/** Map a known string error code from the API to a domain `ErrorCode`. */
function toErrorCode(raw: string | undefined): ErrorCode {
  if (raw !== undefined && raw in ErrorCode) {
    return ErrorCode[raw as keyof typeof ErrorCode];
  }
  return ErrorCode.PERSISTENCE_ERROR;
}

/**
 * Convert a non-OK `Response` into an `AppError`. A 401 always maps to
 * `AUTH_FAILED` with a generic message (do not reveal which field was wrong —
 * Req 12.3). Other statuses preserve the server-provided code/message when
 * present.
 */
async function errorFromResponse(response: Response): Promise<AppError> {
  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    parsed = undefined;
  }
  const errorBody = readErrorBody(parsed);

  if (response.status === 401) {
    return authFailed(errorBody?.message ?? 'Vui lòng đăng nhập lại.');
  }

  const code = toErrorCode(errorBody?.code);
  const message = errorBody?.message ?? `Yêu cầu thất bại (HTTP ${response.status}).`;
  return new AppError(code, message, { field: errorBody?.field });
}

/**
 * Core fetch wrapper: always sends cookies, sets JSON headers, and converts
 * non-OK responses into `AppError`. Network failures are wrapped as
 * `PERSISTENCE_ERROR` so callers always see an `AppError`.
 */
async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(apiUrl(path), {
      credentials: 'include',
      headers: {
        Accept: 'application/json',
        ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...init.headers,
      },
      ...init,
    });
  } catch (cause) {
    throw new AppError(ErrorCode.PERSISTENCE_ERROR, 'Không thể kết nối tới máy chủ.', { cause });
  }

  if (!response.ok) {
    throw await errorFromResponse(response);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  return (await response.json()) as T;
}

/** Public surface of the Kanban_Board REST API client. */
export interface ApiClient {
  /** Authenticate with username/password; returns the signed-in user (Req 12.1). */
  login(username: string, password: string): Promise<RoleAwareSessionUser>;
  /** Destroy the current session and clear the cookie (Req 12.7). */
  logout(): Promise<void>;
  /** Report whether the current request is authenticated (Req 12.5, 12.6). */
  getAuthStatus(): Promise<AuthStatus>;
  /** Change the signed-in user's password after current-password verification. */
  changePassword?(input: ChangePasswordInput): Promise<void>;
  /** Create an account with role assignments (admin-only server-side). */
  createAccount?(input: CreateAccountInput): Promise<CreatedAccount>;
  /** List all Columns of the board (placeholder until board tasks 16.x). */
  listColumns(): Promise<Column[]>;
  /** List all non-archived Tasks (placeholder until board tasks 16.x). */
  listTasks(): Promise<Task[]>;
  /** List only archived Tasks visible to the current user. */
  listArchivedTasks?(): Promise<Task[]>;
  /** List only completed/done Tasks visible to the current user. */
  listCompletedTasks?(): Promise<Task[]>;
  /** List all Tags (placeholder until board tasks 16.x). */
  listTags(): Promise<Tag[]>;
  /** Create a Task, optionally targeting a board/column for UI creation flows. */
  createTask?(input: CreateTaskInput): Promise<Task>;
  /** List projects visible to the authenticated user. */
  listProjects?(): Promise<Project[]>;
  /** Create a persisted project. */
  createProject?(input: ProjectInput): Promise<Project>;
  /** Update project fields. */
  updateProject?(projectId: string, input: ProjectUpdateInput): Promise<Project>;
  /** Delete or mark a project deleted. */
  deleteProject?(projectId: string): Promise<void>;
  /** List project members. */
  listProjectMembers?(projectId: string): Promise<ProjectMember[]>;
  /** Add a member to a project. */
  addProjectMember?(projectId: string, input: AddProjectMemberInput): Promise<ProjectMember>;
  /** Remove a project member. */
  removeProjectMember?(projectId: string, userId: string): Promise<void>;
  /** Create a board associated with the selected project/user context. */
  createBoard?(input: CreateBoardInput): Promise<Board>;
  /**
   * Move a Task to a different Column and return the updated Task (Req 3.1,
   * 3.2). The board sends exactly one of these per cross-column drop and
   * applies the result optimistically (Req 3.5); a rejection triggers a
   * rollback on the caller's side (Req 3.6). The backend route lands in task
   * 13.1 (`POST /api/tasks/:id/move`).
   */
  moveTask(taskId: string, columnId: string): Promise<Task>;
  /**
   * Append a Note to a Task and return the created Note (Req 13.4). The detail
   * panel calls this from its add-note form and, on success, shows the new Note
   * in the list (Req 13.6). The backend route lands in task 13.1
   * (`POST /api/tasks/:id/notes`).
   */
  addNote(taskId: string, content: string): Promise<Note>;
  /**
   * Update an existing Note's content and return the updated Note. The detail
   * panel calls this when an edited note line loses focus (auto-save on blur).
   * Optional until the backend route (`PATCH /api/tasks/:id/notes/:noteId`) is
   * wired.
   */
  updateNote?(taskId: string, noteId: string, content: string): Promise<Note>;
  /**
   * Delete a Note from a Task. The detail panel calls this from a note line's
   * trash-can control. Optional until the backend route
   * (`DELETE /api/tasks/:id/notes/:noteId`) is wired.
   */
  deleteNote?(taskId: string, noteId: string): Promise<void>;
  /**
   * List a Task's Change_Log_Entry history, newest-first (Req 22.3). The detail
   * panel's `<ChangeLogList>` calls this to render the audit trail; an empty
   * array renders the "no history" indicator (Req 22.4). The backend route
   * lands in task 13.1 (`GET /api/tasks/:id/changelog`).
   */
  getChangeLog(taskId: string): Promise<ChangeLogEntry[]>;

  // -------------------------------------------------------------------------
  // Admin API methods (Req 6.8, 7.2, 8.6, 11.1, 12.3)
  // -------------------------------------------------------------------------

  /** List users with pagination (admin-only). */
  adminListUsers?(page?: number, pageSize?: number): Promise<PaginatedResponse<AdminUser>>;
  /** Create a new user (admin-only). */
  adminCreateUser?(input: AdminCreateUserInput): Promise<AdminUser>;
  /** Update a user (admin-only). */
  adminUpdateUser?(userId: string, input: AdminUpdateUserInput): Promise<AdminUser>;
  /** Disable a user (admin-only). */
  adminDisableUser?(userId: string): Promise<AdminUser>;
  /** Enable a user (admin-only). */
  adminEnableUser?(userId: string): Promise<AdminUser>;
  /** Delete/anonymize a user (admin-only). */
  adminDeleteUser?(userId: string): Promise<void>;
  /** Reset user password (admin-only). */
  adminResetPassword?(userId: string, input: AdminResetPasswordInput): Promise<void>;

  /** List roles (admin-only). */
  adminListRoles?(): Promise<AdminRole[]>;
  /** Update role permissions (admin-only). */
  adminUpdateRolePermissions?(roleId: string, input: AdminUpdateRolePermissionsInput): Promise<AdminRole>;

  /** List MCP tokens with pagination (admin-only). */
  adminListMcpTokens?(page?: number, pageSize?: number): Promise<PaginatedResponse<AdminMcpToken>>;
  /** Create an MCP token (admin-only). Returns plaintext once. */
  adminCreateMcpToken?(input: AdminCreateMcpTokenInput): Promise<AdminMcpTokenCreateResponse>;
  /** Update MCP token display name or scope (admin-only). */
  adminUpdateMcpToken?(tokenId: string, input: AdminUpdateMcpTokenInput): Promise<AdminMcpToken>;
  /** Rotate an MCP token (admin-only). Returns new plaintext once. */
  adminRotateMcpToken?(tokenId: string): Promise<AdminMcpTokenCreateResponse>;
  /** Revoke an MCP token (admin-only). */
  adminRevokeMcpToken?(tokenId: string): Promise<AdminMcpToken>;

  /** Query audit log with filters (admin-only). */
  adminGetAuditLog?(filters?: AuditLogFilters): Promise<PaginatedResponse<AdminAuditEvent>>;

  /** Get legacy token status/warning state (admin-only). */
  adminGetLegacyTokenStatus?(): Promise<LegacyTokenStatus>;
}

/**
 * Default API client backed by the global `fetch`. Methods return typed domain
 * objects and throw `AppError` on failure.
 */
export const apiClient: ApiClient = {
  async login(username: string, password: string): Promise<RoleAwareSessionUser> {
    return request<RoleAwareSessionUser>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
  },

  async logout(): Promise<void> {
    await request<void>('/api/auth/logout', { method: 'POST' });
  },

  async getAuthStatus(): Promise<AuthStatus> {
    return request<AuthStatus>('/api/auth/session', { method: 'GET' });
  },

  async changePassword(input: ChangePasswordInput): Promise<void> {
    await request<void>('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  async createAccount(input: CreateAccountInput): Promise<CreatedAccount> {
    return request<CreatedAccount>('/api/accounts', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  async listColumns(): Promise<Column[]> {
    return request<Column[]>('/api/columns', { method: 'GET' });
  },

  async listTasks(): Promise<Task[]> {
    return request<Task[]>('/api/tasks', { method: 'GET' });
  },

  async listArchivedTasks(): Promise<Task[]> {
    return request<Task[]>('/api/tasks?archived=true', { method: 'GET' });
  },

  async listCompletedTasks(): Promise<Task[]> {
    return request<Task[]>('/api/tasks?completed=true', { method: 'GET' });
  },

  async listTags(): Promise<Tag[]> {
    return request<Tag[]>('/api/tags', { method: 'GET' });
  },

  async createTask(input: CreateTaskInput): Promise<Task> {
    return request<Task>('/api/tasks', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  async listProjects(): Promise<Project[]> {
    return request<Project[]>('/api/projects', { method: 'GET' });
  },

  async createProject(input: ProjectInput): Promise<Project> {
    return request<Project>('/api/projects', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  async updateProject(projectId: string, input: ProjectUpdateInput): Promise<Project> {
    return request<Project>(`/api/projects/${encodeURIComponent(projectId)}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    });
  },

  async deleteProject(projectId: string): Promise<void> {
    await request<void>(`/api/projects/${encodeURIComponent(projectId)}`, { method: 'DELETE' });
  },

  async listProjectMembers(projectId: string): Promise<ProjectMember[]> {
    return request<ProjectMember[]>(`/api/projects/${encodeURIComponent(projectId)}/members`, {
      method: 'GET',
    });
  },

  async addProjectMember(
    projectId: string,
    input: AddProjectMemberInput,
  ): Promise<ProjectMember> {
    return request<ProjectMember>(`/api/projects/${encodeURIComponent(projectId)}/members`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  async removeProjectMember(projectId: string, userId: string): Promise<void> {
    await request<void>(
      `/api/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(userId)}`,
      { method: 'DELETE' },
    );
  },

  async createBoard(input: CreateBoardInput): Promise<Board> {
    return request<Board>('/api/boards', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  async moveTask(taskId: string, columnId: string): Promise<Task> {
    return request<Task>(`/api/tasks/${encodeURIComponent(taskId)}/move`, {
      method: 'POST',
      body: JSON.stringify({ columnId }),
    });
  },

  async addNote(taskId: string, content: string): Promise<Note> {
    return request<Note>(`/api/tasks/${encodeURIComponent(taskId)}/notes`, {
      method: 'POST',
      body: JSON.stringify({ content }),
    });
  },

  async updateNote(taskId: string, noteId: string, content: string): Promise<Note> {
    return request<Note>(
      `/api/tasks/${encodeURIComponent(taskId)}/notes/${encodeURIComponent(noteId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ content }),
      },
    );
  },

  async deleteNote(taskId: string, noteId: string): Promise<void> {
    await request<void>(
      `/api/tasks/${encodeURIComponent(taskId)}/notes/${encodeURIComponent(noteId)}`,
      { method: 'DELETE' },
    );
  },

  async getChangeLog(taskId: string): Promise<ChangeLogEntry[]> {
    return request<ChangeLogEntry[]>(
      `/api/tasks/${encodeURIComponent(taskId)}/changelog`,
      { method: 'GET' },
    );
  },

  // ---------------------------------------------------------------------------
  // Admin API implementations (Req 6.8, 7.2, 8.6, 11.1, 12.3)
  // ---------------------------------------------------------------------------

  async adminListUsers(page = 1, pageSize = 20): Promise<PaginatedResponse<AdminUser>> {
    return request<PaginatedResponse<AdminUser>>(
      `/api/admin/users?page=${page}&pageSize=${pageSize}`,
      { method: 'GET' },
    );
  },

  async adminCreateUser(input: AdminCreateUserInput): Promise<AdminUser> {
    return request<AdminUser>('/api/admin/users', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  async adminUpdateUser(userId: string, input: AdminUpdateUserInput): Promise<AdminUser> {
    return request<AdminUser>(`/api/admin/users/${encodeURIComponent(userId)}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    });
  },

  async adminDisableUser(userId: string): Promise<AdminUser> {
    return request<AdminUser>(`/api/admin/users/${encodeURIComponent(userId)}/disable`, {
      method: 'POST',
    });
  },

  async adminEnableUser(userId: string): Promise<AdminUser> {
    return request<AdminUser>(`/api/admin/users/${encodeURIComponent(userId)}/enable`, {
      method: 'POST',
    });
  },

  async adminDeleteUser(userId: string): Promise<void> {
    await request<void>(`/api/admin/users/${encodeURIComponent(userId)}`, {
      method: 'DELETE',
    });
  },

  async adminResetPassword(userId: string, input: AdminResetPasswordInput): Promise<void> {
    await request<void>(`/api/admin/users/${encodeURIComponent(userId)}/reset-password`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  async adminListRoles(): Promise<AdminRole[]> {
    return request<AdminRole[]>('/api/admin/roles', { method: 'GET' });
  },

  async adminUpdateRolePermissions(
    roleId: string,
    input: AdminUpdateRolePermissionsInput,
  ): Promise<AdminRole> {
    return request<AdminRole>(`/api/admin/roles/${encodeURIComponent(roleId)}/permissions`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    });
  },

  async adminListMcpTokens(page = 1, pageSize = 20): Promise<PaginatedResponse<AdminMcpToken>> {
    return request<PaginatedResponse<AdminMcpToken>>(
      `/api/admin/mcp-tokens?page=${page}&pageSize=${pageSize}`,
      { method: 'GET' },
    );
  },

  async adminCreateMcpToken(input: AdminCreateMcpTokenInput): Promise<AdminMcpTokenCreateResponse> {
    return request<AdminMcpTokenCreateResponse>('/api/admin/mcp-tokens', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  async adminUpdateMcpToken(
    tokenId: string,
    input: AdminUpdateMcpTokenInput,
  ): Promise<AdminMcpToken> {
    return request<AdminMcpToken>(`/api/admin/mcp-tokens/${encodeURIComponent(tokenId)}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    });
  },

  async adminRotateMcpToken(tokenId: string): Promise<AdminMcpTokenCreateResponse> {
    return request<AdminMcpTokenCreateResponse>(
      `/api/admin/mcp-tokens/${encodeURIComponent(tokenId)}/rotate`,
      { method: 'POST' },
    );
  },

  async adminRevokeMcpToken(tokenId: string): Promise<AdminMcpToken> {
    return request<AdminMcpToken>(
      `/api/admin/mcp-tokens/${encodeURIComponent(tokenId)}/revoke`,
      { method: 'POST' },
    );
  },

  async adminGetAuditLog(filters: AuditLogFilters = {}): Promise<PaginatedResponse<AdminAuditEvent>> {
    const params = new URLSearchParams();
    if (filters.startTime) params.set('startTime', filters.startTime);
    if (filters.endTime) params.set('endTime', filters.endTime);
    if (filters.actorId) params.set('actorId', filters.actorId);
    if (filters.origin) params.set('origin', filters.origin);
    if (filters.projectId) params.set('projectId', filters.projectId);
    if (filters.action) params.set('action', filters.action);
    if (filters.targetType) params.set('targetType', filters.targetType);
    if (filters.targetId) params.set('targetId', filters.targetId);
    if (filters.page !== undefined) params.set('page', String(filters.page));
    if (filters.pageSize !== undefined) params.set('pageSize', String(filters.pageSize));
    const qs = params.toString();
    return request<PaginatedResponse<AdminAuditEvent>>(
      `/api/admin/audit-log${qs ? `?${qs}` : ''}`,
      { method: 'GET' },
    );
  },

  async adminGetLegacyTokenStatus(): Promise<LegacyTokenStatus> {
    return request<LegacyTokenStatus>('/api/admin/legacy-token/status', { method: 'GET' });
  },
};
