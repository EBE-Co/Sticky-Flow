// Feature: hosted-team-mcp-account-management, Property 10: Account API responses never expose password fields
//
// Property statement (design.md → Property 10):
//   For any valid user creation or update request, the Account Management API
//   SHALL persist the requested user data and SHALL return a user DTO that
//   contains no plaintext password and no password hash field.
//
// Validates: Requirements 6.2, 6.3
//
// Strategy: drive the real `createAccountManagementService` against an
// in-memory AccountRepository. fast-check generates arbitrary valid user
// creation and update inputs. For each operation the returned PublicUserDto is
// checked to never contain `password`, `passwordHash`, or any bcrypt-like
// string value among its enumerable properties.

import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import type { ManagedUser, Role, OperationContext } from '@kanban/domain';
import {
  createAccountManagementService,
  type AccountRepository,
  type AccountManagementService,
} from './accountManagementService.js';

// ---------------------------------------------------------------------------
// In-memory repository for property testing
// ---------------------------------------------------------------------------

function createInMemoryAccountRepo(): AccountRepository & { users: Map<string, ManagedUser> } {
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

const ROLE_KEYS = ['admin', 'manager', 'member', 'viewer', 'agent'] as const;

function makeAdminCtx(): OperationContext {
  return { actor: { id: 'admin-actor', displayName: 'Admin', type: 'user' }, origin: 'API' };
}

/**
 * Assert that a returned DTO object never contains password-related fields
 * and no property value looks like a bcrypt hash or the original plaintext password.
 */
function assertNoPasswordExposure(dto: Record<string, unknown>, originalPassword: string): void {
  // Field names that must be absent
  expect(dto).not.toHaveProperty('passwordHash');
  expect(dto).not.toHaveProperty('password');
  expect(dto).not.toHaveProperty('password_hash');
  expect(dto).not.toHaveProperty('hash');

  // No value in the DTO should be the plaintext password or look like a bcrypt hash
  for (const [_key, value] of Object.entries(dto)) {
    if (typeof value === 'string') {
      // Must not be a bcrypt hash
      expect(value).not.toMatch(/^\$2[aby]?\$\d+\$/);
      // Must not be the original plaintext password (unless it happens to equal
      // a legitimate field like username or email — which is extremely unlikely
      // with generated inputs but we check specifically for the password field)
      if (_key !== 'username' && _key !== 'email' && _key !== 'displayName' && _key !== 'id') {
        expect(value).not.toBe(originalPassword);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Arbitraries
// ---------------------------------------------------------------------------

/** Valid username: 1-20 alphanumeric chars (avoids validation edge cases). */
const usernameArb = fc.stringMatching(/^[a-z][a-z0-9]{0,19}$/).filter((s) => s.length >= 1);

/** Valid email: simple pattern that passes basic validation. */
const emailArb = fc.tuple(
  fc.stringMatching(/^[a-z][a-z0-9]{0,9}$/),
  fc.stringMatching(/^[a-z][a-z0-9]{0,5}$/),
  fc.constantFrom('com', 'org', 'net', 'io'),
).map(([local, domain, tld]) => `${local}@${domain}.${tld}`);

/** Valid display name. */
const displayNameArb = fc.string({ minLength: 1, maxLength: 30 }).filter((s) => s.trim().length > 0);

/** Valid password: at least 8 chars. */
const passwordArb = fc.string({ minLength: 8, maxLength: 64 }).filter((s) => s.length >= 8);

/** A role key from known defaults. */
const roleKeyArb = fc.constantFrom(...ROLE_KEYS);

// ---------------------------------------------------------------------------
// Property 10 — create user response sanitization
// ---------------------------------------------------------------------------

describe('Property 10: Account API responses never expose password fields', () => {
  it('createUser returns a DTO that never contains password or passwordHash', async () => {
    await fc.assert(
      fc.asyncProperty(
        usernameArb,
        emailArb,
        displayNameArb,
        passwordArb,
        roleKeyArb,
        async (username, email, displayName, password, role) => {
          const repo = createInMemoryAccountRepo();
          const service: AccountManagementService = createAccountManagementService({
            repository: repo,
            minPasswordLength: 8,
            bcryptRounds: 4, // fast for testing
          });

          const dto = await service.createUser(makeAdminCtx(), {
            username,
            email,
            displayName,
            password,
            role,
          });

          // The DTO must never expose password fields
          assertNoPasswordExposure(dto as unknown as Record<string, unknown>, password);

          // The persisted user in the repo DOES have a passwordHash (data was stored)
          const storedUser = [...repo.users.values()][0];
          expect(storedUser).toBeDefined();
          expect(storedUser!.passwordHash).toBeDefined();
          expect(storedUser!.passwordHash).not.toBe(password);
          expect(storedUser!.passwordHash).toMatch(/^\$2[aby]?\$\d+\$/);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('updateUser returns a DTO that never contains password or passwordHash', async () => {
    await fc.assert(
      fc.asyncProperty(
        usernameArb,
        emailArb,
        displayNameArb,
        passwordArb,
        roleKeyArb,
        displayNameArb,
        async (username, email, displayName, password, role, newDisplayName) => {
          const repo = createInMemoryAccountRepo();
          const service: AccountManagementService = createAccountManagementService({
            repository: repo,
            minPasswordLength: 8,
            bcryptRounds: 4,
          });

          // First create a user
          const created = await service.createUser(makeAdminCtx(), {
            username,
            email,
            displayName,
            password,
            role,
          });

          // Now update the user
          const updated = await service.updateUser(makeAdminCtx(), created.id, {
            displayName: newDisplayName,
          });

          // The updated DTO must never expose password fields
          assertNoPasswordExposure(updated as unknown as Record<string, unknown>, password);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('resetPassword returns a DTO that never contains password or passwordHash', async () => {
    await fc.assert(
      fc.asyncProperty(
        usernameArb,
        emailArb,
        displayNameArb,
        passwordArb,
        roleKeyArb,
        passwordArb,
        async (username, email, displayName, password, role, newPassword) => {
          const repo = createInMemoryAccountRepo();
          const service: AccountManagementService = createAccountManagementService({
            repository: repo,
            minPasswordLength: 8,
            bcryptRounds: 4,
          });

          // Create a user
          const created = await service.createUser(makeAdminCtx(), {
            username,
            email,
            displayName,
            password,
            role,
          });

          // Reset password
          const dto = await service.resetPassword(makeAdminCtx(), created.id, newPassword);

          // The DTO from resetPassword must never expose password fields
          assertNoPasswordExposure(dto as unknown as Record<string, unknown>, newPassword);
          assertNoPasswordExposure(dto as unknown as Record<string, unknown>, password);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('listUsers returns DTOs that never contain password or passwordHash', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.tuple(usernameArb, emailArb, displayNameArb, passwordArb, roleKeyArb),
          { minLength: 1, maxLength: 5 },
        ),
        async (userInputs) => {
          // Ensure unique usernames and emails
          const seenUsernames = new Set<string>();
          const seenEmails = new Set<string>();
          const uniqueInputs = userInputs.filter(([u, e]) => {
            if (seenUsernames.has(u) || seenEmails.has(e)) return false;
            seenUsernames.add(u);
            seenEmails.add(e);
            return true;
          });
          if (uniqueInputs.length === 0) return;

          const repo = createInMemoryAccountRepo();
          const service: AccountManagementService = createAccountManagementService({
            repository: repo,
            minPasswordLength: 8,
            bcryptRounds: 4,
          });

          // Create multiple users
          const passwords: string[] = [];
          for (const [username, email, displayName, password, role] of uniqueInputs) {
            await service.createUser(makeAdminCtx(), { username, email, displayName, password, role });
            passwords.push(password);
          }

          // List all users and check none expose password fields
          const dtos = await service.listUsers();
          for (const dto of dtos) {
            for (const pw of passwords) {
              assertNoPasswordExposure(dto as unknown as Record<string, unknown>, pw);
            }
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
