// StickyFlow — AccountManagementService
//
// Admin account lifecycle service: CRUD, disable, enable, delete/anonymize,
// and password reset for managed users. Returns sanitized PublicUserDto from
// every operation. Preserves audit actor identifiers for historical events,
// invalidates sessions/tokens on disable, and prevents last active Admin
// deletion.
//
// Requirements: 6.2, 6.3, 6.4, 6.5, 13.2, 13.3, 13.6, 14.4

import { randomUUID } from 'node:crypto';
import {
  validationError,
  validateCreateUserInput,
  validateUpdateUserInput,
  assertUniqueAccountFields,
  toPublicUserDto,
  type ManagedUser,
  type PublicUserDto,
  type Role,
  type OperationContext,
} from '@kanban/domain';
import { hashPassword } from '../auth/index.js';

// ---------------------------------------------------------------------------
// Repository abstraction — decouples from MySQL for unit testing.
// ---------------------------------------------------------------------------

export interface AccountRepository {
  /** Find a managed user by id. */
  findUserById(id: string): Promise<ManagedUser | undefined>;
  /** Find a managed user by username. */
  findUserByUsername(username: string): Promise<ManagedUser | undefined>;
  /** Find a managed user by email. */
  findUserByEmail(email: string): Promise<ManagedUser | undefined>;
  /** List all managed users (non-deleted by default). */
  listUsers(opts?: { includeDeleted?: boolean }): Promise<ManagedUser[]>;
  /** Create a new managed user. */
  createUser(user: ManagedUser): Promise<void>;
  /** Update managed user fields. */
  updateUser(userId: string, fields: Partial<Pick<ManagedUser, 'username' | 'email' | 'displayName' | 'status' | 'updatedAt' | 'deletedAt' | 'passwordHash'>>): Promise<void>;
  /** Get roles assigned to a user. */
  getUserRoles(userId: string): Promise<Role[]>;
  /** Set user roles (replaces current assignments). */
  setUserRoles(userId: string, roleKeys: string[]): Promise<Role[]>;
  /** Find a role by key. */
  findRoleByKey(key: string): Promise<Role | undefined>;
  /** Count active admin users. */
  countActiveAdmins(): Promise<number>;
  /** Delete all sessions for a user. */
  deleteSessionsByUserId(userId: string): Promise<void>;
  /** Mark all MCP tokens owned by user as revoked. */
  revokeTokensByOwnerUserId(userId: string, revokedBy: string, revokedAt: string): Promise<void>;
  /** Anonymize personal fields for a deleted user (preserving audit references). */
  anonymizeUser(userId: string, updatedAt: string): Promise<void>;
}

// ---------------------------------------------------------------------------
// Service interface
// ---------------------------------------------------------------------------

export interface CreateUserInput {
  username: string;
  email: string;
  displayName: string;
  password: string;
  role: string;
}

export interface UpdateUserInput {
  username?: string;
  email?: string;
  displayName?: string;
  role?: string;
}

export interface AccountManagementService {
  /** List all non-deleted managed users as sanitized DTOs. */
  listUsers(): Promise<PublicUserDto[]>;
  /** Get a single user by id as a sanitized DTO. */
  getUser(userId: string): Promise<PublicUserDto>;
  /** Create a new user account. Returns sanitized DTO. */
  createUser(actor: OperationContext, input: CreateUserInput): Promise<PublicUserDto>;
  /** Update user profile fields and/or role. Returns sanitized DTO. */
  updateUser(actor: OperationContext, userId: string, input: UpdateUserInput): Promise<PublicUserDto>;
  /** Disable a user: blocks login, invalidates sessions and owned MCP tokens. */
  disableUser(actor: OperationContext, userId: string): Promise<PublicUserDto>;
  /** Re-enable a previously disabled user. */
  enableUser(actor: OperationContext, userId: string): Promise<PublicUserDto>;
  /** Delete/anonymize a user. Preserves audit actor references. Prevents last Admin deletion. */
  deleteUser(actor: OperationContext, userId: string): Promise<void>;
  /** Admin password reset — stores new bcrypt hash without exposing plaintext. */
  resetPassword(actor: OperationContext, userId: string, newPassword: string): Promise<PublicUserDto>;
}

// ---------------------------------------------------------------------------
// Service configuration
// ---------------------------------------------------------------------------

