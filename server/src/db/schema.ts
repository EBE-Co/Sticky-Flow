// StickyFlow (kanban-ai-agent-board) — MySQL schema migration runner.
//
// This module is the SOURCE OF TRUTH the application executes at startup. It
// holds the nine `CREATE TABLE IF NOT EXISTS` statements (one per entity in the
// ER diagram of design.md) as ordered, individually-runnable statements and a
// `migrate()` helper that applies them. The companion `schema.sql` file mirrors
// these statements for DBAs/tooling — keep the two in sync.
//
// Why statements live here as an array rather than reading the .sql file:
//   * mysql2 prepared statements / `pool.query` run ONE statement per call
//     unless `multipleStatements` is enabled (which we deliberately leave OFF
//     for safety). An ordered list lets us run each `CREATE TABLE` in turn.
//   * It keeps the runtime free of filesystem reads and bundler path concerns.
//
// Ordering matters: tables are created parent-before-child so the foreign keys
// resolve. `change_log_entry` has no FKs (append-only audit, Req 22) and can go
// last.
//
// Requirements: 9.1 (durable MySQL storage), 9.8 (config-driven connection —
// this module never hard-codes connection params), 22.7 (audit log shares the
// same database).

import type { Pool } from 'mysql2/promise';

/**
 * Ordered list of idempotent DDL statements that build the full schema. Each
 * entry is a single statement (no trailing semicolon) so it can be sent
 * through `pool.query` individually with `multipleStatements` disabled.
 *
 * The list is exported so tests can assert table coverage without a live DB.
 */
