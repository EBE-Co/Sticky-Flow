// StickyFlow (kanban-ai-agent-board) — Auth_Service.
//
// Server-side authentication and session management. Responsibilities:
//
//   * login(username, password)        — verify credentials against the stored
//     bcrypt hash, then create + persist a Session (Req 12.1, 12.2, 12.3, 12.4).
//   * authenticateSession(sessionId)   — treat a request as authenticated iff a
//     matching Session exists AND has not expired, returning an
//     OperationContext for the owning User (Req 12.5, 12.6, 21.5).
//   * authenticateAgent(credentials)   — verify an AI_Agent's credential against
//     the MCP token from Environment_Config, returning an OperationContext for
//     the agent Actor (Req 7.8, 7.9, 21.5).
//   * logout(sessionId)                — delete the Session (Req 12.7).
//
// Security notes:
//   * Passwords are only ever stored/compared as bcrypt salted hashes; plaintext
//     is never stored or logged (Req 12.4, 11.5). `hashPassword` is the single
//     helper used to seed users.
//   * A failed login (unknown username OR wrong password) yields ONE generic
//     error message that never reveals which field was wrong (Req 12.3). The
//     unknown-username branch still runs a bcrypt comparison against a fixed
//     dummy hash so the response time does not leak whether the username exists.
//   * The MCP credential is compared in constant time (Req 7.8/7.9) to avoid a
//     timing side-channel.
//
// All configuration (session TTL, MCP token) is read from Environment_Config —
// nothing is hard-coded (Req 21.5 wiring via `createAuthServiceFromConfig`).
//
// The service depends only on a small {@link AuthRepository} abstraction so it
// is fully unit-testable with a mock repository; the production repository
// (`createPoolAuthRepository`) wraps the MySQL data tier.

import { randomUUID, timingSafeEqual } from 'node:crypto';
import * as bcrypt from 'bcrypt';
import { authFailed, validationError } from '@kanban/domain';
import type {
  AccountStatus,
  OperationContext,
  RateLimitConfig,
  Session,
  User,
} from '@kanban/domain';
import type { Config } from '../config/index.js';
import {
  createRateLimitStateMachine,
  rateLimitedAuthFailed,
  type RateLimitStateMachine,
} from './rateLimit.js';
import {
  withConnection,
  withTransaction,
  selectUserByUsername,
  selectUserById,
  insertSession,
  selectSessionById,
  deleteSession,
  updateUserLastLoginAt,
  updateUserPasswordHash,
  deleteSessionsByUserId,
  selectUserStatusById,
  type ConnectionPool,
} from '../db/index.js';

/** Default bcrypt cost factor used when hashing seed passwords. */
export const DEFAULT_BCRYPT_ROUNDS = 10;

/** Default display name for the AI_Agent Actor (Req 7.8). */
export const DEFAULT_AGENT_DISPLAY_NAME = 'AI Agent';

/** Stable id of the AI_Agent Actor recorded against MCP operations. */
export const AGENT_ACTOR_ID = 'agent';

/** Name of the HTTP cookie that carries the session id (set by REST, task 13.1). */
export const SESSION_COOKIE_NAME = 'sid';

/**
 * A fixed, valid bcrypt hash used ONLY to equalize the cost of a failed login
 * when the username does not exist. Comparing the supplied password against
 * this hash makes the unknown-username and wrong-password paths take a similar
 * amount of time, so an attacker cannot use response timing to enumerate valid
 * usernames. It is not a real credential — no plaintext maps to a known user.
 */
export const DUMMY_PASSWORD_HASH =
  '$2b$10$ca0PNrn3wE/oCmTaiNRvhemHiwABm6cANiklFIArhex6b00mkgza.';

/**
 * Single generic message returned for ANY failed login — unknown username or
 * wrong password — so the response never reveals which field was wrong
 * (Req 12.3).
 */
const GENERIC_LOGIN_ERROR = 'Tên đăng nhập hoặc mật khẩu không đúng.';

/** Message used when a session is missing/expired (Req 12.6 — re-login). */
const SESSION_INVALID_ERROR =
  'Phiên đăng nhập không hợp lệ hoặc đã hết hạn. Vui lòng đăng nhập lại.';

