import { randomUUID } from 'node:crypto';
import { authFailed, duplicateName, validationError } from '@kanban/domain';
import type { OperationContext, Task } from '@kanban/domain';
import { hashPassword } from '../auth/index.js';
import {
  isoToMysqlDateTime,
  mysqlDateTimeToIso,
  selectUserById,
  selectUserByUsername,
  withConnection,
  withTransaction,
  type ConnectionPool,
  type DbConnection,
} from '../db/index.js';

export type PermissionKey =
  | 'project:manage'
  | 'membership:manage'
  | 'board:create'
  | 'account:create';

export interface ProjectRecord {
  id: string;
  name: string;
  description: string;
  ownerId: string;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectMemberRecord {
  projectId: string;
  userId: string;
  role: string;
  displayName?: string;
  username?: string;
}

export interface BoardRecord {
  id: string;
  projectId: string | null;
  ownerId: string;
  name: string;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface SessionUserWithRoles {
  id: string;
  username: string;
  displayName: string;
  roles: string[];
  permissions: string[];
  isAdmin: boolean;
}

export interface CreateAccountInput {
  username: string;
  displayName: string;
  password: string;
  roles?: string[];
}

export interface ManagementService {
  getSessionUser(userId: string): Promise<SessionUserWithRoles | undefined>;
  hasPermission(userId: string, permission: PermissionKey): Promise<boolean>;
  listProjects(ctx: OperationContext): Promise<ProjectRecord[]>;
  createProject(ctx: OperationContext, input: { name: string; description?: string }): Promise<ProjectRecord>;
  updateProject(ctx: OperationContext, projectId: string, input: { name?: string; description?: string; archived?: boolean }): Promise<ProjectRecord>;
  deleteProject(ctx: OperationContext, projectId: string): Promise<void>;
  addProjectMember(ctx: OperationContext, projectId: string, input: { userId: string; role?: string }): Promise<ProjectMemberRecord>;
  removeProjectMember(ctx: OperationContext, projectId: string, userId: string): Promise<void>;
  createBoard(ctx: OperationContext, input: { name: string; projectId?: string | null }): Promise<BoardRecord>;
  changePassword(ctx: OperationContext, input: { currentPassword: string; newPassword: string }): Promise<void>;
  createAccount(ctx: OperationContext, input: CreateAccountInput): Promise<SessionUserWithRoles>;
}
interface RoleRow { id?: string; name: string }
interface PermissionRow { name: string }
interface ProjectRow { id: string; name: string; description: string | null; visibility: string; owner_id: string; created_at: string; updated_at: string; deleted_at: string | null }

async function rows<T>(conn: DbConnection, sql: string, params?: Record<string, unknown>): Promise<T[]> {
  const [result] = await conn.execute(sql, params);
  return result as T[];
}
async function one<T>(conn: DbConnection, sql: string, params?: Record<string, unknown>): Promise<T | undefined> {
  const result = await rows<T>(conn, sql, params);
  return result[0];
}
async function write(conn: DbConnection, sql: string, params?: Record<string, unknown>): Promise<void> {
  await conn.execute(sql, params);
}

function nowIso(): string { return `${new Date().toISOString().slice(0, 19)}Z`; }
function validateName(raw: unknown, field: string): string {
  if (typeof raw !== 'string' || raw.trim().length < 1 || raw.trim().length > 200) {
    throw validationError(`${field} không hợp lệ.`, field);
  }
  return raw.trim();
}
function validatePassword(raw: unknown, field = 'password'): string {
  if (typeof raw !== 'string' || raw.length < 8 || raw.length > 200) {
    throw validationError('Mật khẩu phải có ít nhất 8 ký tự.', field);
  }
  return raw;
}
function toProject(row: ProjectRow): ProjectRecord {
  return { id: row.id, name: row.name, description: row.description ?? '', ownerId: row.owner_id, archived: row.deleted_at !== null, createdAt: mysqlDateTimeToIso(row.created_at), updatedAt: mysqlDateTimeToIso(row.updated_at) };
}
export async function userRoles(conn: DbConnection, userId: string): Promise<string[]> {
  const result = await rows<RoleRow>(conn, `SELECT r.\`key\` AS \`name\` FROM \`role\` r JOIN \`user_role\` ur ON ur.\`role_id\` = r.\`id\` WHERE ur.\`user_id\` = :userId ORDER BY r.\`key\``, { userId });
  return result.map((r) => r.name);
}

export async function userPermissions(conn: DbConnection, userId: string): Promise<string[]> {
  const result = await rows<PermissionRow>(conn, `SELECT DISTINCT p.\`key\` AS \`name\` FROM \`permission\` p JOIN \`role_permission\` rp ON rp.\`permission_id\` = p.\`id\` JOIN \`user_role\` ur ON ur.\`role_id\` = rp.\`role_id\` WHERE ur.\`user_id\` = :userId ORDER BY p.\`key\``, { userId });
  return result.map((r) => r.name);
}

async function requirePermission(conn: DbConnection, userId: string, permission: PermissionKey): Promise<void> {
  const permissions = await userPermissions(conn, userId);
  if (!permissions.includes(permission)) throw authFailed('Bạn không có quyền thực hiện thao tác này.');
}
async function isProjectMember(conn: DbConnection, projectId: string, userId: string): Promise<boolean> {
  const member = await one<{ user_id: string }>(conn, `SELECT \`user_id\` FROM \`project_member\` WHERE \`project_id\` = :projectId AND \`user_id\` = :userId`, { projectId, userId });
  return member !== undefined;
}
async function requireProjectAccess(conn: DbConnection, projectId: string, userId: string): Promise<void> {
  const perms = await userPermissions(conn, userId);
  if (perms.includes('project:manage') || await isProjectMember(conn, projectId, userId)) return;
  throw authFailed('Bạn không có quyền truy cập project này.');
}
export interface ManagementServiceOptions {
  /** Called after a user is removed from a project so authorization caches can be invalidated. */
  onMembershipChange?: (userId: string) => void;
}

export function createManagementService(pool: ConnectionPool, options: ManagementServiceOptions = {}): ManagementService {
  const { onMembershipChange } = options;
  return {
    async getSessionUser(userId) {
      return withConnection(pool, async (conn) => {
        const user = await selectUserById(conn, userId);
        if (!user) return undefined;
        const roles = await userRoles(conn, user.id);
        const permissions = await userPermissions(conn, user.id);
        return { id: user.id, username: user.username, displayName: user.displayName, roles, permissions, isAdmin: roles.includes('admin') };
      });
    },
    async hasPermission(userId, permission) {
      return withConnection(pool, async (conn) => (await userPermissions(conn, userId)).includes(permission));
    },
    async listProjects(ctx) {
      return withConnection(pool, async (conn) => {
        const perms = await userPermissions(conn, ctx.actor.id);
        const sql = perms.includes('project:manage')
          ? `SELECT * FROM \`project\` WHERE \`deleted_at\` IS NULL ORDER BY \`updated_at\` DESC, \`name\` ASC`
          : `SELECT p.* FROM \`project\` p JOIN \`project_member\` pm ON pm.\`project_id\` = p.\`id\` WHERE p.\`deleted_at\` IS NULL AND pm.\`user_id\` = :userId ORDER BY p.\`updated_at\` DESC, p.\`name\` ASC`;
        return (await rows<ProjectRow>(conn, sql, { userId: ctx.actor.id })).map(toProject);
      });
    },
    async createProject(ctx, input) {
      return withTransaction(pool, async (conn) => {
        await requirePermission(conn, ctx.actor.id, 'project:manage');
        const name = validateName(input.name, 'name');
        const now = nowIso();
        const project: ProjectRecord = { id: randomUUID(), name, description: typeof input.description === 'string' ? input.description.trim() : '', ownerId: ctx.actor.id, archived: false, createdAt: now, updatedAt: now };
        await write(conn, `INSERT INTO \`project\` (\`id\`,\`name\`,\`description\`,\`visibility\`,\`owner_id\`,\`created_at\`,\`updated_at\`,\`deleted_at\`) VALUES (:id,:name,:description,'members',:ownerId,:createdAt,:updatedAt,NULL)`, { ...project, createdAt: isoToMysqlDateTime(project.createdAt), updatedAt: isoToMysqlDateTime(project.updatedAt) });
        await write(conn, `INSERT INTO \`project_member\` (\`project_id\`,\`user_id\`,\`role_id\`,\`added_by\`,\`created_at\`) VALUES (:projectId,:userId,NULL,:addedBy,:createdAt)`, { projectId: project.id, userId: ctx.actor.id, addedBy: ctx.actor.id, createdAt: isoToMysqlDateTime(now) });
        return project;
      });
    },
    async updateProject(ctx, projectId, input) {
      return withTransaction(pool, async (conn) => {
        await requirePermission(conn, ctx.actor.id, 'project:manage');
        const existing = await one<ProjectRow>(conn, `SELECT * FROM \`project\` WHERE \`id\` = :projectId`, { projectId });
        if (!existing) throw validationError('Project không tồn tại.', 'projectId');
        const name = input.name === undefined ? existing.name : validateName(input.name, 'name');
        const description = input.description === undefined ? (existing.description ?? '') : String(input.description).trim();
        const archived = input.archived === undefined ? existing.deleted_at !== null : input.archived === true;
        const updatedAt = nowIso();
        await write(conn, `UPDATE \`project\` SET \`name\`=:name, \`description\`=:description, \`deleted_at\`=:deletedAt, \`updated_at\`=:updatedAt WHERE \`id\`=:projectId`, { projectId, name, description, deletedAt: archived ? isoToMysqlDateTime(updatedAt) : null, updatedAt: isoToMysqlDateTime(updatedAt) });
        return { id: existing.id, name, description, ownerId: existing.owner_id, archived, createdAt: mysqlDateTimeToIso(existing.created_at), updatedAt };
      });
    },
    async deleteProject(ctx, projectId) {
      await this.updateProject(ctx, projectId, { archived: true });
    },
    async addProjectMember(ctx, projectId, input) {
      return withTransaction(pool, async (conn) => {
        await requirePermission(conn, ctx.actor.id, 'membership:manage');
        await requireProjectAccess(conn, projectId, ctx.actor.id);
        const user = await selectUserById(conn, input.userId);
        if (!user) throw validationError('Người dùng không tồn tại.', 'userId');
        const role = typeof input.role === 'string' && input.role.trim() ? input.role.trim() : 'member';
        const roleRow = await one<{ id: string }>(conn, `SELECT \`id\` FROM \`role\` WHERE \`key\` = :role`, { role });
        await write(conn, `INSERT INTO \`project_member\` (\`project_id\`,\`user_id\`,\`role_id\`,\`added_by\`,\`created_at\`) VALUES (:projectId,:userId,:roleId,:addedBy,:createdAt) ON DUPLICATE KEY UPDATE \`role_id\`=:roleId`, { projectId, userId: user.id, roleId: roleRow?.id ?? null, addedBy: ctx.actor.id, createdAt: isoToMysqlDateTime(nowIso()) });
        return { projectId, userId: user.id, role, displayName: user.displayName, username: user.username };
      });
    },
    async removeProjectMember(ctx, projectId, userId) {
      return withTransaction(pool, async (conn) => {
        await requirePermission(conn, ctx.actor.id, 'membership:manage');
        await requireProjectAccess(conn, projectId, ctx.actor.id);
        await write(conn, `DELETE FROM \`project_member\` WHERE \`project_id\`=:projectId AND \`user_id\`=:userId`, { projectId, userId });
        // Invalidate authorization caches so membership removal denies
        // project access within 5 seconds (Req 9.4).
        onMembershipChange?.(userId);
      });
    },
    async createBoard(ctx, input) {
      return withTransaction(pool, async (conn) => {
        await requirePermission(conn, ctx.actor.id, 'board:create');
        const name = validateName(input.name, 'name');
        const projectId = input.projectId ?? (await one<ProjectRow>(conn, `SELECT * FROM \`project\` WHERE \`owner_id\`=:userId AND \`deleted_at\` IS NULL ORDER BY \`created_at\` ASC LIMIT 1`, { userId: ctx.actor.id }))?.id;
        if (projectId === undefined || projectId === null) throw validationError('Cần chọn project để tạo board.', 'projectId');
        await requireProjectAccess(conn, projectId, ctx.actor.id);
        const now = nowIso();
        const board: BoardRecord = { id: randomUUID(), projectId, ownerId: ctx.actor.id, name, archived: false, createdAt: now, updatedAt: now };
        await write(conn, `INSERT INTO \`board\` (\`id\`,\`project_id\`,\`name\`,\`created_by\`,\`created_at\`,\`updated_at\`) VALUES (:id,:projectId,:name,:ownerId,:createdAt,:updatedAt)`, { ...board, createdAt: isoToMysqlDateTime(now), updatedAt: isoToMysqlDateTime(now) });
        return board;
      });
    },
    async changePassword(ctx, input) {
      return withTransaction(pool, async (conn) => {
        const currentPassword = typeof input.currentPassword === 'string' ? input.currentPassword : '';
        const newPassword = validatePassword(input.newPassword, 'newPassword');
        const user = await selectUserById(conn, ctx.actor.id);
        if (!user) throw authFailed('Vui lòng đăng nhập lại.');
        const bcrypt = await import('bcrypt');
        if (!(await bcrypt.compare(currentPassword, user.passwordHash))) throw authFailed('Mật khẩu hiện tại không đúng.');
        const passwordHash = await hashPassword(newPassword);
        await write(conn, `UPDATE \`user\` SET \`password_hash\`=:passwordHash WHERE \`id\`=:userId`, { userId: user.id, passwordHash });
        await write(conn, `DELETE FROM \`session\` WHERE \`user_id\`=:userId`, { userId: user.id });
      });
    },
    async createAccount(ctx, input) {
      return withTransaction(pool, async (conn) => {
        await requirePermission(conn, ctx.actor.id, 'account:create');
        const username = validateName(input.username, 'username');
        const displayName = validateName(input.displayName, 'displayName');
        const passwordHash = await hashPassword(validatePassword(input.password));
        if (await selectUserByUsername(conn, username)) throw duplicateName('Tên đăng nhập đã tồn tại.', 'username');
        const roleNames = input.roles && input.roles.length > 0 ? input.roles : ['user'];
        const roles = await rows<{ id: string; name: string }>(conn, `SELECT \`id\`, \`key\` AS \`name\` FROM \`role\` WHERE \`key\` IN (:roles)`, { roles: roleNames });
        if (roles.length !== roleNames.length) throw validationError('Role không hợp lệ.', 'roles');
        const user = { id: randomUUID(), username, displayName, passwordHash };
        await write(conn, `INSERT INTO \`user\` (\`id\`,\`username\`,\`display_name\`,\`password_hash\`) VALUES (:id,:username,:displayName,:passwordHash)`, user);
        for (const role of roles) await write(conn, `INSERT INTO \`user_role\` (\`user_id\`,\`role_id\`) VALUES (:userId,:roleId)`, { userId: user.id, roleId: role.id });
        const permissions = await userPermissions(conn, user.id);
        return { id: user.id, username, displayName, roles: roles.map((r) => r.name).sort(), permissions, isAdmin: roles.some((r) => r.name === 'admin') };
      });
    },
  };
}

export function filterCompletedTasks(tasks: Task[]): Task[] {
  return tasks.filter((task) => !task.archived && /done|completed/i.test(task.status));
}
