// @kanban/domain — shared domain data types.
//
// Pure, I/O-free TypeScript type definitions shared by both the server
// (Fastify + MySQL + MCP + WS) and the client (React + Vite). These mirror
// the "Kiểu dữ liệu domain (TypeScript)" section of the design document.
// No runtime values live here — types only.

/** Nhóm cơ sở của một Column (To Do / Doing / Done). */
export type BaseGroup = 'To Do' | 'Doing' | 'Done';

/** Trạng thái của một Subtask. Mặc định khởi tạo là `not done`. */
export type SubtaskStatus =
  | 'not done'
  | 'doing'
  | 'waiting for input'
  | 'done'
  | 'disabled';

/** Chế độ xem bảng: con người (Humanize) hoặc kỹ thuật (Dev/Agent). */
export type ViewMode = 'Humanize' | 'Dev/Agent';

/**
 * Bốn giai đoạn đặc tả (Spec_Stage) mà nhóm "Doing" tách ra ở chế độ
 * "Dev/Agent". Mọi Spec_Stage rollup về "Doing".
 */
export type SpecStage = 'creating spec' | 'code design' | 'task list' | 'execute';

/** Canonical permission keys shared by API, MCP, repositories, and UI. */
export const PERMISSION_KEYS = [
  'project:read',
  'task:write',
  'project:manage',
  'user:manage',
  'mcp_token:manage',
  'audit_log:view',
  'system:admin',
] as const;

export type PermissionKey = (typeof PERMISSION_KEYS)[number];

/** Default role keys seeded by the hosted-team platform. */
export const DEFAULT_ROLE_KEYS = ['admin', 'manager', 'member', 'viewer', 'agent'] as const;
export type DefaultRoleKey = (typeof DEFAULT_ROLE_KEYS)[number];
export type RoleKey = DefaultRoleKey | (string & {});

/** Nguồn gốc thao tác: giao diện người dùng, API, hoặc AI Agent qua MCP. */
export const ORIGINS = ['UI', 'API', 'MCP'] as const;
export type Origin = (typeof ORIGINS)[number];

/** Canonical account lifecycle status. */
export const ACCOUNT_STATUSES = ['active', 'disabled', 'deleted'] as const;
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];

/** Loại Actor hoặc MCP token owner. */
export const OWNER_TYPES = ['user', 'agent'] as const;
export type ActorType = (typeof OWNER_TYPES)[number];
export type OwnerType = ActorType;

/** Canonical audit operation result. */
export const AUDIT_RESULTS = ['success', 'failure', 'rejected'] as const;
export type AuditResult = (typeof AUDIT_RESULTS)[number];

export const AUDIT_TARGET_TYPES = ['user', 'role', 'project', 'mcp_token', 'task', 'system'] as const;
export type AuditTargetType = (typeof AUDIT_TARGET_TYPES)[number];

export const LEGACY_GLOBAL_TOKEN_MODES = ['disabled', 'conversion-only', 'enabled-with-warning'] as const;
export type LegacyGlobalTokenMode = (typeof LEGACY_GLOBAL_TOKEN_MODES)[number];

/**
 * Định danh một "lane" hiển thị. Ở Humanize một lane là một Base_Group;
 * ở Dev/Agent nhóm "Doing" tách thành bốn Spec_Stage. Mọi Spec_Stage
 * rollup về Base_Group "Doing".
 */
export type LaneId = BaseGroup | SpecStage;

/** Biểu tượng trạng thái suy ra cho tiêu đề Task (Req 16). */
export type TitleIcon = 'waiting' | 'doing' | 'done' | 'none';

/** Một chủ thể thực hiện thao tác (người dùng hoặc agent). */
export interface Actor {
  id: string;
  displayName: string;
  type: ActorType;
}

/**
 * Ngữ cảnh đi kèm mọi thao tác làm thay đổi dữ liệu. Thiếu Actor hợp lệ
 * ⇒ thao tác bị từ chối (Req 21.5).
 */
