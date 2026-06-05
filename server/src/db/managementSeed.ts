import type { Permission, Role, TokenScope } from '@kanban/domain';
import {
  insertPermission,
  insertRole,
  insertRolePermission,
  selectPermissionsForUser,
  withTransaction,
  type ConnectionPool,
} from './repository.js';

export interface ScopePreset {
  id: string;
  key: 'read-only' | 'task-write' | 'admin-token-management';
  name: string;
  description: string;
  scope: Omit<TokenScope, 'projectIds'>;
}

export const CANONICAL_PROJECT_ID = 'project-default';
export const CANONICAL_BOARD_ID = 'board-default';

export const DEFAULT_ROLES: readonly Role[] = [
  { id: 'role-admin', key: 'admin', name: 'Admin', description: 'Full platform administration', editable: false },
  { id: 'role-manager', key: 'manager', name: 'Manager', description: 'Manage projects, membership, and tasks', editable: true },
  { id: 'role-member', key: 'member', name: 'Member', description: 'Read projects and write tasks', editable: true },
  { id: 'role-viewer', key: 'viewer', name: 'Viewer', description: 'Read assigned projects', editable: true },
  { id: 'role-agent', key: 'agent', name: 'Agent', description: 'Automation role for scoped MCP task work', editable: true },
  { id: 'role-user', key: 'user', name: 'User', description: 'Legacy standard board user', editable: true },
] as const;

export const DEFAULT_PERMISSIONS: readonly Permission[] = [
  { id: 'perm-project-read', key: 'project:read', description: 'Read authorized projects and tasks' },
  { id: 'perm-task-write', key: 'task:write', description: 'Create and update tasks in authorized projects' },
  { id: 'perm-project-manage', key: 'project:manage', description: 'Create, update, archive, and administer projects' },
  { id: 'perm-user-manage', key: 'user:manage', description: 'Create, update, disable, and delete users' },
  { id: 'perm-mcp-token-manage', key: 'mcp_token:manage', description: 'Create, rotate, update, and revoke MCP tokens' },
  { id: 'perm-audit-log-view', key: 'audit_log:view', description: 'View audit logs' },
  { id: 'perm-system-admin', key: 'system:admin', description: 'Administer system settings' },
  { id: 'perm-account-create', key: 'account:create', description: 'Legacy permission to create user accounts' },
  { id: 'perm-membership-manage', key: 'membership:manage', description: 'Legacy permission to manage project members' },
  { id: 'perm-board-create', key: 'board:create', description: 'Legacy permission to create boards' },
  { id: 'perm-board-use', key: 'board:use', description: 'Legacy permission to use visible boards' },
] as const;

const ROLE_PERMISSION_KEYS: Readonly<Record<string, readonly string[]>> = {
  admin: ['project:read', 'task:write', 'project:manage', 'user:manage', 'mcp_token:manage', 'audit_log:view', 'system:admin', 'account:create', 'membership:manage', 'board:create', 'board:use'],
  manager: ['project:read', 'task:write', 'project:manage', 'user:manage', 'mcp_token:manage', 'audit_log:view', 'membership:manage', 'board:create', 'board:use'],
  member: ['project:read', 'task:write', 'board:use'],
  viewer: ['project:read', 'board:use'],
  agent: ['project:read', 'task:write', 'board:use'],
  user: ['project:read', 'task:write', 'board:use'],
};

export const DEFAULT_SCOPE_PRESETS: readonly ScopePreset[] = [
  { id: 'scope-preset-read-only', key: 'read-only', name: 'Read only', description: 'Read authorized projects and tasks without mutation rights', scope: { permissions: ['project:read'] } },
  { id: 'scope-preset-task-write', key: 'task-write', name: 'Task write', description: 'Read projects and create or update tasks', scope: { permissions: ['project:read', 'task:write'] } },
  { id: 'scope-preset-admin-token-management', key: 'admin-token-management', name: 'Admin token management', description: 'Administer MCP tokens for authorized projects', scope: { permissions: ['project:read', 'mcp_token:manage'] } },
] as const;

export async function seedManagementDefaults(pool: ConnectionPool): Promise<void> {
  await withTransaction(pool, async (conn) => {
    for (const role of DEFAULT_ROLES) {
      await insertRole(conn, role).catch(() => undefined);
    }
    for (const permission of DEFAULT_PERMISSIONS) {
      await insertPermission(conn, permission).catch(() => undefined);
    }
    for (const [roleKey, permissionKeys] of Object.entries(ROLE_PERMISSION_KEYS)) {
      const role = DEFAULT_ROLES.find((candidate) => candidate.key === roleKey);
      if (role === undefined) continue;
      for (const permissionKey of permissionKeys) {
        const permission = DEFAULT_PERMISSIONS.find((candidate) => candidate.key === permissionKey);
        if (permission !== undefined) {
          await insertRolePermission(conn, { roleId: role.id, permissionId: permission.id }).catch(() => undefined);
        }
      }
    }
    for (const preset of DEFAULT_SCOPE_PRESETS) {
      await conn.execute(
        'INSERT INTO `scope_preset` (`id`, `key`, `name`, `description`, `scope`) VALUES (:id, :key, :name, :description, :scope) ON DUPLICATE KEY UPDATE `name` = VALUES(`name`), `description` = VALUES(`description`), `scope` = VALUES(`scope`)',
        { id: preset.id, key: preset.key, name: preset.name, description: preset.description, scope: JSON.stringify(preset.scope) },
      ).catch(() => undefined);
    }
    const [[adminUser] = []] = await conn.execute('SELECT `id` FROM `user` WHERE `id` = :id LIMIT 1', { id: 'user-admin' }) as unknown as [[{ id: string }?], unknown];
    if (adminUser !== undefined) {
      await conn.execute(
        'INSERT INTO `project` (`id`, `name`, `description`, `visibility`, `owner_id`, `created_at`, `updated_at`, `deleted_at`) VALUES (:id, :name, :description, :visibility, :ownerId, UTC_TIMESTAMP(), UTC_TIMESTAMP(), NULL) ON DUPLICATE KEY UPDATE `deleted_at` = NULL, `updated_at` = VALUES(`updated_at`)',
        { id: CANONICAL_PROJECT_ID, name: 'Default Project', description: 'Canonical project for upgraded board data', visibility: 'members', ownerId: adminUser.id },
      );
      await conn.execute(
        'INSERT IGNORE INTO `project_member` (`project_id`, `user_id`, `role_id`, `added_by`, `created_at`) VALUES (:projectId, :userId, :roleId, :addedBy, UTC_TIMESTAMP())',
        { projectId: CANONICAL_PROJECT_ID, userId: adminUser.id, roleId: 'role-admin', addedBy: adminUser.id },
      );
      await conn.execute(
        'INSERT IGNORE INTO `board` (`id`, `project_id`, `name`, `created_by`, `created_at`, `updated_at`) VALUES (:id, :projectId, :name, :createdBy, UTC_TIMESTAMP(), UTC_TIMESTAMP())',
        { id: CANONICAL_BOARD_ID, projectId: CANONICAL_PROJECT_ID, name: 'Default Board', createdBy: adminUser.id },
      ).catch(() => undefined);
    }
  });
}

export async function userHasPermission(pool: ConnectionPool, userId: string, permissionKey: string): Promise<boolean> {
  return withTransaction(pool, async (conn) => {
    const permissions = await selectPermissionsForUser(conn, userId);
    return permissions.some((permission) => permission.key === permissionKey);
  });
}
