// StickyFlow (kanban-ai-agent-board) — REST API + auth middleware (task 13.1).
//
// Builds the Fastify application that serves the Kanban_Board REST API. BOTH
// the UI path (these routes) and the MCP path (task 12.3) funnel every write
// through the same Task_Store, so validation, audit logging and Sync_Channel
// emission apply identically regardless of Origin (design.md "Nguyên tắc kiến
// trúc"). Here every mutating route runs with an OperationContext whose
// `origin` is `'UI'` (Req 21.1), produced by the session-auth middleware.
//
// Security (Req 12.8): every `/api/*` route EXCEPT login, logout, session and
// health requires a valid session cookie; an unauthenticated request to a
// protected route is rejected with 401 and touches no data. Auth is enforced by
// a global `preHandler` hook (`authenticateRequest`) that resolves the session
// cookie to an OperationContext via `Auth_Service.authenticateSession` and
// attaches it to `request.operationContext`.
//
// The app is built from injectable {@link HttpAppDeps} so it can be served in
// production (real Auth_Service + Task_Store + MySQL) or exercised via
// `app.inject()` in tests with in-memory fakes (task 13.2).

import Fastify from 'fastify';
import type {
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
} from 'fastify';
import { authFailed, isAppError } from '@kanban/domain';
import type {
  BaseGroup,
  OperationContext,
  SubtaskStatus,
} from '@kanban/domain';
import { describeSessionCookie, SESSION_COOKIE_NAME } from '../auth/index.js';
import type { HttpAppDeps } from './deps.js';
import { toHttpError } from './httpError.js';
import {
  readSessionCookie,
  serializeClearedSessionCookie,
  serializeSessionCookie,
} from './cookie.js';
import { createHealthResponse } from '../security/sanitizer.js';
import { registerTokenAdminRoutes } from './tokenAdminRoutes.js';
import { registerLegacyTokenRoutes } from './legacyTokenRoutes.js';
import { registerAdminRoutes } from './adminRoutes.js';

// Augment Fastify's request with the per-request OperationContext attached by
// the session-auth middleware. Public routes leave it undefined.
declare module 'fastify' {
  interface FastifyRequest {
    operationContext?: OperationContext;
  }
}

/** Paths that are reachable WITHOUT a session (Req 12.8). */
const PUBLIC_PATHS: ReadonlySet<string> = new Set<string>([
  '/api/auth/login',
  '/api/auth/logout',
  '/api/auth/session',
  '/health',
  '/mcp',
]);

/** Writes an {@link toHttpError} result to the reply. */
function sendError(reply: FastifyReply, error: unknown): void {
  const { status, body } = toHttpError(error);
  void reply.status(status).send(body);
}

/**
 * Returns the request's authenticated OperationContext, throwing AUTH_FAILED if
 * the middleware did not attach one (defensive — protected routes only run
 * after the auth hook succeeds).
 */
function requireContext(request: FastifyRequest): OperationContext {
  const ctx = request.operationContext;
  if (ctx === undefined) {
    throw authFailed('Vui lòng đăng nhập lại.');
  }
  return ctx;
}

/** Narrow an unknown request body to a string-keyed record. */
function asRecord(body: unknown): Record<string, unknown> {
  return typeof body === 'object' && body !== null
    ? (body as Record<string, unknown>)
    : {};
}

/**
 * Builds the Fastify app with all REST routes and the session-auth middleware.
 * Does not call `listen` — see {@link startHttpServer} (or the caller) for that.
 */
