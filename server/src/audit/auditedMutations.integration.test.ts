// Feature: hosted-team-mcp-account-management
// Integration tests for audit rollback and audit failure records.
//
// Unlike the unit test (auditedMutations.test.ts) which uses mocked AuditLogService
// functions, this suite wires the REAL service composition:
//   AuditedMutationService → AuditLogService → MemoryAuditLogRepository
//
// This exercises the genuine call chain end-to-end and validates:
//   - Account/token mutations roll back on audit failure (Req 8.7).
//   - Post-commit MCP task audit failures create sanitized durable records (Req 8.8).
//   - No secrets are exposed in AuditFailureRecord.sanitizedError.
//
// Requirements: 8.7, 8.8

import { describe, it, expect, beforeEach } from 'vitest';
import { createAuditLogService, type AuditLogService } from './auditLogService.js';
import {
  createMemoryAuditLogRepository,
  type MemoryAuditLogRepository,
} from './memoryAuditLogRepository.js';
import {
  createAuditedMutationService,
  AuditPersistenceError,
  type AuditedMutationService,
  type MutationAuditInput,
  type ReversibleMutation,
} from './auditedMutations.js';

// ---------------------------------------------------------------------------
// Test infrastructure
// ---------------------------------------------------------------------------

interface TestContext {
  repository: MemoryAuditLogRepository;
  auditLogService: AuditLogService;
  service: AuditedMutationService;
}

function createTestContext(): TestContext {
  const repository = createMemoryAuditLogRepository();
  const auditLogService = createAuditLogService({
    repository,
    clock: { now: () => '2024-06-15T12:00:00Z' },
    idGenerator: { generate: () => `id-${Math.random().toString(36).slice(2, 10)}` },
  });
  const service = createAuditedMutationService({ auditLogService });
  return { repository, auditLogService, service };
}

function makeAccountMutationAudit(overrides: Partial<MutationAuditInput> = {}): MutationAuditInput {
  return {
    actorId: 'admin-1',
    actorDisplayName: 'Admin User',
    actorType: 'user',
    origin: 'API',
    action: 'user.create',
    targetType: 'user',
    targetId: 'user-new-1',
    metadata: { displayName: 'New Employee' },
    ...overrides,
  };
}

function makeTokenMutationAudit(overrides: Partial<MutationAuditInput> = {}): MutationAuditInput {
  return {
    actorId: 'admin-2',
    actorDisplayName: 'Token Admin',
    actorType: 'user',
    origin: 'API',
    action: 'mcp_token.create',
    targetType: 'mcp_token',
    targetId: 'token-new-1',
    mcpTokenId: 'token-new-1',
    projectId: 'proj-1',
    metadata: { displayName: 'CI Agent Token' },
    ...overrides,
  };
}