export interface OperationContext {
  actor: Actor;
  origin: Origin;
  /**
   * The set of project ids the operation is scoped to. For `origin='MCP'` this
   * is resolved from the authenticating token's scope (`scope.projectIds`) and
   * is used to gate project-scoped writes such as `create_task`: an empty or
   * absent scope means no project resolves and the write must be rejected with
   * a project-not-found error (Bug 1). UI/API origins leave this unset and are
   * unaffected.
   */
  projectScope?: readonly string[];
}

/** Một cột trên bảng Kanban. */
export interface Column {
  id: string;
  /** Duy nhất, 1..50 ký tự sau trim. */
  name: string;
  /** Thứ tự tăng dần. */
  position: number;
  baseGroup: BaseGroup;
}

/** Công việc con thuộc một Task. */
export interface Subtask {
  /** Duy nhất trong phạm vi Task. */
  id: string;
  /** 1..200 ký tự sau trim. */
  title: string;
  /** Mặc định `not done`. */
  status: SubtaskStatus;
}

/** Ghi chú gắn với một Task. */
export interface Note {
  id: string;
  /** 1..2000 ký tự sau trim. */
  content: string;
  authorId: string;
  authorName: string;
  /** ISO 8601, độ chính xác giây. */
  createdAt: string;
}

/** Nhãn (Tag) dùng để phân loại Task. */
export interface Tag {
  id: string;
  /** Duy nhất (không phân biệt hoa/thường sau trim), 1..30 ký tự. */
  name: string;
}

/** Người được gán phụ trách một Task. */
export interface Assignee {
  id: string;
  displayName: string;
  avatarUrl?: string;
}

/** Người tạo một Task. */
export interface Creator {
  id: string;
  displayName: string;
  type: ActorType;
}

/** Một thẻ công việc (sticky note) trên bảng Kanban. */
export interface Task {
  id: string;
  /** 1..200 ký tự sau trim. */
  title: string;
  /** Tối đa 2000 ký tự, mặc định ''. */
  description: string;
  /** Tối đa 50 ký tự, mặc định ''. */
  category: string;
  assignee: Assignee | null;
  creator: Creator;
  /** Bằng `Column.id` hiện tại. */
  status: string;
  subtasks: Subtask[];
  notes: Note[];
  /** Mỗi Tag xuất hiện tối đa 1 lần. */
  tags: Tag[];
  /** Mặc định false. */
  archived: boolean;
  /** ISO 8601, độ chính xác giây. */
  createdAt: string;
  /** ISO 8601, độ chính xác giây. */
  updatedAt: string;
}

/** Người dùng đăng nhập hệ thống. */
export interface User {
  id: string;
  /** Duy nhất. */
  username: string;
  displayName: string;
  /** bcrypt salted hash — không bao giờ lưu plaintext. */
  passwordHash: string;
}

/** Hosted account record managed by Account_Management_API. */
export interface ManagedUser {
  id: string;
  username: string;
  email: string;
  displayName: string;
  passwordHash: string;
  status: AccountStatus;
  createdAt: string;
  updatedAt: string;
  lastLoginAt: string | null;
  deletedAt: string | null;
}

/** API/UI user DTO. Never includes plaintext password or passwordHash. */
export interface PublicUserDto {
  id: string;
  username: string;
  email: string;
  displayName: string;
  roles: Role[];
  status: AccountStatus;
  createdAt: string;
  updatedAt: string;
  lastLoginAt: string | null;
}

/** First-class AI agent identity for token ownership and audit attribution. */
export interface AiAgentIdentity {
  id: string;
  displayName: string;
  description: string;
  status: AccountStatus;
  createdAt: string;
  updatedAt: string;
}

/** Phiên đăng nhập phía máy chủ. */
export interface Session {
  id: string;
  userId: string;
  /** ISO 8601, độ chính xác giây. */
  createdAt: string;
  /** ISO 8601, độ chính xác giây. */
  expiresAt: string;
}

/** Loại thực thể được ghi nhận trong audit log. */
export type ChangeEntityType = 'task' | 'subtask' | 'column' | 'note' | 'tag';

