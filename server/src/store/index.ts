// Public surface of the Task_Store module.
//
// Task 8.1 ships the FOUNDATION only:
//   * `TaskStoreBase` — the validate → transaction (primary + audit) → commit →
//     best-effort Sync emission pipeline that business methods build on;
//   * `assertValidContext` — OperationContext validation (AUTH_FAILED, Req 21.5);
//   * the supporting types (`SyncEmitter`, `SyncEvent`, `ChangeRecorder`, ...).
//
// Later tasks (8.2/8.4/8.6/8.11 columns + task lifecycle, 9.x subtask/note/tag/
// changelog) extend `TaskStoreBase` with the concrete operations and re-export
// the assembled `TaskStore` here.

export { TaskStoreBase } from './taskStoreBase.js';
export { TaskStore } from './taskStore.js';
export type { CreateTaskInput } from './taskStore.js';
export { assertValidContext } from './context.js';
export type {
  Clock,
  ChangeRecorder,
  ChangeRecordInput,
  IdGenerator,
  SyncEmitter,
  SyncEvent,
  TaskStoreOptions,
  WriteResult,
  WriteWork,
} from './types.js';
