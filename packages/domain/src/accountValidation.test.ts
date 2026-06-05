import { describe, expect, it } from 'vitest';
import { ErrorCode, isAppError } from './errors.js';
import type { ManagedUser, Role } from './types.js';
import {
  assertActiveAccount,
  assertUniqueAccountFields,
  sanitizeUserDto,
  toPublicUserDto,
  validateCreateUserInput,
  validateUpdateUserInput,
} from './accountValidation.js';

const role: Role = { id: 'role-admin', key: 'admin', name: 'Admin', description: '', editable: false };
const user: ManagedUser = {
  id: 'user-1',
  username: 'alice',
  email: 'Alice@Example.com',
  displayName: 'Alice',
  passwordHash: '$2b$10$secret',
  status: 'active',
  createdAt: '2025-01-01T00:00:00Z',
  updatedAt: '2025-01-02T00:00:00Z',
  lastLoginAt: null,
  deletedAt: null,
};

describe('accountValidation helpers', () => {
  it('validates required create fields and minimum password length', () => {
    expect(() => validateCreateUserInput({ username: 'a', email: 'a@example.com', displayName: 'A', role: 'member', password: 'short' })).toThrowError(/policy/);
    expect(validateCreateUserInput({ username: ' alice ', email: 'ALICE@example.com', displayName: ' Alice ', role: 'member', password: 'long-enough' })).toEqual({
      username: 'alice',
      email: 'alice@example.com',
      displayName: 'Alice',
      role: 'member',
      password: 'long-enough',
    });
  });
  it('validates update fields and disabled/deleted status values', () => {
    expect(validateUpdateUserInput({ email: 'BOB@example.com', status: 'disabled' })).toEqual({ email: 'bob@example.com', status: 'disabled' });
    expect(() => validateUpdateUserInput({ status: 'locked' })).toThrowError(/status/);
    expect(() => assertActiveAccount({ status: 'disabled' })).toThrowError(/disabled/);
    expect(() => assertActiveAccount({ status: 'deleted' })).toThrowError(/deleted/);
  });

  it('identifies duplicate username and email while ignoring the updated user', () => {
    expect(() => assertUniqueAccountFields({ users: [user], username: 'ALICE', email: 'alice@example.com' })).toThrowError(/email, username|username, email/);
    expect(() => assertUniqueAccountFields({ users: [user], username: 'ALICE', email: 'alice@example.com', excludeUserId: user.id })).not.toThrow();
  });

  it('returns public DTOs without plaintext password or password hash fields', () => {
    const dto = toPublicUserDto(user, [role]);
    expect(dto).toEqual({
      id: user.id,
      username: user.username,
      email: user.email,
      displayName: user.displayName,
      roles: [role],
      status: user.status,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
      lastLoginAt: user.lastLoginAt,
    });
    expect('passwordHash' in dto).toBe(false);
    expect('password' in dto).toBe(false);
    expect('deletedAt' in dto).toBe(false);
  });

  it('sanitizes objects that contain plaintext password material', () => {
    const dto = sanitizeUserDto({ ...user, password: 'plaintext', roles: [role] });
    expect('passwordHash' in dto).toBe(false);
    expect('password' in dto).toBe(false);
    expect(dto.roles).toEqual([role]);
  });
});