export function buildApp(deps: HttpAppDeps): FastifyInstance {
  const app = Fastify({ logger: false });

  const { authService, store, loadTasks, findUserById, managementService } = deps;
  const trustedCorsOrigins = new Set(deps.trustedCorsOrigins ?? []);

  // Dev reflects browser origins for Vite. Production passes trustedCorsOrigins
  // from validated config, so only configured HTTPS origins receive credentials.
  app.addHook('onRequest', async (request, reply) => {
    const origin = request.headers.origin;
    const originAllowed =
      typeof origin === 'string' &&
      (trustedCorsOrigins.size === 0 || trustedCorsOrigins.has(origin));
    if (originAllowed) {
      void reply.header('access-control-allow-origin', origin);
      void reply.header('access-control-allow-credentials', 'true');
      void reply.header(
        'access-control-allow-headers',
        request.headers['access-control-request-headers'] ?? 'content-type',
      );
      void reply.header('access-control-allow-methods', 'GET,POST,OPTIONS');
      void reply.header('vary', 'Origin');
    }
    if (request.method === 'OPTIONS') {
      return reply.status(originAllowed || trustedCorsOrigins.size === 0 ? 204 : 403).send();
    }
    return undefined;
  });
  const cookieSecure = deps.cookieSecure ?? false;
  const now = deps.now ?? (() => new Date());

  // ---- Auth middleware (Req 12.8) ----------------------------------------
  // Resolves the session cookie to an OperationContext (origin='UI') and
  // attaches it to the request. Public paths skip the check; protected paths
  // with a missing/invalid session are rejected 401 before any handler runs.
  app.addHook('preHandler', async (request, reply) => {
    if (PUBLIC_PATHS.has(request.url.split('?')[0])) {
      return;
    }
    const sessionId = readSessionCookie(request.headers.cookie);
    if (sessionId === undefined) {
      sendError(reply, authFailed('Vui lòng đăng nhập lại.'));
      return reply;
    }
    try {
      request.operationContext = await authService.authenticateSession(sessionId);
    } catch (error) {
      sendError(reply, error);
      return reply;
    }
    return undefined;
  });

  registerAuthRoutes(app, { cookieSecure, now, findUserById, authService, managementService });
  registerBoardRoutes(app, { store, loadTasks, authorizedRepository: deps.authorizedRepository });
  registerTaskRoutes(app, store, loadTasks, deps.authorizedRepository);
  registerColumnTagRoutes(app, store);
  if (managementService !== undefined) {
    registerManagementRoutes(app, managementService);
  }

  // MCP Token Administration routes (Req 11.1-11.7)
  if (deps.tokenService !== undefined) {
    const tokenHasPermission = deps.hasPermission ?? (async () => false);
    registerTokenAdminRoutes(app, {
      tokenService: deps.tokenService,
      hasPermission: tokenHasPermission,
    });
  }

  // Legacy Token Conversion routes (Req 12.1-12.5)
  if (deps.legacyTokenService !== undefined) {
    const legacyHasPermission = deps.hasPermission ?? (async () => false);
    registerLegacyTokenRoutes(app, {
      legacyTokenService: deps.legacyTokenService,
      hasPermission: legacyHasPermission,
    });
  }

  // Admin account management, roles, and audit log routes (Req 6.1-6.8, 8.6)
  if (deps.accountManagementService !== undefined) {
    const adminHasPermission = deps.hasPermission ?? (async () => false);
    registerAdminRoutes(app, {
      accountManagementService: deps.accountManagementService,
      auditLogService: deps.auditLogService,
      hasPermission: adminHasPermission,
      listRoles: deps.listRoles,
      updateRolePermissions: deps.updateRolePermissions,
      onRolePermissionChange: deps.onRolePermissionChange,
    });
  }

  // Health probe (public): status only, no environment or secret config values (Req 10.8).
  app.get('/health', async () => createHealthResponse({ status: 'ok', version: '1.0.0' }));

  return app;
}

