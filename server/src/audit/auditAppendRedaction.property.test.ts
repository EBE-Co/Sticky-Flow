// Feature: hosted-team-mcp-account-management, Property 15: Successful auditable operations append redacted audit events
//
// Property statement (design.md → Property 15):
//   For any successful auditable operation on a User, Role, Project, MCP_Token,
//   or Task, the platform SHALL append an Audit_Event containing the required
//   actor, origin, action, target, result, and project/token context where
//   applicable, with secret fields redacted.
//
// Validates: Requirements 8.1, 8.2, 8.3, 8.5
//
// Strategy: generate arbitrary valid audit event inputs covering all target
// types and origins. For each input, call appendEvent and verify:
//   1. An audit event is appended to the repository (Req 8.1, 8.2, 8.3)
//   2. The event contains all required fields: actor, origin, action, target, result
//   3. MCP-origin events include mcpTokenId and projectId (Req 8.2)
//   4. API-origin events include actor and action (Req 8.3)
//   5. Secret fields (password, token, session, credential, authorization) in
//      metadata are redacted before persistence (Req 8.5)

import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import type { AuditTargetType, Origin, OwnerType, AuditResult } from '@kanban/domain';
import {
  createAuditLogService,
  type AuditLogService,
  type AppendAuditEventInput,
  type AuditClock,
  type AuditIdGenerator,
} from './auditLogService.js';
import { createMemoryAuditLogRepository, type MemoryAuditLogRepository } from './memoryAuditLogRepository.js';

// ---------------------------------------------------------------------------
// Arbitraries
// ---------------------------------------------------------------------------

const originArb: fc.Arbitrary<Origin> = fc.constantFrom('UI', 'API', 'MCP');
const ownerTypeArb: fc.Arbitrary<OwnerType> = fc.constantFrom('user', 'agent');
const auditResultArb: fc.Arbitrary<AuditResult> = fc.constant('success');
const targetTypeArb: fc.Arbitrary<AuditTargetType> = fc.constantFrom(
  'user', 'role', 'project', 'mcp_token', 'task', 'system',
);

const actionArb: fc.Arbitrary<string> = fc.oneof(
  fc.constantFrom(
    'user.create', 'user.update', 'user.disable', 'user.delete',
    'role.update', 'role.assign',
    'project.create', 'project.update',
    'mcp_token.create', 'mcp_token.revoke', 'mcp_token.rotate',
    'task.create', 'task.update', 'task.move', 'task.archive',
  ),
  fc.string({ minLength: 3, maxLength: 30 }).filter((s) => /^[a-z]/.test(s)),
);

/** Generates metadata that contains secret fields that must be redacted. */
const secretMetadataArb: fc.Arbitrary<Record<string, unknown>> = fc.oneof(
  fc.record({
    password: fc.string({ minLength: 4, maxLength: 30 }),
    username: fc.string({ minLength: 1, maxLength: 20 }),
  }),
  fc.record({
    token: fc.string({ minLength: 10, maxLength: 40 }).map((s) => `mcp-${s}`),
    displayName: fc.string({ minLength: 1, maxLength: 20 }),
  }),
  fc.record({
    sessionId: fc.uuid(),
    action: fc.string({ minLength: 1, maxLength: 15 }),
  }),
  fc.record({
    credential: fc.string({ minLength: 5, maxLength: 30 }),
    field: fc.string({ minLength: 1, maxLength: 15 }),
  }),
  fc.record({
    authorization: fc.string({ minLength: 5, maxLength: 40 }).map((s) => `Bearer ${s}`),
    method: fc.constantFrom('GET', 'POST', 'PATCH'),
  }),
  fc.record({
    database_url: fc.string({ minLength: 10, maxLength: 50 }).map((s) => `mysql://user:${s}@host/db`),
    info: fc.string({ minLength: 1, maxLength: 15 }),
  }),
);

/** Generates metadata without secret fields. */
const safeMetadataArb: fc.Arbitrary<Record<string, unknown>> = fc.record({
  field: fc.string({ minLength: 1, maxLength: 20 }),
  newValue: fc.string({ minLength: 1, maxLength: 20 }),
  oldValue: fc.string({ minLength: 1, maxLength: 20 }),
});

/** Full audit event input arbitrary. */
const auditInputArb: fc.Arbitrary<AppendAuditEventInput> = fc.record({
  actorId: fc.uuid(),
  actorDisplayName: fc.string({ minLength: 1, maxLength: 40 }),
  actorType: ownerTypeArb,
  origin: originArb,
  mcpTokenId: fc.option(fc.uuid(), { nil: null }),
  projectId: fc.option(fc.uuid(), { nil: null }),
  action: actionArb,
  targetType: targetTypeArb,
  targetId: fc.uuid(),
  result: auditResultArb,
  metadata: fc.oneof(secretMetadataArb, safeMetadataArb, fc.constant(undefined)),
});

