// Feature: hosted-team-mcp-account-management, Property 14: Last active admin cannot be removed
//
// Property statement (design.md → Property 14):
//   For any role edit or user deletion operation, if applying the operation
//   would leave zero active Admin users, the Account Management API SHALL
//   reject the operation and preserve the affected user and role assignments.
//
// Validates: Requirements 7.7, 13.6
//
// Strategy: use fast-check to generate team configurations with exactly one
// active admin (last admin scenario) plus varying numbers of non-admin users.
// Then attempt deleteUser, disableUser, and updateUser (role change away from
// admin) on the last admin and verify that all operations are rejected and
// user/role state remains unchanged.

import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { AppError } from '@kanban/domain';
import type { ManagedUser, Role, OperationContext } from '@kanban/domain';
import {
  createAccountManagementService,
  type AccountRepository,
  type AccountManagementService,
} from '../management/accountManagementService.js';

// ---------------------------------------------------------------------------
// In-memory repository for property testing
// ---------------------------------------------------------------------------

function createInMemoryAccountRepo(): AccountRepository & { users: Map<string, ManagedUser>; userRoles: Map<string, Role[]> } {
  const users = new Map<string, ManagedUser>();
  const userRoles = new Map<string, Role[]>();

  const defaultRoles: Record<string, Role> = {
    admin: { id: 'role-admin', key: 'admin', name: 'Admin', description: '', editable: true },
    manager: { id: 'role-manager', key: 'manager', name: 'Manager', description: '', editable: true },
    member: { id: 'role-member', key: 'member', name: 'Member', description: '', editable: true },
    viewer: { id: 'role-viewer', key: 'viewer', name: 'Viewer', description: '', editable: true },
    agent: { id: 'role-agent', key: 'agent', name: 'Agent', description: '', editable: true },
  };

  return {
    users,
    userRoles,
    async findUserById(id) {
      return users.get(id);
    },
    async findUserByUsername(username) {
      for (const u of users.values()) {
        if (u.username === username) return u;
      }
      return undefined;
    },
    async findUserByEmail(email) {
      for (const u of users.values()) {
        if (u.email === email) return u;
      }
      return undefined;
    },
    async listUsers(_opts?) {
      return [...users.values()].filter((u) => u.status !== 'deleted');
    },
    async createUser(user) {
      users.set(user.id, { ...user });
    },
    async updateUser(userId, fields) {
      const u = users.get(userId);
      if (u) {
        Object.assign(u, fields);
        users.set(userId, u);
      }
    },
    async getUserRoles(userId) {
      return userRoles.get(userId) ?? [];
    },
    async setUserRoles(userId, roleKeys) {
      const roles = roleKeys.map((k) => defaultRoles[k] ?? { id: `role-${k}`, key: k, name: k, description: '', editable: true });
      userRoles.set(userId, roles);
      return roles;
    },
    async findRoleByKey(key) {
      return defaultRoles[key];
    },
    async countActiveAdmins() {
      let count = 0;
      for (const u of users.values()) {
        if (u.status === 'active') {
          const roles = userRoles.get(u.id) ?? [];
          if (roles.some((r) => r.key === 'admin')) count++;
        }
      }
      return count;
    },
    async deleteSessionsByUserId() {},
    async revokeTokensByOwnerUserId() {},
    async anonymizeUser() {},
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const NON_ADMIN_ROLES = ['manager', 'member', 'viewer', 'agent'] as const;

function makeAdminCtx(): OperationContext {
  return { actor: { id: 'admin-actor', displayName: 'Admin', type: 'user' }, origin: 'API' };
}

function makeManagedUser(id: string, username: string, email: string, status: 'active' | 'disabled' = 'active'): ManagedUser {
  return {
    id,
    username,
    email,
    displayName: username,
    passwordHash: '$2b$04$placeholder',
    status,
    createdAt: '2024-01-01T00:00:00Z',
    updatedAt: '2024-01-01T00:00:00Z',
    lastLoginAt: null,
    deletedAt: null,
  };
}

// ---------------------------------------------------------------------------
// Arbitraries
// ---------------------------------------------------------------------------

/** Generate a number of extra non-admin users (0 to 5). */
const extraUsersCountArb = fc.integer({ min: 0, max: 5 });

/** Non-admin role to assign to a last admin during role-change attempts. */
const nonAdminRoleArb = fc.constantFrom(...NON_ADMIN_ROLES);

/** Whether extra non-admin users have disabled status (mix of statuses). */
const extraUserStatusArb = fc.constantFrom('active', 'disabled') as fc.Arbitrary<'active' | 'disabled'>;

// ---------------------------------------------------------------------------
// Property 14 — Last active admin cannot be removed via deleteUser
// ---------------------------------------------------------------------------

describe('Property 14: Last active admin cannot be removed', () => {
  it('deleteUser rejects deletion when only one active admin exists', async () => {
    await fc.assert(
      fc.asyncProperty(
        extraUsersCountArb,
        fc.array(extraUserStatusArb, { minLength: 0, maxLength: 5 }),
        nonAdminRoleArb,
        async (extraCount, extraStatuses, nonAdminRole) => {
          const repo = createInMemoryAccountRepo();
          const service: AccountManagementService = createAccountManagementService({
            repository: repo,
            minPasswordLength: 8,
            bcryptRounds: 4,
          });

          // Seed the sole active admin
          const adminUser = makeManagedUser('admin-1', 'soloadmin', 'soloadmin@test.com', 'active');
          repo.users.set(adminUser.id, adminUser);
          repo.userRoles.set(adminUser.id, [{ id: 'role-admin', key: 'admin', name: 'Admin', description: '', editable: true }]);

          // Seed extra non-admin users
          const count = Math.min(extraCount, extraStatuses.length);
          for (let i = 0; i < count; i++) {
            const id = `user-extra-${i}`;
            const status = extraStatuses[i];
            const user = makeManagedUser(id, `extra${i}`, `extra${i}@test.com`, status);
            repo.users.set(id, user);
            repo.userRoles.set(id, [{ id: `role-${nonAdminRole}`, key: nonAdminRole, name: nonAdminRole, description: '', editable: true }]);
          }

          // Capture state before
          const adminBefore = { ...repo.users.get('admin-1')! };
          const rolesBefore = [...(repo.userRoles.get('admin-1') ?? [])];

          // Attempt to delete the last active admin — must be rejected
          let error: unknown;
          try {
            await service.deleteUser(makeAdminCtx(), 'admin-1');
          } catch (e) {
            error = e;
          }

          // Must throw validation error
          expect(error).toBeInstanceOf(AppError);
          expect((error as AppError).code).toBe('VALIDATION_ERROR');

          // User and role state must be preserved
          const adminAfter = repo.users.get('admin-1')!;
          expect(adminAfter.status).toBe(adminBefore.status);
          expect(adminAfter.username).toBe(adminBefore.username);
          expect(adminAfter.deletedAt).toBeNull();

          const rolesAfter = repo.userRoles.get('admin-1') ?? [];
          expect(rolesAfter.map((r) => r.key)).toEqual(rolesBefore.map((r) => r.key));
        },
      ),
      { numRuns: 100 },
    );
  });

  it('disableUser rejects disabling when only one active admin exists', async () => {
    await fc.assert(
      fc.asyncProperty(
        extraUsersCountArb,
        fc.array(extraUserStatusArb, { minLength: 0, maxLength: 5 }),
        nonAdminRoleArb,
        async (extraCount, extraStatuses, nonAdminRole) => {
          const repo = createInMemoryAccountRepo();
          const service: AccountManagementService = createAccountManagementService({
            repository: repo,
            minPasswordLength: 8,
            bcryptRounds: 4,
          });

          // Seed the sole active admin
          const adminUser = makeManagedUser('admin-1', 'soloadmin', 'soloadmin@test.com', 'active');
          repo.users.set(adminUser.id, adminUser);
          repo.userRoles.set(adminUser.id, [{ id: 'role-admin', key: 'admin', name: 'Admin', description: '', editable: true }]);

          // Seed extra non-admin users
          const count = Math.min(extraCount, extraStatuses.length);
          for (let i = 0; i < count; i++) {
            const id = `user-extra-${i}`;
            const status = extraStatuses[i];
            const user = makeManagedUser(id, `extra${i}`, `extra${i}@test.com`, status);
            repo.users.set(id, user);
            repo.userRoles.set(id, [{ id: `role-${nonAdminRole}`, key: nonAdminRole, name: nonAdminRole, description: '', editable: true }]);
          }

          // Capture state before
          const adminBefore = { ...repo.users.get('admin-1')! };

          // Attempt to disable the last active admin — must be rejected
          let error: unknown;
          try {
            await service.disableUser(makeAdminCtx(), 'admin-1');
          } catch (e) {
            error = e;
          }

          // Must throw validation error
          expect(error).toBeInstanceOf(AppError);
          expect((error as AppError).code).toBe('VALIDATION_ERROR');

          // User state must be preserved (still active)
          const adminAfter = repo.users.get('admin-1')!;
          expect(adminAfter.status).toBe(adminBefore.status);
          expect(adminAfter.status).toBe('active');
        },
      ),
      { numRuns: 100 },
    );
  });

  it('updateUser rejects role change away from admin when only one active admin exists', async () => {
    await fc.assert(
      fc.asyncProperty(
        extraUsersCountArb,
        fc.array(extraUserStatusArb, { minLength: 0, maxLength: 5 }),
        nonAdminRoleArb,
        async (extraCount, extraStatuses, targetRole) => {
          const repo = createInMemoryAccountRepo();
          const service: AccountManagementService = createAccountManagementService({
            repository: repo,
            minPasswordLength: 8,
            bcryptRounds: 4,
          });

          // Seed the sole active admin
          const adminUser = makeManagedUser('admin-1', 'soloadmin', 'soloadmin@test.com', 'active');
          repo.users.set(adminUser.id, adminUser);
          repo.userRoles.set(adminUser.id, [{ id: 'role-admin', key: 'admin', name: 'Admin', description: '', editable: true }]);

          // Seed extra non-admin users
          const count = Math.min(extraCount, extraStatuses.length);
          for (let i = 0; i < count; i++) {
            const id = `user-extra-${i}`;
            const status = extraStatuses[i];
            const user = makeManagedUser(id, `extra${i}`, `extra${i}@test.com`, status);
            repo.users.set(id, user);
            repo.userRoles.set(id, [{ id: `role-${targetRole}`, key: targetRole, name: targetRole, description: '', editable: true }]);
          }

          // Capture role state before
          const rolesBefore = [...(repo.userRoles.get('admin-1') ?? [])];

          // Attempt to change the last admin's role to a non-admin role — must be rejected
          let error: unknown;
          try {
            await service.updateUser(makeAdminCtx(), 'admin-1', { role: targetRole });
          } catch (e) {
            error = e;
          }

          // Must throw validation error
          expect(error).toBeInstanceOf(AppError);
          expect((error as AppError).code).toBe('VALIDATION_ERROR');

          // Role assignment must remain admin
          const rolesAfter = repo.userRoles.get('admin-1') ?? [];
          expect(rolesAfter.map((r) => r.key)).toEqual(rolesBefore.map((r) => r.key));
        },
      ),
      { numRuns: 100 },
    );
  });

  it('operations succeed when multiple active admins exist', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 2, max: 5 }),
        nonAdminRoleArb,
        fc.constantFrom('delete', 'disable', 'roleChange') as fc.Arbitrary<'delete' | 'disable' | 'roleChange'>,
        async (adminCount, targetRole, operation) => {
          const repo = createInMemoryAccountRepo();
          const service: AccountManagementService = createAccountManagementService({
            repository: repo,
            minPasswordLength: 8,
            bcryptRounds: 4,
          });

          // Seed multiple active admins
          for (let i = 0; i < adminCount; i++) {
            const id = `admin-${i}`;
            const user = makeManagedUser(id, `admin${i}`, `admin${i}@test.com`, 'active');
            repo.users.set(id, user);
            repo.userRoles.set(id, [{ id: 'role-admin', key: 'admin', name: 'Admin', description: '', editable: true }]);
          }

          // Target the first admin — operation should succeed since others remain
          const targetId = 'admin-0';
          let error: unknown;
          try {
            switch (operation) {
              case 'delete':
                await service.deleteUser(makeAdminCtx(), targetId);
                break;
              case 'disable':
                await service.disableUser(makeAdminCtx(), targetId);
                break;
              case 'roleChange':
                await service.updateUser(makeAdminCtx(), targetId, { role: targetRole });
                break;
            }
          } catch (e) {
            error = e;
          }

          // Should not throw a last-admin error
          if (error instanceof AppError) {
            expect(error.message).not.toContain('last active Admin');
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
