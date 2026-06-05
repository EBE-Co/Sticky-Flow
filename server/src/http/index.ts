// Public surface of the REST API / HTTP server module (task 13.1).
//
// `buildApp` constructs the Fastify application (routes + session-auth
// middleware) from injectable {@link HttpAppDeps}; the pure helpers
// (error mapping, cookie (de)serialization) are exported for reuse and tests.

export { buildApp } from './server.js';
export type { HttpAppDeps, HttpTaskStore, SessionUser } from './deps.js';
export {
  toHttpError,
  statusForCode,
} from './httpError.js';
export type { HttpErrorBody, HttpErrorResponse } from './httpError.js';
export {
  readSessionCookie,
  serializeSessionCookie,
  serializeClearedSessionCookie,
} from './cookie.js';

export {
  registerTokenAdminRoutes,
  toTokenMetadataDto,
} from './tokenAdminRoutes.js';
export type {
  McpTokenMetadataDto,
  McpTokenCreateResponseDto,
  TokenAdminRouteDeps,
} from './tokenAdminRoutes.js';
