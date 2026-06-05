// Feature: hosted-team-mcp-account-management
// Unit tests for audited mutation semantics.
//
// Validates: Requirements 8.1, 8.2, 8.3, 8.7, 8.8
//
// Key behaviors:
//   - Account/token mutations roll back if audit persistence fails (Req 8.7).
//   - MCP task mutations commit and persist durable audit-failure records on post-commit audit failure (Req 8.8).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AuditEvent, AuditFailureRecord } from '@kanban/domain';
import {
  createAuditedMutationService,
  AuditPersistenceError,
  type AuditedMutationService,
  type MutationAuditInput,
  type ReversibleMutation,
} from './auditedMutations.js';
import type { AuditLogService } from './auditLogService.js';

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

function makeAuditLogService(overrides: Partial<AuditLogService> = {}): AuditLogService {
  return {
    appendEvent: vi.fn().mockResolvedValue({
      id: 'evt-1',
      actorId: 'actor-1',
      actorDisplayName: 'Actor',
      actorType: 'user',
      origin: 'API',
      action: 'user.create',
      targetType: 'user',
      targetId: 'target-1',
      result: 'success',
      metadata: {},
      mcpTokenId: null,
      projectId: null,
      createdAt: '2024-06-15T10:00:00Z',
    } satisfies AuditEvent),
    recordFailure: vi.fn().mockResolvedValue({
      id: 'fail-1',
      operationId: 'op-1',
      origin: 'MCP',
      targetType: 'task',
      targetId: 'task-1',
      sanitizedError: 'error',
      createdAt: '2024-06-15T10:00:00Z',
    } satisfies AuditFailureRecord),
    queryEvents: vi.fn().mockResolvedValue({ events: [], total: 0 }),
    ...overrides,
  };
}

function makeMutationAuditInput(overrides: Partial<MutationAuditInput> = {}): MutationAuditInput {
  return {
    actorId: 'admin-1',
    actorDisplayName: 'Admin User',
    actorType: 'user',
    origin: 'API',
    action: 'user.create',
    targetType: 'user',
    targetId: 'user-new',
    ...overrides,
  };
}

