import type { PermissionKey, Project, ProjectMember, RoleKey } from '@kanban/domain';
import {
  mysqlDateTimeToIso,
  withConnection,
  type ConnectionPool,
  type DbConnection,
} from '../db/index.js';

export interface EffectivePermissionResolution {
  userId: string;
  status: 'active' | 'disabled' | 'deleted';
  projectId: string | null;
  globalRoles: RoleKey[];
  projectRole: RoleKey | null;
  permissions: string[];
  hasProjectMembership: boolean;
  hasProjectAccess: boolean;
}

export interface RolePermissionService {
  resolveUserPermissions(userId: string, projectId?: string | null): Promise<EffectivePermissionResolution>;
  hasPermission(userId: string, permission: PermissionKey | string, projectId?: string | null): Promise<boolean>;
  listAccessibleProjects(userId: string): Promise<Project[]>;
  resolveProjectMembership(userId: string, projectId: string): Promise<ProjectMember | undefined>;
  invalidate(userId?: string): void;
}

interface CacheEntry {
  expiresAt: number;
  value: EffectivePermissionResolution;
}

interface UserStatusRow { status: 'active' | 'disabled' | 'deleted' }
interface RoleRow { key: RoleKey }
interface PermissionRow { key: string }
interface ProjectRoleRow { role_id: string | null; role_key: RoleKey | null }
interface ProjectRow { id: string; name: string; description: string; active?: number; visibility: Project['visibility']; owner_id: string; created_at: string; updated_at: string; deleted_at: string | null }
interface ProjectMemberRow { project_id: string; user_id: string; project_role_id?: string | null; role_id: string | null; added_by: string | null; created_at: string }

async function rows<T>(conn: DbConnection, sql: string, params?: Record<string, unknown>): Promise<T[]> {
  const [result] = await conn.execute(sql, params);
  return result as T[];
}

async function one<T>(conn: DbConnection, sql: string, params?: Record<string, unknown>): Promise<T | undefined> {
  return (await rows<T>(conn, sql, params))[0];
}

function uniqueSorted(values: Iterable<string>): string[] {
  return [...new Set(values)].sort();
}

function rowToProject(row: ProjectRow): Project {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    active: row.deleted_at === null && row.active !== 0,
    visibility: row.visibility,
    ownerId: row.owner_id,
    createdAt: mysqlDateTimeToIso(row.created_at),
    updatedAt: mysqlDateTimeToIso(row.updated_at),
    deletedAt: row.deleted_at === null ? null : mysqlDateTimeToIso(row.deleted_at),
  };
}

function rowToProjectMember(row: ProjectMemberRow): ProjectMember {
  const projectRoleId = row.project_role_id ?? row.role_id ?? '';
  return {
    projectId: row.project_id,
    userId: row.user_id,
    projectRoleId,
    roleId: row.role_id ?? projectRoleId,
    addedBy: row.added_by,
    createdAt: mysqlDateTimeToIso(row.created_at),
  };
}

async function selectGlobalRoles(conn: DbConnection, userId: string): Promise<RoleKey[]> {
  const result = await rows<RoleRow>(conn, `SELECT r.\`key\` FROM \`role\` r JOIN \`user_role\` ur ON ur.\`role_id\` = r.\`id\` WHERE ur.\`user_id\` = :userId ORDER BY r.\`key\``, { userId });
  return result.map((row) => row.key);
}

async function selectRolePermissions(conn: DbConnection, roleIdsSql: string, params: Record<string, unknown>): Promise<string[]> {
  const result = await rows<PermissionRow>(conn, `SELECT DISTINCT p.\`key\` FROM \`permission\` p JOIN \`role_permission\` rp ON rp.\`permission_id\` = p.\`id\` WHERE rp.\`role_id\` IN (${roleIdsSql}) ORDER BY p.\`key\``, params);
  return result.map((row) => row.key);
}