/** Một bản ghi lịch sử thay đổi bất biến (append-only). */
export interface ChangeLogEntry {
  id: string;
  entityType: ChangeEntityType;
  entityId: string;
  /** Ví dụ 'create', 'move', 'assign', 'complete', 'archive', ... */
  operationType: string;
  /** Trường bị thay đổi (khi áp dụng được). */
  field?: string;
  oldValue?: string | null;
  newValue?: string | null;
  actorId: string;
  actorName: string;
  origin: Origin;
  /** ISO 8601, độ chính xác giây. */
  createdAt: string;
}

/** Bộ lọc hiển thị Task (không thay đổi dữ liệu). */
export interface TaskFilter {
  /** '' nghĩa là không lọc theo tiêu đề. */
  titleQuery: string;
  /** null nghĩa là không lọc theo Creator. */
  creatorId: string | null;
}

/** Mức hiển thị của Project. */
export type ProjectVisibility = 'private' | 'members' | 'public';

/** Một quyền hệ thống được lưu trong database. */
export interface Permission {
  id: string;
  /** Duy nhất, ví dụ `project:read` hoặc `mcp_token:manage`. */
  key: PermissionKey | (string & {});
  description: string;
}

/** Một vai trò được lưu trong database. */
export interface Role {
  id: string;
  /** Duy nhất, ví dụ `admin` hoặc custom role key. */
  key: RoleKey;
  name: string;
  description: string;
  editable: boolean;
}

/** Quan hệ nhiều-nhiều giữa Role và Permission. */
export interface RolePermission {
  roleId: string;
  permissionId: string;
}

/** Quan hệ nhiều-nhiều giữa User và Role. */
export interface UserRole {
  userId: string;
  roleId: string;
}

/** Project quản lý nhiều board và thành viên. */
export interface Project {
  id: string;
  name: string;
  description: string;
  /** Hosted-team active status. */
  active: boolean;
  /** Existing board visibility metadata retained for compatibility. */
  visibility?: ProjectVisibility;
  ownerId?: string;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string | null;
}

/** Board thuộc một Project. */
export interface Board {
  id: string;
  projectId: string;
  name: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

/** Thành viên của một Project, kèm vai trò trong project nếu có. */
export interface ProjectMember {
  projectId: string;
  userId: string;
  /** Hosted-team project role id. */
  projectRoleId: string;
  /** Existing nullable role id retained for compatibility with current schema code. */
  roleId?: string | null;
  addedBy: string | null;
  createdAt: string;
}

/** MCP token project and permission scope. */
export interface TokenScope {
  projectIds: string[];
  permissions: PermissionKey[];
}

/** Hashed per-user or per-agent MCP token metadata. */
export interface McpToken {
  id: string;
  tokenHash: string;
  displayName: string;
  ownerType: OwnerType;
  ownerUserId: string | null;
  ownerAgentId: string | null;
  scope: TokenScope;
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  revokedBy: string | null;
  lastUsedAt: string | null;
}

/** Append-only audit event for privileged account, token, project, and task operations. */
export interface AuditEvent {
  id: string;
  actorId: string;
  actorDisplayName: string;
  actorType: OwnerType;
  origin: Origin;
  mcpTokenId: string | null;
  projectId: string | null;
  action: string;
  targetType: AuditTargetType;
  targetId: string;
  result: AuditResult;
  metadata: Record<string, unknown>;
  createdAt: string;
}

/** Durable sanitized record for post-commit audit failures. */
export interface AuditFailureRecord {
  id: string;
  operationId: string;
  origin: Origin;
  targetType: string;
  targetId: string;
  sanitizedError: string;
  createdAt: string;
}

/** Reusable rate limit settings for login and MCP authentication. */
export interface RateLimitConfig {
  enabled: boolean;
  maxAttempts: number;
  windowSeconds: number;
  cooldownSeconds: number;
}

/** Production security posture validated at startup. */
export interface ProductionSecurityConfig {
  publicBaseUrl: string;
  trustedCorsOrigins: string[];
  requiredSecrets: string[];
  minPasswordLength: number;
  loginRateLimit: RateLimitConfig;
  mcpAuthRateLimit: RateLimitConfig;
  legacyGlobalTokenMode: LegacyGlobalTokenMode;
}
