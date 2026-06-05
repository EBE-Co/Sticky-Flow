import { duplicateName, validationError } from './errors.js';
import { ACCOUNT_STATUSES, type AccountStatus, type ManagedUser, type PublicUserDto, type Role } from './types.js';

export const DEFAULT_MIN_PASSWORD_LENGTH = 8;

export interface CreateUserValidationInput {
  username?: unknown;
  email?: unknown;
  displayName?: unknown;
  password?: unknown;
  role?: unknown;
}

export interface UpdateUserValidationInput {
  username?: unknown;
  email?: unknown;
  displayName?: unknown;
  role?: unknown;
  status?: unknown;
}

export interface ValidatedCreateUserInput {
  username: string;
  email: string;
  displayName: string;
  password: string;
  role: string;
}

export interface ValidatedUpdateUserInput {
  username?: string;
  email?: string;
  displayName?: string;
  role?: string;
  status?: AccountStatus;
}

export interface DuplicateAccountFieldsInput {
  users: readonly Pick<ManagedUser, 'id' | 'username' | 'email'>[];
  username?: string;
  email?: string;
  excludeUserId?: string;
}
function requiredString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw validationError(`${field} is required.`, field);
  }
  return value.trim();
}

function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  return requiredString(value, field);
}

function normalizeEmail(value: unknown): string {
  const email = requiredString(value, 'email').toLowerCase();
  if (!email.includes('@')) throw validationError('email is invalid.', 'email');
  return email;
}

export function validateCreateUserInput(
  input: CreateUserValidationInput,
  minPasswordLength = DEFAULT_MIN_PASSWORD_LENGTH,
): ValidatedCreateUserInput {
  const username = requiredString(input.username, 'username');
  const email = normalizeEmail(input.email);
  const displayName = requiredString(input.displayName, 'displayName');
  const role = requiredString(input.role, 'role');
  if (typeof input.password !== 'string' || input.password.length === 0) {
    throw validationError('password is required.', 'password');
  }
  if (input.password.length < minPasswordLength) {
    throw validationError('Password does not satisfy the configured policy.', 'password');
  }
  return { username, email, displayName, password: input.password, role };
}

export function validateUpdateUserInput(input: UpdateUserValidationInput): ValidatedUpdateUserInput {
  const result: ValidatedUpdateUserInput = {};
  const username = optionalString(input.username, 'username');
  const displayName = optionalString(input.displayName, 'displayName');
  const role = optionalString(input.role, 'role');
  if (username !== undefined) result.username = username;
  if (input.email !== undefined) result.email = normalizeEmail(input.email);
  if (displayName !== undefined) result.displayName = displayName;
  if (role !== undefined) result.role = role;
  if (input.status !== undefined) {
    if (typeof input.status !== 'string' || !ACCOUNT_STATUSES.includes(input.status as AccountStatus)) {
      throw validationError('status is invalid.', 'status');
    }
    result.status = input.status as AccountStatus;
  }
  return result;
}
export function assertUniqueAccountFields(input: DuplicateAccountFieldsInput): void {
  const username = input.username?.trim().toLowerCase();
  const email = input.email?.trim().toLowerCase();
  const duplicateFields = new Set<string>();

  for (const user of input.users) {
    if (input.excludeUserId !== undefined && user.id === input.excludeUserId) continue;
    if (username !== undefined && user.username.trim().toLowerCase() === username) duplicateFields.add('username');
    if (email !== undefined && user.email.trim().toLowerCase() === email) duplicateFields.add('email');
  }

  if (duplicateFields.size > 0) {
    throw duplicateName(`Duplicate account field(s): ${[...duplicateFields].sort().join(', ')}`, [...duplicateFields].sort().join(','));
  }
}

export function assertActiveAccount(user: Pick<ManagedUser, 'status'>): void {
  if (user.status === 'disabled') throw validationError('User account is disabled.', 'status');
  if (user.status === 'deleted') throw validationError('User account is deleted.', 'status');
}

export function toPublicUserDto(user: ManagedUser, roles: readonly Role[] = []): PublicUserDto {
  return {
    id: user.id,
    username: user.username,
    email: user.email,
    displayName: user.displayName,
    roles: [...roles],
    status: user.status,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
    lastLoginAt: user.lastLoginAt,
  };
}

export function sanitizeUserDto(value: ManagedUser & { roles?: readonly Role[]; password?: unknown }): PublicUserDto {
  return toPublicUserDto(value, value.roles ?? []);
}
