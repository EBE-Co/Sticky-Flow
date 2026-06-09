// Pool-backed TokenRepository implementation for production use.
// Connects the TokenService to the MySQL persistence layer.

import type { McpToken, TokenScope } from '@kanban/domain';
import type { TokenRepository } from '../mcp/tokenService.js';
import type { ConnectionPool, DbConnection } from './repository.js';
import {
  withConnection,
  withTransaction,
  rowToMcpToken,
  isoToMysqlDateTime,
  insertMcpToken,
} from './repository.js';
import type { McpTokenRow } from './repository.js';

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
 * Creates a pool-backed TokenRepository for use with createTokenService.
 */
export function createPoolTokenRepository(pool: ConnectionPool): TokenRepository {
  return {
    async findByHash(tokenHash: string): Promise<McpToken | undefined> {
      return withConnection(pool, async (conn) => {
        const row = await selectOne<McpTokenRow>(conn, 'SELECT * FROM `mcp_token` WHERE `token_hash` = :tokenHash', { tokenHash });
        return row === undefined ? undefined : rowToMcpToken(row);
      });
    },

    async findById(id: string): Promise<McpToken | undefined> {
      return withConnection(pool, async (conn) => {
        const row = await selectOne<McpTokenRow>(conn, 'SELECT * FROM `mcp_token` WHERE `id` = :id', { id });
        return row === undefined ? undefined : rowToMcpToken(row);
      });
    },

    async listTokens(filter?: { ownerUserId?: string; ownerAgentId?: string }): Promise<McpToken[]> {
      return withConnection(pool, async (conn) => {
        let sql = 'SELECT * FROM `mcp_token`';
        const params: Record<string, unknown> = {};
        const conditions: string[] = [];
        if (filter?.ownerUserId) {
          conditions.push('`owner_user_id` = :ownerUserId');
          params.ownerUserId = filter.ownerUserId;
        }
        if (filter?.ownerAgentId) {
          conditions.push('`owner_agent_id` = :ownerAgentId');
          params.ownerAgentId = filter.ownerAgentId;
        }
        if (conditions.length > 0) {
          sql += ` WHERE ${conditions.join(' AND ')}`;
        }
        sql += ' ORDER BY `created_at` DESC';
        const rows = await selectRows<McpTokenRow>(conn, sql, params);
        return rows.map(rowToMcpToken);
      });
    },

    async insert(token: McpToken): Promise<void> {
      return withTransaction(pool, async (conn) => {
        await insertMcpToken(conn, token);
      });
    },

    async updateLastUsedAt(tokenId: string, lastUsedAt: string): Promise<void> {
      return withTransaction(pool, async (conn) => {
        await runWrite(conn, 'UPDATE `mcp_token` SET `last_used_at` = :lastUsedAt WHERE `id` = :tokenId', {
          tokenId,
          lastUsedAt: isoToMysqlDateTime(lastUsedAt),
        });
      });
    },

    async revoke(tokenId: string, revokedAt: string, revokedBy: string): Promise<void> {
      return withTransaction(pool, async (conn) => {
        await runWrite(conn, 'UPDATE `mcp_token` SET `revoked_at` = :revokedAt, `revoked_by` = :revokedBy WHERE `id` = :tokenId', {
          tokenId,
          revokedAt: isoToMysqlDateTime(revokedAt),
          revokedBy,
        });
      });
    },

    async update(tokenId: string, fields: { displayName?: string; scope?: TokenScope }): Promise<void> {
      return withTransaction(pool, async (conn) => {
        const sets: string[] = [];
        const params: Record<string, unknown> = { tokenId };
        if (fields.displayName !== undefined) { sets.push('`display_name` = :displayName'); params.displayName = fields.displayName; }
        if (fields.scope !== undefined) { sets.push('`scope` = :scope'); params.scope = JSON.stringify(fields.scope); }
        if (sets.length === 0) return;
        await runWrite(conn, `UPDATE \`mcp_token\` SET ${sets.join(', ')} WHERE \`id\` = :tokenId`, params);
      });
    },

    async getOwnerStatus(ownerType: 'user' | 'agent', ownerId: string): Promise<'active' | 'disabled' | 'deleted' | undefined> {
      return withConnection(pool, async (conn) => {
        if (ownerType === 'user') {
          const row = await selectOne<{ status: string | null }>(conn, "SELECT COALESCE(`status`, 'active') AS `status` FROM `user` WHERE `id` = :id", { id: ownerId });
          return row?.status as 'active' | 'disabled' | 'deleted' | undefined;
        } else {
          const row = await selectOne<{ status: string }>(conn, 'SELECT `status` FROM `ai_agent` WHERE `id` = :id', { id: ownerId });
          return row?.status as 'active' | 'disabled' | 'deleted' | undefined;
        }
      });
    },

    async getOwnerDisplayName(ownerType: 'user' | 'agent', ownerId: string): Promise<string | undefined> {
      return withConnection(pool, async (conn) => {
        const table = ownerType === 'user' ? '`user`' : '`ai_agent`';
        const row = await selectOne<{ display_name: string | null }>(
          conn,
          `SELECT \`display_name\` FROM ${table} WHERE \`id\` = :id`,
          { id: ownerId },
        );
        return row?.display_name ?? undefined;
      });
    },

    async getExistingProjectIds(projectIds: string[]): Promise<Set<string>> {
      if (projectIds.length === 0) return new Set();
      return withConnection(pool, async (conn) => {
        const rows = await selectRows<{ id: string }>(conn, 'SELECT `id` FROM `project` WHERE `id` IN (:ids)', { ids: projectIds });
        return new Set(rows.map((r) => r.id));
      });
    },

    async getExistingPermissionKeys(): Promise<Set<string>> {
      return withConnection(pool, async (conn) => {
        const rows = await selectRows<{ key: string }>(conn, 'SELECT `key` FROM `permission`', {});
        return new Set(rows.map((r) => r.key));
      });
    },
  };
}
