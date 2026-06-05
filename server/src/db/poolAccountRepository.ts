// Pool-backed AccountRepository implementation for production use.
// Connects the AccountManagementService to the MySQL persistence layer.

import type { ManagedUser, Role } from '@kanban/domain';
import type { AccountRepository } from '../management/accountManagementService.js';
import type { ConnectionPool, DbConnection } from './repository.js';
import {
  withConnection,
  withTransaction,
  rowToManagedUser,
  rowToRole,
  isoToMysqlDateTime,
  insertManagedUser,
} from './repository.js';
import type { ManagedUserRow, RoleRow } from './repository.js';

// Internal query helpers matching the patterns used in repository.ts
async function selectRows<T>(conn: DbConnection, sql: string, params?: Record<string, unknown>): Promise<T[]> {
  const [rows] = await conn.execute(sql, params);
  return rows as T[];
}

async function selectOne<T>(conn: DbConnection, sql: string, params?: Record<string, unknown>): Promise<T | undefined> {
  const rows = await selectRows<T>(conn, sql, params);
  return rows.length > 0 ? rows[0] : undefined;
}

async function runWrite(conn: DbConnection, sql: string, params?: Record<string, unknown>): Promise<void> {
  await conn.execute(sql, params);
}

/**
 * Creates a pool-backed AccountRepository for use with createAccountManagementService.
 */