/** Message used when an AI_Agent credential is missing/invalid (Req 7.9). */
const AGENT_AUTH_ERROR = 'Xác thực Agent thất bại.';

/**
 * The persistence operations Auth_Service needs, expressed without any
 * connection/transaction detail so the service stays decoupled from the data
 * tier and trivially mockable in unit tests. The production implementation is
 * {@link createPoolAuthRepository}.
 */
export interface AuthRepository {
  /** Look up a user by their unique username, or `undefined` if none. */
  findUserByUsername(username: string): Promise<User | undefined>;
  /** Look up a user by id, or `undefined` if none. */
  findUserById(id: string): Promise<User | undefined>;
  /** Durably persist a freshly created session. */
  createSession(session: Session): Promise<void>;
  /** Look up a session by id, or `undefined` if none. */
  findSessionById(id: string): Promise<Session | undefined>;
  /** Delete a session by id (no error if it does not exist). */
  deleteSession(id: string): Promise<void>;
  /** Delete all sessions for one user, returning the number invalidated when available. */
  deleteSessionsByUserId?(userId: string): Promise<number | void>;
  /** Persist last successful login timestamp. */
  updateUserLastLoginAt?(userId: string, lastLoginAt: string): Promise<void>;
  /** Persist a replacement bcrypt password hash. */
  updateUserPasswordHash?(userId: string, passwordHash: string): Promise<void>;
  /** Read hosted account status; legacy rows default to active. */
  getUserStatus?(userId: string): Promise<AccountStatus | undefined>;
}

/** Verifies a plaintext password against a stored bcrypt hash. */
export type PasswordVerifier = (
  plaintext: string,
  hash: string,
) => Promise<boolean>;

/** Dependencies for {@link createAuthService}. All non-repo deps are optional. */
export interface AuthServiceDeps {
  /** Persistence abstraction (mockable in tests). */
  readonly repository: AuthRepository;
  /** Session lifetime in seconds, from Environment_Config. */
  readonly sessionTtlSeconds: number;
  /** The MCP credential an AI_Agent must present, from Environment_Config. Null when in per-token mode. */
  readonly mcpAuthToken: string | null;
  /** Display name recorded for the agent Actor. Defaults to "AI Agent". */
  readonly agentDisplayName?: string;
  /** Clock injection point (tests control "now"). Defaults to `() => new Date()`. */
  readonly now?: () => Date;
  /** Session-id generator. Defaults to `crypto.randomUUID`. */
  readonly generateSessionId?: () => string;
  /** Password verifier. Defaults to `bcrypt.compare`. */
  readonly verifyPassword?: PasswordVerifier;
  /** Configured minimum password length for password lifecycle operations. */
  readonly minPasswordLength?: number;
  /** Password hash cost for change-password. */
  readonly bcryptRounds?: number;
  /** Optional per-username login failure limiter. */
  readonly loginRateLimit?: RateLimitConfig | RateLimitStateMachine;
  /** Optional per-credential MCP authentication failure limiter. */
  readonly mcpAuthRateLimit?: RateLimitConfig | RateLimitStateMachine;
}

/** The Auth_Service surface (mirrors design.md "Auth_Service"). */
export interface AuthService {
  /** Verify credentials and create+persist a Session (Req 12.1-12.4). */
  login(username: string, password: string): Promise<Session>;
  /** Resolve a session id to an OperationContext (Req 12.5, 12.6, 21.5). */
  authenticateSession(sessionId: string): Promise<OperationContext>;
  /** Resolve an agent credential to an OperationContext (Req 7.8, 7.9). */
  authenticateAgent(credentials: string): Promise<OperationContext>;
  /** Alias for session lookup used by hosted account lifecycle code. */
  getSession(sessionId: string): Promise<OperationContext | null>;
  /** Invalidate every active session for a user within the caller's deadline. */
  invalidateUserSessions(userId: string, deadlineMs: number): Promise<void>;
  /** Change the authenticated user's password after current-password and policy checks. */
  changePassword(actor: OperationContext, input: { currentPassword: string; newPassword: string }): Promise<void>;
  /** Delete the session (logout) (Req 12.7). */
  logout(sessionId: string): Promise<void>;
}

