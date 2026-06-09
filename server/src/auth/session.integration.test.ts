// StickyFlow (kanban-ai-agent-board) — Auth_Service session persistence /
// cookie issuance integration test (task 7.3).
//
// Unlike authService.test.ts (which injects a hand-written mock AuthRepository),
// this suite wires the REAL production repository — `createPoolAuthRepository`
// — on top of an in-memory fake `mysql2` pool/connection. The fake honors the
// driver contract the repository depends on (named-placeholder `execute`,
// begin/commit/rollback/release transaction methods) and dispatches the actual
// SQL emitted by the db layer against Map-backed `user` and `session` tables.
//
// As a result the test exercises the genuine call chain end to end:
//   * login    → repository.createSession → withTransaction → insertSession
//                 (INSERT INTO `session`)
//   * read     → repository.findSessionById / selectSessionById
//                 → withConnection (SELECT FROM `session`)
//   * logout   → repository.deleteSession → withTransaction → deleteSession
//                 (DELETE FROM `session`)
//
// Covered behaviors:
//   1. A successful login durably persists a Session row that is afterwards
//      retrievable through the repository AND the low-level db read, with the
//      correct id / userId / createdAt / expiresAt (Req 12.2).
//   2. `describeSessionCookie` yields the session cookie descriptor the REST
//      layer will emit for that session (Req 12.2).
//   3. logout deletes the Session, after which it is no longer retrievable and
//      `authenticateSession` rejects with AUTH_FAILED (Req 12.7).

import { describe, it, expect, beforeEach } from 'vitest';
import type { FieldPacket } from 'mysql2/promise';
import { AppError, ErrorCode } from '@kanban/domain';
import type { User } from '@kanban/domain';
import {
  createAuthService,
  createPoolAuthRepository,
  describeSessionCookie,
  hashPassword,
  SESSION_COOKIE_NAME,
} from './authService.js';
import {
  withConnection,
  withTransaction,
  insertUser,
  selectSessionById,
  type ConnectionPool,
  type DbConnection,
  type SessionRow,
  type UserRow,
} from '../db/index.js';

// ---------------------------------------------------------------------------
// In-memory fake mysql2 pool/connection.
//
// `FakeDatabase` is the shared committed store (Map-backed `user` and
// `session` tables). Each acquired connection runs statements against it. To
// emulate mysql2 transaction semantics, writes issued between
// `beginTransaction()` and `commit()` are buffered and only applied to the
// committed store on commit; a `rollback()` (or never committing) discards
// them. Reads always observe the committed store. The db layer's flows
// (insert/delete via withTransaction, select via withConnection) therefore see
// realistic durability: a session only "exists" once its inserting transaction
// has committed, and is gone once its deleting transaction commits.
// ---------------------------------------------------------------------------

class FakeDatabase {
  readonly users = new Map<string, UserRow>();
  readonly sessions = new Map<string, SessionRow>();
}

/** mysql2 returns a ResultSetHeader-shaped object for writes; this suffices. */
const WRITE_RESULT = { affectedRows: 1 } as const;
const NO_FIELDS = [] as unknown as FieldPacket[];

function result(rows: unknown): [unknown, FieldPacket[]] {
  return [rows, NO_FIELDS];
}

/**
 * Builds a single fake connection over the shared {@link FakeDatabase}. The
 * `execute` method inspects the SQL the repository generated and routes it to
 * the matching table operation, reading/writing snake_case rows exactly as a
 * real driver would.
 */