async function resolvePermissions(conn: DbConnection, userId: string, projectId: string | null): Promise<EffectivePermissionResolution> {
  const user = await one<UserStatusRow>(conn, 'SELECT `status` FROM `user` WHERE `id` = :userId', { userId });
  const status = user?.status ?? 'deleted';
  const globalRoles = await selectGlobalRoles(conn, userId);
  const globalPermissions = status === 'active'
    ? await selectRolePermissions(conn, 'SELECT `role_id` FROM `user_role` WHERE `user_id` = :userId', { userId })
    : [];

  let projectRole: RoleKey | null = null;
  let projectPermissions: string[] = [];
  let hasProjectMembership = false;
  let projectIsAccessibleTarget = projectId === null;

  if (projectId !== null) {
    const project = await one<{ id: string }>(conn, 'SELECT `id` FROM `project` WHERE `id` = :projectId AND `deleted_at` IS NULL', { projectId });
    projectIsAccessibleTarget = project !== undefined;
    const membership = await one<ProjectRoleRow>(conn, `SELECT pm.\`role_id\`, r.\`key\` AS \`role_key\` FROM \`project_member\` pm LEFT JOIN \`role\` r ON r.\`id\` = pm.\`role_id\` WHERE pm.\`project_id\` = :projectId AND pm.\`user_id\` = :userId`, { projectId, userId });
    hasProjectMembership = membership !== undefined;
    projectRole = membership?.role_key ?? null;
    if (status === 'active' && membership?.role_id != null) {
      projectPermissions = await selectRolePermissions(conn, ':roleId', { roleId: membership.role_id });
    }
  }

  const permissions = status === 'active' ? uniqueSorted([...globalPermissions, ...projectPermissions]) : [];
  const hasGlobalProjectAccess = permissions.includes('project:manage') || permissions.includes('system:admin');
  const hasProjectAccess = status === 'active' && projectIsAccessibleTarget && (
    projectId === null || hasGlobalProjectAccess || (hasProjectMembership && permissions.includes('project:read'))
  );

  return { userId, status, projectId, globalRoles, projectRole, permissions, hasProjectMembership, hasProjectAccess };
}

export function createRolePermissionService(pool: ConnectionPool, options: { cacheTtlMs?: number } = {}): RolePermissionService {
  const cacheTtlMs = Math.max(0, Math.min(options.cacheTtlMs ?? 0, 5_000));
  const cache = new Map<string, CacheEntry>();
  const keyOf = (userId: string, projectId: string | null): string => `${userId}\u0000${projectId ?? ''}`;

  async function resolve(userId: string, projectId: string | null): Promise<EffectivePermissionResolution> {
    const cacheKey = keyOf(userId, projectId);
    const now = Date.now();
    const hit = cache.get(cacheKey);
    if (hit !== undefined && hit.expiresAt > now) return hit.value;
    const value = await withConnection(pool, (conn) => resolvePermissions(conn, userId, projectId));
    if (cacheTtlMs > 0) cache.set(cacheKey, { expiresAt: now + cacheTtlMs, value });
    return value;
  }

  return {
    resolveUserPermissions(userId, projectId = null) {
      return resolve(userId, projectId);
    },
    async hasPermission(userId, permission, projectId = null) {
      const resolved = await resolve(userId, projectId);
      if (projectId !== null && !resolved.hasProjectAccess) return false;
      return resolved.permissions.includes(permission);
    },
    listAccessibleProjects(userId) {
      return withConnection(pool, async (conn) => {
        const resolved = await resolvePermissions(conn, userId, null);
        if (resolved.status !== 'active') return [];
        const canManageAll = resolved.permissions.includes('project:manage') || resolved.permissions.includes('system:admin');
        const sql = canManageAll
          ? 'SELECT * FROM `project` WHERE `deleted_at` IS NULL ORDER BY `updated_at` DESC, `id` ASC'
          : `SELECT DISTINCT p.* FROM \`project\` p JOIN \`project_member\` pm ON pm.\`project_id\` = p.\`id\` JOIN \`role_permission\` rp ON rp.\`role_id\` = pm.\`role_id\` JOIN \`permission\` perm ON perm.\`id\` = rp.\`permission_id\` WHERE p.\`deleted_at\` IS NULL AND pm.\`user_id\` = :userId AND perm.\`key\` = 'project:read' ORDER BY p.\`updated_at\` DESC, p.\`id\` ASC`;
        return (await rows<ProjectRow>(conn, sql, { userId })).map(rowToProject).filter((project) => project.active);
      });
    },
    resolveProjectMembership(userId, projectId) {
      return withConnection(pool, async (conn) => {
        const row = await one<ProjectMemberRow>(conn, 'SELECT * FROM `project_member` WHERE `project_id` = :projectId AND `user_id` = :userId', { projectId, userId });
        return row === undefined ? undefined : rowToProjectMember(row);
      });
    },
    invalidate(userId) {
      if (userId === undefined) {
        cache.clear();
        return;
      }
      for (const key of cache.keys()) if (key.startsWith(`${userId}\u0000`)) cache.delete(key);
    },
  };
}
