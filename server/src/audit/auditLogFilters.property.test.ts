// Feature: hosted-team-mcp-account-management, Property 17: Audit filters return exactly matching events
//
// Property statement (design.md → Property 17):
//   For any audit event collection and any combination of time range, actor,
//   origin, project, action type, and target filters, the Audit_Log view SHALL
//   return only events satisfying all provided filters and SHALL include all
//   events satisfying all provided filters.
//
// Validates: Requirements 8.6
//
// Strategy: Generate a collection of audit events with varied field values,
// then generate random filter combinations. Assert that queryEvents returns
// exactly the events matching ALL provided filter criteria — no extra events
// and no missing events.

import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import type { AuditEvent, AuditTargetType, Origin, OwnerType, AuditResult } from '@kanban/domain';
import { ORIGINS, AUDIT_TARGET_TYPES, AUDIT_RESULTS, OWNER_TYPES } from '@kanban/domain';
import {
  createAuditLogService,
  type AuditLogFilter,
  type AuditLogService,
  type AuditClock,
  type AuditIdGenerator,
} from './auditLogService.js';
import { createMemoryAuditLogRepository } from './memoryAuditLogRepository.js';

// --- Arbitraries for audit event fields ---

const actorIdArb = fc.constantFrom('actor-1', 'actor-2', 'actor-3', 'actor-4');
const actorDisplayNameArb = fc.constantFrom('Admin', 'Bot', 'Manager', 'Viewer');
const actorTypeArb: fc.Arbitrary<OwnerType> = fc.constantFrom(...OWNER_TYPES);
const originArb: fc.Arbitrary<Origin> = fc.constantFrom(...ORIGINS);
const projectIdArb: fc.Arbitrary<string | null> = fc.constantFrom(
  'proj-1', 'proj-2', 'proj-3', null,
);
const actionArb = fc.constantFrom(
  'user.create', 'user.update', 'user.disable',
  'task.create', 'task.update', 'task.move',
  'mcp_token.create', 'mcp_token.revoke',
  'role.update', 'project.create',
);
const targetTypeArb: fc.Arbitrary<AuditTargetType> = fc.constantFrom(...AUDIT_TARGET_TYPES);
const targetIdArb = fc.constantFrom('target-1', 'target-2', 'target-3', 'target-4');
const resultArb: fc.Arbitrary<AuditResult> = fc.constantFrom(...AUDIT_RESULTS);
const mcpTokenIdArb: fc.Arbitrary<string | null> = fc.constantFrom('token-1', 'token-2', null);

// Generate ISO timestamps that are easily comparable as strings
// Format: 2024-01-DDT10:MM:00Z where DD in [01..28], MM in [00..59]
const timestampArb = fc.integer({ min: 1, max: 28 }).chain((day) =>
  fc.integer({ min: 0, max: 59 }).map((minute) => {
    const dd = String(day).padStart(2, '0');
    const mm = String(minute).padStart(2, '0');
    return `2024-01-${dd}T10:${mm}:00Z`;
  }),
);

interface AuditEventInput {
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
  createdAt: string;
}

const auditEventInputArb: fc.Arbitrary<AuditEventInput> = fc.record({
  actorId: actorIdArb,
  actorDisplayName: actorDisplayNameArb,
  actorType: actorTypeArb,
  origin: originArb,
  mcpTokenId: mcpTokenIdArb,
  projectId: projectIdArb,
  action: actionArb,
  targetType: targetTypeArb,
  targetId: targetIdArb,
  result: resultArb,
  createdAt: timestampArb,
});

// Arbitrary for filter criteria — each field is optional (null means not filtered)
interface FilterInput {
  startTime: string | null;
  endTime: string | null;
  actorId: string | null;
  origin: Origin | null;
  projectId: string | null;
  action: string | null;
  targetType: AuditTargetType | null;
  targetId: string | null;
}