/** Formats a Date as an ISO-8601 instant with second precision (no millis). */
function toIsoSeconds(date: Date): string {
  return `${date.toISOString().slice(0, 19)}Z`;
}

/**
 * Constant-time string equality. Avoids leaking, via comparison time, how many
 * leading characters of a guess matched the secret. Differing lengths short
 * circuit to `false` but still perform one `timingSafeEqual` so the length
 * check itself is not an obvious early-exit.
 */
export function constantTimeEquals(a: string, b: string): boolean {
  const aBuf = Buffer.from(a, 'utf8');
  const bBuf = Buffer.from(b, 'utf8');
  if (aBuf.length !== bBuf.length) {
    // Compare aBuf with itself to spend comparable time, then reject.
    timingSafeEqual(aBuf, aBuf);
    return false;
  }
  return timingSafeEqual(aBuf, bBuf);
}

/**
 * Hashes a plaintext password into a bcrypt salted hash. The ONLY place a
 * plaintext password is turned into stored form; used when seeding users. The
 * plaintext is never persisted or logged (Req 12.4, 11.5).
 */
export function hashPassword(
  plaintext: string,
  rounds: number = DEFAULT_BCRYPT_ROUNDS,
): Promise<string> {
  return bcrypt.hash(plaintext, rounds);
}

/**
 * Builds the production {@link AuthRepository} backed by the MySQL data tier.
 * Reads run on a pooled connection; writes (session create/delete) run inside a
 * transaction so they are durable before the promise resolves (Req 12.2).
 */
export function createPoolAuthRepository(pool: ConnectionPool): AuthRepository {
  return {
    findUserByUsername(username) {
      return withConnection(pool, (conn) =>
        selectUserByUsername(conn, username),
      );
    },
    findUserById(id) {
      return withConnection(pool, (conn) => selectUserById(conn, id));
    },
    createSession(session) {
      return withTransaction(pool, (conn) => insertSession(conn, session));
    },
    findSessionById(id) {
      return withConnection(pool, (conn) => selectSessionById(conn, id));
    },
    deleteSession(id) {
      return withTransaction(pool, (conn) => deleteSession(conn, id));
    },
    deleteSessionsByUserId(userId) {
      return withTransaction(pool, (conn) => deleteSessionsByUserId(conn, userId));
    },
    updateUserLastLoginAt(userId, lastLoginAt) {
      return withTransaction(pool, (conn) => updateUserLastLoginAt(conn, userId, lastLoginAt));
    },
    updateUserPasswordHash(userId, passwordHash) {
      return withTransaction(pool, (conn) => updateUserPasswordHash(conn, userId, passwordHash));
    },
    getUserStatus(userId) {
      return withConnection(pool, (conn) => selectUserStatusById(conn, userId));
    },
  };
}

/**
 * Creates an {@link AuthService} from explicit dependencies. Prefer
 * {@link createAuthServiceFromConfig} for production wiring; this lower-level
 * factory exists so unit tests can inject a mock repository, a fixed clock, a
 * deterministic id generator, and a stub password verifier.
 */