/** Registers /api/auth/* routes (login, logout, session). */
function registerAuthRoutes(
  app: FastifyInstance,
  ctx: {
    cookieSecure: boolean;
    now: () => Date;
    findUserById: HttpAppDeps['findUserById'];
    authService: HttpAppDeps['authService'];
    managementService?: HttpAppDeps['managementService'];
  },
): void {
  const { authService, findUserById, cookieSecure, now, managementService } = ctx;

  // POST /api/auth/login — verify credentials, set the session cookie, return
  // the SessionUser. A failed login is a generic 401 AUTH_FAILED (Req 12.3).
  app.post('/api/auth/login', async (request, reply) => {
    const body = asRecord(request.body);
    const username = body.username;
    const password = body.password;
    if (typeof username !== 'string' || typeof password !== 'string') {
      return sendError(reply, authFailed('Tên đăng nhập hoặc mật khẩu không đúng.'));
    }
    try {
      const session = await authService.login(username, password);
      const user = managementService !== undefined
        ? await managementService.getSessionUser(session.userId)
        : await findUserById(session.userId);
      const descriptor = describeSessionCookie(session, {
        now,
        secure: cookieSecure,
      });
      void reply.header('set-cookie', serializeSessionCookie(descriptor));
      return reply.status(200).send(
        user ?? { id: session.userId, username, displayName: username },
      );
    } catch (error) {
      return sendError(reply, error);
    }
  });

  // POST /api/auth/logout — delete the session + clear the cookie. Idempotent:
  // a missing/absent cookie still clears and returns 204.
  app.post('/api/auth/logout', async (request, reply) => {
    const sessionId = readSessionCookie(request.headers.cookie);
    if (sessionId !== undefined) {
      try {
        await authService.logout(sessionId);
      } catch {
        // Logout is best-effort; always clear the client cookie regardless.
      }
    }
    void reply.header(
      'set-cookie',
      serializeClearedSessionCookie(SESSION_COOKIE_NAME, { secure: cookieSecure }),
    );
    return reply.status(204).send();
  });

  // GET /api/auth/session — report whether the request is authenticated. Never
  // a 401: an invalid/absent session yields { authenticated: false }.
  app.get('/api/auth/session', async (request, reply) => {
    const sessionId = readSessionCookie(request.headers.cookie);
    if (sessionId === undefined) {
      return reply.status(200).send({ authenticated: false, user: null });
    }
    try {
      const opContext = await authService.authenticateSession(sessionId);
      const user = managementService !== undefined
        ? await managementService.getSessionUser(opContext.actor.id)
        : await findUserById(opContext.actor.id);
      return reply.status(200).send({
        authenticated: true,
        user:
          user ?? {
            id: opContext.actor.id,
            username: opContext.actor.displayName,
            displayName: opContext.actor.displayName,
          },
      });
    } catch {
      return reply.status(200).send({ authenticated: false, user: null });
    }
  });
}

/** Registers board-data read routes: columns, tasks, tags. */
function registerBoardRoutes(
  app: FastifyInstance,
  ctx: { store: HttpAppDeps['store']; loadTasks: HttpAppDeps['loadTasks']; authorizedRepository?: HttpAppDeps['authorizedRepository'] },
): void {
  const { store, loadTasks, authorizedRepository } = ctx;

  // GET /api/columns — all Columns ordered by position (Req 1.2, 17.4).
  app.get('/api/columns', async (_request, reply) => {
    try {
      return reply.status(200).send(await store.listColumns());
    } catch (error) {
      return sendError(reply, error);
    }
  });

  // GET /api/tags — all Tags (Req 23.4).
  app.get('/api/tags', async (_request, reply) => {
    try {
      return reply.status(200).send(await store.listTags());
    } catch (error) {
      return sendError(reply, error);
    }
  });

  // GET /api/tasks — board data. By default only NON-archived Tasks (Req 1.2);
  // `?archived=true` returns ONLY archived Tasks (the "Archived" view, Req 5.6).
  // Req 1.2, 1.3, 9.6: return only tasks authorized for the session principal.
  app.get('/api/tasks', async (request, reply) => {
    const query = asRecord(request.query);
    const archivedFlag = query.archived;
    const wantArchived =
      archivedFlag === 'true' || archivedFlag === '1' || archivedFlag === true;
    try {
      const ctx = requireContext(request);
      const tasks = await loadTasks();
      const filtered = tasks.filter((task) => task.archived === wantArchived);

      // Apply authorization filtering if repository is available (Req 1.2, 9.6).
      if (authorizedRepository) {
        const principal = { type: 'user' as const, userId: ctx.actor.id };
        const authorized = await authorizedRepository.filterTasksForPrincipal(principal, filtered as any);
        return reply.status(200).send(authorized);
      }

      return reply.status(200).send(filtered);
    } catch (error) {
      return sendError(reply, error);
    }
  });
}

