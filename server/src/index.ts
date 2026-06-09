// @kanban/server — Fastify HTTP + MySQL + MCP_Server + WebSocket backend.
//
// Application entry point and startup wiring (task 13.1). The boot sequence
// follows design.md "Architecture" / startup flow and reads EVERY configuration
// value from Environment_Config — no secret is ever hard-coded (Req 11.3):
//
//   1. loadConfig()              — fail-fast on any missing/invalid env var.
//   2. createPoolAndMigrate()    — open the MySQL pool + run schema migration.
//   3. seedDefaults()            — ensure base Columns + default Tags exist.
//   4. createSyncChannel()       — the WebSocket emitter Task_Store publishes to.
//   5. new TaskStore({...})      — the single business write/read surface.
//   6. createAuthServiceFromConfig() — login / session / agent auth.
//   7. createMcpToolDispatcher() — the MCP `tools/call` pipeline (origin='MCP').
//   8. buildApp({...})           — the Fastify REST app + session-auth middleware.
//   9. app.listen()              — bind the HTTP port (from config).
//  10. attachSyncChannel()       — bind the WebSocket channel to the HTTP server,
//      authenticating each connection via Auth_Service.authenticateSession.
//
// SECURITY: step 9 binds a network port that serves the REST API and (step 10)
// the WebSocket channel. Both are authenticated — REST via the session-cookie
// middleware (Req 12.8), the WebSocket via the same session cookie on connect —
// so no unauthenticated client can read or mutate board data.

import { DOMAIN_PACKAGE } from '@kanban/domain';
import { loadConfig, summarizeConfig } from './config/index.js';
import {
  createPoolAndMigrate,
  seedDefaults,
  loadAllData,
  selectUserById,
  withConnection,
  seedAdminUser,
  CANONICAL_PROJECT_ID,
} from './db/index.js';
import { createAuthServiceFromConfig } from './auth/index.js';
import { createManagementService, createAccountManagementService } from './management/index.js';
import { TaskStore } from './store/index.js';
import { createSyncChannel, attachSyncChannel, createSyncPublisher, createProjectScopedEmitter } from './sync/index.js';
import { createRolePermissionService } from './authz/index.js';
import { createMcpToolDispatcher, createTokenService, registerMcpHttpTransport } from './mcp/index.js';
import { buildApp } from './http/index.js';
import type { HttpAppDeps, SessionUser } from './http/index.js';
import { createAuditLogService, createAuditLogRepository } from './audit/index.js';
import { createPoolAccountRepository } from './db/poolAccountRepository.js';
import { createPoolTokenRepository } from './db/poolTokenRepository.js';

export function describeServer(): string {
  return `@kanban/server depends on ${DOMAIN_PACKAGE}`;
}

/** Handle to the running server (for graceful shutdown / tests). */
export interface RunningServer {
  /** The port the HTTP server is listening on. */
  readonly port: number;
  /** Stops the HTTP + WebSocket servers and closes the MySQL pool. */
  stop(): Promise<void>;
}

/**
 * Boots the full backend: config → DB (migrate + seed) → Sync → Task_Store →
 * Auth → MCP → HTTP → WebSocket. Returns a {@link RunningServer} handle.
 *
 * Any failure during startup (e.g. a missing env var, an unreachable DB)
 * propagates so the process exits non-zero — fail-fast (Req 11.4).
 */
