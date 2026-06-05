import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AppError, ErrorCode } from '@kanban/domain';
import type { ManagedUser, Role, OperationContext } from '@kanban/domain';
import {
  createAccountManagementService,
  type AccountRepository,
  type AccountManagementService,
} from './accountManagementService.js';

// ---------------------------------------------------------------------------
// Mock repository
// ---------------------------------------------------------------------------

function makeManagedUser(overrides: Partial<ManagedUser> = {}): ManagedUser {
  return {
    id: 'user-1',
    username: 'alice',
    email: 'alice@example.com',
    displayName: 'Alice',
    passwordHash: '$2b$10$hashed',
    status: 'active',
    createdAt: '2024-01-01T00:00:00Z',
    updatedAt: '2024-01-01T00:00:00Z',
    lastLoginAt: null,
    deletedAt: null,
    ...overrides,
  };
}

function makeRole(key: string, id?: string): Role {
  return { id: id ?? `role-${key}`, key, name: key, description: '', editable: true };
}

function makeAdminCtx(): OperationContext {
  return { actor: { id: 'admin-1', displayName: 'Admin', type: 'user' }, origin: 'API' };
}

interface MockRepo extends AccountRepository {
  findUserById: ReturnType<typeof vi.fn>;
  findUserByUsername: ReturnType<typeof vi.fn>;
  findUserByEmail: ReturnType<typeof vi.fn>;
  listUsers: ReturnType<typeof vi.fn>;
  createUser: ReturnType<typeof vi.fn>;
  updateUser: ReturnType<typeof vi.fn>;
  getUserRoles: ReturnType<typeof vi.fn>;
  setUserRoles: ReturnType<typeof vi.fn>;
  findRoleByKey: ReturnType<typeof vi.fn>;
  countActiveAdmins: ReturnType<typeof vi.fn>;
  deleteSessionsByUserId: ReturnType<typeof vi.fn>;
  revokeTokensByOwnerUserId: ReturnType<typeof vi.fn>;
  anonymizeUser: ReturnType<typeof vi.fn>;
}

