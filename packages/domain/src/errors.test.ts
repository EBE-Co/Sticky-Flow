import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import {
  AppError,
  ErrorCode,
  isAppError,
  validationError,
  taskNotFound,
  columnNotFound,
  userNotFound,
  tagNotFound,
  subtaskNotFound,
  projectNotFound,
  duplicateName,
  toolNotFound,
  authFailed,
  persistenceError,
  auditWriteError,
  configError,
} from './errors.js';

describe('@kanban/domain error system', () => {
  it('exposes exactly the specified error codes', () => {
    expect(Object.values(ErrorCode).sort()).toEqual(
      [
        'AUDIT_WRITE_ERROR',
        'AUTH_FAILED',
        'COLUMN_NOT_FOUND',
        'CONFIG_ERROR',
        'DUPLICATE_NAME',
        'PERSISTENCE_ERROR',
        'PROJECT_NOT_FOUND',
        'SUBTASK_NOT_FOUND',
        'TAG_NOT_FOUND',
        'TASK_NOT_FOUND',
        'TOOL_NOT_FOUND',
        'USER_NOT_FOUND',
        'VALIDATION_ERROR',
      ].sort(),
    );
  });

  it('AppError carries code, message and optional field', () => {
    const err = new AppError(ErrorCode.VALIDATION_ERROR, 'bad title', { field: 'title' });
    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(AppError);
    expect(err.code).toBe('VALIDATION_ERROR');
    expect(err.message).toBe('bad title');
    expect(err.field).toBe('title');
    expect(err.name).toBe('AppError');
  });

  it('isAppError narrows correctly', () => {
    expect(isAppError(new AppError(ErrorCode.AUTH_FAILED, 'x'))).toBe(true);
    expect(isAppError(new Error('plain'))).toBe(false);
    expect(isAppError('nope')).toBe(false);
    expect(isAppError(null)).toBe(false);
  });

  it('toJSON omits field when absent and includes it when present', () => {
    expect(new AppError(ErrorCode.TASK_NOT_FOUND, 'missing').toJSON()).toEqual({
      code: 'TASK_NOT_FOUND',
      message: 'missing',
    });
    expect(validationError('bad', 'name').toJSON()).toEqual({
      code: 'VALIDATION_ERROR',
      message: 'bad',
      field: 'name',
    });
  });

  it('validationError records the offending field', () => {
    const err = validationError('title is empty', 'title');
    expect(err.code).toBe('VALIDATION_ERROR');
    expect(err.field).toBe('title');
  });

  it('preserves the cause for persistence errors', () => {
    const root = new Error('connection lost');
    const err = persistenceError('write failed', root);
    expect(err.code).toBe('PERSISTENCE_ERROR');
    expect(err.cause).toBe(root);
  });

  it('factory helpers produce their matching codes', () => {
    expect(taskNotFound('t1').code).toBe('TASK_NOT_FOUND');
    expect(columnNotFound('c1').code).toBe('COLUMN_NOT_FOUND');
    expect(userNotFound('u1').code).toBe('USER_NOT_FOUND');
    expect(tagNotFound('g1').code).toBe('TAG_NOT_FOUND');
    expect(subtaskNotFound('s1').code).toBe('SUBTASK_NOT_FOUND');
    expect(projectNotFound().code).toBe('PROJECT_NOT_FOUND');
    expect(duplicateName('dup', 'name').code).toBe('DUPLICATE_NAME');
    expect(toolNotFound('frobnicate').code).toBe('TOOL_NOT_FOUND');
    expect(authFailed().code).toBe('AUTH_FAILED');
    expect(auditWriteError('audit').code).toBe('AUDIT_WRITE_ERROR');
    expect(configError('missing DB_HOST').code).toBe('CONFIG_ERROR');
  });

  it('authFailed uses a generic message that does not leak the offending field', () => {
    const err = authFailed();
    expect(err.message).toBe('Xác thực thất bại');
    expect(err.field).toBeUndefined();
  });

  // A round-trip-style property: any AppError serialized via toJSON keeps its
  // code and message, and field iff one was provided.
  it('toJSON round-trips code/message/field for any inputs', () => {
    const codes = Object.values(ErrorCode);
    fc.assert(
      fc.property(
        fc.constantFrom(...codes),
        fc.string(),
        fc.option(fc.string(), { nil: undefined }),
        (code, message, field) => {
          const err = new AppError(code, message, { field });
          const json = err.toJSON();
          expect(json.code).toBe(code);
          expect(json.message).toBe(message);
          expect(json.field).toBe(field);
        },
      ),
      { numRuns: 100 },
    );
  });
});