export function createPoolAccountRepository(pool: ConnectionPool): AccountRepository {
  return {
    async findUserById(id: string): Promise<ManagedUser | undefined> {
      return withConnection(pool, async (conn) => {
        const row = await selectOne<ManagedUserRow>(conn, "SELECT `id`, `username`, COALESCE(`email`, '') AS `email`, `display_name`, `password_hash`, COALESCE(`status`, 'active') AS `status`, COALESCE(`created_at`, NOW()) AS `created_at`, COALESCE(`updated_at`, NOW()) AS `updated_at`, `last_login_at`, `deleted_at` FROM `user` WHERE `id` = :id", { id });
        return row === undefined ? undefined : rowToManagedUser(row);
      });
    },

    async findUserByUsername(username: string): Promise<ManagedUser | undefined> {
      return withConnection(pool, async (conn) => {
        const row = await selectOne<ManagedUserRow>(conn, "SELECT `id`, `username`, COALESCE(`email`, '') AS `email`, `display_name`, `password_hash`, COALESCE(`status`, 'active') AS `status`, COALESCE(`created_at`, NOW()) AS `created_at`, COALESCE(`updated_at`, NOW()) AS `updated_at`, `last_login_at`, `deleted_at` FROM `user` WHERE `username` = :username", { username });
        return row === undefined ? undefined : rowToManagedUser(row);
      });
    },

    async findUserByEmail(email: string): Promise<ManagedUser | undefined> {
      return withConnection(pool, async (conn) => {
        const row = await selectOne<ManagedUserRow>(conn, "SELECT `id`, `username`, COALESCE(`email`, '') AS `email`, `display_name`, `password_hash`, COALESCE(`status`, 'active') AS `status`, COALESCE(`created_at`, NOW()) AS `created_at`, COALESCE(`updated_at`, NOW()) AS `updated_at`, `last_login_at`, `deleted_at` FROM `user` WHERE `email` = :email AND `email` != ''", { email });
        return row === undefined ? undefined : rowToManagedUser(row);
      });
    },

    async listUsers(opts?: { includeDeleted?: boolean }): Promise<ManagedUser[]> {
      return withConnection(pool, async (conn) => {
        const sql = opts?.includeDeleted
          ? "SELECT `id`, `username`, COALESCE(`email`, '') AS `email`, `display_name`, `password_hash`, COALESCE(`status`, 'active') AS `status`, COALESCE(`created_at`, NOW()) AS `created_at`, COALESCE(`updated_at`, NOW()) AS `updated_at`, `last_login_at`, `deleted_at` FROM `user` ORDER BY `username` ASC"
          : "SELECT `id`, `username`, COALESCE(`email`, '') AS `email`, `display_name`, `password_hash`, COALESCE(`status`, 'active') AS `status`, COALESCE(`created_at`, NOW()) AS `created_at`, COALESCE(`updated_at`, NOW()) AS `updated_at`, `last_login_at`, `deleted_at` FROM `user` WHERE COALESCE(`status`, 'active') != 'deleted' ORDER BY `username` ASC";
        const rows = await selectRows<ManagedUserRow>(conn, sql, {});
        return rows.map(rowToManagedUser);
      });
    },

    async createUser(user: ManagedUser): Promise<void> {
      return withTransaction(pool, async (conn) => {
        await insertManagedUser(conn, user);
      });
    },

    async updateUser(userId: string, fields: Partial<Pick<ManagedUser, 'username' | 'email' | 'displayName' | 'status' | 'updatedAt' | 'deletedAt' | 'passwordHash'>>): Promise<void> {
      return withTransaction(pool, async (conn) => {
        const sets: string[] = [];
        const params: Record<string, unknown> = { userId };
        if (fields.username !== undefined) { sets.push('`username` = :username'); params.username = fields.username; }
        if (fields.email !== undefined) { sets.push('`email` = :email'); params.email = fields.email; }
        if (fields.displayName !== undefined) { sets.push('`display_name` = :displayName'); params.displayName = fields.displayName; }
        if (fields.status !== undefined) { sets.push('`status` = :status'); params.status = fields.status; }
        if (fields.updatedAt !== undefined) { sets.push('`updated_at` = :updatedAt'); params.updatedAt = isoToMysqlDateTime(fields.updatedAt); }
        if (fields.deletedAt !== undefined) { sets.push('`deleted_at` = :deletedAt'); params.deletedAt = fields.deletedAt === null ? null : isoToMysqlDateTime(fields.deletedAt); }
        if (fields.passwordHash !== undefined) { sets.push('`password_hash` = :passwordHash'); params.passwordHash = fields.passwordHash; }
        if (sets.length === 0) return;
        await runWrite(conn, `UPDATE \`user\` SET ${sets.join(', ')} WHERE \`id\` = :userId`, params);
      });
    },

    async getUserRoles(userId: string): Promise<Role[]> {
      return withConnection(pool, async (conn) => {
        const rows = await selectRows<RoleRow>(conn, 'SELECT r.* FROM `role` r JOIN `user_role` ur ON ur.`role_id` = r.`id` WHERE ur.`user_id` = :userId', { userId });
        return rows.map(rowToRole);
      });
    },

    async setUserRoles(userId: string, roleKeys: string[]): Promise<Role[]> {
      return withTransaction(pool, async (conn) => {
        await runWrite(conn, 'DELETE FROM `user_role` WHERE `user_id` = :userId', { userId });
        for (const key of roleKeys) {
          const role = await selectOne<RoleRow>(conn, 'SELECT * FROM `role` WHERE `key` = :key', { key });
          if (role) {
            await runWrite(conn, 'INSERT INTO `user_role` (`user_id`, `role_id`) VALUES (:userId, :roleId)', { userId, roleId: role.id });
          }
        }
        const rows = await selectRows<RoleRow>(conn, 'SELECT r.* FROM `role` r JOIN `user_role` ur ON ur.`role_id` = r.`id` WHERE ur.`user_id` = :userId', { userId });
        return rows.map(rowToRole);
      });
    },

    async findRoleByKey(key: string): Promise<Role | undefined> {
      return withConnection(pool, async (conn) => {
        const row = await selectOne<RoleRow>(conn, 'SELECT * FROM `role` WHERE `key` = :key', { key });
        return row === undefined ? undefined : rowToRole(row);
      });
    },

    async countActiveAdmins(): Promise<number> {
      return withConnection(pool, async (conn) => {
        const row = await selectOne<{ cnt: number }>(conn, "SELECT COUNT(DISTINCT u.`id`) AS `cnt` FROM `user` u JOIN `user_role` ur ON ur.`user_id` = u.`id` JOIN `role` r ON r.`id` = ur.`role_id` WHERE r.`key` = 'admin' AND COALESCE(u.`status`, 'active') = 'active'", {});
        return row?.cnt ?? 0;
      });
    },

    async deleteSessionsByUserId(userId: string): Promise<void> {
      return withTransaction(pool, async (conn) => {
        await runWrite(conn, 'DELETE FROM `session` WHERE `user_id` = :userId', { userId });
      });
    },

    async revokeTokensByOwnerUserId(userId: string, revokedBy: string, revokedAt: string): Promise<void> {
      return withTransaction(pool, async (conn) => {
        await runWrite(conn, 'UPDATE `mcp_token` SET `revoked_at` = :revokedAt, `revoked_by` = :revokedBy WHERE `owner_user_id` = :userId AND `revoked_at` IS NULL', {
          userId,
          revokedBy,
          revokedAt: isoToMysqlDateTime(revokedAt),
        });
      });
    },

    async anonymizeUser(userId: string, updatedAt: string): Promise<void> {
      return withTransaction(pool, async (conn) => {
        await runWrite(conn, "UPDATE `user` SET `username` = CONCAT('deleted-', `id`), `email` = '', `display_name` = 'Deleted User', `status` = 'deleted', `deleted_at` = :deletedAt, `updated_at` = :updatedAt WHERE `id` = :userId", {
          userId,
          deletedAt: isoToMysqlDateTime(updatedAt),
          updatedAt: isoToMysqlDateTime(updatedAt),
        });
      });
    },
  };
}