function makeMcpTaskMutationAudit(overrides: Partial<MutationAuditInput> = {}): MutationAuditInput {
  return {
    actorId: 'agent-1',
    actorDisplayName: 'CI Agent',
    actorType: 'agent',
    origin: 'MCP',
    action: 'task.update',
    targetType: 'task',
    targetId: 'task-42',
    mcpTokenId: 'token-agent-1',
    projectId: 'proj-2',
    metadata: { column: 'done' },
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Integration Tests: executeWithAuditRollback (Req 8.7)
// ---------------------------------------------------------------------------

describe('Integration: executeWithAuditRollback (Req 8.7)', () => {
  let ctx: TestContext;

  beforeEach(() => {
    ctx = createTestContext();
  });

  it('commits both mutation and audit event through the full service chain', async () => {
    let mutationApplied = false;
    const mutation: ReversibleMutation<{ userId: string }> = {
      execute: async () => {
        mutationApplied = true;
        return { userId: 'user-1' };
      },
      rollback: async () => {
        mutationApplied = false;
      },
    };
    const auditInput = makeAccountMutationAudit();

    const result = await ctx.service.executeWithAuditRollback(mutation, auditInput);

    // Mutation committed
    expect(result).toEqual({ userId: 'user-1' });
    expect(mutationApplied).toBe(true);

    // Audit event persisted in the repository
    expect(ctx.repository.events).toHaveLength(1);
    const event = ctx.repository.events[0];
    expect(event.actorId).toBe('admin-1');
    expect(event.action).toBe('user.create');
    expect(event.targetType).toBe('user');
    expect(event.targetId).toBe('user-new-1');
    expect(event.result).toBe('success');
  });

  it('rolls back account mutation when audit persistence fails', async () => {
    let mutationApplied = false;
    const mutation: ReversibleMutation<{ userId: string }> = {
      execute: async () => {
        mutationApplied = true;
        return { userId: 'user-2' };
      },
      rollback: async () => {
        mutationApplied = false;
      },
    };

    // Simulate audit persistence failure at repository level
    ctx.repository.setAppendError(new Error('Disk full — cannot write audit event'));
    const auditInput = makeAccountMutationAudit({ targetId: 'user-2' });

    await expect(ctx.service.executeWithAuditRollback(mutation, auditInput))
      .rejects.toThrow(AuditPersistenceError);

    // Mutation was rolled back
    expect(mutationApplied).toBe(false);

    // No audit event persisted
    expect(ctx.repository.events).toHaveLength(0);
  });

  it('rolls back token mutation when audit persistence fails', async () => {
    let tokenCreated = false;
    const mutation: ReversibleMutation<{ tokenId: string; hash: string }> = {
      execute: async () => {
        tokenCreated = true;
        return { tokenId: 'tok-abc', hash: 'hash-xyz' };
      },
      rollback: async () => {
        tokenCreated = false;
      },
    };

    ctx.repository.setAppendError(new Error('Connection reset during audit write'));
    const auditInput = makeTokenMutationAudit();

    await expect(ctx.service.executeWithAuditRollback(mutation, auditInput))
      .rejects.toThrow(AuditPersistenceError);

    // Token creation rolled back
    expect(tokenCreated).toBe(false);
    expect(ctx.repository.events).toHaveLength(0);
  });

  it('rolls back token revocation when audit persistence fails', async () => {
    let tokenRevoked = false;
    const mutation: ReversibleMutation<void> = {
      execute: async () => {
        tokenRevoked = true;
      },
      rollback: async () => {
        tokenRevoked = false;
      },
    };

    ctx.repository.setAppendError(new Error('Audit table locked'));
    const auditInput = makeTokenMutationAudit({
      action: 'mcp_token.revoke',
      targetId: 'token-old',
    });

    await expect(ctx.service.executeWithAuditRollback(mutation, auditInput))
      .rejects.toThrow(AuditPersistenceError);

    expect(tokenRevoked).toBe(false);
    expect(ctx.repository.events).toHaveLength(0);
  });

  it('multiple successful mutations accumulate audit events in repository', async () => {
    const mutation1: ReversibleMutation<string> = {
      execute: async () => 'user-a',
      rollback: async () => {},
    };
    const mutation2: ReversibleMutation<string> = {
      execute: async () => 'user-b',
      rollback: async () => {},
    };

    await ctx.service.executeWithAuditRollback(
      mutation1,
      makeAccountMutationAudit({ targetId: 'user-a', action: 'user.create' }),
    );
    await ctx.service.executeWithAuditRollback(
      mutation2,
      makeAccountMutationAudit({ targetId: 'user-b', action: 'user.disable' }),
    );

    expect(ctx.repository.events).toHaveLength(2);
    expect(ctx.repository.events[0].targetId).toBe('user-a');
    expect(ctx.repository.events[1].targetId).toBe('user-b');
  });

  it('audit event metadata is redacted through the full chain', async () => {
    const mutation: ReversibleMutation<string> = {
      execute: async () => 'ok',
      rollback: async () => {},
    };
    const auditInput = makeAccountMutationAudit({
      metadata: {
        displayName: 'Alice',
        password: 'super-secret-password',
        token: 'mcp-ABCDEFGHIJKLMNOP1234',
        safeField: 'visible',
      },
    });

    await ctx.service.executeWithAuditRollback(mutation, auditInput);

    const event = ctx.repository.events[0];
    // Secret fields are redacted by the audit log service's sanitization
    expect(event.metadata.password).toBe('[REDACTED]');
    expect(event.metadata.token).toBe('[REDACTED]');
    // Non-secret fields pass through
    expect(event.metadata.displayName).toBe('Alice');
    expect(event.metadata.safeField).toBe('visible');
  });

  it('AuditPersistenceError does not expose internal error details', async () => {
    const mutation: ReversibleMutation<string> = {
      execute: async () => 'ok',
      rollback: async () => {},
    };
    ctx.repository.setAppendError(
      new Error('FATAL: mysql://root:admin_pw@db.internal:3306/kanban connection refused'),
    );
    const auditInput = makeAccountMutationAudit();

    const error = await ctx.service.executeWithAuditRollback(mutation, auditInput)
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(AuditPersistenceError);
    const msg = (error as AuditPersistenceError).message;
    // The AuditPersistenceError message is a safe constant, not the raw DB error
    expect(msg).not.toContain('admin_pw');
    expect(msg).not.toContain('mysql://');
    expect(msg).not.toContain('db.internal');
  });
});

// ---------------------------------------------------------------------------
// Integration Tests: executeWithAuditFailureRecord (Req 8.8)
// ---------------------------------------------------------------------------

describe('Integration: executeWithAuditFailureRecord (Req 8.8)', () => {
  let ctx: TestContext;

  beforeEach(() => {
    ctx = createTestContext();
  });

  it('commits task mutation and appends audit event through the full chain', async () => {
    let taskMutated = false;
    const mutation = async () => {
      taskMutated = true;
      return { taskId: 'task-1', status: 'done' };
    };
    const auditInput = makeMcpTaskMutationAudit({ targetId: 'task-1' });

    const result = await ctx.service.executeWithAuditFailureRecord(mutation, auditInput);

    expect(result).toEqual({ taskId: 'task-1', status: 'done' });
    expect(taskMutated).toBe(true);
    expect(ctx.repository.events).toHaveLength(1);
    expect(ctx.repository.failures).toHaveLength(0);

    const event = ctx.repository.events[0];
    expect(event.origin).toBe('MCP');
    expect(event.action).toBe('task.update');
    expect(event.targetId).toBe('task-1');
    expect(event.mcpTokenId).toBe('token-agent-1');
  });

  it('task mutation commits even when post-commit audit append fails', async () => {
    let taskMutated = false;
    const mutation = async () => {
      taskMutated = true;
      return { taskId: 'task-2', moved: true };
    };

    ctx.repository.setAppendError(new Error('Audit service unavailable'));
    const auditInput = makeMcpTaskMutationAudit({ targetId: 'task-2', action: 'task.move' });

    const result = await ctx.service.executeWithAuditFailureRecord(mutation, auditInput);

    // Task mutation is committed (not rolled back)
    expect(result).toEqual({ taskId: 'task-2', moved: true });
    expect(taskMutated).toBe(true);

    // No audit event (since the append failed)
    expect(ctx.repository.events).toHaveLength(0);
  });

  it('creates durable AuditFailureRecord when post-commit audit fails', async () => {
    const mutation = async () => ({ taskId: 'task-3' });

    ctx.repository.setAppendError(new Error('Connection timeout during audit write'));
    const auditInput = makeMcpTaskMutationAudit({ targetId: 'task-3', action: 'task.create' });

    await ctx.service.executeWithAuditFailureRecord(mutation, auditInput);

    // Failure record persisted
    expect(ctx.repository.failures).toHaveLength(1);
    const failureRecord = ctx.repository.failures[0];
    expect(failureRecord.origin).toBe('MCP');
    expect(failureRecord.targetType).toBe('task');
    expect(failureRecord.targetId).toBe('task-3');
    expect(failureRecord.operationId).toBeDefined();
    expect(failureRecord.operationId.length).toBeGreaterThan(0);
    expect(failureRecord.createdAt).toBe('2024-06-15T12:00:00Z');
  });

  it('AuditFailureRecord.sanitizedError does not expose secrets', async () => {
    const mutation = async () => ({ taskId: 'task-4' });

    // Simulate an error message containing secrets
    ctx.repository.setAppendError(
      new Error(
        'Failed to connect: mysql://admin:P@ssw0rd!@db-host.internal:3306/kanban ' +
        'with token=mcp-SECRET_TOKEN_VALUE_12345 and session=sess_abc123xyz',
      ),
    );
    const auditInput = makeMcpTaskMutationAudit({ targetId: 'task-4' });

    await ctx.service.executeWithAuditFailureRecord(mutation, auditInput);

    expect(ctx.repository.failures).toHaveLength(1);
    const sanitizedError = ctx.repository.failures[0].sanitizedError;

    // Secrets must not appear in the sanitized error
    expect(sanitizedError).not.toContain('P@ssw0rd!');
    expect(sanitizedError).not.toContain('mcp-SECRET_TOKEN_VALUE_12345');
    expect(sanitizedError).not.toContain('sess_abc123xyz');
    // Database URL credentials are redacted
    expect(sanitizedError).not.toContain('admin:P@ssw0rd!');
  });

  it('AuditFailureRecord.sanitizedError redacts Authorization header values', async () => {
    const mutation = async () => ({ done: true });

    ctx.repository.setAppendError(
      new Error('Request failed with Authorization: Bearer eyJhbGciOi_secret_token'),
    );
    const auditInput = makeMcpTaskMutationAudit({ targetId: 'task-5' });

    await ctx.service.executeWithAuditFailureRecord(mutation, auditInput);

    const sanitizedError = ctx.repository.failures[0].sanitizedError;
    expect(sanitizedError).not.toContain('eyJhbGciOi_secret_token');
    expect(sanitizedError).toContain('[REDACTED]');
  });

  it('AuditFailureRecord.sanitizedError handles non-Error thrown values', async () => {
    const mutation = async () => ({ taskId: 'task-6' });

    // Simulate a non-Error throw from the repository
    ctx.repository.setAppendError(
      { message: 'not a real error' } as unknown as Error,
    );
    const auditInput = makeMcpTaskMutationAudit({ targetId: 'task-6' });

    await ctx.service.executeWithAuditFailureRecord(mutation, auditInput);

    expect(ctx.repository.failures).toHaveLength(1);
    const sanitizedError = ctx.repository.failures[0].sanitizedError;
    // Should produce a safe fallback or sanitized version
    expect(typeof sanitizedError).toBe('string');
    expect(sanitizedError.length).toBeGreaterThan(0);
  });

  it('multiple MCP task mutations with audit failures accumulate failure records', async () => {
    // First mutation — audit fails
    ctx.repository.setAppendError(new Error('Timeout 1'));
    await ctx.service.executeWithAuditFailureRecord(
      async () => ({ id: 't1' }),
      makeMcpTaskMutationAudit({ targetId: 'task-a', action: 'task.create' }),
    );

    // Second mutation — audit also fails
    ctx.repository.setAppendError(new Error('Timeout 2'));
    await ctx.service.executeWithAuditFailureRecord(
      async () => ({ id: 't2' }),
      makeMcpTaskMutationAudit({ targetId: 'task-b', action: 'task.move' }),
    );

    // Third mutation — audit succeeds
    await ctx.service.executeWithAuditFailureRecord(
      async () => ({ id: 't3' }),
      makeMcpTaskMutationAudit({ targetId: 'task-c', action: 'task.assign' }),
    );

    // Two failure records from the failed audits
    expect(ctx.repository.failures).toHaveLength(2);
    expect(ctx.repository.failures[0].targetId).toBe('task-a');
    expect(ctx.repository.failures[1].targetId).toBe('task-b');

    // One successful audit event from the third mutation
    expect(ctx.repository.events).toHaveLength(1);
    expect(ctx.repository.events[0].targetId).toBe('task-c');
  });

  it('each failure record has a unique operationId for traceability', async () => {
    ctx.repository.setAppendError(new Error('Fail 1'));
    await ctx.service.executeWithAuditFailureRecord(
      async () => ({}),
      makeMcpTaskMutationAudit({ targetId: 'task-x' }),
    );

    ctx.repository.setAppendError(new Error('Fail 2'));
    await ctx.service.executeWithAuditFailureRecord(
      async () => ({}),
      makeMcpTaskMutationAudit({ targetId: 'task-y' }),
    );

    const [rec1, rec2] = ctx.repository.failures;
    expect(rec1.operationId).not.toBe(rec2.operationId);
  });

  it('does not create failure record when mutation itself throws', async () => {
    const mutation = async () => {
      throw new Error('Task validation failed');
    };
    const auditInput = makeMcpTaskMutationAudit({ targetId: 'task-err' });

    await expect(ctx.service.executeWithAuditFailureRecord(mutation, auditInput))
      .rejects.toThrow('Task validation failed');

    // No audit event or failure record since mutation didn't commit
    expect(ctx.repository.events).toHaveLength(0);
    expect(ctx.repository.failures).toHaveLength(0);
  });
});