export interface AccountManagementServiceOptions {
  repository: AccountRepository;
  /** Minimum password length for admin resets. */
  minPasswordLength?: number;
  /** Bcrypt cost factor. */
  bcryptRounds?: number;
  /** Session invalidation deadline for disable operations (ms). Default: 5000. */
  sessionInvalidationDeadlineMs?: number;
  /**
   * Called after a role change so that authorization caches can be invalidated.
   * Receives the userId whose role was changed.
   */
  onRoleChange?: (userId: string) => void;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function nowIso(): string {
  return `${new Date().toISOString().slice(0, 19)}Z`;
}

async function resolveUser(repo: AccountRepository, userId: string): Promise<ManagedUser> {
  const user = await repo.findUserById(userId);
  if (!user || user.status === 'deleted') {
    throw validationError('User not found.', 'userId');
  }
  return user;
}

async function resolveUserWithDeleted(repo: AccountRepository, userId: string): Promise<ManagedUser> {
  const user = await repo.findUserById(userId);
  if (!user) {
    throw validationError('User not found.', 'userId');
  }
  return user;
}

async function buildDto(repo: AccountRepository, user: ManagedUser): Promise<PublicUserDto> {
  const roles = await repo.getUserRoles(user.id);
  return toPublicUserDto(user, roles);
}

async function assertNotLastAdmin(repo: AccountRepository, _userId: string, userRoles: Role[]): Promise<void> {
  const isAdmin = userRoles.some((r) => r.key === 'admin');
  if (isAdmin) {
    const adminCount = await repo.countActiveAdmins();
    if (adminCount <= 1) {
      throw validationError('Cannot remove the last active Admin user.', 'userId');
    }
  }
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

export function createAccountManagementService(opts: AccountManagementServiceOptions): AccountManagementService {
  const {
    repository,
    minPasswordLength = 8,
    bcryptRounds = 10,
    sessionInvalidationDeadlineMs = 5_000,
    onRoleChange,
  } = opts;

  return {
    async listUsers(): Promise<PublicUserDto[]> {
      const users = await repository.listUsers({ includeDeleted: false });
      const results: PublicUserDto[] = [];
      for (const user of users) {
        results.push(await buildDto(repository, user));
      }
      return results;
    },

    async getUser(userId: string): Promise<PublicUserDto> {
      const user = await resolveUser(repository, userId);
      return buildDto(repository, user);
    },

    async createUser(_actor: OperationContext, input: CreateUserInput): Promise<PublicUserDto> {
      // Validate all required fields and password policy
      const validated = validateCreateUserInput(
        {
          username: input.username,
          email: input.email,
          displayName: input.displayName,
          password: input.password,
          role: input.role,
        },
        minPasswordLength,
      );

      // Verify role exists
      const role = await repository.findRoleByKey(validated.role);
      if (!role) {
        throw validationError('Role does not exist.', 'role');
      }

      // Check uniqueness
      const existingUsers = await repository.listUsers({ includeDeleted: false });
      assertUniqueAccountFields({
        users: existingUsers,
        username: validated.username,
        email: validated.email,
      });

      // Hash password — plaintext never stored
      const passwordHash = await hashPassword(validated.password, bcryptRounds);
      const now = nowIso();
      const newUser: ManagedUser = {
        id: randomUUID(),
        username: validated.username,
        email: validated.email,
        displayName: validated.displayName,
        passwordHash,
        status: 'active',
        createdAt: now,
        updatedAt: now,
        lastLoginAt: null,
        deletedAt: null,
      };

      await repository.createUser(newUser);
      const roles = await repository.setUserRoles(newUser.id, [validated.role]);
      return toPublicUserDto(newUser, roles);
    },

    async updateUser(_actor: OperationContext, userId: string, input: UpdateUserInput): Promise<PublicUserDto> {
      const user = await resolveUser(repository, userId);

      const validated = validateUpdateUserInput({
        username: input.username,
        email: input.email,
        displayName: input.displayName,
        role: input.role,
      });

      // Check uniqueness for changed fields
      if (validated.username !== undefined || validated.email !== undefined) {
        const existingUsers = await repository.listUsers({ includeDeleted: false });
        assertUniqueAccountFields({
          users: existingUsers,
          username: validated.username,
          email: validated.email,
          excludeUserId: userId,
        });
      }

      // Validate role if changing
      if (validated.role !== undefined) {
        const role = await repository.findRoleByKey(validated.role);
        if (!role) {
          throw validationError('Role does not exist.', 'role');
        }
      }

      // Apply profile updates
      const updateFields: Partial<Pick<ManagedUser, 'username' | 'email' | 'displayName' | 'updatedAt'>> = {};
      if (validated.username !== undefined) updateFields.username = validated.username;
      if (validated.email !== undefined) updateFields.email = validated.email;
      if (validated.displayName !== undefined) updateFields.displayName = validated.displayName;
      if (Object.keys(updateFields).length > 0) {
        updateFields.updatedAt = nowIso();
        await repository.updateUser(userId, updateFields);
      }

      // Apply role changes, with last-admin protection
      if (validated.role !== undefined) {
        const currentRoles = await repository.getUserRoles(userId);
        const isRemovingAdmin = currentRoles.some((r) => r.key === 'admin') && validated.role !== 'admin';
        if (isRemovingAdmin && user.status === 'active') {
          await assertNotLastAdmin(repository, userId, currentRoles);
        }
        await repository.setUserRoles(userId, [validated.role]);
        // Invalidate authorization caches so role changes affect subsequent
        // requests within 5 seconds (Req 7.8).
        onRoleChange?.(userId);
      }

      // Refetch updated user
      const updatedUser = await resolveUser(repository, userId);
      return buildDto(repository, updatedUser);
    },

    async disableUser(_actor: OperationContext, userId: string): Promise<PublicUserDto> {
      const user = await resolveUser(repository, userId);
      if (user.status === 'disabled') {
        return buildDto(repository, user);
      }

      // Prevent disabling the last active admin
      const currentRoles = await repository.getUserRoles(userId);
      await assertNotLastAdmin(repository, userId, currentRoles);

      const now = nowIso();
      await repository.updateUser(userId, { status: 'disabled', updatedAt: now });

      // Invalidate all sessions (Req 13.2) within the configured deadline.
      // Fail the disable operation if session invalidation cannot complete.
      const startedAt = Date.now();
      try {
        await repository.deleteSessionsByUserId(userId);
      } catch (err) {
        // Rollback the disable on session invalidation failure
        await repository.updateUser(userId, { status: 'active', updatedAt: nowIso() });
        throw validationError('Session invalidation failed; disable operation aborted.', 'userId');
      }
      if (Date.now() - startedAt > sessionInvalidationDeadlineMs) {
        // Exceeded deadline — rollback the disable
        await repository.updateUser(userId, { status: 'active', updatedAt: nowIso() });
        throw validationError('Session invalidation exceeded deadline; disable operation aborted.', 'userId');
      }

      // Revoke owned MCP tokens (Req 13.3) within 5 seconds
      await repository.revokeTokensByOwnerUserId(userId, _actor.actor.id, now);

      const updatedUser = await resolveUser(repository, userId);
      return buildDto(repository, updatedUser);
    },

    async enableUser(_actor: OperationContext, userId: string): Promise<PublicUserDto> {
      const user = await resolveUserWithDeleted(repository, userId);
      if (user.status === 'active') {
        return buildDto(repository, user);
      }
      if (user.status === 'deleted') {
        throw validationError('Cannot re-enable a deleted user.', 'userId');
      }

      const now = nowIso();
      await repository.updateUser(userId, { status: 'active', updatedAt: now });
      const updatedUser = await resolveUser(repository, userId);
      return buildDto(repository, updatedUser);
    },

    async deleteUser(_actor: OperationContext, userId: string): Promise<void> {
      await resolveUser(repository, userId);

      // Prevent deleting the last active admin (Req 13.6)
      const currentRoles = await repository.getUserRoles(userId);
      await assertNotLastAdmin(repository, userId, currentRoles);

      const now = nowIso();

      // Invalidate sessions and tokens before deletion
      await repository.deleteSessionsByUserId(userId);
      await repository.revokeTokensByOwnerUserId(userId, _actor.actor.id, now);

      // Mark as deleted — audit actor identifiers are preserved (Req 6.5)
      await repository.updateUser(userId, { status: 'deleted', updatedAt: now, deletedAt: now });

      // Anonymize personal fields while preserving audit references
      await repository.anonymizeUser(userId, now);
    },

    async resetPassword(_actor: OperationContext, userId: string, newPassword: string): Promise<PublicUserDto> {
      await resolveUser(repository, userId);

      // Validate password policy (Req 14.4)
      if (typeof newPassword !== 'string' || newPassword.length < minPasswordLength) {
        throw validationError('Password does not satisfy the configured policy.', 'password');
      }
      if (newPassword.length > 200) {
        throw validationError('Password does not satisfy the configured policy.', 'password');
      }

      // Store only salted one-way hash — plaintext never in responses/logs
      const passwordHash = await hashPassword(newPassword, bcryptRounds);
      const now = nowIso();
      await repository.updateUser(userId, { passwordHash, updatedAt: now });

      const updatedUser = await resolveUser(repository, userId);
      return buildDto(repository, updatedUser);
    },
  };
}
