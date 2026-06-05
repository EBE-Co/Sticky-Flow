// StickyFlow (kanban-ai-agent-board) — AppError → HTTP mapping (task 13.1).
//
// Pure helpers that translate the shared coded-error model (`@kanban/domain`'s
// `AppError`) into an HTTP status + a JSON error body the Kanban_Board API
// client understands (`{ error: { code, message, field? } }`, see
// `client/src/api/client.ts`). Keeping this pure (no Fastify types) makes the
// mapping trivially unit-testable and reusable by every route.

import { AppError, ErrorCode, isAppError } from '@kanban/domain';
import { sanitizeErrorMessage } from '../security/sanitizer.js';

/** The JSON error body shape returned by every REST route on failure. */
export interface HttpErrorBody {
  error: {
    code: string;
    message: string;
    field?: string;
  };
}

/** A status + body pair ready to be written to a Fastify reply. */
export interface HttpErrorResponse {
  status: number;
  body: HttpErrorBody;
}

/**
 * Maps a coded {@link ErrorCode} to its HTTP status:
 *   * VALIDATION_ERROR            → 400 (bad request / field violation)
 *   * AUTH_FAILED                 → 401 (unauthenticated)
 *   * *_NOT_FOUND, TOOL_NOT_FOUND → 404 (missing entity/tool)
 *   * DUPLICATE_NAME              → 409 (conflict)
 *   * PERSISTENCE/AUDIT/CONFIG    → 500 (server-side failure)
 */
export function statusForCode(code: ErrorCode): number {
  switch (code) {
    case ErrorCode.VALIDATION_ERROR:
      return 400;
    case ErrorCode.AUTH_FAILED:
      return 401;
    case ErrorCode.TASK_NOT_FOUND:
    case ErrorCode.COLUMN_NOT_FOUND:
    case ErrorCode.USER_NOT_FOUND:
    case ErrorCode.TAG_NOT_FOUND:
    case ErrorCode.SUBTASK_NOT_FOUND:
    case ErrorCode.TOOL_NOT_FOUND:
      return 404;
    case ErrorCode.DUPLICATE_NAME:
      return 409;
    case ErrorCode.PERSISTENCE_ERROR:
    case ErrorCode.AUDIT_WRITE_ERROR:
    case ErrorCode.CONFIG_ERROR:
      return 500;
    default:
      return 500;
  }
}

/** A generic, non-leaking 500 used for unexpected (non-AppError) failures. */
const GENERIC_INTERNAL: HttpErrorResponse = {
  status: 500,
  body: {
    error: {
      code: ErrorCode.PERSISTENCE_ERROR,
      message: 'Đã xảy ra lỗi không mong muốn.',
    },
  },
};

/**
 * Converts ANY thrown value into an {@link HttpErrorResponse}. Known
 * {@link AppError}s map to their coded status + body (preserving `field` for
 * validation errors). Anything else collapses to a generic 500 whose message
 * never echoes the original error text, so internal details / secrets cannot
 * leak to clients (Req 11.5).
 */
export function toHttpError(error: unknown): HttpErrorResponse {
  if (isAppError(error)) {
    const appError: AppError = error;
    const body: HttpErrorBody = {
      error: {
        code: appError.code,
        message: sanitizeErrorMessage(appError.message),
      },
    };
    if (appError.field !== undefined) {
      body.error.field = appError.field;
    }
    return { status: statusForCode(appError.code), body };
  }
  return GENERIC_INTERNAL;
}