export const SCHEMA_STATEMENTS: readonly string[] = [
  // user — registered accounts; password stored only as bcrypt salted hash.
  `CREATE TABLE IF NOT EXISTS \`user\` (
    \`id\`            VARCHAR(64)  NOT NULL,
    \`username\`      VARCHAR(255) NOT NULL,
    \`display_name\`  VARCHAR(255) NOT NULL,
    \`password_hash\` VARCHAR(255) NOT NULL,
    PRIMARY KEY (\`id\`),
    UNIQUE KEY \`uq_user_username\` (\`username\`)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  // session — server-side login sessions.
  `CREATE TABLE IF NOT EXISTS \`session\` (
    \`id\`         VARCHAR(64) NOT NULL,
    \`user_id\`    VARCHAR(64) NOT NULL,
    \`created_at\` DATETIME    NOT NULL,
    \`expires_at\` DATETIME    NOT NULL,
    PRIMARY KEY (\`id\`),
    KEY \`ix_session_user\` (\`user_id\`),
    KEY \`ix_session_expires\` (\`expires_at\`),
    CONSTRAINT \`fk_session_user\`
      FOREIGN KEY (\`user_id\`) REFERENCES \`user\` (\`id\`)
      ON DELETE CASCADE ON UPDATE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  // column — board lanes (reserved word, always backtick-quoted).
  `CREATE TABLE IF NOT EXISTS \`column\` (
    \`id\`         VARCHAR(64) NOT NULL,
    \`name\`       VARCHAR(50) NOT NULL,
    \`position\`   INT         NOT NULL,
    \`base_group\` ENUM('To Do','Doing','Done') NOT NULL,
    PRIMARY KEY (\`id\`),
    UNIQUE KEY \`uq_column_name\` (\`name\`),
    KEY \`ix_column_position\` (\`position\`)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  // task — sticky-note work items. status -> column.id; assignee -> user.id.
  `CREATE TABLE IF NOT EXISTS \`task\` (
    \`id\`            VARCHAR(64)  NOT NULL,
    \`title\`         VARCHAR(200) NOT NULL,
    \`description\`   TEXT         NOT NULL,
    \`category\`      VARCHAR(50)  NOT NULL,
    \`assignee_id\`   VARCHAR(64)  NULL,
    \`assignee_name\` VARCHAR(255) NULL,
    \`creator_id\`    VARCHAR(64)  NOT NULL,
    \`creator_name\`  VARCHAR(255) NOT NULL,
    \`creator_type\`  ENUM('user','agent') NOT NULL,
    \`status\`        VARCHAR(64)  NOT NULL,
    \`archived\`      TINYINT(1)   NOT NULL DEFAULT 0,
    \`created_at\`    DATETIME     NOT NULL,
    \`updated_at\`    DATETIME     NOT NULL,
    PRIMARY KEY (\`id\`),
    KEY \`ix_task_status\` (\`status\`),
    KEY \`ix_task_archived_updated\` (\`archived\`, \`updated_at\`),
    KEY \`ix_task_creator\` (\`creator_id\`),
    KEY \`ix_task_assignee\` (\`assignee_id\`),
    CONSTRAINT \`fk_task_status_column\`
      FOREIGN KEY (\`status\`) REFERENCES \`column\` (\`id\`)
      ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT \`fk_task_assignee_user\`
      FOREIGN KEY (\`assignee_id\`) REFERENCES \`user\` (\`id\`)
      ON DELETE SET NULL ON UPDATE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  // subtask — child items; position preserves display order.
  `CREATE TABLE IF NOT EXISTS \`subtask\` (
    \`id\`       VARCHAR(64)  NOT NULL,
    \`task_id\`  VARCHAR(64)  NOT NULL,
    \`title\`    VARCHAR(200) NOT NULL,
    \`status\`   ENUM('not done','doing','waiting for input','done','disabled')
               NOT NULL DEFAULT 'not done',
    \`position\` INT          NOT NULL,
    PRIMARY KEY (\`id\`),
    KEY \`ix_subtask_task_position\` (\`task_id\`, \`position\`),
    CONSTRAINT \`fk_subtask_task\`
      FOREIGN KEY (\`task_id\`) REFERENCES \`task\` (\`id\`)
      ON DELETE CASCADE ON UPDATE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  // note — free-text notes attached to a task.
  `CREATE TABLE IF NOT EXISTS \`note\` (
    \`id\`          VARCHAR(64)  NOT NULL,
    \`task_id\`     VARCHAR(64)  NOT NULL,
    \`content\`     TEXT         NOT NULL,
    \`author_id\`   VARCHAR(64)  NOT NULL,
    \`author_name\` VARCHAR(255) NOT NULL,
    \`created_at\`  DATETIME     NOT NULL,
    PRIMARY KEY (\`id\`),
    KEY \`ix_note_task_created\` (\`task_id\`, \`created_at\`),
    CONSTRAINT \`fk_note_task\`
      FOREIGN KEY (\`task_id\`) REFERENCES \`task\` (\`id\`)
      ON DELETE CASCADE ON UPDATE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  // tag — classification labels; name unique (case-insensitive collation).
  `CREATE TABLE IF NOT EXISTS \`tag\` (
    \`id\`   VARCHAR(64) NOT NULL,
    \`name\` VARCHAR(30) NOT NULL,
    PRIMARY KEY (\`id\`),
    UNIQUE KEY \`uq_tag_name\` (\`name\`)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  // task_tag — M:N link; composite PK enforces at-most-once per task.
  `CREATE TABLE IF NOT EXISTS \`task_tag\` (
    \`task_id\` VARCHAR(64) NOT NULL,
    \`tag_id\`  VARCHAR(64) NOT NULL,
    PRIMARY KEY (\`task_id\`, \`tag_id\`),
    KEY \`ix_task_tag_tag\` (\`tag_id\`),
    CONSTRAINT \`fk_task_tag_task\`
      FOREIGN KEY (\`task_id\`) REFERENCES \`task\` (\`id\`)
      ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT \`fk_task_tag_tag\`
      FOREIGN KEY (\`tag_id\`) REFERENCES \`tag\` (\`id\`)
      ON DELETE CASCADE ON UPDATE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  // change_log_entry — immutable append-only audit (Req 22). No FKs by design.
  `CREATE TABLE IF NOT EXISTS \`change_log_entry\` (
    \`id\`             VARCHAR(64) NOT NULL,
    \`entity_type\`    ENUM('task','subtask','column','note','tag') NOT NULL,
    \`entity_id\`      VARCHAR(64) NOT NULL,
    \`operation_type\` VARCHAR(50) NOT NULL,
    \`field\`          VARCHAR(100) NULL,
    \`old_value\`      TEXT        NULL,
    \`new_value\`      TEXT        NULL,
    \`actor_id\`       VARCHAR(64) NOT NULL,
    \`actor_name\`     VARCHAR(255) NOT NULL,
    \`origin\`         ENUM('UI','MCP') NOT NULL,
    \`created_at\`     DATETIME    NOT NULL,
    PRIMARY KEY (\`id\`),
    KEY \`ix_changelog_entity\` (\`entity_type\`, \`entity_id\`, \`created_at\`)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE IF NOT EXISTS \`role\` (
    \`id\`          VARCHAR(64)  NOT NULL,
    \`key\`         VARCHAR(100) NOT NULL,
    \`name\`        VARCHAR(120) NOT NULL,
    \`description\` TEXT         NOT NULL,
    \`editable\`    TINYINT(1)   NOT NULL DEFAULT 1,
    PRIMARY KEY (\`id\`),
    UNIQUE KEY \`uq_role_key\` (\`key\`)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE IF NOT EXISTS \`scope_preset\` (
    \`id\`          VARCHAR(64)  NOT NULL,
    \`key\`         VARCHAR(100) NOT NULL,
    \`name\`        VARCHAR(120) NOT NULL,
    \`description\` TEXT         NOT NULL,
    \`scope\`       JSON         NOT NULL,
    PRIMARY KEY (\`id\`),
    UNIQUE KEY \`uq_scope_preset_key\` (\`key\`)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE IF NOT EXISTS \`permission\` (
    \`id\`          VARCHAR(64)  NOT NULL,
    \`key\`         VARCHAR(100) NOT NULL,
    \`description\` TEXT         NOT NULL,
    PRIMARY KEY (\`id\`),
    UNIQUE KEY \`uq_permission_key\` (\`key\`)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE IF NOT EXISTS \`role_permission\` (
    \`role_id\`       VARCHAR(64) NOT NULL,
    \`permission_id\` VARCHAR(64) NOT NULL,
    PRIMARY KEY (\`role_id\`, \`permission_id\`),
    KEY \`ix_role_permission_permission\` (\`permission_id\`),
    CONSTRAINT \`fk_role_permission_role\` FOREIGN KEY (\`role_id\`) REFERENCES \`role\` (\`id\`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT \`fk_role_permission_permission\` FOREIGN KEY (\`permission_id\`) REFERENCES \`permission\` (\`id\`) ON DELETE CASCADE ON UPDATE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE IF NOT EXISTS \`user_role\` (
    \`user_id\` VARCHAR(64) NOT NULL,
    \`role_id\` VARCHAR(64) NOT NULL,
    PRIMARY KEY (\`user_id\`, \`role_id\`),
    KEY \`ix_user_role_role\` (\`role_id\`),
    CONSTRAINT \`fk_user_role_user\` FOREIGN KEY (\`user_id\`) REFERENCES \`user\` (\`id\`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT \`fk_user_role_role\` FOREIGN KEY (\`role_id\`) REFERENCES \`role\` (\`id\`) ON DELETE CASCADE ON UPDATE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE IF NOT EXISTS \`project\` (
    \`id\`          VARCHAR(64) NOT NULL,
    \`name\`        VARCHAR(120) NOT NULL,
    \`description\` TEXT        NOT NULL,
    \`visibility\`  ENUM('private','members','public') NOT NULL DEFAULT 'members',
    \`owner_id\`    VARCHAR(64) NOT NULL,
    \`created_at\`  DATETIME    NOT NULL,
    \`updated_at\`  DATETIME    NOT NULL,
    \`deleted_at\`  DATETIME    NULL,
    PRIMARY KEY (\`id\`),
    KEY \`ix_project_owner\` (\`owner_id\`),
    KEY \`ix_project_visibility_deleted\` (\`visibility\`, \`deleted_at\`),
    CONSTRAINT \`fk_project_owner\` FOREIGN KEY (\`owner_id\`) REFERENCES \`user\` (\`id\`) ON DELETE RESTRICT ON UPDATE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE IF NOT EXISTS \`project_member\` (
    \`project_id\` VARCHAR(64) NOT NULL,
    \`user_id\`    VARCHAR(64) NOT NULL,
    \`role_id\`    VARCHAR(64) NULL,
    \`added_by\`   VARCHAR(64) NULL,
    \`created_at\` DATETIME    NOT NULL,
    PRIMARY KEY (\`project_id\`, \`user_id\`),
    KEY \`ix_project_member_user\` (\`user_id\`, \`project_id\`),
    KEY \`ix_project_member_role\` (\`role_id\`),
    CONSTRAINT \`fk_project_member_project\` FOREIGN KEY (\`project_id\`) REFERENCES \`project\` (\`id\`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT \`fk_project_member_user\` FOREIGN KEY (\`user_id\`) REFERENCES \`user\` (\`id\`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT \`fk_project_member_role\` FOREIGN KEY (\`role_id\`) REFERENCES \`role\` (\`id\`) ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT \`fk_project_member_added_by\` FOREIGN KEY (\`added_by\`) REFERENCES \`user\` (\`id\`) ON DELETE SET NULL ON UPDATE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE IF NOT EXISTS \`board\` (
    \`id\`         VARCHAR(64)  NOT NULL,
    \`project_id\` VARCHAR(64)  NOT NULL,
    \`name\`       VARCHAR(120) NOT NULL,
    \`created_by\` VARCHAR(64)  NOT NULL,
    \`created_at\` DATETIME     NOT NULL,
    \`updated_at\` DATETIME     NOT NULL,
    PRIMARY KEY (\`id\`),
    KEY \`ix_board_project\` (\`project_id\`, \`name\`),
    KEY \`ix_board_created_by\` (\`created_by\`),
    CONSTRAINT \`fk_board_project\` FOREIGN KEY (\`project_id\`) REFERENCES \`project\` (\`id\`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT \`fk_board_created_by\` FOREIGN KEY (\`created_by\`) REFERENCES \`user\` (\`id\`) ON DELETE RESTRICT ON UPDATE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE IF NOT EXISTS \`ai_agent\` (
    \`id\`           VARCHAR(64)  NOT NULL,
    \`display_name\` VARCHAR(255) NOT NULL,
    \`description\`  TEXT         NOT NULL,
    \`status\`       ENUM('active','disabled','deleted') NOT NULL DEFAULT 'active',
    \`created_at\`   DATETIME     NOT NULL,
    \`updated_at\`   DATETIME     NOT NULL,
    PRIMARY KEY (\`id\`)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE IF NOT EXISTS \`mcp_token\` (
    \`id\`             VARCHAR(64)  NOT NULL,
    \`token_hash\`     VARCHAR(255) NOT NULL,
    \`display_name\`   VARCHAR(255) NOT NULL,
    \`owner_type\`     ENUM('user','agent') NOT NULL,
    \`owner_user_id\`  VARCHAR(64)  NULL,
    \`owner_agent_id\` VARCHAR(64)  NULL,
    \`scope\`          JSON         NOT NULL,
    \`created_at\`     DATETIME     NOT NULL,
    \`expires_at\`     DATETIME     NULL,
    \`revoked_at\`     DATETIME     NULL,
    \`revoked_by\`     VARCHAR(64)  NULL,
    \`last_used_at\`   DATETIME     NULL,
    PRIMARY KEY (\`id\`),
    UNIQUE KEY \`uq_mcp_token_hash\` (\`token_hash\`),
    KEY \`ix_mcp_token_owner_user\` (\`owner_user_id\`),
    KEY \`ix_mcp_token_owner_agent\` (\`owner_agent_id\`),
    CONSTRAINT \`fk_mcp_token_owner_user\` FOREIGN KEY (\`owner_user_id\`) REFERENCES \`user\` (\`id\`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT \`fk_mcp_token_owner_agent\` FOREIGN KEY (\`owner_agent_id\`) REFERENCES \`ai_agent\` (\`id\`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT \`fk_mcp_token_revoked_by\` FOREIGN KEY (\`revoked_by\`) REFERENCES \`user\` (\`id\`) ON DELETE SET NULL ON UPDATE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE IF NOT EXISTS \`audit_event\` (
    \`id\` VARCHAR(64) NOT NULL,
    \`actor_id\` VARCHAR(64) NOT NULL,
    \`actor_display_name\` VARCHAR(255) NOT NULL,
    \`actor_type\` ENUM('user','agent') NOT NULL,
    \`origin\` ENUM('UI','API','MCP') NOT NULL,
    \`mcp_token_id\` VARCHAR(64) NULL,
    \`project_id\` VARCHAR(64) NULL,
    \`action\` VARCHAR(100) NOT NULL,
    \`target_type\` ENUM('user','role','project','mcp_token','task','system') NOT NULL,
    \`target_id\` VARCHAR(64) NOT NULL,
    \`result\` ENUM('success','failure','rejected') NOT NULL,
    \`metadata\` JSON NOT NULL,
    \`created_at\` DATETIME NOT NULL,
    PRIMARY KEY (\`id\`),
    KEY \`ix_audit_event_filter\` (\`created_at\`, \`actor_id\`, \`origin\`, \`project_id\`, \`action\`, \`target_type\`),
    CONSTRAINT \`fk_audit_event_mcp_token\` FOREIGN KEY (\`mcp_token_id\`) REFERENCES \`mcp_token\` (\`id\`) ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT \`fk_audit_event_project\` FOREIGN KEY (\`project_id\`) REFERENCES \`project\` (\`id\`) ON DELETE SET NULL ON UPDATE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE IF NOT EXISTS \`audit_failure_record\` (
    \`id\` VARCHAR(64) NOT NULL,
    \`operation_id\` VARCHAR(64) NOT NULL,
    \`origin\` ENUM('UI','API','MCP') NOT NULL,
    \`target_type\` VARCHAR(100) NOT NULL,
    \`target_id\` VARCHAR(64) NOT NULL,
    \`sanitized_error\` TEXT NOT NULL,
    \`created_at\` DATETIME NOT NULL,
    PRIMARY KEY (\`id\`),
    KEY \`ix_audit_failure_operation\` (\`operation_id\`),
    KEY \`ix_audit_failure_created\` (\`created_at\`)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE IF NOT EXISTS \`session_invalidation\` (
    \`user_id\` VARCHAR(64) NOT NULL,
    \`invalidated_at\` DATETIME NOT NULL,
    \`reason\` VARCHAR(100) NOT NULL,
    PRIMARY KEY (\`user_id\`),
    CONSTRAINT \`fk_session_invalidation_user\` FOREIGN KEY (\`user_id\`) REFERENCES \`user\` (\`id\`) ON DELETE CASCADE ON UPDATE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
] as const;

/**
 * Canonical list of every table the migration creates, in creation order.
 * Exported for assertions and diagnostics.
 */
export const SCHEMA_TABLES: readonly string[] = [
  'user',
  'session',
  'column',
  'task',
  'subtask',
  'note',
  'tag',
  'task_tag',
  'change_log_entry',
  'role',
  'scope_preset',
  'permission',
  'role_permission',
  'user_role',
  'project',
  'project_member',
  'board',
  'ai_agent',
  'mcp_token',
  'audit_event',
  'audit_failure_record',
  'session_invalidation',
] as const;

/**
 * Idempotent ALTER TABLE statements that upgrade existing tables to the hosted
 * team account schema. MySQL 8.4 does not support ADD COLUMN IF NOT EXISTS, so
 * we catch ER_DUP_FIELDNAME (1060) to make each statement safely re-runnable.
 */
const UPGRADE_STATEMENTS: readonly string[] = [
  // Add hosted account columns to `user` table (originally only id, username, display_name, password_hash).
  "ALTER TABLE `user` ADD COLUMN `email` VARCHAR(255) NOT NULL DEFAULT '' AFTER `display_name`",
  "ALTER TABLE `user` ADD COLUMN `status` ENUM('active','disabled','deleted') NOT NULL DEFAULT 'active' AFTER `password_hash`",
  "ALTER TABLE `user` ADD COLUMN `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP AFTER `status`",
  "ALTER TABLE `user` ADD COLUMN `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP AFTER `created_at`",
  "ALTER TABLE `user` ADD COLUMN `last_login_at` DATETIME NULL AFTER `updated_at`",
  "ALTER TABLE `user` ADD COLUMN `deleted_at` DATETIME NULL AFTER `last_login_at`",
];

/** MySQL error code for duplicate column name. */
const ER_DUP_FIELDNAME = 1060;

/**
 * Applies the schema to the database behind `pool`, creating any tables that do
 * not yet exist. Idempotent: safe to run on every startup because every
 * statement uses `CREATE TABLE IF NOT EXISTS`.
 *
 * Statements run sequentially (parent tables before children) so foreign keys
 * resolve. Uses `pool.query` rather than `pool.execute` because DDL is not a
 * parameterized prepared statement; no untrusted input is interpolated — the
 * statements are static constants.
 *
 * @param pool A `mysql2/promise` pool created from Environment_Config.
 */
export async function migrate(pool: Pool): Promise<void> {
  for (const statement of SCHEMA_STATEMENTS) {
    await pool.query(statement);
  }
  // Upgrade existing tables with new columns (idempotent — ignores duplicate column errors).
  for (const statement of UPGRADE_STATEMENTS) {
    try {
      await pool.query(statement);
    } catch (err: unknown) {
      const code = (err as { errno?: number }).errno;
      if (code !== ER_DUP_FIELDNAME) throw err;
      // Column already exists — safe to ignore.
    }
  }
}
