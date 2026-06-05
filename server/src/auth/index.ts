// Public surface of the Auth_Service module.
//
// Server-side login, session validation, agent authentication, and logout.
// All configuration (session TTL, MCP credential) is read from
// Environment_Config via `createAuthServiceFromConfig`.

export {
  createAuthService,
  createAuthServiceFromConfig,
  createPoolAuthRepository,
  hashPassword,
  constantTimeEquals,
  describeSessionCookie,
  DEFAULT_BCRYPT_ROUNDS,
  DEFAULT_AGENT_DISPLAY_NAME,
  AGENT_ACTOR_ID,
  SESSION_COOKIE_NAME,
  DUMMY_PASSWORD_HASH,
} from './authService.js';
export {
  createRateLimitStateMachine,
  rateLimitedAuthFailed,
} from './rateLimit.js';
export type { RateLimitDecision, RateLimitStateMachine } from './rateLimit.js';
export type {
  AuthService,
  AuthServiceDeps,
  AuthRepository,
  PasswordVerifier,
  CreateAuthServiceFromConfigOptions,
  SessionCookieDescriptor,
} from './authService.js';