function makeConnection(db: FakeDatabase): DbConnection {
  let inTransaction = false;
  let pending: Array<() => void> = [];

  // Apply a mutation now (autocommit) or defer it until COMMIT (transaction).
  const write = (apply: () => void): void => {
    if (inTransaction) {
      pending.push(apply);
    } else {
      apply();
    }
  };

  return {
    async execute(sql: string, values?: unknown): Promise<[unknown, FieldPacket[]]> {
      const params = (values ?? {}) as Record<string, unknown>;

      // --- user table -----------------------------------------------------
      if (sql.includes('INSERT INTO `user`')) {
        write(() => {
          db.users.set(String(params.id), {
            id: String(params.id),
            username: String(params.username),
            display_name: String(params.displayName),
            password_hash: String(params.passwordHash),
          });
        });
        return result(WRITE_RESULT);
      }
      // login records last successful login (real updateUserLastLoginAt path,
      // run inside withTransaction). Treat it as a normal write: stamp the
      // matching row's last_login_at / updated_at when present.
      if (sql.includes('UPDATE `user`') && sql.includes('last_login_at')) {
        const id = String(params.userId);
        const lastLoginAt = params.lastLoginAt;
        write(() => {
          const row = db.users.get(id) as
            | (UserRow & { last_login_at?: unknown; updated_at?: unknown })
            | undefined;
          if (row !== undefined) {
            row.last_login_at = lastLoginAt;
            row.updated_at = lastLoginAt;
          }
        });
        return result(WRITE_RESULT);
      }
      if (sql.includes('FROM `user`') && sql.includes(':username')) {
        const row = [...db.users.values()].find(
          (u) => u.username === params.username,
        );
        return result(row === undefined ? [] : [row]);
      }
      if (sql.includes('FROM `user`') && sql.includes(':id')) {
        const row = db.users.get(String(params.id));
        return result(row === undefined ? [] : [row]);
      }

      // --- session table --------------------------------------------------
      if (sql.includes('INSERT INTO `session`')) {
        const row: SessionRow = {
          id: String(params.id),
          user_id: String(params.userId),
          created_at: String(params.createdAt),
          expires_at: String(params.expiresAt),
        };
        write(() => {
          db.sessions.set(row.id, row);
        });
        return result(WRITE_RESULT);
      }
      if (sql.includes('DELETE FROM `session`')) {
        const id = String(params.id);
        write(() => {
          db.sessions.delete(id);
        });
        return result(WRITE_RESULT);
      }
      if (sql.includes('FROM `session`')) {
        const row = db.sessions.get(String(params.id));
        return result(row === undefined ? [] : [row]);
      }

      throw new Error(`Fake connection received unexpected SQL: ${sql}`);
    },
    // The repository never uses query(); route it through execute for safety.
    query(sql: string, values?: unknown) {
      return this.execute(sql, values);
    },
    async beginTransaction(): Promise<void> {
      inTransaction = true;
      pending = [];
    },
    async commit(): Promise<void> {
      for (const apply of pending) apply();
      pending = [];
      inTransaction = false;
    },
    async rollback(): Promise<void> {
      pending = [];
      inTransaction = false;
    },
    release(): void {
      // No-op: nothing to return to a real pool.
    },
  };
}

/** A fake pool that hands out fresh connections sharing one committed store. */
function makePool(db: FakeDatabase): ConnectionPool {
  return {
    async getConnection(): Promise<DbConnection> {
      return makeConnection(db);
    },
  };
}

// ---------------------------------------------------------------------------
// Fixtures.
// ---------------------------------------------------------------------------

const FIXED_NOW = new Date('2024-01-02T03:04:05Z');
const TTL_SECONDS = 3600;
const MCP_TOKEN = 'super-secret-mcp-token';
const PLAINTEXT_PASSWORD = 'correct horse battery staple';
const SESSION_ID = 'session-fixed-id';

// Low bcrypt cost keeps the real hash/verify fast in tests while still
// exercising the genuine bcrypt verification path inside login().
const BCRYPT_TEST_ROUNDS = 4;

const EXPECTED_CREATED_AT = '2024-01-02T03:04:05Z';
const EXPECTED_EXPIRES_AT = '2024-01-02T04:04:05Z'; // +3600s

async function seedUser(db: FakeDatabase, pool: ConnectionPool): Promise<User> {
  const user: User = {
    id: 'u-1',
    username: 'an',
    displayName: 'An Nguyen',
    passwordHash: await hashPassword(PLAINTEXT_PASSWORD, BCRYPT_TEST_ROUNDS),
  };
  // Seed through the REAL insertUser path so the fake `user` table is populated
  // exactly as production would write it.
  await withTransaction(pool, (conn) => insertUser(conn, user));
  return user;
}

function makeContext() {
  const db = new FakeDatabase();
  const pool = makePool(db);
  const repository = createPoolAuthRepository(pool);
  const service = createAuthService({
    repository,
    sessionTtlSeconds: TTL_SECONDS,
    mcpAuthToken: MCP_TOKEN,
    now: () => FIXED_NOW,
    generateSessionId: () => SESSION_ID,
    // Use the default verifyPassword (real bcrypt.compare).
  });
  return { db, pool, repository, service };
}