const filterInputArb: fc.Arbitrary<FilterInput> = fc.record({
  startTime: fc.option(timestampArb, { nil: null }),
  endTime: fc.option(timestampArb, { nil: null }),
  actorId: fc.option(actorIdArb, { nil: null }),
  origin: fc.option(originArb, { nil: null }),
  projectId: fc.option(fc.constantFrom('proj-1', 'proj-2', 'proj-3'), { nil: null }),
  action: fc.option(actionArb, { nil: null }),
  targetType: fc.option(targetTypeArb, { nil: null }),
  targetId: fc.option(targetIdArb, { nil: null }),
});

// --- Reference matcher: determines if an event matches all active filter criteria ---

function eventMatchesFilter(event: AuditEvent, filter: FilterInput): boolean {
  if (filter.startTime !== null && event.createdAt < filter.startTime) return false;
  if (filter.endTime !== null && event.createdAt > filter.endTime) return false;
  if (filter.actorId !== null && event.actorId !== filter.actorId) return false;
  if (filter.origin !== null && event.origin !== filter.origin) return false;
  if (filter.projectId !== null && event.projectId !== filter.projectId) return false;
  if (filter.action !== null && event.action !== filter.action) return false;
  if (filter.targetType !== null && event.targetType !== filter.targetType) return false;
  if (filter.targetId !== null && event.targetId !== filter.targetId) return false;
  return true;
}

function toServiceFilter(filter: FilterInput): AuditLogFilter {
  const result: AuditLogFilter = { limit: 1000 };
  if (filter.startTime !== null) result.startTime = filter.startTime;
  if (filter.endTime !== null) result.endTime = filter.endTime;
  if (filter.actorId !== null) result.actorId = filter.actorId;
  if (filter.origin !== null) result.origin = filter.origin;
  if (filter.projectId !== null) result.projectId = filter.projectId;
  if (filter.action !== null) result.action = filter.action;
  if (filter.targetType !== null) result.targetType = filter.targetType;
  if (filter.targetId !== null) result.targetId = filter.targetId;
  return result;
}

describe('Audit filters — Property 17: Audit filters return exactly matching events', () => {
  it('returns only and all events satisfying all provided filter criteria', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(auditEventInputArb, { minLength: 1, maxLength: 30 }),
        filterInputArb,
        async (eventInputs, filterInput) => {
          // Set up service with fresh in-memory repository
          const repo = createMemoryAuditLogRepository();
          let clockTime = '';
          let idCounter = 0;
          const clock: AuditClock = { now: () => clockTime };
          const idGenerator: AuditIdGenerator = { generate: () => `ev-${++idCounter}` };
          const service: AuditLogService = createAuditLogService({ repository: repo, clock, idGenerator });

          // Append all generated events
          const appendedEvents: AuditEvent[] = [];
          for (const input of eventInputs) {
            clockTime = input.createdAt;
            const event = await service.appendEvent({
              actorId: input.actorId,
              actorDisplayName: input.actorDisplayName,
              actorType: input.actorType,
              origin: input.origin,
              mcpTokenId: input.mcpTokenId,
              projectId: input.projectId,
              action: input.action,
              targetType: input.targetType,
              targetId: input.targetId,
              result: input.result,
            });
            appendedEvents.push(event);
          }

          // Compute expected set using reference matcher
          const expectedEvents = appendedEvents.filter((e) => eventMatchesFilter(e, filterInput));

          // Query through the service
          const serviceFilter = toServiceFilter(filterInput);
          const { events: returnedEvents, total } = await service.queryEvents(serviceFilter);

          // Property: returned set has exactly matching events (same IDs)
          const expectedIds = new Set(expectedEvents.map((e) => e.id));
          const returnedIds = new Set(returnedEvents.map((e) => e.id));

          // All returned events match the filter (no extra events)
          expect(returnedIds.size).toBe(expectedIds.size);
          for (const id of returnedIds) {
            expect(expectedIds.has(id)).toBe(true);
          }

          // All matching events are returned (no missing events)
          for (const id of expectedIds) {
            expect(returnedIds.has(id)).toBe(true);
          }

          // Total count equals expected count
          expect(total).toBe(expectedEvents.length);

          // Every returned event satisfies all filter criteria individually
          for (const event of returnedEvents) {
            expect(eventMatchesFilter(event, filterInput)).toBe(true);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
