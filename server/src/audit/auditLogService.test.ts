// Feature: hosted-team-mcp-account-management
// Unit tests for AuditLogService append and filtering behavior.
//
// Validates: Requirements 8.1, 8.2, 8.3, 8.4, 8.6

import { describe, it, expect, beforeEach } from 'vitest';
import type { AuditEvent } from '@kanban/domain';
import {
  createAuditLogService,
  type AuditLogService,
  type AuditClock,
  type AuditIdGenerator,
} from './auditLogService.js';
import { createMemoryAuditLogRepository, type MemoryAuditLogRepository } from './memoryAuditLogRepository.js';

function makeClock(time = '2024-06-15T10:00:00Z'): AuditClock & { time: string } {
  return {
    time,
    now() { return this.time; },
  };
}

let counter = 0;
function makeIdGen(): AuditIdGenerator {
  return { generate: () => `audit-${++counter}` };
}

describe('AuditLogService', () => {
  let repo: MemoryAuditLogRepository;
  let clock: ReturnType<typeof makeClock>;
  let service: AuditLogService;

  beforeEach(() => {
    counter = 0;
    repo = createMemoryAuditLogRepository();
    clock = makeClock();
    service = createAuditLogService({ repository: repo, clock, idGenerator: makeIdGen() });
  });

  describe('appendEvent', () => {
    it('appends a user create audit event with all required fields', async () => {
      const event = await service.appendEvent({
        actorId: 'admin-1',
        actorDisplayName: 'Admin User',
        actorType: 'user',
        origin: 'API',
        action: 'user.create',
        targetType: 'user',
        targetId: 'user-new',
        result: 'success',
        metadata: { username: 'newuser' },
      });

      expect(event.id).toBe('audit-1');
      expect(event.actorId).toBe('admin-1');
      expect(event.actorDisplayName).toBe('Admin User');
      expect(event.actorType).toBe('user');
      expect(event.origin).toBe('API');
      expect(event.action).toBe('user.create');
      expect(event.targetType).toBe('user');
      expect(event.targetId).toBe('user-new');
      expect(event.result).toBe('success');
      expect(event.createdAt).toBe('2024-06-15T10:00:00Z');
      expect(event.mcpTokenId).toBeNull();
      expect(event.projectId).toBeNull();
      expect(repo.events).toHaveLength(1);
    });

    it('appends MCP task mutation audit event with token and project context (Req 8.2)', async () => {
      const event = await service.appendEvent({
        actorId: 'agent-1',
        actorDisplayName: 'CI Bot',
        actorType: 'agent',
        origin: 'MCP',
        mcpTokenId: 'token-abc',
        projectId: 'proj-1',
        action: 'task.update',
        targetType: 'task',
        targetId: 'task-42',
        result: 'success',
        metadata: { field: 'status', newValue: 'done' },
      });

      expect(event.origin).toBe('MCP');
      expect(event.mcpTokenId).toBe('token-abc');
      expect(event.projectId).toBe('proj-1');
      expect(event.targetType).toBe('task');
      expect(event.actorType).toBe('agent');
    });

    it('appends API account management audit event (Req 8.3)', async () => {
      const event = await service.appendEvent({
        actorId: 'admin-1',
        actorDisplayName: 'Admin User',
        actorType: 'user',
        origin: 'API',
        action: 'role.update',
        targetType: 'role',
        targetId: 'role-viewer',
        result: 'success',
      });

      expect(event.origin).toBe('API');
      expect(event.action).toBe('role.update');
      expect(event.targetType).toBe('role');
    });

    it('redacts password fields in metadata (Req 8.5)', async () => {
      const event = await service.appendEvent({
        actorId: 'admin-1',
        actorDisplayName: 'Admin',
        actorType: 'user',
        origin: 'API',
        action: 'user.create',
        targetType: 'user',
        targetId: 'user-2',
        result: 'success',
        metadata: { password: 'supersecret123', username: 'visible' },
      });

      expect(event.metadata.password).toBe('[REDACTED]');
      expect(event.metadata.username).toBe('visible');
    });

    it('redacts token values in metadata', async () => {
      const event = await service.appendEvent({
        actorId: 'admin-1',
        actorDisplayName: 'Admin',
        actorType: 'user',
        origin: 'API',
        action: 'mcp_token.create',
        targetType: 'mcp_token',
        targetId: 'token-1',
        result: 'success',
        metadata: { token: 'mcp-ABC123XYZ456789', displayName: 'My Token' },
      });

      expect(event.metadata.token).toBe('[REDACTED]');
      expect(event.metadata.displayName).toBe('My Token');
    });

    it('redacts Authorization header values in string metadata', async () => {
      const event = await service.appendEvent({
        actorId: 'user-1',
        actorDisplayName: 'User',
        actorType: 'user',
        origin: 'API',
        action: 'user.login',
        targetType: 'user',
        targetId: 'user-1',
        result: 'success',
        metadata: { header: 'Bearer abc123xyz456' },
      });

      expect(event.metadata.header).not.toContain('abc123xyz456');
    });

    it('handles empty/undefined metadata gracefully', async () => {
      const event = await service.appendEvent({
        actorId: 'user-1',
        actorDisplayName: 'User',
        actorType: 'user',
        origin: 'UI',
        action: 'task.create',
        targetType: 'task',
        targetId: 'task-1',
        result: 'success',
      });

      expect(event.metadata).toEqual({});
    });

    it('appends events for all target entity types', async () => {
      const targetTypes = ['user', 'role', 'project', 'mcp_token', 'task'] as const;
      for (const targetType of targetTypes) {
        await service.appendEvent({
          actorId: 'admin-1',
          actorDisplayName: 'Admin',
          actorType: 'user',
          origin: 'API',
          action: `${targetType}.create`,
          targetType,
          targetId: `${targetType}-1`,
          result: 'success',
        });
      }
      expect(repo.events).toHaveLength(5);
    });
  });

  describe('recordFailure', () => {
    it('persists a sanitized audit failure record', async () => {
      const record = await service.recordFailure({
        operationId: 'op-123',
        origin: 'MCP',
        targetType: 'task',
        targetId: 'task-42',
        sanitizedError: 'Audit write timed out',
      });

      expect(record.id).toBe('audit-1');
      expect(record.operationId).toBe('op-123');
      expect(record.origin).toBe('MCP');
      expect(record.targetType).toBe('task');
      expect(record.targetId).toBe('task-42');
      expect(record.sanitizedError).toBe('Audit write timed out');
      expect(record.createdAt).toBe('2024-06-15T10:00:00Z');
      expect(repo.failures).toHaveLength(1);
    });

    it('redacts secrets in the error message', async () => {
      const record = await service.recordFailure({
        operationId: 'op-456',
        origin: 'MCP',
        targetType: 'task',
        targetId: 'task-1',
        sanitizedError: 'Connection to mysql://user:password@host failed with token=abc123',
      });

      expect(record.sanitizedError).not.toContain('password');
    });
  });

  describe('queryEvents (Req 8.6 — filtering)', () => {
    async function seedEvents(): Promise<AuditEvent[]> {
      const inputs = [
        { actorId: 'admin-1', actorDisplayName: 'Admin', actorType: 'user' as const, origin: 'API' as const, action: 'user.create', targetType: 'user' as const, targetId: 'user-1', result: 'success' as const, projectId: null },
        { actorId: 'admin-1', actorDisplayName: 'Admin', actorType: 'user' as const, origin: 'API' as const, action: 'user.update', targetType: 'user' as const, targetId: 'user-2', result: 'success' as const, projectId: null },
        { actorId: 'agent-1', actorDisplayName: 'Bot', actorType: 'agent' as const, origin: 'MCP' as const, action: 'task.create', targetType: 'task' as const, targetId: 'task-1', result: 'success' as const, projectId: 'proj-1', mcpTokenId: 'token-1' },
        { actorId: 'admin-1', actorDisplayName: 'Admin', actorType: 'user' as const, origin: 'UI' as const, action: 'mcp_token.revoke', targetType: 'mcp_token' as const, targetId: 'token-2', result: 'success' as const, projectId: null },
        { actorId: 'agent-1', actorDisplayName: 'Bot', actorType: 'agent' as const, origin: 'MCP' as const, action: 'task.update', targetType: 'task' as const, targetId: 'task-2', result: 'rejected' as const, projectId: 'proj-2', mcpTokenId: 'token-1' },
      ];

      const events: AuditEvent[] = [];
      for (let i = 0; i < inputs.length; i++) {
        clock.time = `2024-06-15T10:0${i}:00Z`;
        events.push(await service.appendEvent(inputs[i]));
      }
      return events;
    }

    it('returns all events when no filter applied', async () => {
      await seedEvents();
      const result = await service.queryEvents({});
      expect(result.events).toHaveLength(5);
      expect(result.total).toBe(5);
    });

    it('returns events newest-first', async () => {
      await seedEvents();
      const result = await service.queryEvents({});
      for (let i = 1; i < result.events.length; i++) {
        expect(result.events[i - 1].createdAt >= result.events[i].createdAt).toBe(true);
      }
    });

    it('filters by actorId', async () => {
      await seedEvents();
      const result = await service.queryEvents({ actorId: 'agent-1' });
      expect(result.events).toHaveLength(2);
      result.events.forEach((e) => expect(e.actorId).toBe('agent-1'));
      expect(result.total).toBe(2);
    });

    it('filters by origin', async () => {
      await seedEvents();
      const result = await service.queryEvents({ origin: 'MCP' });
      expect(result.events).toHaveLength(2);
      result.events.forEach((e) => expect(e.origin).toBe('MCP'));
    });

    it('filters by projectId', async () => {
      await seedEvents();
      const result = await service.queryEvents({ projectId: 'proj-1' });
      expect(result.events).toHaveLength(1);
      expect(result.events[0].projectId).toBe('proj-1');
    });

    it('filters by action type', async () => {
      await seedEvents();
      const result = await service.queryEvents({ action: 'user.create' });
      expect(result.events).toHaveLength(1);
      expect(result.events[0].action).toBe('user.create');
    });

    it('filters by target entity type', async () => {
      await seedEvents();
      const result = await service.queryEvents({ targetType: 'task' });
      expect(result.events).toHaveLength(2);
      result.events.forEach((e) => expect(e.targetType).toBe('task'));
    });

    it('filters by time range', async () => {
      await seedEvents();
      const result = await service.queryEvents({
        startTime: '2024-06-15T10:01:00Z',
        endTime: '2024-06-15T10:03:00Z',
      });
      expect(result.events).toHaveLength(3);
      result.events.forEach((e) => {
        expect(e.createdAt >= '2024-06-15T10:01:00Z').toBe(true);
        expect(e.createdAt <= '2024-06-15T10:03:00Z').toBe(true);
      });
    });

    it('applies multiple filters simultaneously', async () => {
      await seedEvents();
      const result = await service.queryEvents({ origin: 'MCP', actorId: 'agent-1', targetType: 'task' });
      expect(result.events).toHaveLength(2);
      result.events.forEach((e) => {
        expect(e.origin).toBe('MCP');
        expect(e.actorId).toBe('agent-1');
        expect(e.targetType).toBe('task');
      });
    });

    it('respects limit and offset for pagination', async () => {
      await seedEvents();
      const page1 = await service.queryEvents({ limit: 2, offset: 0 });
      expect(page1.events).toHaveLength(2);
      expect(page1.total).toBe(5);

      const page2 = await service.queryEvents({ limit: 2, offset: 2 });
      expect(page2.events).toHaveLength(2);

      // Pages should not overlap
      const page1Ids = page1.events.map((e) => e.id);
      const page2Ids = page2.events.map((e) => e.id);
      expect(page1Ids.every((id) => !page2Ids.includes(id))).toBe(true);
    });

    it('returns empty when filter matches nothing', async () => {
      await seedEvents();
      const result = await service.queryEvents({ actorId: 'nonexistent' });
      expect(result.events).toHaveLength(0);
      expect(result.total).toBe(0);
    });
  });

  describe('append-only invariant (Req 8.4)', () => {
    it('repository only exposes append and query — no update or delete', () => {
      // Verify the interface has only these methods
      const repoKeys = Object.keys(repo).filter(
        (k) => typeof (repo as Record<string, unknown>)[k] === 'function',
      );
      expect(repoKeys).toContain('append');
      expect(repoKeys).toContain('appendFailure');
      expect(repoKeys).toContain('query');
      expect(repoKeys).toContain('count');
      expect(repoKeys).not.toContain('update');
      expect(repoKeys).not.toContain('delete');
      expect(repoKeys).not.toContain('remove');
    });

    it('previously appended events remain unchanged after more appends', async () => {
      const first = await service.appendEvent({
        actorId: 'admin-1',
        actorDisplayName: 'Admin',
        actorType: 'user',
        origin: 'API',
        action: 'user.create',
        targetType: 'user',
        targetId: 'user-1',
        result: 'success',
      });

      const snapshot = structuredClone(repo.events);

      clock.time = '2024-06-15T11:00:00Z';
      await service.appendEvent({
        actorId: 'admin-2',
        actorDisplayName: 'Admin2',
        actorType: 'user',
        origin: 'API',
        action: 'user.update',
        targetType: 'user',
        targetId: 'user-2',
        result: 'success',
      });

      // First event should be identical
      expect(repo.events[0]).toEqual(snapshot[0]);
      expect(repo.events[0].id).toBe(first.id);
      expect(repo.events).toHaveLength(2);
    });
  });
});