let ctx: ReturnType<typeof makeContext>;
let seededUser: User;

beforeEach(async () => {
  ctx = makeContext();
  seededUser = await seedUser(ctx.db, ctx.pool);
});

// ---------------------------------------------------------------------------
// 1. login persists a Session to the (fake) DB (Req 12.2).
// ---------------------------------------------------------------------------

describe('login persists a Session and the cookie is issued (Req 12.2)', () => {
  it('writes a session row to the DB that is retrievable via the repository', async () => {
    const session = await ctx.service.login('an', PLAINTEXT_PASSWORD);

    // The returned session is well formed and bound to the user (Req 12.1).
    expect(session.id).toBe(SESSION_ID);
    expect(session.userId).toBe(seededUser.id);
    expect(session.createdAt).toBe(EXPECTED_CREATED_AT);
    expect(session.expiresAt).toBe(EXPECTED_EXPIRES_AT);

    // It was durably committed to the fake `session` table (real insertSession
    // path through withTransaction).
    const rawRow = ctx.db.sessions.get(SESSION_ID);
    expect(rawRow).toEqual({
      id: SESSION_ID,
      user_id: seededUser.id,
      created_at: '2024-01-02 03:04:05', // MySQL DATETIME form
      expires_at: '2024-01-02 04:04:05',
    });

    // Retrievable through the production repository abstraction (Req 12.2).
    const viaRepo = await ctx.repository.findSessionById(SESSION_ID);
    expect(viaRepo).toEqual(session);
  });

  it('persists a row readable by the low-level selectSessionById with correct fields', async () => {
    const session = await ctx.service.login('an', PLAINTEXT_PASSWORD);

    const fromDb = await withConnection(ctx.pool, (conn) =>
      selectSessionById(conn, session.id),
    );

    expect(fromDb).toBeDefined();
    expect(fromDb?.id).toBe(session.id);
    expect(fromDb?.userId).toBe(seededUser.id);
    expect(fromDb?.createdAt).toBe(EXPECTED_CREATED_AT);
    expect(fromDb?.expiresAt).toBe(EXPECTED_EXPIRES_AT);
  });

  // -------------------------------------------------------------------------
  // 2. describeSessionCookie returns the cookie the REST layer will emit.
  // -------------------------------------------------------------------------
  it('describeSessionCookie returns the session cookie descriptor for the new session', async () => {
    const session = await ctx.service.login('an', PLAINTEXT_PASSWORD);

    const cookie = describeSessionCookie(session, { now: () => FIXED_NOW });

    expect(cookie.name).toBe(SESSION_COOKIE_NAME);
    expect(cookie.value).toBe(session.id);
    expect(cookie.httpOnly).toBe(true);
    expect(cookie.sameSite).toBe('lax');
    expect(cookie.path).toBe('/');
    // Full TTL remains because "now" matches the session's issue time.
    expect(cookie.maxAgeSeconds).toBe(TTL_SECONDS);
    expect(cookie.maxAgeSeconds).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// 3. logout deletes the Session from the (fake) DB (Req 12.7).
// ---------------------------------------------------------------------------

describe('logout deletes the Session from the DB (Req 12.7)', () => {
  it('removes the session so it can no longer be retrieved', async () => {
    const session = await ctx.service.login('an', PLAINTEXT_PASSWORD);

    // Sanity: it exists and authenticates before logout (Req 12.5).
    expect(ctx.db.sessions.has(session.id)).toBe(true);
    const before = await ctx.service.authenticateSession(session.id);
    expect(before.actor.id).toBe(seededUser.id);

    await ctx.service.logout(session.id);

    // The row is gone from the committed store (real deleteSession path).
    expect(ctx.db.sessions.has(session.id)).toBe(false);

    // ...and from both retrieval paths.
    await expect(ctx.repository.findSessionById(session.id)).resolves.toBeUndefined();
    const fromDb = await withConnection(ctx.pool, (conn) =>
      selectSessionById(conn, session.id),
    );
    expect(fromDb).toBeUndefined();
  });

  it('authenticateSession rejects with AUTH_FAILED after logout (Req 12.7, 12.6)', async () => {
    const session = await ctx.service.login('an', PLAINTEXT_PASSWORD);
    await ctx.service.logout(session.id);

    const err = await ctx.service
      .authenticateSession(session.id)
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe(ErrorCode.AUTH_FAILED);
  });
});
