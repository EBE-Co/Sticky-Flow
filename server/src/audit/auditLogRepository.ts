// Feature: hosted-team-mcp-account-management
// MySQL-backed AuditLogRepository — append-only persistence for audit events.
//
// Requirements: 8.1, 8.4 (append-only for normal operations)

import type { AuditEvent, AuditFailureRecord } from '@kanban/domain';
import {
  isoToMysqlDateTime,
  mysqlDateTimeToIso,
  withConnection,
  type ConnectionPool,
  type DbConnection,
} from '../db/index.js';
import type { AuditLogFilter, AuditLogRepository } from './auditLogService.js';

interface AuditEventRow {
  id: string;
  actor_id: string;
  actor_display_name: string;
  actor_type: 'user' | 'agent';
  origin: 'UI' | 'API' | 'MCP';
  mcp_token_id: string | null;
  project_id: string | null;
  action: string;
  target_type: string;
  target_id: string;
  result: 'success' | 'failure' | 'rejected';
  metadata: string | Record<string, unknown>;
  created_at: string;
}

function rowToAuditEvent(row: AuditEventRow): AuditEvent {
  const metadata =
    typeof row.metadata === 'string' ? JSON.parse(row.metadata) : row.metadata;
  return {
    id: row.id,
    actorId: row.actor_id,
    actorDisplayName: row.actor_display_name,
    actorType: row.actor_type,
    origin: row.origin,
    mcpTokenId: row.mcp_token_id,
    projectId: row.project_id,
    action: row.action,
    targetType: row.target_type as AuditEvent['targetType'],
    targetId: row.target_id,
    result: row.result,
    metadata: metadata ?? {},
    createdAt: mysqlDateTimeToIso(row.created_at),
  };
}

async function runWrite(conn: DbConnection, sql: string, params: Record<string, unknown>): Promise<void> {
  await conn.execute(sql, params);
}

async function rows<T>(conn: DbConnection, sql: string, params?: Record<string, unknown>): Promise<T[]> {
  const [result] = await conn.execute(sql, params);
  return result as T[];
}

interface WhereClause {
  conditions: string[];
  params: Record<string, unknown>;
}

function buildWhereClause(filter: AuditLogFilter): WhereClause {
  const conditions: string[] = [];
  const params: Record<string, unknown> = {};

  if (filter.startTime) {
    conditions.push('`created_at` >= :startTime');
    params.startTime = isoToMysqlDateTime(filter.startTime);
  }
  if (filter.endTime) {
    conditions.push('`created_at` <= :endTime');
    params.endTime = isoToMysqlDateTime(filter.endTime);
  }
  if (filter.actorId) {
    conditions.push('`actor_id` = :actorId');
    params.actorId = filter.actorId;
  }
  if (filter.origin) {
    conditions.push('`origin` = :origin');
    params.origin = filter.origin;
  }
  if (filter.projectId) {
    conditions.push('`project_id` = :projectId');
    params.projectId = filter.projectId;
  }
  if (filter.action) {
    conditions.push('`action` = :action');
    params.action = filter.action;
  }
  if (filter.targetType) {
    conditions.push('`target_type` = :targetType');
    params.targetType = filter.targetType;
  }
  if (filter.targetId) {
    conditions.push('`target_id` = :targetId');
    params.targetId = filter.targetId;
  }

  return { conditions, params };
}

/**
 * Creates a MySQL-backed AuditLogRepository that enforces append-only semantics.
 * Normal application code can only insert and query — no update or delete methods exist.
 */
export function createAuditLogRepository(pool: ConnectionPool): AuditLogRepository {
  return {
    async append(event: AuditEvent): Promise<void> {
      await withConnection(pool, async (conn) => {
        await runWrite(conn, `INSERT INTO \`audit_event\`
          (\`id\`, \`actor_id\`, \`actor_display_name\`, \`actor_type\`, \`origin\`,
           \`mcp_token_id\`, \`project_id\`, \`action\`, \`target_type\`, \`target_id\`,
           \`result\`, \`metadata\`, \`created_at\`)
          VALUES
          (:id, :actorId, :actorDisplayName, :actorType, :origin,
           :mcpTokenId, :projectId, :action, :targetType, :targetId,
           :result, :metadata, :createdAt)`,
        {
          id: event.id,
          actorId: event.actorId,
          actorDisplayName: event.actorDisplayName,
          actorType: event.actorType,
          origin: event.origin,
          mcpTokenId: event.mcpTokenId,
          projectId: event.projectId,
          action: event.action,
          targetType: event.targetType,
          targetId: event.targetId,
          result: event.result,
          metadata: JSON.stringify(event.metadata),
          createdAt: isoToMysqlDateTime(event.createdAt),
        });
      });
    },

    async appendFailure(record: AuditFailureRecord): Promise<void> {
      await withConnection(pool, async (conn) => {
        await runWrite(conn, `INSERT INTO \`audit_failure_record\`
          (\`id\`, \`operation_id\`, \`origin\`, \`target_type\`, \`target_id\`,
           \`sanitized_error\`, \`created_at\`)
          VALUES
          (:id, :operationId, :origin, :targetType, :targetId,
           :sanitizedError, :createdAt)`,
        {
          id: record.id,
          operationId: record.operationId,
          origin: record.origin,
          targetType: record.targetType,
          targetId: record.targetId,
          sanitizedError: record.sanitizedError,
          createdAt: isoToMysqlDateTime(record.createdAt),
        });
      });
    },

    async query(filter: AuditLogFilter): Promise<AuditEvent[]> {
      return withConnection(pool, async (conn) => {
        const { conditions, params } = buildWhereClause(filter);
        const whereStr = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
        const limit = Math.max(1, Math.min(filter.limit ?? 100, 1000));
        const offset = Math.max(0, filter.offset ?? 0);

        const result = await rows<AuditEventRow>(
          conn,
          `SELECT * FROM \`audit_event\` ${whereStr} ORDER BY \`created_at\` DESC, \`id\` DESC LIMIT ${limit} OFFSET ${offset}`,
          Object.keys(params).length > 0 ? params : undefined,
        );
        return result.map(rowToAuditEvent);
      });
    },

    async count(filter: AuditLogFilter): Promise<number> {
      return withConnection(pool, async (conn) => {
        const { conditions, params } = buildWhereClause(filter);
        const whereStr = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
        const result = await rows<{ cnt: number }>(
          conn,
          `SELECT COUNT(*) AS cnt FROM \`audit_event\` ${whereStr}`,
          Object.keys(params).length > 0 ? params : undefined,
        );
        return result[0]?.cnt ?? 0;
      });
    },
  };
}