function makeReversibleMutation<T>(result: T, overrides?: {
  execute?: () => Promise<T>;
  rollback?: () => Promise<void>;
}): ReversibleMutation<T> & { rollback: ReturnType<typeof vi.fn> } {
  const rollback = vi.fn().mockResolvedValue(undefined);
  return {
    execute: overrides?.execute ?? (async () => result),
    rollback: overrides?.rollback ?? rollback,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('AuditedMutationService', () => {
  let auditLogService: AuditLogService & {
    appendEvent: ReturnType<typeof vi.fn>;
    recordFailure: ReturnType<typeof vi.fn>;
  };
  let service: AuditedMutationService;

  beforeEach(() => {
    auditLogService = makeAuditLogService() as typeof auditLogService;
    service = createAuditedMutationService({ auditLogService });
  });

  // ─── executeWithAuditRollback (Req 8.7) ──────────────────────────────────

  describe('executeWithAuditRollback', () => {
    it('returns mutation result when audit append succeeds', async () => {
      const mutation = makeReversibleMutation({ id: 'user-1', name: 'Alice' });
      const auditInput = makeMutationAuditInput();

      const result = await service.executeWithAuditRollback(mutation, auditInput);

      expect(result).toEqual({ id: 'user-1', name: 'Alice' });
      expect(auditLogService.appendEvent).toHaveBeenCalledTimes(1);
      expect(mutation.rollback).not.toHaveBeenCalled();
    });

    it('appends audit event with correct fields from input', async () => {
      const mutation = makeReversibleMutation('ok');
      const auditInput = makeMutationAuditInput({
        actorId: 'admin-2',
        actorDisplayName: 'Super Admin',
        actorType: 'user',
        origin: 'API',
        action: 'mcp_token.create',
        targetType: 'mcp_token',
        targetId: 'token-abc',
        mcpTokenId: 'token-abc',
        projectId: 'proj-1',
        metadata: { displayName: 'CI Token' },
      });

      await service.executeWithAuditRollback(mutation, auditInput);

      expect(auditLogService.appendEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          actorId: 'admin-2',
          actorDisplayName: 'Super Admin',
          actorType: 'user',
          origin: 'API',
          action: 'mcp_token.create',
          targetType: 'mcp_token',
          targetId: 'token-abc',
          result: 'success',
          mcpTokenId: 'token-abc',
          projectId: 'proj-1',
          metadata: { displayName: 'CI Token' },
        }),
      );
    });

    it('rolls back mutation and throws AuditPersistenceError when audit append fails', async () => {
      const mutation = makeReversibleMutation({ id: 'user-2' });
      auditLogService.appendEvent.mockRejectedValue(new Error('DB write timeout'));
      const auditInput = makeMutationAuditInput();

      await expect(service.executeWithAuditRollback(mutation, auditInput))
        .rejects.toThrow(AuditPersistenceError);
      expect(mutation.rollback).toHaveBeenCalledTimes(1);
    });

    it('throws AuditPersistenceError with a safe message (no secrets)', async () => {
      const mutation = makeReversibleMutation('ok');
      auditLogService.appendEvent.mockRejectedValue(
        new Error('Connection to mysql://admin:secret@db:3306 failed'),
      );
      const auditInput = makeMutationAuditInput();

      const error = await service.executeWithAuditRollback(mutation, auditInput)
        .catch((e) => e);
      expect(error).toBeInstanceOf(AuditPersistenceError);
      expect(error.message).not.toContain('secret');
      expect(error.message).not.toContain('mysql://');
    });

    it('still throws AuditPersistenceError even when rollback itself fails', async () => {
      const mutation = makeReversibleMutation('ok', {
        rollback: vi.fn().mockRejectedValue(new Error('Rollback failed')),
      });
      auditLogService.appendEvent.mockRejectedValue(new Error('Audit write failed'));
      const auditInput = makeMutationAuditInput();

      await expect(service.executeWithAuditRollback(mutation, auditInput))
        .rejects.toThrow(AuditPersistenceError);
    });

    it('does not call rollback when the mutation itself fails', async () => {
      const rollback = vi.fn();
      const mutation: ReversibleMutation<string> = {
        execute: async () => { throw new Error('Mutation failed'); },
        rollback,
      };
      const auditInput = makeMutationAuditInput();

      await expect(service.executeWithAuditRollback(mutation, auditInput))
        .rejects.toThrow('Mutation failed');
      expect(rollback).not.toHaveBeenCalled();
      expect(auditLogService.appendEvent).not.toHaveBeenCalled();
    });

    it('handles token mutations with audit rollback (Req 8.7)', async () => {
      const mutation = makeReversibleMutation({ tokenId: 'token-new' });
      auditLogService.appendEvent.mockRejectedValue(new Error('Audit disk full'));
      const auditInput = makeMutationAuditInput({
        action: 'mcp_token.revoke',
        targetType: 'mcp_token',
        targetId: 'token-old',
      });

      await expect(service.executeWithAuditRollback(mutation, auditInput))
        .rejects.toThrow(AuditPersistenceError);
      expect(mutation.rollback).toHaveBeenCalledTimes(1);
    });

    it('handles role mutations with audit rollback', async () => {
      const mutation = makeReversibleMutation({ roleId: 'role-1' });
      auditLogService.appendEvent.mockRejectedValue(new Error('Audit unavailable'));
      const auditInput = makeMutationAuditInput({
        action: 'role.update',
        targetType: 'role',
        targetId: 'role-1',
      });

      await expect(service.executeWithAuditRollback(mutation, auditInput))
        .rejects.toThrow(AuditPersistenceError);
      expect(mutation.rollback).toHaveBeenCalledTimes(1);
    });

    it('handles project mutations with audit rollback', async () => {
      const mutation = makeReversibleMutation({ projectId: 'proj-1' });
      auditLogService.appendEvent.mockRejectedValue(new Error('Connection reset'));
      const auditInput = makeMutationAuditInput({
        action: 'project.create',
        targetType: 'project',
        targetId: 'proj-1',
      });

      await expect(service.executeWithAuditRollback(mutation, auditInput))
        .rejects.toThrow(AuditPersistenceError);
      expect(mutation.rollback).toHaveBeenCalledTimes(1);
    });
  });

  // ─── executeWithAuditFailureRecord (Req 8.8) ─────────────────────────────

  describe('executeWithAuditFailureRecord', () => {
    it('returns mutation result and appends audit event on success', async () => {
      const mutation = vi.fn().mockResolvedValue({ taskId: 'task-1', status: 'done' });
      const auditInput = makeMutationAuditInput({
        origin: 'MCP',
        action: 'task.update',
        targetType: 'task',
        targetId: 'task-1',
        mcpTokenId: 'token-1',
        projectId: 'proj-1',
      });

      const result = await service.executeWithAuditFailureRecord(mutation, auditInput);

      expect(result).toEqual({ taskId: 'task-1', status: 'done' });
      expect(auditLogService.appendEvent).toHaveBeenCalledTimes(1);
      expect(auditLogService.recordFailure).not.toHaveBeenCalled();
    });

    it('returns mutation result even when post-commit audit append fails', async () => {
      const mutation = vi.fn().mockResolvedValue({ taskId: 'task-2' });
      auditLogService.appendEvent.mockRejectedValue(new Error('Audit connection lost'));
      const auditInput = makeMutationAuditInput({
        origin: 'MCP',
        action: 'task.create',
        targetType: 'task',
        targetId: 'task-2',
      });

      const result = await service.executeWithAuditFailureRecord(mutation, auditInput);

      // Task mutation committed successfully
      expect(result).toEqual({ taskId: 'task-2' });
    });

    it('persists durable AuditFailureRecord when post-commit audit fails (Req 8.8)', async () => {
      const mutation = vi.fn().mockResolvedValue({ taskId: 'task-3' });
      auditLogService.appendEvent.mockRejectedValue(new Error('Audit timeout'));
      const auditInput = makeMutationAuditInput({
        origin: 'MCP',
        action: 'task.move',
        targetType: 'task',
        targetId: 'task-3',
        mcpTokenId: 'token-x',
        projectId: 'proj-2',
      });

      await service.executeWithAuditFailureRecord(mutation, auditInput);

      expect(auditLogService.recordFailure).toHaveBeenCalledTimes(1);
      expect(auditLogService.recordFailure).toHaveBeenCalledWith(
        expect.objectContaining({
          origin: 'MCP',
          targetType: 'task',
          targetId: 'task-3',
          sanitizedError: expect.any(String),
        }),
      );
    });

    it('sanitizes error in failure record — no secrets exposed', async () => {
      const mutation = vi.fn().mockResolvedValue({});
      auditLogService.appendEvent.mockRejectedValue(
        new Error('Failed with password=secret123 token=mcp-ABCDEFGHIJKLMNOP'),
      );
      const auditInput = makeMutationAuditInput({
        origin: 'MCP',
        action: 'task.update',
        targetType: 'task',
        targetId: 'task-4',
      });

      await service.executeWithAuditFailureRecord(mutation, auditInput);

      const failureInput = auditLogService.recordFailure.mock.calls[0][0];
      expect(failureInput.sanitizedError).not.toContain('secret123');
      expect(failureInput.sanitizedError).not.toContain('mcp-ABCDEFGHIJKLMNOP');
    });

    it('still returns result even if both audit append and failure record fail', async () => {
      const mutation = vi.fn().mockResolvedValue({ taskId: 'task-5' });
      auditLogService.appendEvent.mockRejectedValue(new Error('Audit unavailable'));
      auditLogService.recordFailure.mockRejectedValue(new Error('Failure record also failed'));
      const auditInput = makeMutationAuditInput({
        origin: 'MCP',
        action: 'task.archive',
        targetType: 'task',
        targetId: 'task-5',
      });

      // Should not throw — task mutation is committed
      const result = await service.executeWithAuditFailureRecord(mutation, auditInput);
      expect(result).toEqual({ taskId: 'task-5' });
    });

    it('propagates mutation errors without attempting audit', async () => {
      const mutation = vi.fn().mockRejectedValue(new Error('Task not found'));
      const auditInput = makeMutationAuditInput({
        origin: 'MCP',
        action: 'task.update',
        targetType: 'task',
        targetId: 'task-6',
      });

      await expect(service.executeWithAuditFailureRecord(mutation, auditInput))
        .rejects.toThrow('Task not found');
      expect(auditLogService.appendEvent).not.toHaveBeenCalled();
      expect(auditLogService.recordFailure).not.toHaveBeenCalled();
    });

    it('includes operationId in failure record for traceability', async () => {
      const mutation = vi.fn().mockResolvedValue({});
      auditLogService.appendEvent.mockRejectedValue(new Error('Timeout'));
      const auditInput = makeMutationAuditInput({
        origin: 'MCP',
        action: 'task.create',
        targetType: 'task',
        targetId: 'task-7',
      });

      await service.executeWithAuditFailureRecord(mutation, auditInput);

      const failureInput = auditLogService.recordFailure.mock.calls[0][0];
      expect(failureInput.operationId).toBeDefined();
      expect(typeof failureInput.operationId).toBe('string');
      expect(failureInput.operationId.length).toBeGreaterThan(0);
    });
  });
});
