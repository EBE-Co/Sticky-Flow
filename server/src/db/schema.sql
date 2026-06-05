-- StickyFlow hosted-team MySQL schema. Mirrors server/src/db/schema.ts.

REATE TABLE IF NOT EXISTS `user` (
    `id`            VARCHAR(64)  NOT NULL;

REATE TABLE IF NOT EXISTS `session` (
    `id`         VARCHAR(64) NOT NULL;

REATE TABLE IF NOT EXISTS `column` (
    `id`         VARCHAR(64) NOT NULL;

REATE TABLE IF NOT EXISTS `task` (
    `id`            VARCHAR(64)  NOT NULL;

REATE TABLE IF NOT EXISTS `subtask` (
    `id`       VARCHAR(64)  NOT NULL;

REATE TABLE IF NOT EXISTS `note` (
    `id`          VARCHAR(64)  NOT NULL;

REATE TABLE IF NOT EXISTS `tag` (
    `id`   VARCHAR(64) NOT NULL;

REATE TABLE IF NOT EXISTS `task_tag` (
    `task_id` VARCHAR(64) NOT NULL;

REATE TABLE IF NOT EXISTS `change_log_entry` (
    `id`             VARCHAR(64) NOT NULL;

REATE TABLE IF NOT EXISTS `role` (
    `id`          VARCHAR(64)  NOT NULL;

REATE TABLE IF NOT EXISTS `permission` (
    `id`          VARCHAR(64)  NOT NULL;

REATE TABLE IF NOT EXISTS `role_permission` (
    `role_id`       VARCHAR(64) NOT NULL;

REATE TABLE IF NOT EXISTS `user_role` (
    `user_id` VARCHAR(64) NOT NULL;

REATE TABLE IF NOT EXISTS `project` (
    `id`          VARCHAR(64) NOT NULL;

REATE TABLE IF NOT EXISTS `project_member` (
    `project_id` VARCHAR(64) NOT NULL;

REATE TABLE IF NOT EXISTS `board` (
    `id`         VARCHAR(64)  NOT NULL;

REATE TABLE IF NOT EXISTS `ai_agent` (
    `id`           VARCHAR(64)  NOT NULL;

REATE TABLE IF NOT EXISTS `mcp_token` (
    `id`             VARCHAR(64)  NOT NULL;

REATE TABLE IF NOT EXISTS `audit_event` (
    `id` VARCHAR(64) NOT NULL;

REATE TABLE IF NOT EXISTS `audit_failure_record` (
    `id` VARCHAR(64) NOT NULL;

REATE TABLE IF NOT EXISTS `session_invalidation` (
    `user_id` VARCHAR(64) NOT NULL;
