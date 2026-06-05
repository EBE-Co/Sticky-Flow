// Public surface of the MySQL persistence layer (Task_Store data tier).
//
// Connection pooling (config-driven, prepared statements) and the schema
// migration runner. Repository methods (transactional writes) arrive in
// task 6.2 and will be re-exported here.

export {
  buildPoolOptions,
  createDatabasePool,
  getPool,
  closePool,
  createPoolAndMigrate,
} from './pool.js';
export type {
  PoolTuning,
  CreateDatabasePoolOptions,
} from './pool.js';

export { migrate, SCHEMA_STATEMENTS, SCHEMA_TABLES } from './schema.js';

// Repository layer (task 6.2): transactional writes (primary data + audit) and
// prepared-statement persistence primitives that Task_Store composes.
export {
  withTransaction,
  withConnection,
  isoToMysqlDateTime,
  mysqlDateTimeToIso,
  rowToColumn,
  rowToSubtask,
  rowToNote,
  rowToTag,
  rowToUser,
  rowToSession,
  rowToChangeLogEntry,
  rowToTaskScalars,
  appendChangeLogEntry,
  selectChangeLogForTask,
  insertColumn,
  updateColumn,
  selectColumns,
  selectColumnById,
  insertTask,
  updateTask,
  selectTaskRowById,
  selectTaskRows,
  insertSubtask,
  updateSubtaskStatus,
  selectSubtaskRowById,
  selectSubtasksForTask,
  insertNote,
  selectNotesForTask,
  insertTag,
  selectTags,
  selectTagById,
  selectTagByName,
  insertTaskTag,
  deleteTaskTag,
  selectTagsForTask,
  insertUser,
  selectUserById,
  selectUserByUsername,
  insertSession,
  selectSessionById,
  deleteSession,
  updateUserLastLoginAt,
  updateUserPasswordHash,
  deleteSessionsByUserId,
  selectUserStatusById,
  insertRole,
  insertPermission,
  insertRolePermission,
  insertUserRole,
  insertProject,
  insertProjectMember,
  selectPermissionsForUser,
  selectVisibleProjectsForUser,
  selectProjectMembership,
} from './repository.js';
export type {
  DbConnection,
  ConnectionPool,
  TransactionWork,
  ColumnRow,
  TaskRow,
  SubtaskRow,
  NoteRow,
  TagRow,
  UserRow,
  SessionRow,
  ChangeLogEntryRow,
} from './repository.js';

// Startup data load + default seeding (task 6.3): load the full board state
// (Columns, Tasks incl. archived, Subtasks, Notes, Tags) and ensure the base
// Columns / default Tags exist (idempotent).
export { loadAllData } from './load.js';
export type { BoardSnapshot } from './load.js';
export {
  seedDefaults,
  BASE_COLUMNS,
  DEFAULT_TAGS,
} from './seed.js';
export type { SeedResult } from './seed.js';
export { seedAdminUser } from './seedAdmin.js';
export type { SeedAdminOptions } from './seedAdmin.js';
export {
  seedManagementDefaults,
  DEFAULT_ROLES,
  DEFAULT_PERMISSIONS,
  DEFAULT_SCOPE_PRESETS,
  CANONICAL_PROJECT_ID,
  CANONICAL_BOARD_ID,
} from './managementSeed.js';
export type { ScopePreset } from './managementSeed.js';
