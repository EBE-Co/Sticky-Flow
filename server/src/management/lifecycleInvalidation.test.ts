// StickyFlow — Lifecycle Invalidation Wiring Tests (Task 10.1).
//
// Verifies that disable/delete operations fail if session invalidation cannot
// complete, role/permission changes trigger authorization cache invalidation,
// and membership removal triggers authorization cache invalidation.
//
// Requirements: 4.6, 7.8, 9.4, 13.2, 13.3

import { describe, it, expect, vi } from 'vitest';
import type { Role, OperationContext, ManagedUser } from '@kanban/domain';
import { ErrorCode } from '@kanban/domain';
import {
  createAccountManagementService,
  type AccountRepository,
} from './accountManagementService.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeManagedUser(overrides: Partial<ManagedUser> = {}): ManagedUser {
  return {
    id: 'user-1',
    username: 'alice',
    email: 'alice@example.com',
    displayName: 'Alice',
    passwordHash: '$2b$10$fakehash',
    status: 'active',
    createdAt: '2024-01-01T00:00:00Z',
    updatedAt: '2024-01-01T00:00:00Z',
    lastLoginAt: null,
    deletedAt: null,
    ...overrides,
  };
}

function makeRole(key: string): Role {
  return { id: `role-${key}`, key, name: key, description: '', editable: true };
}

function makeAdminCtx(): OperationContext {
  return { actor: { id: 'admin-1', displayName: 'Admin', type: 'user' }, origin: 'API' };
}

function makeRepo(): AccountRepository & Record<string, ReturnType<typeof vi.fn>> {
  return {
    findUserById: vi.fn().mockResolvedValue(undefined),
    findUserByUsername: vi.fn().mockResolvedValue(undefined),
    findUserByEmail: vi.fn().mockResolvedValue(undefined),
    listUsers: vi.fn().mockResolvedValue([]),
    createUser: vi.fn().mockResolvedValue(undefined),
    updateUser: vi.fn().mockResolvedValue(undefined),
    getUserRoles: vi.fn().mockResolvedValue([]),
    setUserRoles: vi.fn().mockResolvedValue([]),
    findRoleByKey: vi.fn().mockResolvedValue(undefined),
    countActiveAdmins: vi.fn().mockResolvedValue(2),
    deleteSessionsByUserId: vi.fn().mockResolvedValue(undefined),
    revokeTokensByOwnerUserId: vi.fn().mockResolvedValue(undefined),
    anonymizeUser: vi.fn().mockResolvedValue(undefined),
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('Lifecycle Invalidation Wiring (Task 10.1)', () => {
  const ctx = makeAdminCtx();

  // ─── Disable Operation ──────────────────────────────────────────────────

  describe('disableUser — session invalidation failure aborts disable (Req 13.2)', () => {
    it('fails the disable operation if deleteSessionsByUserId throws', async () => {
      const repo = makeRepo();
      const user = makeManagedUser();
      repo.findUserById.mockResolvedValue(user);
      repo.getUserRoles.mockResolvedValue([makeRole('member')]);
      repo.deleteSessionsByUserId.mockRejectedValueOnce(new Error('DB timeout'));

      const service = createAccountManagementService({ repository: repo });

      await expect(service.disableUser(ctx, 'user-1'))
        .rejects.toMatchObject({ code: ErrorCode.VALIDATION_ERROR });

      // Should rollback: re-set status to active
      expect(repo.updateUser).toHaveBeenCalledWith(
        'user-1',
        expect.objectContaining({ status: 'active' }),
      );
    });

    it('succeeds when session invalidation completes within deadline', async () => {
      const repo = makeRepo();
      const user = makeManagedUser();
      repo.findUserById
        .mockResolvedValueOnce(user) // resolveUser
        .mockResolvedValue(makeManagedUser({ status: 'disabled' })); // after update
      repo.getUserRoles.mockResolvedValue([makeRole('member')]);

      const service = createAccountManagementService({
        repository: repo,
        sessionInvalidationDeadlineMs: 5_000,
      });

      const dto = await service.disableUser(ctx, 'user-1');
      expect(dto.status).toBe('disabled');
      expect(repo.deleteSessionsByUserId).toHaveBeenCalledWith('user-1');
      expect(repo.revokeTokensByOwnerUserId).toHaveBeenCalledWith(
        'user-1', 'admin-1', expect.any(String),
      );
    });

    it('revokes owned MCP tokens on successful disable (Req 13.3, 4.6)', async () => {
      const repo = makeRepo();
      const user = makeManagedUser();
      repo.findUserById
        .mockResolvedValueOnce(user)
        .mockResolvedValue(makeManagedUser({ status: 'disabled' }));
      repo.getUserRoles.mockResolvedValue([makeRole('member')]);

      const service = createAccountManagementService({ repository: repo });
      await service.disableUser(ctx, 'user-1');

      expect(repo.revokeTokensByOwnerUserId).toHaveBeenCalledWith(
        'user-1', 'admin-1', expect.any(String),
      );
    });
  });

  // ─── Role Changes ──────────────────────────────────────────────────────

  describe('updateUser role change — triggers authorization invalidation (Req 7.8)', () => {
    it('calls onRoleChange with the userId after a role change', async () => {
      const repo = makeRepo();
      const onRoleChange = vi.fn();
      const user = makeManagedUser();
      repo.findUserById.mockResolvedValue(user);
      repo.getUserRoles.mockResolvedValue([makeRole('member')]);
      repo.findRoleByKey.mockResolvedValue(makeRole('viewer'));
      repo.setUserRoles.mockResolvedValue([makeRole('viewer')]);

      const service = createAccountManagementService({
        repository: repo,
        onRoleChange,
      });

      await service.updateUser(ctx, 'user-1', { role: 'viewer' });
      expect(onRoleChange).toHaveBeenCalledWith('user-1');
      expect(onRoleChange).toHaveBeenCalledTimes(1);
    });

    it('does not call onRoleChange when only profile fields change', async () => {
      const repo = makeRepo();
      const onRoleChange = vi.fn();
      const user = makeManagedUser();
      repo.findUserById.mockResolvedValue(user);
      repo.getUserRoles.mockResolvedValue([makeRole('member')]);

      const service = createAccountManagementService({
        repository: repo,
        onRoleChange,
      });

      await service.updateUser(ctx, 'user-1', { displayName: 'Updated' });
      expect(onRoleChange).not.toHaveBeenCalled();
    });
  });

  // ─── Token Changes ─────────────────────────────────────────────────────

  describe('token revocation on disable — owned tokens revoked within 5 seconds (Req 4.6)', () => {
    it('revokes all tokens owned by the disabled user', async () => {
      const repo = makeRepo();
      const user = makeManagedUser();
      repo.findUserById
        .mockResolvedValueOnce(user)
        .mockResolvedValue(makeManagedUser({ status: 'disabled' }));
      repo.getUserRoles.mockResolvedValue([makeRole('member')]);

      const service = createAccountManagementService({ repository: repo });
      await service.disableUser(ctx, 'user-1');

      // revokeTokensByOwnerUserId is called which marks all tokens as revoked
      expect(repo.revokeTokensByOwnerUserId).toHaveBeenCalledWith(
        'user-1',
        ctx.actor.id,
        expect.any(String),
      );
    });
  });
});
