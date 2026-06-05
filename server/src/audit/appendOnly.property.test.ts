// Feature: hosted-team-mcp-account-management, Property 16: Audit log is append-only under application operations
//
// Property statement (design.md → Property 16):
//   For any sequence of normal application operations, the audit log length
//   SHALL never decrease and existing Audit_Event records SHALL not be updated
//   or deleted by application repositories.
//
// Validates: Requirements 8.4
//
// Strategy: generate arbitrary sequences of application-level audit operations
// (appendEvent, recordFailure, queryEvents) and after each step verify:
//   1. The audit log length never decreases.
//   2. Previously recorded events remain byte-for-byte unchanged (append-only).
//   3. The repository interface exposes no update or delete methods.

import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import type { AuditEvent, AuditResult, AuditTargetType, Origin, OwnerType } from '@kanban/domain';
import {
  createAuditLogService,
  type AuditLogService,
  type AppendAuditEventInput,
  type AppendAuditFailureInput,
  type AuditLogFilter,
  type AuditClock,
  type AuditIdGenerator,
} from './auditLogService.js';
import { createMemoryAuditLogRepository, type MemoryAuditLogRepository } from './memoryAuditLogRepository.js';

// ---------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------

const originArb: fc.Arbitrary<Origin> = fc.constantFrom('UI', 'API', 'MCP');
const ownerTypeArb: fc.Arbitrary<OwnerType> = fc.constantFrom('user', 'agent');
const auditResultArb: fc.Arbitrary<AuditResult> = fc.constantFrom('success', 'failure', 'rejected');
const targetTypeArb: fc.Arbitrary<AuditTargetType> = fc.constantFrom('user', 'role', 'project', 'mcp_token', 'task', 'system');

const appendEventInputArb: fc.Arbitrary<AppendAuditEventInput> = fc.record({
  actorId: fc.string({ minLength: 1, maxLength: 20 }),
  actorDisplayName: fc.string({ minLength: 1, maxLength: 30 }),
  actorType: ownerTypeArb,
  origin: originArb,
  mcpTokenId: fc.option(fc.string({ minLength: 1, maxLength: 20 }), { nil: null }),
  projectId: fc.option(fc.string({ minLength: 1, maxLength: 20 }), { nil: null }),
  action: fc.stringMatching(/^[a-z_]+\.[a-z_]+$/),
  targetType: targetTypeArb,
  targetId: fc.string({ minLength: 1, maxLength: 20 }),
  result: auditResultArb,
  metadata: fc.constant({}),
});

const appendFailureInputArb: fc.Arbitrary<AppendAuditFailureInput> = fc.record({
  operationId: fc.string({ minLength: 1, maxLength: 20 }),
  origin: originArb,
  targetType: fc.string({ minLength: 1, maxLength: 20 }),
  targetId: fc.string({ minLength: 1, maxLength: 20 }),
  sanitizedError: fc.string({ minLength: 1, maxLength: 50 }),
});

const queryFilterArb: fc.Arbitrary<AuditLogFilter> = fc.record({
  actorId: fc.option(fc.string({ minLength: 1, maxLength: 20 }), { nil: undefined }),
  origin: fc.option(originArb, { nil: undefined }),
  projectId: fc.option(fc.string({ minLength: 1, maxLength: 20 }), { nil: undefined }),
  action: fc.option(fc.stringMatching(/^[a-z_]+\.[a-z_]+$/), { nil: undefined }),
  targetType: fc.option(targetTypeArb, { nil: undefined }),
  limit: fc.option(fc.integer({ min: 1, max: 100 }), { nil: undefined }),
  offset: fc.option(fc.integer({ min: 0, max: 50 }), { nil: undefined }),
});

type AuditOperation =
  | { kind: 'appendEvent'; input: AppendAuditEventInput }
  | { kind: 'recordFailure'; input: AppendAuditFailureInput }
  | { kind: 'queryEvents'; filter: AuditLogFilter };

const auditOperationArb: fc.Arbitrary<AuditOperation> = fc.oneof(
  { weight: 5, arbitrary: appendEventInputArb.map((input) => ({ kind: 'appendEvent' as const, input })) },
  { weight: 2, arbitrary: appendFailureInputArb.map((input) => ({ kind: 'recordFailure' as const, input })) },
  { weight: 3, arbitrary: queryFilterArb.map((filter) => ({ kind: 'queryEvents' as const, filter })) },
);

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

let idCounter = 0;

