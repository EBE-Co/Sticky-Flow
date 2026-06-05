// Feature: hosted-team-mcp-account-management
// AuditLogService — append-only audit log for privileged operations.
//
// Responsibilities:
//   - Append audit events for user, role, project, token, and task privileged operations.
//   - Redact passwords, plaintext tokens, session identifiers, database credentials, and Authorization headers.
//   - Provide filterable audit reads for Admin users.
//   - Enforce append-only application paths (only append and read — no update or delete).
//   - Support durable audit-failure records for post-commit MCP task audit failures.
//
// Requirements: 8.1, 8.2, 8.3, 8.4, 8.6

import { randomUUID } from 'node:crypto';
import type {
  AuditEvent,
  AuditFailureRecord,
  AuditResult,
  AuditTargetType,
  Origin,
  OwnerType,
} from '@kanban/domain';
import { sanitizeForOutput } from '../security/sanitizer.js';

/** Input for creating an audit event (id and createdAt are generated). */
export interface AppendAuditEventInput {
  actorId: string;
  actorDisplayName: string;
  actorType: OwnerType;
  origin: Origin;
  mcpTokenId?: string | null;
  projectId?: string | null;
  action: string;
  targetType: AuditTargetType;
  targetId: string;
  result: AuditResult;
  metadata?: Record<string, unknown>;
}

/** Input for creating a durable audit-failure record. */
export interface AppendAuditFailureInput {
  operationId: string;
  origin: Origin;
  targetType: string;
  targetId: string;
  sanitizedError: string;
}

/** Filter criteria for querying audit events. All fields are optional. */
export interface AuditLogFilter {
  /** Start of time range (inclusive, ISO 8601). */
  startTime?: string | null;
  /** End of time range (inclusive, ISO 8601). */
  endTime?: string | null;
  /** Filter by actor identifier. */
  actorId?: string | null;
  /** Filter by origin (UI, API, MCP). */
  origin?: Origin | null;
  /** Filter by project identifier. */
  projectId?: string | null;
  /** Filter by action type (e.g., 'user.create', 'task.update'). */
  action?: string | null;
  /** Filter by target entity type. */
  targetType?: AuditTargetType | null;
  /** Filter by target entity identifier. */
  targetId?: string | null;
  /** Maximum number of results (default 100). */
  limit?: number;
  /** Offset for pagination (default 0). */
  offset?: number;
}

/** Repository interface — append-only for normal application code. */
export interface AuditLogRepository {
  /** Append an audit event. Returns the created event. */
  append(event: AuditEvent): Promise<void>;
  /** Append a durable audit-failure record. */
  appendFailure(record: AuditFailureRecord): Promise<void>;
  /** Query audit events by filter criteria. Returns newest-first. */
  query(filter: AuditLogFilter): Promise<AuditEvent[]>;
  /** Count audit events matching filter criteria. */
  count(filter: AuditLogFilter): Promise<number>;
}

/** Clock interface for testability. */
export interface AuditClock {
  now(): string;
}

/** ID generator interface for testability. */
export interface AuditIdGenerator {
  generate(): string;
}

/** AuditLogService public interface exposed to application code. */
export interface AuditLogService {
  /** Append an audit event with automatic redaction and metadata sanitization. */
  appendEvent(input: AppendAuditEventInput): Promise<AuditEvent>;
  /** Record a durable audit failure when post-commit audit append fails. */
  recordFailure(input: AppendAuditFailureInput): Promise<AuditFailureRecord>;
  /** Query audit events with filtering. Returned events have redacted metadata. */
  queryEvents(filter: AuditLogFilter): Promise<{ events: AuditEvent[]; total: number }>;
}

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 1000;

function defaultClock(): AuditClock {
  return {
    now: () => `${new Date().toISOString().slice(0, 19)}Z`,
  };
}

function defaultIdGenerator(): AuditIdGenerator {
  return { generate: () => randomUUID() };
}

function clampLimit(limit: number | undefined): number {
  if (limit === undefined || limit <= 0) return DEFAULT_LIMIT;
  return Math.min(limit, MAX_LIMIT);
}

function clampOffset(offset: number | undefined): number {
  if (offset === undefined || offset < 0) return 0;
  return offset;
}

/** Redact metadata before persisting or returning audit events. */
function redactMetadata(metadata: Record<string, unknown> | undefined): Record<string, unknown> {
  if (metadata === undefined || metadata === null) return {};
  return sanitizeForOutput(metadata) as Record<string, unknown>;
}

export interface CreateAuditLogServiceOptions {
  repository: AuditLogRepository;
  clock?: AuditClock;
  idGenerator?: AuditIdGenerator;
}

/**
 * Creates the AuditLogService — the primary interface for appending and
 * querying audit events. Normal application code can only append and read;
 * no update or delete operations are exposed.
 */
export function createAuditLogService(options: CreateAuditLogServiceOptions): AuditLogService {
  const { repository } = options;
  const clock = options.clock ?? defaultClock();
  const idGenerator = options.idGenerator ?? defaultIdGenerator();

  return {
    async appendEvent(input: AppendAuditEventInput): Promise<AuditEvent> {
      const event: AuditEvent = {
        id: idGenerator.generate(),
        actorId: input.actorId,
        actorDisplayName: input.actorDisplayName,
        actorType: input.actorType,
        origin: input.origin,
        mcpTokenId: input.mcpTokenId ?? null,
        projectId: input.projectId ?? null,
        action: input.action,
        targetType: input.targetType,
        targetId: input.targetId,
        result: input.result,
        metadata: redactMetadata(input.metadata),
        createdAt: clock.now(),
      };

      await repository.append(event);
      return event;
    },

    async recordFailure(input: AppendAuditFailureInput): Promise<AuditFailureRecord> {
      const record: AuditFailureRecord = {
        id: idGenerator.generate(),
        operationId: input.operationId,
        origin: input.origin,
        targetType: input.targetType,
        targetId: input.targetId,
        sanitizedError: sanitizeForOutput(input.sanitizedError) as string,
        createdAt: clock.now(),
      };

      await repository.appendFailure(record);
      return record;
    },

    async queryEvents(filter: AuditLogFilter): Promise<{ events: AuditEvent[]; total: number }> {
      const normalizedFilter: AuditLogFilter = {
        ...filter,
        limit: clampLimit(filter.limit),
        offset: clampOffset(filter.offset),
      };

      const [events, total] = await Promise.all([
        repository.query(normalizedFilter),
        repository.count(normalizedFilter),
      ]);

      return { events, total };
    },
  };
}