export function createAuthService(deps: AuthServiceDeps): AuthService {
  const {
    repository,
    sessionTtlSeconds,
    mcpAuthToken,
    agentDisplayName = DEFAULT_AGENT_DISPLAY_NAME,
    now = () => new Date(),
    generateSessionId = () => randomUUID(),
    verifyPassword = (plaintext, hash) => bcrypt.compare(plaintext, hash),
    minPasswordLength = 8,
    bcryptRounds = DEFAULT_BCRYPT_ROUNDS,
  } = deps;

  const loginLimiter =
    deps.loginRateLimit === undefined
      ? undefined
      : 'check' in deps.loginRateLimit
        ? deps.loginRateLimit
        : createRateLimitStateMachine(deps.loginRateLimit);
  const mcpAuthLimiter =
    deps.mcpAuthRateLimit === undefined
      ? undefined
      : 'check' in deps.mcpAuthRateLimit
        ? deps.mcpAuthRateLimit
        : createRateLimitStateMachine(deps.mcpAuthRateLimit);

  return {
    async login(username, password) {
      const limiterKey = username.trim().toLowerCase();
      const nowMs = now().getTime();
      const loginDecision = loginLimiter?.check(limiterKey, nowMs);
      if (loginDecision !== undefined && !loginDecision.allowed) {
        throw rateLimitedAuthFailed();
      }

      const user = await repository.findUserByUsername(username);

      if (user === undefined) {
        // Equalize timing with the wrong-password path so the response time
        // does not reveal whether the username exists (Req 12.3).
        await verifyPassword(password, DUMMY_PASSWORD_HASH);
        loginLimiter?.recordFailure(limiterKey, now().getTime());
        throw authFailed(GENERIC_LOGIN_ERROR);
      }

      const status = (await repository.getUserStatus?.(user.id)) ?? 'active';
      if (status !== 'active') {
        await verifyPassword(password, user.passwordHash);
        loginLimiter?.recordFailure(limiterKey, now().getTime());
        throw authFailed(GENERIC_LOGIN_ERROR);
      }

      const matches = await verifyPassword(password, user.passwordHash);
      if (!matches) {
        loginLimiter?.recordFailure(limiterKey, now().getTime());
        throw authFailed(GENERIC_LOGIN_ERROR);
      }

      loginLimiter?.recordSuccess(limiterKey);
      const issuedAt = now();
      const session: Session = {
        id: generateSessionId(),
        userId: user.id,
        createdAt: toIsoSeconds(issuedAt),
        expiresAt: toIsoSeconds(
          new Date(issuedAt.getTime() + sessionTtlSeconds * 1000),
        ),
      };
      await repository.createSession(session);
      await repository.updateUserLastLoginAt?.(user.id, session.createdAt);
      return session;
    },

    async authenticateSession(sessionId) {
      const session = await repository.findSessionById(sessionId);
      if (session === undefined) {
        throw authFailed(SESSION_INVALID_ERROR);
      }

      // Authenticated iff the session exists AND expiresAt is strictly in the
      // future (Req 12.5); otherwise treat as unauthenticated (Req 12.6).
      const expiresAtMs = Date.parse(session.expiresAt);
      if (Number.isNaN(expiresAtMs) || expiresAtMs <= now().getTime()) {
        throw authFailed(SESSION_INVALID_ERROR);
      }

      // The session points at a user; if that user is gone, the session can no
      // longer yield a valid Actor, so treat the request as unauthenticated.
      const user = await repository.findUserById(session.userId);
      if (user === undefined) {
        throw authFailed(SESSION_INVALID_ERROR);
      }
      const status = (await repository.getUserStatus?.(user.id)) ?? 'active';
      if (status !== 'active') {
        throw authFailed(SESSION_INVALID_ERROR);
      }

      // Every returned context carries a valid Actor (Req 21.5).
      return {
        actor: { id: user.id, displayName: user.displayName, type: 'user' },
        origin: 'UI',
      };
    },

    async authenticateAgent(credentials) {
      // When in per-token mode (mcpAuthToken is null), legacy agent authentication
      // is not available — all MCP auth goes through per-user/per-agent tokens (Req 12.5).
      if (mcpAuthToken === null || mcpAuthToken.length === 0) {
        throw authFailed(AGENT_AUTH_ERROR);
      }

      const limiterKey =
        typeof credentials === 'string' && credentials.length > 0
          ? credentials
          : '<missing>';
      const mcpDecision = mcpAuthLimiter?.check(limiterKey, now().getTime());
      if (mcpDecision !== undefined && !mcpDecision.allowed) {
        throw rateLimitedAuthFailed();
      }

      if (
        typeof credentials !== 'string' ||
        credentials.length === 0 ||
        !constantTimeEquals(credentials, mcpAuthToken)
      ) {
        mcpAuthLimiter?.recordFailure(limiterKey, now().getTime());
        throw authFailed(AGENT_AUTH_ERROR);
      }
      mcpAuthLimiter?.recordSuccess(limiterKey);
      // Every returned context carries a valid Actor (Req 21.5).
      return {
        actor: {
          id: AGENT_ACTOR_ID,
          displayName: agentDisplayName,
          type: 'agent',
        },
        origin: 'MCP',
      };
    },

    async getSession(sessionId) {
      try {
        return await this.authenticateSession(sessionId);
      } catch {
        return null;
      }
    },

    async invalidateUserSessions(userId, deadlineMs) {
      const startedAt = Date.now();
      await repository.deleteSessionsByUserId?.(userId);
      if (Date.now() - startedAt > deadlineMs) {
        throw authFailed('Không thể vô hiệu hóa phiên trong thời hạn yêu cầu.');
      }
    },

    async changePassword(actor, input) {
      if (actor.actor.type !== 'user') {
        throw authFailed(SESSION_INVALID_ERROR);
      }
      if (
        typeof input.newPassword !== 'string' ||
        input.newPassword.length < minPasswordLength ||
        input.newPassword.length > 200
      ) {
        throw validationError('Mật khẩu không đáp ứng chính sách.', 'newPassword');
      }
      const user = await repository.findUserById(actor.actor.id);
      if (user === undefined) {
        throw authFailed(SESSION_INVALID_ERROR);
      }
      const status = (await repository.getUserStatus?.(user.id)) ?? 'active';
      if (status !== 'active') {
        throw authFailed(SESSION_INVALID_ERROR);
      }
      const currentPassword =
        typeof input.currentPassword === 'string' ? input.currentPassword : '';
      if (!(await verifyPassword(currentPassword, user.passwordHash))) {
        throw authFailed('Mật khẩu hiện tại không đúng.');
      }
      const passwordHash = await hashPassword(input.newPassword, bcryptRounds);
      await repository.updateUserPasswordHash?.(user.id, passwordHash);
      await repository.deleteSessionsByUserId?.(user.id);
    },

    async logout(sessionId) {
      await repository.deleteSession(sessionId);
    },
  };
}