function makeRepo(): MockRepo {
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

describe('AccountManagementService', () => {
  let repo: MockRepo;
  let service: AccountManagementService;
  const ctx = makeAdminCtx();

  beforeEach(() => {
    repo = makeRepo();
    service = createAccountManagementService({ repository: repo, minPasswordLength: 8 });
  });

  // -------------------------------------------------------------------------
  // listUsers
  // -------------------------------------------------------------------------
  describe('listUsers', () => {
    it('returns sanitized DTOs without passwordHash', async () => {
      const user = makeManagedUser();
      repo.listUsers.mockResolvedValue([user]);
      repo.getUserRoles.mockResolvedValue([makeRole('member')]);

      const result = await service.listUsers();
      expect(result).toHaveLength(1);
      expect(result[0]).not.toHaveProperty('passwordHash');
      expect(result[0]).not.toHaveProperty('password');
      expect(result[0].username).toBe('alice');
      expect(result[0].roles).toHaveLength(1);
    });
  });

  // -------------------------------------------------------------------------
  // getUser
  // -------------------------------------------------------------------------
  describe('getUser', () => {
    it('returns sanitized DTO for existing active user', async () => {
      repo.findUserById.mockResolvedValue(makeManagedUser());
      repo.getUserRoles.mockResolvedValue([makeRole('admin')]);

      const dto = await service.getUser('user-1');
      expect(dto.id).toBe('user-1');
      expect(dto.roles[0].key).toBe('admin');
      expect(dto).not.toHaveProperty('passwordHash');
    });

    it('throws for non-existent user', async () => {
      repo.findUserById.mockResolvedValue(undefined);
      await expect(service.getUser('no-user')).rejects.toThrow(AppError);
    });

    it('throws for deleted user', async () => {
      repo.findUserById.mockResolvedValue(makeManagedUser({ status: 'deleted' }));
      await expect(service.getUser('user-1')).rejects.toThrow(AppError);
    });
  });

  // -------------------------------------------------------------------------
  // createUser
  // -------------------------------------------------------------------------
  describe('createUser', () => {
    it('creates a user and returns sanitized DTO', async () => {
      repo.findRoleByKey.mockResolvedValue(makeRole('member'));
      repo.listUsers.mockResolvedValue([]);
      repo.setUserRoles.mockResolvedValue([makeRole('member')]);

      const dto = await service.createUser(ctx, {
        username: 'bob',
        email: 'bob@example.com',
        displayName: 'Bob',
        password: 'securepass',
        role: 'member',
      });

      expect(dto.username).toBe('bob');
      expect(dto.email).toBe('bob@example.com');
      expect(dto).not.toHaveProperty('passwordHash');
      expect(dto).not.toHaveProperty('password');
      expect(repo.createUser).toHaveBeenCalledTimes(1);
      // Verify stored user has a hashed password
      const storedUser = repo.createUser.mock.calls[0][0] as ManagedUser;
      expect(storedUser.passwordHash).toMatch(/^\$2[aby]?\$/);
    });

    it('rejects duplicate username', async () => {
      repo.findRoleByKey.mockResolvedValue(makeRole('member'));
      repo.listUsers.mockResolvedValue([makeManagedUser({ username: 'bob' })]);

      await expect(service.createUser(ctx, {
        username: 'bob',
        email: 'new@example.com',
        displayName: 'Bob',
        password: 'securepass',
        role: 'member',
      })).rejects.toMatchObject({ code: ErrorCode.DUPLICATE_NAME });
    });

    it('rejects duplicate email', async () => {
      repo.findRoleByKey.mockResolvedValue(makeRole('member'));
      repo.listUsers.mockResolvedValue([makeManagedUser({ email: 'dup@example.com' })]);

      await expect(service.createUser(ctx, {
        username: 'unique',
        email: 'dup@example.com',
        displayName: 'Bob',
        password: 'securepass',
        role: 'member',
      })).rejects.toMatchObject({ code: ErrorCode.DUPLICATE_NAME });
    });

    it('rejects short password', async () => {
      repo.findRoleByKey.mockResolvedValue(makeRole('member'));
      repo.listUsers.mockResolvedValue([]);

      await expect(service.createUser(ctx, {
        username: 'bob',
        email: 'bob@example.com',
        displayName: 'Bob',
        password: 'short',
        role: 'member',
      })).rejects.toMatchObject({ code: ErrorCode.VALIDATION_ERROR, field: 'password' });
    });

    it('rejects missing fields', async () => {
      await expect(service.createUser(ctx, {
        username: '',
        email: 'bob@example.com',
        displayName: 'Bob',
        password: 'securepass',
        role: 'member',
      })).rejects.toMatchObject({ code: ErrorCode.VALIDATION_ERROR, field: 'username' });
    });

    it('rejects non-existent role', async () => {
      repo.findRoleByKey.mockResolvedValue(undefined);
      repo.listUsers.mockResolvedValue([]);

      await expect(service.createUser(ctx, {
        username: 'bob',
        email: 'bob@example.com',
        displayName: 'Bob',
        password: 'securepass',
        role: 'nonexistent',
      })).rejects.toMatchObject({ code: ErrorCode.VALIDATION_ERROR, field: 'role' });
    });
  });

  // -------------------------------------------------------------------------
  // updateUser
  // -------------------------------------------------------------------------
  describe('updateUser', () => {
    it('updates profile fields and returns sanitized DTO', async () => {
      const user = makeManagedUser();
      repo.findUserById.mockResolvedValue(user);
      repo.listUsers.mockResolvedValue([user]);
      repo.getUserRoles.mockResolvedValue([makeRole('member')]);

      const dto = await service.updateUser(ctx, 'user-1', { displayName: 'Alice Updated' });
      expect(dto).not.toHaveProperty('passwordHash');
      expect(repo.updateUser).toHaveBeenCalledWith('user-1', expect.objectContaining({ displayName: 'Alice Updated' }));
    });

    it('prevents removing admin role from last admin', async () => {
      const user = makeManagedUser();
      repo.findUserById.mockResolvedValue(user);
      repo.getUserRoles.mockResolvedValue([makeRole('admin')]);
      repo.countActiveAdmins.mockResolvedValue(1);
      repo.findRoleByKey.mockResolvedValue(makeRole('member'));

      await expect(service.updateUser(ctx, 'user-1', { role: 'member' }))
        .rejects.toMatchObject({ code: ErrorCode.VALIDATION_ERROR });
    });

    it('allows changing role when multiple admins exist', async () => {
      const user = makeManagedUser();
      repo.findUserById.mockResolvedValue(user);
      repo.getUserRoles.mockResolvedValue([makeRole('admin')]);
      repo.countActiveAdmins.mockResolvedValue(3);
      repo.findRoleByKey.mockResolvedValue(makeRole('member'));
      repo.setUserRoles.mockResolvedValue([makeRole('member')]);

      const dto = await service.updateUser(ctx, 'user-1', { role: 'member' });
      expect(dto).not.toHaveProperty('passwordHash');
      expect(repo.setUserRoles).toHaveBeenCalledWith('user-1', ['member']);
    });

    it('calls onRoleChange after a role change so authorization caches are invalidated (Req 7.8)', async () => {
      const onRoleChange = vi.fn();
      const svcWithHook = createAccountManagementService({
        repository: repo,
        minPasswordLength: 8,
        onRoleChange,
      });
      const user = makeManagedUser();
      repo.findUserById.mockResolvedValue(user);
      repo.getUserRoles.mockResolvedValue([makeRole('member')]);
      repo.findRoleByKey.mockResolvedValue(makeRole('viewer'));
      repo.setUserRoles.mockResolvedValue([makeRole('viewer')]);

      await svcWithHook.updateUser(ctx, 'user-1', { role: 'viewer' });
      expect(onRoleChange).toHaveBeenCalledWith('user-1');
    });

    it('does not call onRoleChange if role is not changed', async () => {
      const onRoleChange = vi.fn();
      const svcWithHook = createAccountManagementService({
        repository: repo,
        minPasswordLength: 8,
        onRoleChange,
      });
      const user = makeManagedUser();
      repo.findUserById.mockResolvedValue(user);
      repo.getUserRoles.mockResolvedValue([makeRole('member')]);

      await svcWithHook.updateUser(ctx, 'user-1', { displayName: 'Updated' });
      expect(onRoleChange).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // disableUser
  // -------------------------------------------------------------------------
  describe('disableUser', () => {
    it('disables user, invalidates sessions and revokes tokens', async () => {
      const user = makeManagedUser();
      repo.findUserById.mockResolvedValue(user);
      repo.getUserRoles.mockResolvedValue([makeRole('member')]);

      // After disable, findUserById returns disabled user
      repo.findUserById.mockResolvedValueOnce(user).mockResolvedValue(makeManagedUser({ status: 'disabled' }));

      const dto = await service.disableUser(ctx, 'user-1');
      expect(dto.status).toBe('disabled');
      expect(repo.deleteSessionsByUserId).toHaveBeenCalledWith('user-1');
      expect(repo.revokeTokensByOwnerUserId).toHaveBeenCalledWith('user-1', 'admin-1', expect.any(String));
    });

    it('fails the disable operation if session invalidation throws (Req 13.2)', async () => {
      const user = makeManagedUser();
      repo.findUserById.mockResolvedValue(user);
      repo.getUserRoles.mockResolvedValue([makeRole('member')]);
      repo.deleteSessionsByUserId.mockRejectedValueOnce(new Error('DB unreachable'));

      await expect(service.disableUser(ctx, 'user-1'))
        .rejects.toMatchObject({ code: ErrorCode.VALIDATION_ERROR });
      // Should rollback the status to active
      expect(repo.updateUser).toHaveBeenCalledWith('user-1', expect.objectContaining({ status: 'active' }));
    });

    it('prevents disabling the last active admin', async () => {
      const user = makeManagedUser();
      repo.findUserById.mockResolvedValue(user);
      repo.getUserRoles.mockResolvedValue([makeRole('admin')]);
      repo.countActiveAdmins.mockResolvedValue(1);

      await expect(service.disableUser(ctx, 'user-1'))
        .rejects.toMatchObject({ code: ErrorCode.VALIDATION_ERROR });
    });

    it('returns DTO without change if already disabled', async () => {
      const user = makeManagedUser({ status: 'disabled' });
      repo.findUserById.mockResolvedValue(user);
      repo.getUserRoles.mockResolvedValue([makeRole('member')]);

      const dto = await service.disableUser(ctx, 'user-1');
      expect(dto.status).toBe('disabled');
      expect(repo.updateUser).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // enableUser
  // -------------------------------------------------------------------------
  describe('enableUser', () => {
    it('re-enables a disabled user', async () => {
      const user = makeManagedUser({ status: 'disabled' });
      repo.findUserById
        .mockResolvedValueOnce(user) // initial fetch (resolveUserWithDeleted)
        .mockResolvedValue(makeManagedUser({ status: 'active' })); // after update
      repo.getUserRoles.mockResolvedValue([makeRole('member')]);

      const dto = await service.enableUser(ctx, 'user-1');
      expect(dto.status).toBe('active');
      expect(repo.updateUser).toHaveBeenCalledWith('user-1', expect.objectContaining({ status: 'active' }));
    });

    it('rejects re-enabling a deleted user', async () => {
      repo.findUserById.mockResolvedValue(makeManagedUser({ status: 'deleted' }));

      await expect(service.enableUser(ctx, 'user-1'))
        .rejects.toMatchObject({ code: ErrorCode.VALIDATION_ERROR });
    });

    it('returns DTO without change if already active', async () => {
      const user = makeManagedUser({ status: 'active' });
      repo.findUserById.mockResolvedValue(user);
      repo.getUserRoles.mockResolvedValue([makeRole('member')]);

      const dto = await service.enableUser(ctx, 'user-1');
      expect(dto.status).toBe('active');
      expect(repo.updateUser).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // deleteUser
  // -------------------------------------------------------------------------
  describe('deleteUser', () => {
    it('marks user as deleted, invalidates sessions/tokens, and anonymizes', async () => {
      const user = makeManagedUser();
      repo.findUserById.mockResolvedValue(user);
      repo.getUserRoles.mockResolvedValue([makeRole('member')]);

      await service.deleteUser(ctx, 'user-1');

      expect(repo.deleteSessionsByUserId).toHaveBeenCalledWith('user-1');
      expect(repo.revokeTokensByOwnerUserId).toHaveBeenCalledWith('user-1', 'admin-1', expect.any(String));
      expect(repo.updateUser).toHaveBeenCalledWith('user-1', expect.objectContaining({ status: 'deleted' }));
      expect(repo.anonymizeUser).toHaveBeenCalledWith('user-1', expect.any(String));
    });

    it('prevents deleting the last active admin', async () => {
      const user = makeManagedUser();
      repo.findUserById.mockResolvedValue(user);
      repo.getUserRoles.mockResolvedValue([makeRole('admin')]);
      repo.countActiveAdmins.mockResolvedValue(1);

      await expect(service.deleteUser(ctx, 'user-1'))
        .rejects.toMatchObject({ code: ErrorCode.VALIDATION_ERROR });
      expect(repo.updateUser).not.toHaveBeenCalled();
      expect(repo.anonymizeUser).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // resetPassword
  // -------------------------------------------------------------------------
  describe('resetPassword', () => {
    it('stores bcrypt hash and returns sanitized DTO', async () => {
      const user = makeManagedUser();
      repo.findUserById.mockResolvedValue(user);
      repo.getUserRoles.mockResolvedValue([makeRole('member')]);

      const dto = await service.resetPassword(ctx, 'user-1', 'newsecurepass');
      expect(dto).not.toHaveProperty('passwordHash');
      expect(dto).not.toHaveProperty('password');
      expect(repo.updateUser).toHaveBeenCalledWith('user-1', expect.objectContaining({
        passwordHash: expect.stringMatching(/^\$2[aby]?\$/),
      }));
    });

    it('rejects password shorter than configured minimum', async () => {
      const user = makeManagedUser();
      repo.findUserById.mockResolvedValue(user);

      await expect(service.resetPassword(ctx, 'user-1', 'short'))
        .rejects.toMatchObject({ code: ErrorCode.VALIDATION_ERROR, field: 'password' });
    });

    it('rejects non-existent user', async () => {
      repo.findUserById.mockResolvedValue(undefined);

      await expect(service.resetPassword(ctx, 'no-user', 'securepass'))
        .rejects.toMatchObject({ code: ErrorCode.VALIDATION_ERROR });
    });
  });
});
