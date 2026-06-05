// StickyFlow (kanban-ai-agent-board) — MySQL connection pool.
//
// Creates and manages a `mysql2/promise` connection pool whose connection
// parameters come EXCLUSIVELY from Environment_Config (`loadConfig().database`)
// — never hard-coded (Req 9.8). The pool is configured for prepared statements
// (`pool.execute(...)`) and named placeholders so the repository layer (task
// 6.2) can run parameterized queries safely.
//
// Requirements: 9.1 (durable MySQL storage), 9.8 (config-driven connection),
// 22.7 (audit log shares this same pool / database).

import {
  createPool,
  type Pool,
  type PoolOptions,
} from 'mysql2/promise';
import type { DatabaseConfig } from '../config/index.js';
import { loadConfig } from '../config/index.js';
import { migrate } from './schema.js';

/** Tuning knobs for the pool that are NOT secrets and have safe defaults. */
export interface PoolTuning {
  /** Max simultaneous connections. mysql2 default is 10. */
  readonly connectionLimit?: number;
  /** Queue depth when all connections are busy; 0 = unbounded. */
  readonly queueLimit?: number;
  /** Whether to wait (vs. error) for a free connection. */
  readonly waitForConnections?: boolean;
}

/** Sensible, conservative defaults applied when {@link PoolTuning} is omitted. */
const DEFAULT_TUNING: Required<PoolTuning> = {
  connectionLimit: 10,
  queueLimit: 0,
  waitForConnections: true,
};

/**
 * Builds the `mysql2` {@link PoolOptions} from validated {@link DatabaseConfig}.
 *
 * Notable fixed options:
 *   * `namedPlaceholders: true` — lets queries use `:name` parameters in
 *     addition to positional `?`, which the repository layer relies on.
 *   * `multipleStatements: false` — defense in depth against SQL injection;
 *     each call runs exactly one statement.
 *   * `dateStrings: true` — DATETIME columns are returned as strings so the
 *     serializer can emit ISO-8601 (second precision) without timezone drift
 *     from JS `Date` round-tripping.
 *   * `charset: 'utf8mb4'` — full Unicode (matches the schema).
 *
 * Exported (separately from {@link createDatabasePool}) so it can be unit
 * tested without opening a socket.
 */
export function buildPoolOptions(
  db: DatabaseConfig,
  tuning: PoolTuning = {},
): PoolOptions {
  const merged = { ...DEFAULT_TUNING, ...tuning };
  return {
    host: db.host,
    port: db.port,
    database: db.database,
    user: db.user,
    password: db.password,
    // Connection behavior.
    waitForConnections: merged.waitForConnections,
    connectionLimit: merged.connectionLimit,
    queueLimit: merged.queueLimit,
    // Safety + correctness.
    namedPlaceholders: true,
    multipleStatements: false,
    dateStrings: true,
    charset: 'utf8mb4',
    // Coerce MySQL DECIMAL/BIGINT oddities to predictable JS values.
    supportBigNumbers: true,
    bigNumberStrings: false,
  };
}

/**
 * Options for {@link createDatabasePool}. Tests inject `database` directly so
 * they never touch `process.env`; production omits it and the params are read
 * from Environment_Config via `loadConfig()`.
 */
export interface CreateDatabasePoolOptions {
  /**
   * Pre-resolved database configuration. When omitted, it is read from
   * `loadConfig().database` (Environment_Config) — the production path.
   */
  readonly database?: DatabaseConfig;
  /** Non-secret pool tuning overrides. */
  readonly tuning?: PoolTuning;
}

/**
 * Creates a new `mysql2/promise` connection pool from Environment_Config.
 *
 * The connection parameters (host, port, database, user, password) are read
 * from `loadConfig().database` unless an explicit `database` config is supplied
 * (used by tests). No parameter is ever hard-coded here (Req 9.8).
 *
 * This does not eagerly open a connection; mysql2 connects lazily on first
 * query, so calling this is cheap and side-effect free with respect to the
 * network.
 */
export function createDatabasePool(
  options: CreateDatabasePoolOptions = {},
): Pool {
  const database = options.database ?? loadConfig().database;
  return createPool(buildPoolOptions(database, options.tuning));
}

/** Module-level singleton so the whole app shares one pool. */
let sharedPool: Pool | undefined;

/**
 * Returns the process-wide shared pool, creating it on first use. Subsequent
 * calls return the same instance. Use this from application wiring; tests that
 * need isolation should call {@link createDatabasePool} directly instead.
 */
export function getPool(options: CreateDatabasePoolOptions = {}): Pool {
  if (sharedPool === undefined) {
    sharedPool = createDatabasePool(options);
  }
  return sharedPool;
}

/**
 * Closes and clears the shared pool if one exists. Safe to call when no pool
 * has been created. Primarily used for graceful shutdown and test cleanup.
 */
export async function closePool(): Promise<void> {
  if (sharedPool !== undefined) {
    const pool = sharedPool;
    sharedPool = undefined;
    await pool.end();
  }
}

/**
 * Convenience helper: create (or reuse) a pool from Environment_Config and run
 * the schema migration against it. Returns the pool so callers can keep using
 * it. Used by server startup wiring (task 6.3) and integration tests.
 */
export async function createPoolAndMigrate(
  options: CreateDatabasePoolOptions = {},
): Promise<Pool> {
  const pool = createDatabasePool(options);
  await migrate(pool);
  return pool;
}