/** Options for {@link createAuthServiceFromConfig}. */
export interface CreateAuthServiceFromConfigOptions {
  /** Connection pool for the production repository. */
  readonly pool: ConnectionPool;
  /** Validated Environment_Config (provides session TTL and MCP token). */
  readonly config: Config;
  /** Optional display name for the agent Actor. */
  readonly agentDisplayName?: string;
}

/**
 * Production wiring: builds an {@link AuthService} whose repository is backed by
 * the given pool and whose session TTL + MCP credential are read from
 * Environment_Config — never hard-coded (Req 21.5).
 */
export function createAuthServiceFromConfig(
  options: CreateAuthServiceFromConfigOptions,
): AuthService {
  const { pool, config, agentDisplayName } = options;
  return createAuthService({
    repository: createPoolAuthRepository(pool),
    sessionTtlSeconds: config.session.ttlSeconds,
    mcpAuthToken: config.mcp.authToken,
    minPasswordLength: config.productionSecurity.minPasswordLength,
    loginRateLimit: config.productionSecurity.loginRateLimit,
    mcpAuthRateLimit: config.productionSecurity.mcpAuthRateLimit,
    agentDisplayName,
  });
}

/** A description of the session cookie the REST layer should set (task 13.1). */
export interface SessionCookieDescriptor {
  readonly name: string;
  readonly value: string;
  /** Remaining lifetime in seconds (never negative). */
  readonly maxAgeSeconds: number;
  readonly httpOnly: true;
  readonly sameSite: 'lax';
  readonly path: '/';
  /** Whether to mark the cookie Secure (HTTPS-only). */
  readonly secure: boolean;
}

/**
 * Describes the session cookie for a freshly issued session. This is a pure
 * helper — it does NOT set any HTTP header; the REST layer (task 13.1) consumes
 * this descriptor to issue the actual `Set-Cookie`. `maxAgeSeconds` is computed
 * from the session's `expiresAt` relative to now and is clamped at 0.
 */
export function describeSessionCookie(
  session: Session,
  options: { now?: () => Date; secure?: boolean } = {},
): SessionCookieDescriptor {
  const { now = () => new Date(), secure = false } = options;
  const expiresAtMs = Date.parse(session.expiresAt);
  const remainingMs = Number.isNaN(expiresAtMs)
    ? 0
    : expiresAtMs - now().getTime();
  const maxAgeSeconds = Math.max(0, Math.floor(remainingMs / 1000));
  return {
    name: SESSION_COOKIE_NAME,
    value: session.id,
    maxAgeSeconds,
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure,
  };
}
