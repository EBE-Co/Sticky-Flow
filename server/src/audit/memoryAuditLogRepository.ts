// Feature: hosted-team-mcp-account-management
// In-memory AuditLogRepository for unit and property testing.
//
// Enforces append-only: events and failure records can be added and queried
// but never updated or deleted through the repository interface.

import type { AuditEvent, AuditFailureRecord } from '@kanban/domain';
import type { AuditLogFilter, AuditLogRepository } from './auditLogService.js';

function matchesFilter(event: AuditEvent, filter: AuditLogFilter): boolean {
  if (filter.startTime && event.createdAt < filter.startTime) return false;
  if (filter.endTime && event.createdAt > filter.endTime) return false;
  if (filter.actorId && event.actorId !== filter.actorId) return false;
  if (filter.origin && event.origin !== filter.origin) return false;
  if (filter.projectId && event.projectId !== filter.projectId) return false;
  if (filter.action && event.action !== filter.action) return false;
  if (filter.targetType && event.targetType !== filter.targetType) return false;
  if (filter.targetId && event.targetId !== filter.targetId) return false;
  return true;
}

export interface MemoryAuditLogRepository extends AuditLogRepository {
  /** Direct read access to the backing events array (for test assertions). */
  readonly events: readonly AuditEvent[];
  /** Direct read access to the backing failures array (for test assertions). */
  readonly failures: readonly AuditFailureRecord[];
  /** Simulate an append failure on next call (for testing rollback). */
  setAppendError(error: Error | null): void;
}

export function createMemoryAuditLogRepository(): MemoryAuditLogRepository {
  const events: AuditEvent[] = [];
  const failures: AuditFailureRecord[] = [];
  let appendError: Error | null = null;

  return {
    get events() {
      return events;
    },
    get failures() {
      return failures;
    },
    setAppendError(error: Error | null) {
      appendError = error;
    },

    async append(event: AuditEvent): Promise<void> {
      if (appendError !== null) {
        const err = appendError;
        appendError = null;
        throw err;
      }
      events.push(structuredClone(event));
    },

    async appendFailure(record: AuditFailureRecord): Promise<void> {
      failures.push(structuredClone(record));
    },

    async query(filter: AuditLogFilter): Promise<AuditEvent[]> {
      const limit = filter.limit ?? 100;
      const offset = filter.offset ?? 0;
      const matching = events
        .filter((e) => matchesFilter(e, filter))
        .sort((a, b) => {
          const timeCmp = b.createdAt.localeCompare(a.createdAt);
          if (timeCmp !== 0) return timeCmp;
          return b.id.localeCompare(a.id);
        });
      return matching.slice(offset, offset + limit);
    },

    async count(filter: AuditLogFilter): Promise<number> {
      return events.filter((e) => matchesFilter(e, filter)).length;
    },
  };
}
