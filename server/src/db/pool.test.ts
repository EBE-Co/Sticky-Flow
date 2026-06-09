import { describe, it, expect } from 'vitest';
import { buildPoolOptions, type PoolTuning } from './pool.js';
import { SCHEMA_STATEMENTS, SCHEMA_TABLES } from './schema.js';
import type { DatabaseConfig } from '../config/index.js';

/** A representative, fully-populated database config (no real secrets). */
function sampleDb(): DatabaseConfig {
  return {
    host: 'db.internal',
    port: 3307,
    database: 'stickyflow',
    user: 'kanban',
    password: 'pw-from-config',
  };
}

describe('buildPoolOptions — reads connection params from config', () => {
  it('maps every DatabaseConfig field onto the mysql2 pool options', () => {
    const db = sampleDb();
    const opts = buildPoolOptions(db);

    // Connection parameters come straight from Environment_Config (Req 9.8),
    // never hard-coded.
    expect(opts.host).toBe(db.host);
    expect(opts.port).toBe(db.port);
    expect(opts.database).toBe(db.database);
    expect(opts.user).toBe(db.user);
    expect(opts.password).toBe(db.password);
  });

  it('enables prepared-statement-friendly + safe defaults', () => {
    const opts = buildPoolOptions(sampleDb());

    // Named placeholders support so the repository can use :name params.
    expect(opts.namedPlaceholders).toBe(true);
    // Defense in depth: one statement per call.
    expect(opts.multipleStatements).toBe(false);
    // DATETIME returned as strings for ISO-8601 second-precision serialization.
    expect(opts.dateStrings).toBe(true);
    expect(opts.charset).toBe('utf8mb4');
  });

  it('applies conservative pool defaults when no tuning is given', () => {
    const opts = buildPoolOptions(sampleDb());
    expect(opts.connectionLimit).toBe(10);
    expect(opts.queueLimit).toBe(0);
    expect(opts.waitForConnections).toBe(true);
  });

  it('honors explicit tuning overrides', () => {
    const tuning: PoolTuning = {
      connectionLimit: 25,
      queueLimit: 100,
      waitForConnections: false,
    };
    const opts = buildPoolOptions(sampleDb(), tuning);
    expect(opts.connectionLimit).toBe(25);
    expect(opts.queueLimit).toBe(100);
    expect(opts.waitForConnections).toBe(false);
  });

  it('does not invent connection params not present in the config', () => {
    // Building options must be a pure projection of the input config: the
    // host/port/user/db/password must equal exactly what was provided.
    const db: DatabaseConfig = {
      host: '127.0.0.1',
      port: 13306,
      database: 'other_db',
      user: 'someone',
      password: 'another-pw',
    };
    const opts = buildPoolOptions(db);
    expect({
      host: opts.host,
      port: opts.port,
      database: opts.database,
      user: opts.user,
      password: opts.password,
    }).toEqual(db);
  });
});

describe('schema migration coverage', () => {
  it('declares all persisted ER-diagram and management tables', () => {
    expect(SCHEMA_TABLES).toEqual([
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
    ]);
  });

  it('provides one idempotent CREATE statement per table', () => {
    expect(SCHEMA_STATEMENTS).toHaveLength(SCHEMA_TABLES.length);
    for (const stmt of SCHEMA_STATEMENTS) {
      expect(stmt).toContain('CREATE TABLE IF NOT EXISTS');
    }
  });

  it('quotes the reserved-word table `column` with backticks', () => {
    const columnStmt = SCHEMA_STATEMENTS.find((s) =>
      s.includes('IF NOT EXISTS `column`'),
    );
    expect(columnStmt).toBeDefined();
  });

  it('creates parent tables before the children that reference them', () => {
    const indexOfTable = (table: string): number =>
      SCHEMA_STATEMENTS.findIndex((s) =>
        s.includes(`IF NOT EXISTS \`${table}\``),
      );

    // Children must appear after their FK parents.
    expect(indexOfTable('session')).toBeGreaterThan(indexOfTable('user'));
    expect(indexOfTable('task')).toBeGreaterThan(indexOfTable('column'));
    expect(indexOfTable('task')).toBeGreaterThan(indexOfTable('user'));
    expect(indexOfTable('subtask')).toBeGreaterThan(indexOfTable('task'));
    expect(indexOfTable('note')).toBeGreaterThan(indexOfTable('task'));
    expect(indexOfTable('task_tag')).toBeGreaterThan(indexOfTable('task'));
    expect(indexOfTable('task_tag')).toBeGreaterThan(indexOfTable('tag'));
    expect(indexOfTable('role_permission')).toBeGreaterThan(indexOfTable('role'));
    expect(indexOfTable('role_permission')).toBeGreaterThan(indexOfTable('permission'));
    expect(indexOfTable('user_role')).toBeGreaterThan(indexOfTable('user'));
    expect(indexOfTable('user_role')).toBeGreaterThan(indexOfTable('role'));
    expect(indexOfTable('project_member')).toBeGreaterThan(indexOfTable('project'));
    expect(indexOfTable('project_member')).toBeGreaterThan(indexOfTable('user'));
    expect(indexOfTable('board')).toBeGreaterThan(indexOfTable('project'));
  });
});