/** Registers per-Task mutation + read routes. */
function registerTaskRoutes(
  app: FastifyInstance,
  store: HttpAppDeps['store'],
  loadTasks: HttpAppDeps['loadTasks'],
  authorizedRepository?: HttpAppDeps['authorizedRepository'],
): void {
  // GET /api/tasks/completed — completed/done listing for the Completed view.
  // Req 1.2, 9.6: return only authorized tasks.
  app.get('/api/tasks/completed', async (request, reply) => {
    try {
      const ctx = requireContext(request);
      const tasks = await loadTasks();
      const completed = tasks.filter((task) => !task.archived && /done|completed/i.test(task.status));

      // Apply authorization filtering if repository is available (Req 1.2, 9.6).
      if (authorizedRepository) {
        const principal = { type: 'user' as const, userId: ctx.actor.id };
        const authorized = await authorizedRepository.filterTasksForPrincipal(principal, completed as any);
        return reply.status(200).send(authorized);
      }

      return reply.status(200).send(completed);
    } catch (error) {
      return sendError(reply, error);
    }
  });

  // POST /api/tasks — create a Task (Req 2.x, 21.1).
  // Req 1.5, 7.5: verify project access before mutation.
  app.post('/api/tasks', async (request, reply) => {
    try {
      const opContext = requireContext(request);
      const body = asRecord(request.body);

      // Authorize project access for the new task's target project.
      if (authorizedRepository && body.boardId) {
        const principal = { type: 'user' as const, userId: opContext.actor.id };
        await authorizedRepository.authorizeProjectAction(principal, body.boardId as string, 'task:write');
      }

      const task = await store.createTask(
        {
          title: body.title as string,
          description: body.description as string | undefined,
          category: body.category as string | undefined,
          assigneeId: body.assigneeId as string | null | undefined,
          columnId: body.columnId as string | undefined,
          boardId: body.boardId as string | undefined,
        },
        opContext,
      );
      return reply.status(201).send(task);
    } catch (error) {
      return sendError(reply, error);
    }
  });

  // POST /api/tasks/:id/move { columnId } (Req 3.x, 17.x).
  // Req 1.5, 7.5: verify project access before mutation.
  app.post('/api/tasks/:id/move', async (request, reply) => {
    try {
      const opContext = requireContext(request);
      const { id } = request.params as { id: string };
      const body = asRecord(request.body);

      if (authorizedRepository) {
        const principal = { type: 'user' as const, userId: opContext.actor.id };
        await authorizedRepository.authorizeTaskMutation(principal, id, 'task:write');
      }

      const task = await store.moveTask(id, body.columnId as string, opContext);
      return reply.status(200).send(task);
    } catch (error) {
      return sendError(reply, error);
    }
  });

  // POST /api/tasks/:id/complete (Req 4.x).
  // Req 1.5, 7.5: verify project access before mutation.
  app.post('/api/tasks/:id/complete', async (request, reply) => {
    try {
      const opContext = requireContext(request);
      const { id } = request.params as { id: string };

      if (authorizedRepository) {
        const principal = { type: 'user' as const, userId: opContext.actor.id };
        await authorizedRepository.authorizeTaskMutation(principal, id, 'task:write');
      }

      const task = await store.completeTask(id, opContext);
      return reply.status(200).send(task);
    } catch (error) {
      return sendError(reply, error);
    }
  });

  // POST /api/tasks/:id/archive (Req 5.x).
  // Req 1.5, 7.5: verify project access before mutation.
  app.post('/api/tasks/:id/archive', async (request, reply) => {
    try {
      const opContext = requireContext(request);
      const { id } = request.params as { id: string };

      if (authorizedRepository) {
        const principal = { type: 'user' as const, userId: opContext.actor.id };
        await authorizedRepository.authorizeTaskMutation(principal, id, 'task:write');
      }

      const task = await store.archiveTask(id, opContext);
      return reply.status(200).send(task);
    } catch (error) {
      return sendError(reply, error);
    }
  });

  // POST /api/tasks/:id/assign { assigneeId } (Req 6.x). `assigneeId: null`
  // clears the assignee.
  // Req 1.5, 7.5: verify project access before mutation.
  app.post('/api/tasks/:id/assign', async (request, reply) => {
    try {
      const opContext = requireContext(request);
      const { id } = request.params as { id: string };
      const body = asRecord(request.body);
      const assigneeId = (body.assigneeId ?? null) as string | null;

      if (authorizedRepository) {
        const principal = { type: 'user' as const, userId: opContext.actor.id };
        await authorizedRepository.authorizeTaskMutation(principal, id, 'task:write');
      }

      const task = await store.assignTask(id, assigneeId, opContext);
      return reply.status(200).send(task);
    } catch (error) {
      return sendError(reply, error);
    }
  });

  // POST /api/tasks/:id/subtasks { title } (Req 14.1).
  // Req 1.5, 7.5: verify project access before mutation.
  app.post('/api/tasks/:id/subtasks', async (request, reply) => {
    try {
      const opContext = requireContext(request);
      const { id } = request.params as { id: string };
      const body = asRecord(request.body);

      if (authorizedRepository) {
        const principal = { type: 'user' as const, userId: opContext.actor.id };
        await authorizedRepository.authorizeTaskMutation(principal, id, 'task:write');
      }

      const subtask = await store.createSubtask(
        id,
        body.title as string,
        opContext,
      );
      return reply.status(201).send(subtask);
    } catch (error) {
      return sendError(reply, error);
    }
  });

  // POST /api/tasks/:id/subtasks/:subtaskId/status { status } (Req 14.4-14.8).
  // Req 1.5, 7.5: verify project access before mutation.
  app.post(
    '/api/tasks/:id/subtasks/:subtaskId/status',
    async (request, reply) => {
      try {
        const opContext = requireContext(request);
        const { id, subtaskId } = request.params as {
          id: string;
          subtaskId: string;
        };
        const body = asRecord(request.body);

        if (authorizedRepository) {
          const principal = { type: 'user' as const, userId: opContext.actor.id };
          await authorizedRepository.authorizeTaskMutation(principal, id, 'task:write');
        }

        const task = await store.updateSubtaskStatus(
          id,
          subtaskId,
          body.status as SubtaskStatus,
          opContext,
        );
        return reply.status(200).send(task);
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );

  // POST /api/tasks/:id/notes { content } (Req 13.4).
  // Req 1.5, 7.5: verify project access before mutation.
  app.post('/api/tasks/:id/notes', async (request, reply) => {
    try {
      const opContext = requireContext(request);
      const { id } = request.params as { id: string };
      const body = asRecord(request.body);

      if (authorizedRepository) {
        const principal = { type: 'user' as const, userId: opContext.actor.id };
        await authorizedRepository.authorizeTaskMutation(principal, id, 'task:write');
      }

      const note = await store.addNote(id, body.content as string, opContext);
      return reply.status(201).send(note);
    } catch (error) {
      return sendError(reply, error);
    }
  });

  // GET /api/tasks/:id/changelog — audit trail, newest first (Req 22.3).
  app.get('/api/tasks/:id/changelog', async (request, reply) => {
    try {
      const { id } = request.params as { id: string };

      // Verify the principal has read access to the task's project before returning changelog.
      if (authorizedRepository) {
        const ctx = requireContext(request);
        const principal = { type: 'user' as const, userId: ctx.actor.id };
        await authorizedRepository.authorizeTaskMutation(principal, id, 'project:read');
      }

      const entries = await store.getChangeLog(id);
      return reply.status(200).send(entries);
    } catch (error) {
      return sendError(reply, error);
    }
  });

  // POST /api/tasks/:id/tags { tagId } — link a Tag (Req 23.5, 23.6).
  // Req 1.5, 7.5: verify project access before mutation.
  app.post('/api/tasks/:id/tags', async (request, reply) => {
    try {
      const opContext = requireContext(request);
      const { id } = request.params as { id: string };
      const body = asRecord(request.body);

      if (authorizedRepository) {
        const principal = { type: 'user' as const, userId: opContext.actor.id };
        await authorizedRepository.authorizeTaskMutation(principal, id, 'task:write');
      }

      const task = await store.addTagToTask(id, body.tagId as string, opContext);
      return reply.status(200).send(task);
    } catch (error) {
      return sendError(reply, error);
    }
  });

  // DELETE /api/tasks/:id/tags/:tagId — unlink a Tag (Req 23.7).
  // Req 1.5, 7.5: verify project access before mutation.
  app.delete('/api/tasks/:id/tags/:tagId', async (request, reply) => {
    try {
      const opContext = requireContext(request);
      const { id, tagId } = request.params as { id: string; tagId: string };

      if (authorizedRepository) {
        const principal = { type: 'user' as const, userId: opContext.actor.id };
        await authorizedRepository.authorizeTaskMutation(principal, id, 'task:write');
      }

      const task = await store.removeTagFromTask(id, tagId, opContext);
      return reply.status(200).send(task);
    } catch (error) {
      return sendError(reply, error);
    }
  });
}

/** Registers column/tag creation routes. */
function registerColumnTagRoutes(
  app: FastifyInstance,
  store: HttpAppDeps['store'],
): void {
  // POST /api/columns { name, baseGroup } (Req 17.2).
  app.post('/api/columns', async (request, reply) => {
    try {
      const opContext = requireContext(request);
      const body = asRecord(request.body);
      const column = await store.createColumn(
        body.name as string,
        body.baseGroup as BaseGroup,
        opContext,
      );
      return reply.status(201).send(column);
    } catch (error) {
      return sendError(reply, error);
    }
  });

  // POST /api/tags { name } (Req 23.2).
  app.post('/api/tags', async (request, reply) => {
    try {
      const opContext = requireContext(request);
      const body = asRecord(request.body);
      const tag = await store.createTag(body.name as string, opContext);
      return reply.status(201).send(tag);
    } catch (error) {
      return sendError(reply, error);
    }
  });
}

/** Re-export for callers that catch AppError at the edge. */
export { isAppError };

function registerManagementRoutes(
  app: FastifyInstance,
  managementService: NonNullable<HttpAppDeps['managementService']>,
): void {
  app.get('/api/projects', async (request, reply) => {
    try {
      return reply.status(200).send(await managementService.listProjects(requireContext(request)));
    } catch (error) { return sendError(reply, error); }
  });
  app.post('/api/projects', async (request, reply) => {
    try {
      const body = asRecord(request.body);
      const project = await managementService.createProject(requireContext(request), { name: body.name as string, description: body.description as string | undefined });
      return reply.status(201).send(project);
    } catch (error) { return sendError(reply, error); }
  });
  app.patch('/api/projects/:id', async (request, reply) => {
    try {
      const { id } = request.params as { id: string };
      const body = asRecord(request.body);
      return reply.status(200).send(await managementService.updateProject(requireContext(request), id, { name: body.name as string | undefined, description: body.description as string | undefined, archived: body.archived as boolean | undefined }));
    } catch (error) { return sendError(reply, error); }
  });
  app.delete('/api/projects/:id', async (request, reply) => {
    try {
      const { id } = request.params as { id: string };
      await managementService.deleteProject(requireContext(request), id);
      return reply.status(204).send();
    } catch (error) { return sendError(reply, error); }
  });
  app.post('/api/projects/:id/members', async (request, reply) => {
    try {
      const { id } = request.params as { id: string };
      const body = asRecord(request.body);
      const member = await managementService.addProjectMember(requireContext(request), id, { userId: body.userId as string, role: body.role as string | undefined });
      return reply.status(201).send(member);
    } catch (error) { return sendError(reply, error); }
  });
  app.delete('/api/projects/:id/members/:userId', async (request, reply) => {
    try {
      const { id, userId } = request.params as { id: string; userId: string };
      await managementService.removeProjectMember(requireContext(request), id, userId);
      return reply.status(204).send();
    } catch (error) { return sendError(reply, error); }
  });
  app.post('/api/boards', async (request, reply) => {
    try {
      const body = asRecord(request.body);
      const board = await managementService.createBoard(requireContext(request), { name: body.name as string, projectId: body.projectId as string | null | undefined });
      return reply.status(201).send(board);
    } catch (error) { return sendError(reply, error); }
  });
  app.post('/api/auth/change-password', async (request, reply) => {
    try {
      const body = asRecord(request.body);
      await managementService.changePassword(requireContext(request), { currentPassword: body.currentPassword as string, newPassword: body.newPassword as string });
      return reply.status(204).send();
    } catch (error) { return sendError(reply, error); }
  });
  app.post('/api/accounts', async (request, reply) => {
    try {
      const body = asRecord(request.body);
      const account = await managementService.createAccount(requireContext(request), { username: body.username as string, displayName: body.displayName as string, password: body.password as string, roles: Array.isArray(body.roles) ? body.roles.filter((r): r is string => typeof r === 'string') : undefined });
      return reply.status(201).send(account);
    } catch (error) { return sendError(reply, error); }
  });
}
