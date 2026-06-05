// StickyFlow (kanban-ai-agent-board) — OperationContext validation.
//
// Every data-mutating Task_Store method receives an OperationContext
// `{ actor: { id, displayName, type }, origin }`. A missing or malformed Actor
// (or origin) means the operation is unauthenticated and MUST be rejected with
// `AUTH_FAILED` BEFORE any database work runs, leaving data unchanged
// (Req 21.5). Keeping this as a standalone, dependency-free helper lets the
// core and every write method call it first.

import { authFailed } from '@kanban/domain';
import type { ActorType, OperationContext } from '@kanban/domain';

/** The two valid Origins (Req 21.3). */
const VALID_ORIGINS: ReadonlySet<string> = new Set<string>(['UI', 'MCP']);

/** The two valid Actor types. */
const VALID_ACTOR_TYPES: ReadonlySet<string> = new Set<ActorType>([
  'user',
  'agent',
]);

/** True when a value is a non-empty string after trimming whitespace. */
function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Validates an {@link OperationContext} and returns it narrowed when valid.
 * Throws an `AUTH_FAILED` {@link import('@kanban/domain').AppError} when the
 * context lacks a valid Actor — that is, when any of the following hold
 * (Req 21.5):
 *
 *   * the context itself is missing or not an object;
 *   * `actor` is missing;
 *   * `actor.id` or `actor.displayName` is missing/blank;
 *   * `actor.type` is not one of `'user' | 'agent'`;
 *   * `origin` is not one of `'UI' | 'MCP'`.
 *
 * The thrown error carries a generic message (it never reveals which field was
 * wrong), matching {@link authFailed}. Callers MUST invoke this before opening
 * a transaction so a rejected operation performs no database work.
 */
export function assertValidContext(
  ctx: OperationContext | null | undefined,
): OperationContext {
  if (ctx === null || ctx === undefined || typeof ctx !== 'object') {
    throw authFailed();
  }

  const { actor, origin } = ctx as Partial<OperationContext>;

  if (!VALID_ORIGINS.has(origin as string)) {
    throw authFailed();
  }

  if (actor === null || actor === undefined || typeof actor !== 'object') {
    throw authFailed();
  }

  if (!isNonEmptyString(actor.id) || !isNonEmptyString(actor.displayName)) {
    throw authFailed();
  }

  if (!VALID_ACTOR_TYPES.has(actor.type as string)) {
    throw authFailed();
  }

  return ctx;
}