/** MCP-origin audit input — always has mcpTokenId and projectId (Req 8.2). */
const mcpAuditInputArb: fc.Arbitrary<AppendAuditEventInput> = fc.record({
  actorId: fc.uuid(),
  actorDisplayName: fc.string({ minLength: 1, maxLength: 40 }),
  actorType: ownerTypeArb,
  origin: fc.constant('MCP' as Origin),
  mcpTokenId: fc.uuid(),
  projectId: fc.uuid(),
  action: fc.constantFrom('task.create', 'task.update', 'task.move', 'task.archive'),
  targetType: fc.constant('task' as AuditTargetType),
  targetId: fc.uuid(),
  result: auditResultArb,
  metadata: safeMetadataArb,
});

/** API-origin account management audit input (Req 8.3). */
const apiAccountAuditInputArb: fc.Arbitrary<AppendAuditEventInput> = fc.record({
  actorId: fc.uuid(),
  actorDisplayName: fc.string({ minLength: 1, maxLength: 40 }),
  actorType: fc.constant('user' as OwnerType),
  origin: fc.constant('API' as Origin),
  mcpTokenId: fc.constant(null),
  projectId: fc.constant(null),
  action: fc.constantFrom('user.create', 'user.update', 'user.disable', 'role.update'),
  targetType: fc.constantFrom('user' as AuditTargetType, 'role' as AuditTargetType),
  targetId: fc.uuid(),
  result: auditResultArb,
  metadata: safeMetadataArb,
});

// ---------------------------------------------------------------------------
// Test setup helpers
// ---------------------------------------------------------------------------

const SECRET_KEYS = ['password', 'passwd', 'pwd', 'token', 'secret', 'authorization',
  'cookie', 'session', 'credential', 'database_url', 'db_url', 'mysql_url',
  'connection_string', 'sessionId', 'session_id'];

function isSecretKeyName(key: string): boolean {
  return /(?:password|passwd|pwd|token|secret|authorization|cookie|session|credential|database_url|db_url|mysql_url|connection_string)/i.test(key);
}

function createTestService(): { repo: MemoryAuditLogRepository; service: AuditLogService } {
  let counter = 0;
  const repo = createMemoryAuditLogRepository();
  const clock: AuditClock = { now: () => '2024-06-15T10:00:00Z' };
  const idGenerator: AuditIdGenerator = { generate: () => `audit-${++counter}` };
  const service = createAuditLogService({ repository: repo, clock, idGenerator });
  return { repo, service };
}

// ---------------------------------------------------------------------------
// Property 15 — Tests
// ---------------------------------------------------------------------------

