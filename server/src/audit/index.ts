// Public surface of the AuditLogService module.
export {
  createAuditLogService,
  type AppendAuditEventInput,
  type AppendAuditFailureInput,
  type AuditClock,
  type AuditIdGenerator,
  type AuditLogFilter,
  type AuditLogRepository,
  type AuditLogService,
  type CreateAuditLogServiceOptions,
} from './auditLogService.js';

export { createAuditLogRepository } from './auditLogRepository.js';
export {
  createMemoryAuditLogRepository,
  type MemoryAuditLogRepository,
} from './memoryAuditLogRepository.js';

export {
  createAuditedMutationService,
  AuditPersistenceError,
  type AuditedMutationService,
  type AuditedMutationServiceDeps,
  type MutationAuditInput,
  type ReversibleMutation,
} from './auditedMutations.js';
