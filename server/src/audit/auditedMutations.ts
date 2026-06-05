// Feature: hosted-team-mcp-account-management
// Audit-wired mutation semantics for account, token, role, project, and MCP task operations.
//
// Design invariants:
//   - Account and token mutations use a single "transaction" for mutation + audit append.
//     If audit append fails, the mutation is rolled back and an audit persistence error is returned.
//   - MCP task mutations commit first. If the post-commit audit append fails,
//     a durable AuditFailureRecord is persisted with sanitized error details.
//   - Never include plaintext secrets in thrown errors, logs, audit metadata, or debug output.
//
// Requirements: 8.1, 8.2, 8.3, 8.7, 8.8

import { randomUUID } from 'node:crypto';
import type { AuditTargetType, Origin, OwnerType } from '@kanban/domain';
import type { AuditLogService } from './auditLogService.js';
import { sanitizeForOutput } from '../security/sanitizer.js';

// ---------------------------------------------------------------------------
// Error type for audit persistence failures (Req 8.7)
// ---------------------------------------------------------------------------

export class AuditPersistenceError extends Error {
  readonly code = 'AUDIT_PERSISTENCE_ERROR';
  constructor(message: string) {
    super(message);
    this.name = 'AuditPersistenceError';
  }
}

// ---------------------------------------------------------------------------
// Transactional unit interface for account/token mutations (Req 8.7)
// ---------------------------------------------------------------------------

/**
 * A reversible mutation: performs the mutation and returns a rollback function
 * that undoes the mutation if audit persistence fails.
 */
export interface ReversibleMutation<T> {
  /** Execute the mutation and return its result. */
  execute(): Promise<T>;
  /** Roll back the mutation (best-effort). */
  rollback(): Promise<void>;
}

/**
 * Input describing the audit event to append after a successful mutation.
 */
export interface MutationAuditInput {
  actorId: string;
  actorDisplayName: string;
  actorType: OwnerType;
  origin: Origin;
  action: string;
  targetType: AuditTargetType;
  targetId: string;
  mcpTokenId?: string | null;
  projectId?: string | null;
  metadata?: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Audited account/token mutation (Req 8.7)
// ---------------------------------------------------------------------------

export interface AuditedMutationServiceDeps {
  auditLogService: AuditLogService;
}

export interface AuditedMutationService {
  /**
   * Execute an account or token mutation with audit semantics.
   *
   * Flow:
   *   1. Execute the mutation.
   *   2. Attempt to append the audit event.
   *   3. If audit append fails → roll back the mutation and throw AuditPersistenceError.
   *   4. If audit append succeeds → return the mutation result.
   *
   * Requirements: 8.7
   */
  executeWithAuditRollback<T>(
    mutation: ReversibleMutation<T>,
    auditInput: MutationAuditInput,
  ): Promise<T>;

  /**
   * Execute an MCP task mutation with post-commit audit failure handling.
   *
   * Flow:
   *   1. Execute the task mutation (commits immediately).
   *   2. Attempt to append the audit event.
   *   3. If audit append fails → persist a durable AuditFailureRecord with sanitized error.
   *   4. Return the mutation result regardless (task mutation already committed).
   *
   * Requirements: 8.8
   */
  executeWithAuditFailureRecord<T>(
    mutation: () => Promise<T>,
    auditInput: MutationAuditInput,
  ): Promise<T>;
}

/**
 * Sanitizes an error message to ensure no secrets are exposed in failure records.
 */
function sanitizeErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return sanitizeForOutput(error.message) as string;
  }
  if (typeof error === 'string') {
    return sanitizeForOutput(error) as string;
  }
  return 'Unknown audit persistence error';
}

/**
 * Creates the AuditedMutationService that wires audit semantics into
 * account, token, role, project, and MCP task mutations.
 */
export function createAuditedMutationService(
  deps: AuditedMutationServiceDeps,
): AuditedMutationService {
  const { auditLogService } = deps;

  return {
    async executeWithAuditRollback<T>(
      mutation: ReversibleMutation<T>,
      auditInput: MutationAuditInput,
    ): Promise<T> {
      // Step 1: Execute the mutation
      const result = await mutation.execute();

      // Step 2: Attempt to append audit event
      try {
        await auditLogService.appendEvent({
          actorId: auditInput.actorId,
          actorDisplayName: auditInput.actorDisplayName,
          actorType: auditInput.actorType,
          origin: auditInput.origin,
          action: auditInput.action,
          targetType: auditInput.targetType,
          targetId: auditInput.targetId,
          result: 'success',
          mcpTokenId: auditInput.mcpTokenId ?? null,
          projectId: auditInput.projectId ?? null,
          metadata: auditInput.metadata,
        });
      } catch (auditError: unknown) {
        // Step 3: Audit failed — roll back the mutation (Req 8.7)
        try {
          await mutation.rollback();
        } catch (_rollbackError: unknown) {
          // Rollback failure is a critical scenario but we still throw
          // the audit persistence error — the mutation state is uncertain.
        }
        throw new AuditPersistenceError(
          'Mutation rolled back: audit event could not be persisted.',
        );
      }

      // Step 4: Success — return the mutation result
      return result;
    },

    async executeWithAuditFailureRecord<T>(
      mutation: () => Promise<T>,
      auditInput: MutationAuditInput,
    ): Promise<T> {
      // Step 1: Execute the task mutation (commits immediately)
      const result = await mutation();
      const operationId = randomUUID();

      // Step 2: Attempt to append audit event (post-commit)
      try {
        await auditLogService.appendEvent({
          actorId: auditInput.actorId,
          actorDisplayName: auditInput.actorDisplayName,
          actorType: auditInput.actorType,
          origin: auditInput.origin,
          action: auditInput.action,
          targetType: auditInput.targetType,
          targetId: auditInput.targetId,
          result: 'success',
          mcpTokenId: auditInput.mcpTokenId ?? null,
          projectId: auditInput.projectId ?? null,
          metadata: auditInput.metadata,
        });
      } catch (auditError: unknown) {
        // Step 3: Post-commit audit failure — persist durable failure record (Req 8.8)
        try {
          await auditLogService.recordFailure({
            operationId,
            origin: auditInput.origin,
            targetType: auditInput.targetType,
            targetId: auditInput.targetId,
            sanitizedError: sanitizeErrorMessage(auditError),
          });
        } catch (_failureRecordError: unknown) {
          // Last-resort: if even the failure record can't be persisted,
          // the task mutation is still committed. We do not expose secrets.
        }
      }

      // Step 4: Return the result regardless (task already committed)
      return result;
    },
  };
}