describe('Property 15: Successful auditable operations append redacted audit events', () => {
  it('appends an audit event with all required fields for any valid input (Req 8.1)', () => {
    // Feature: hosted-team-mcp-account-management, Property 15: Successful auditable operations append redacted audit events
    fc.assert(
      fc.asyncProperty(auditInputArb, async (input) => {
        const { repo, service } = createTestService();
        const lengthBefore = repo.events.length;

        const event = await service.appendEvent(input);

        // An event was appended
        expect(repo.events.length).toBe(lengthBefore + 1);

        // Required fields are present and match input
        expect(event.id).toBeDefined();
        expect(typeof event.id).toBe('string');
        expect(event.id.length).toBeGreaterThan(0);
        expect(event.actorId).toBe(input.actorId);
        expect(event.actorDisplayName).toBe(input.actorDisplayName);
        expect(event.actorType).toBe(input.actorType);
        expect(event.origin).toBe(input.origin);
        expect(event.action).toBe(input.action);
        expect(event.targetType).toBe(input.targetType);
        expect(event.targetId).toBe(input.targetId);
        expect(event.result).toBe(input.result);
        expect(typeof event.createdAt).toBe('string');
        expect(event.createdAt.length).toBeGreaterThan(0);
        expect(typeof event.metadata).toBe('object');
      }),
      { numRuns: 150 },
    );
  });

  it('MCP-origin events include actor, origin "MCP", mcpTokenId, projectId, action, target, and result (Req 8.2)', () => {
    // Feature: hosted-team-mcp-account-management, Property 15: Successful auditable operations append redacted audit events
    fc.assert(
      fc.asyncProperty(mcpAuditInputArb, async (input) => {
        const { repo, service } = createTestService();

        const event = await service.appendEvent(input);

        // MCP-specific context
        expect(event.origin).toBe('MCP');
        expect(event.mcpTokenId).toBe(input.mcpTokenId);
        expect(event.projectId).toBe(input.projectId);
        expect(event.actorId).toBe(input.actorId);
        expect(event.action).toBe(input.action);
        expect(event.targetType).toBe('task');
        expect(event.targetId).toBe(input.targetId);
        expect(event.result).toBe('success');

        // Persisted in repository
        expect(repo.events).toHaveLength(1);
        expect(repo.events[0]).toEqual(event);
      }),
      { numRuns: 150 },
    );
  });

  it('API account management events include actor, origin "API", action, target, and result (Req 8.3)', () => {
    // Feature: hosted-team-mcp-account-management, Property 15: Successful auditable operations append redacted audit events
    fc.assert(
      fc.asyncProperty(apiAccountAuditInputArb, async (input) => {
        const { repo, service } = createTestService();

        const event = await service.appendEvent(input);

        // API-specific context
        expect(event.origin).toBe('API');
        expect(event.actorId).toBe(input.actorId);
        expect(event.actorType).toBe('user');
        expect(event.action).toBe(input.action);
        expect(['user', 'role']).toContain(event.targetType);
        expect(event.targetId).toBe(input.targetId);
        expect(event.result).toBe('success');

        // Persisted in repository
        expect(repo.events).toHaveLength(1);
      }),
      { numRuns: 150 },
    );
  });

  it('secret fields in metadata are redacted before persistence (Req 8.5)', () => {
    // Feature: hosted-team-mcp-account-management, Property 15: Successful auditable operations append redacted audit events
    fc.assert(
      fc.asyncProperty(
        fc.record({
          actorId: fc.uuid(),
          actorDisplayName: fc.string({ minLength: 1, maxLength: 40 }),
          actorType: ownerTypeArb,
          origin: originArb,
          action: actionArb,
          targetType: targetTypeArb,
          targetId: fc.uuid(),
          result: auditResultArb,
        }),
        secretMetadataArb,
        async (baseInput, secretMeta) => {
          const { repo, service } = createTestService();

          const input: AppendAuditEventInput = {
            ...baseInput,
            metadata: secretMeta,
          };

          const event = await service.appendEvent(input);

          // Verify all secret-named keys are redacted
          for (const [key, originalValue] of Object.entries(secretMeta)) {
            if (isSecretKeyName(key)) {
              expect(event.metadata[key]).toBe('[REDACTED]');
              // The original secret value must not appear in the persisted event
              const serialized = JSON.stringify(repo.events[0].metadata);
              if (typeof originalValue === 'string' && originalValue.length > 4) {
                expect(serialized).not.toContain(originalValue);
              }
            }
          }

          // Non-secret keys remain intact
          for (const [key, value] of Object.entries(secretMeta)) {
            if (!isSecretKeyName(key)) {
              expect(event.metadata[key]).toBe(value);
            }
          }
        },
      ),
      { numRuns: 150 },
    );
  });

  it('non-secret metadata fields are preserved without modification', () => {
    // Feature: hosted-team-mcp-account-management, Property 15: Successful auditable operations append redacted audit events
    fc.assert(
      fc.asyncProperty(
        fc.record({
          actorId: fc.uuid(),
          actorDisplayName: fc.string({ minLength: 1, maxLength: 40 }),
          actorType: ownerTypeArb,
          origin: originArb,
          action: actionArb,
          targetType: targetTypeArb,
          targetId: fc.uuid(),
          result: auditResultArb,
        }),
        safeMetadataArb,
        async (baseInput, safeMeta) => {
          const { service } = createTestService();

          const input: AppendAuditEventInput = {
            ...baseInput,
            metadata: safeMeta,
          };

          const event = await service.appendEvent(input);

          // Safe metadata keys are preserved exactly
          for (const [key, value] of Object.entries(safeMeta)) {
            expect(event.metadata[key]).toBe(value);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it('covers all auditable target types: user, role, project, mcp_token, task (Req 8.1)', () => {
    // Feature: hosted-team-mcp-account-management, Property 15: Successful auditable operations append redacted audit events
    fc.assert(
      fc.asyncProperty(
        targetTypeArb.filter((t) => t !== 'system'),
        fc.uuid(),
        fc.string({ minLength: 1, maxLength: 30 }),
        originArb,
        async (targetType, actorId, displayName, origin) => {
          const { repo, service } = createTestService();

          const event = await service.appendEvent({
            actorId,
            actorDisplayName: displayName,
            actorType: 'user',
            origin,
            action: `${targetType}.create`,
            targetType,
            targetId: 'target-1',
            result: 'success',
          });

          expect(repo.events).toHaveLength(1);
          expect(event.targetType).toBe(targetType);
          expect(event.action).toBe(`${targetType}.create`);
        },
      ),
      { numRuns: 100 },
    );
  });
});