function makeTestService(): { service: AuditLogService; repo: MemoryAuditLogRepository } {
  idCounter = 0;
  const repo = createMemoryAuditLogRepository();
  const clock: AuditClock = { now: () => `2024-06-15T10:00:${String(idCounter).padStart(2, '0')}Z` };
  const idGenerator: AuditIdGenerator = { generate: () => `audit-${++idCounter}` };
  const service = createAuditLogService({ repository: repo, clock, idGenerator });
  return { service, repo };
}

// ---------------------------------------------------------------------------
// Property 16 test
// ---------------------------------------------------------------------------

describe('Property 16: Audit log is append-only under application operations', () => {
  it('audit log length never decreases and existing events are never modified or deleted', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(auditOperationArb, { minLength: 1, maxLength: 30 }),
        async (operations) => {
          const { service, repo } = makeTestService();

          let previousLength = 0;
          let previousSnapshot: AuditEvent[] = [];

          for (const op of operations) {
            // Execute the application-level operation
            switch (op.kind) {
              case 'appendEvent':
                await service.appendEvent(op.input);
                break;
              case 'recordFailure':
                await service.recordFailure(op.input);
                break;
              case 'queryEvents':
                await service.queryEvents(op.filter);
                break;
            }

            const currentLength = repo.events.length;

            // (1) Audit log length NEVER decreases
            expect(currentLength).toBeGreaterThanOrEqual(previousLength);

            // (2) Previously recorded events remain byte-for-byte unchanged
            const currentEvents = repo.events.slice(0, previousLength);
            for (let i = 0; i < previousSnapshot.length; i++) {
              expect(currentEvents[i]).toEqual(previousSnapshot[i]);
            }

            // Snapshot current state for next iteration
            previousLength = currentLength;
            previousSnapshot = repo.events.map((e) => structuredClone(e));
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it('query operations never mutate the audit log', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(appendEventInputArb, { minLength: 1, maxLength: 10 }),
        fc.array(queryFilterArb, { minLength: 1, maxLength: 10 }),
        async (appendInputs, queries) => {
          const { service, repo } = makeTestService();

          // First, append some events to populate the log
          for (const input of appendInputs) {
            await service.appendEvent(input);
          }

          // Snapshot the log after all appends
          const snapshotAfterAppends = repo.events.map((e) => structuredClone(e));
          const lengthAfterAppends = repo.events.length;

          // Execute arbitrary query operations
          for (const filter of queries) {
            await service.queryEvents(filter);
          }

          // (1) Length must not change from queries
          expect(repo.events.length).toBe(lengthAfterAppends);

          // (2) All events remain unchanged after queries
          for (let i = 0; i < snapshotAfterAppends.length; i++) {
            expect(repo.events[i]).toEqual(snapshotAfterAppends[i]);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it('repository interface exposes no update or delete methods', () => {
    const repo = createMemoryAuditLogRepository();
    const repoMethods = Object.keys(repo).filter(
      (k) => typeof (repo as Record<string, unknown>)[k] === 'function',
    );

    // Only append-related and read-related methods should exist
    expect(repoMethods).toContain('append');
    expect(repoMethods).toContain('appendFailure');
    expect(repoMethods).toContain('query');
    expect(repoMethods).toContain('count');

    // No mutation methods should exist
    expect(repoMethods).not.toContain('update');
    expect(repoMethods).not.toContain('delete');
    expect(repoMethods).not.toContain('remove');
    expect(repoMethods).not.toContain('modify');
    expect(repoMethods).not.toContain('edit');
    expect(repoMethods).not.toContain('clear');
  });

  it('recordFailure operations never modify existing audit events', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(appendEventInputArb, { minLength: 1, maxLength: 8 }),
        fc.array(appendFailureInputArb, { minLength: 1, maxLength: 8 }),
        async (eventInputs, failureInputs) => {
          const { service, repo } = makeTestService();

          // Append some audit events
          for (const input of eventInputs) {
            await service.appendEvent(input);
          }

          // Snapshot the audit events
          const eventSnapshot = repo.events.map((e) => structuredClone(e));
          const eventLength = repo.events.length;

          // Record failure entries (different table conceptually)
          for (const input of failureInputs) {
            await service.recordFailure(input);
          }

          // (1) Audit event log length must not decrease
          expect(repo.events.length).toBe(eventLength);

          // (2) Existing audit events must remain unchanged
          for (let i = 0; i < eventSnapshot.length; i++) {
            expect(repo.events[i]).toEqual(eventSnapshot[i]);
          }

          // (3) Failure records grow independently
          expect(repo.failures.length).toBe(failureInputs.length);
        },
      ),
      { numRuns: 100 },
    );
  });
});