export async function startServer(): Promise<RunningServer> {
  // 1. Configuration (fail-fast). Only a log-safe summary is ever printed.
  const config = loadConfig();
  console.info('Environment_Config loaded', summarizeConfig(config));

  // 2. MySQL pool + schema migration.
  const pool = await createPoolAndMigrate({ database: config.database });

  // 3. Seed base Columns + default Tags and a local admin user (idempotent).
  await seedDefaults(pool);
  const adminSeed = await seedAdminUser(pool);
  if (adminSeed.created) {
    console.info(`Default login created: ${adminSeed.username} / ${adminSeed.password}`);
  }

  // 4. Sync_Channel emitter (Task_Store publishes committed changes here).
  //    The SyncPublisher (task 8.3) adds project-scoped delivery with
  //    authorization rechecking before delivering to individual clients.
  const channel = createSyncChannel();
  const rolePermissionService = createRolePermissionService(pool);
  const publisher = createSyncPublisher({
    checkProjectAccess: async (userId, projectId) => {
      return rolePermissionService.hasPermission(userId, 'project:read', projectId);
    },
  });

  // The ProjectScopedEmitter enriches task events with the project context
  // before passing them to the SyncPublisher for authorized delivery.
  // Currently all tasks belong to the canonical project; once per-project
  // boards/tasks are fully supported, this resolver should query the DB.
  const syncEmitter = createProjectScopedEmitter({
    target: publisher,
    resolveTaskProject: async (_taskId: string) => CANONICAL_PROJECT_ID,
  });

  // 5. Task_Store — single source of truth for writes/reads.
  //    Uses the project-scoped emitter so task events are delivered only to
  //    authorized clients (Req 1.6, 7.8, 9.4).
  const store = new TaskStore({ pool, syncEmitter });

  // 6. Auth_Service (session TTL + MCP token from Environment_Config).
  const authService = createAuthServiceFromConfig({ pool, config });

  // 7. MCP dispatcher (origin='MCP' writes go through the same Task_Store).
  //    Constructed here so the MCP SDK server adapter can consume it; the
  //    REST app does not use it directly but startup must initialize the MCP path.
  //    The Streamable HTTP MCP endpoint (registerMcpHttpTransport) will consume
  //    this dispatcher when a TokenService is available (see mcpHttpTransport.ts).
  const mcpDispatcher = createMcpToolDispatcher({ store, authService });
  void mcpDispatcher;

  // findUserById: resolve a user id to its display-safe identity for the
  // auth/session responses (never exposes the password hash).
  const findUserById = async (id: string): Promise<SessionUser | undefined> => {
    const user = await withConnection(pool, (conn) => selectUserById(conn, id));
    return user === undefined
      ? undefined
      : { id: user.id, username: user.username, displayName: user.displayName };
  };

  // 8. Fastify REST app + session-auth middleware (origin='UI').
  //    Wire all admin services for hosted team account management.
  const accountRepository = createPoolAccountRepository(pool);
  const accountManagementService = createAccountManagementService({
    repository: accountRepository,
    onRoleChange: (userId) => rolePermissionService.invalidate(userId),
  });

  const tokenRepository = createPoolTokenRepository(pool);
  const tokenService = createTokenService({ repository: tokenRepository });

  const auditLogRepository = createAuditLogRepository(pool);
  const auditLogService = createAuditLogService({ repository: auditLogRepository });

  const hasPermission = async (userId: string, permission: string): Promise<boolean> => {
    return rolePermissionService.hasPermission(userId, permission);
  };

  const listRoles = async () => {
    return withConnection(pool, async (conn) => {
      const [roleRows] = await conn.execute('SELECT * FROM `role` ORDER BY `name` ASC') as [Array<{ id: string; key: string; name: string; description: string; editable: number }>, unknown];
      const results = [];
      for (const r of roleRows) {
        const [permRows] = await conn.execute('SELECT p.`key` FROM `permission` p JOIN `role_permission` rp ON rp.`permission_id` = p.`id` WHERE rp.`role_id` = :roleId', { roleId: r.id }) as [Array<{ key: string }>, unknown];
        results.push({
          id: r.id,
          key: r.key,
          name: r.name,
          description: r.description,
          editable: r.editable !== 0,
          permissions: permRows.map((p) => p.key),
        });
      }
      return results;
    });
  };

  const deps: HttpAppDeps = {
    authService,
    store,
    loadTasks: async () => (await loadAllData(pool)).tasks,
    findUserById,
    managementService: createManagementService(pool, {
      // Wire membership removal to authorization cache invalidation (Req 9.4).
      onMembershipChange: (userId) => rolePermissionService.invalidate(userId),
    }),
    accountManagementService,
    tokenService,
    auditLogService,
    hasPermission,
    listRoles,
    onRolePermissionChange: () => rolePermissionService.invalidate(),
    cookieSecure: config.session.cookieSecure,
    trustedCorsOrigins: config.cors.trustedOrigins,
  };
  const app = buildApp(deps);

  // Register the Streamable HTTP MCP endpoint (POST/GET/DELETE /mcp).
  // Authenticates via Bearer token (per-user/per-agent MCP tokens).
  registerMcpHttpTransport({
    app,
    dispatcher: mcpDispatcher,
    tokenService,
    authService,
    // Attribute MCP changes to the linked account's agent/user name (Bug 4).
    resolveOwnerDisplayName: (ownerType, ownerId) =>
      tokenRepository.getOwnerDisplayName?.(ownerType, ownerId),
  });

  // 9. Bind the HTTP port (from Environment_Config). Binds 0.0.0.0 so the
  //    service is reachable; all routes are auth-guarded (Req 12.8).
  await app.listen({ port: config.port, host: '0.0.0.0' });

  // 10. Attach the WebSocket Sync_Channel to the running HTTP server,
  //     authenticating each connection by session cookie. The publisher
  //     is passed so clients are registered for project-scoped delivery.
  const attached = attachSyncChannel({
    server: app.server,
    authenticate: (sessionId) => authService.authenticateSession(sessionId),
    channel,
    publisher,
  });

  return {
    port: config.port,
    async stop(): Promise<void> {
      attached.close();
      await app.close();
      await pool.end();
    },
  };
}

// Boot when run directly (node dist/index.js). Errors are fatal (Req 11.4).
// Use URL normalization instead of string concatenation so Windows drive paths
// (`/C:/...`) and Linux paths are both detected correctly.
const isMain =
  typeof process !== 'undefined' &&
  process.argv[1] !== undefined &&
  import.meta.url === new URL(`file:${process.argv[1]}`).href;

if (isMain) {
  startServer().catch((error: unknown) => {
    // The error message already names what failed (e.g. missing env vars) and
    // never includes secret values (Req 11.5).
    console.error('Server failed to start:', error);
    process.exitCode = 1;
  });
}
