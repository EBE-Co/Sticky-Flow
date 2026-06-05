// StickyFlow — Admin REST Endpoints (task 8.1).
//
// Implements the admin API for account management, roles, and audit log:
//   GET    /api/admin/users?page=...          — list users (paginated, sanitized)
//   POST   /api/admin/users                   — create a new user
//   PATCH  /api/admin/users/:id               — update user profile/role
//   POST   /api/admin/users/:id/disable       — disable a user
//   POST   /api/admin/users/:id/enable        — re-enable a user
//   DELETE /api/admin/users/:id               — delete/anonymize a user
//   POST   /api/admin/users/:id/reset-password — admin password reset
//   GET    /api/admin/roles                   — list roles with permissions
//   PATCH  /api/admin/roles/:id/permissions   — update role permissions
//   GET    /api/admin/audit-log               — query audit log with filters
//
// Security invariants:
//   - All endpoints require session authentication (global preHandler).
//   - All endpoints require the relevant admin permission (user:manage or audit_log:view).
//   - Non-admin users receive 401/403 (Req 6.6).
//   - Responses never expose password or passwordHash fields (Req 6.2, 6.3).
//
// Requirements: 6.1, 6.2, 6.3, 6.6, 6.8, 8.6, 11.1, 11.2, 12.1

import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import type { OperationContext } from '@kanban/domain';
import { authFailed, validationError } from '@kanban/domain';
import type { AccountManagementService } from '../management/index.js';
import type { AuditLogService, AuditLogFilter } from '../audit/index.js';
import { toHttpError } from './httpError.js';

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** Narrow an unknown request body to a string-keyed record. */
function asRecord(body: unknown): Record<string, unknown> {
  return typeof body === 'object' && body !== null
    ? (body as Record<string, unknown>)
    : {};
}

/** Writes an error response to the reply. */
function sendError(reply: FastifyReply, error: unknown): void {
  const { status, body } = toHttpError(error);
  void reply.status(status).send(body);
}

/** Gets the authenticated OperationContext or throws. */
function requireContext(request: FastifyRequest): OperationContext {
  const ctx = request.operationContext;
  if (ctx === undefined) {
    throw authFailed('Vui lòng đăng nhập lại.');
  }
  return ctx;
}

// ─── Route Deps ───────────────────────────────────────────────────────────────

export interface AdminRouteDeps {
  accountManagementService: AccountManagementService;
  auditLogService?: AuditLogService;
  /**
   * Checks whether the actor has the required admin permission.
   * Called with the actor's user ID and the permission key.
   */
  hasPermission: (userId: string, permission: string) => Promise<boolean>;
  /**
   * Lists all roles (with their permissions) for the roles endpoint.
   * Returns roles with their assigned permission keys.
   */
  listRoles?: () => Promise<RoleWithPermissions[]>;
  /**
   * Updates role permissions. Takes a role ID and permission keys.
   */
  updateRolePermissions?: (roleId: string, permissions: string[]) => Promise<RoleWithPermissions>;
  /**
   * Called after a role's permissions are updated so that authorization
   * caches can be invalidated (Req 7.8). If not provided, no invalidation occurs.
   */
  onRolePermissionChange?: () => void;
}

export interface RoleWithPermissions {
  id: string;
  key: string;
  name: string;
  description: string;
  editable: boolean;
  permissions: string[];
}

// ─── Route Registration ───────────────────────────────────────────────────────

/**
 * Registers admin account management, role, and audit log routes on the Fastify app.
 * All routes require session authentication (handled by the global preHandler)
 * and the appropriate admin permission.
 */
export function registerAdminRoutes(
  app: FastifyInstance,
  deps: AdminRouteDeps,
): void {
  const { accountManagementService, auditLogService, hasPermission, listRoles, updateRolePermissions, onRolePermissionChange } = deps;

  // ── Permission guard helpers ──────────────────────────────────────────────

  /** Verifies the requesting user has user management permission (Req 6.6). */
  async function requireUserAdmin(request: FastifyRequest): Promise<OperationContext> {
    const ctx = requireContext(request);
    const allowed = await hasPermission(ctx.actor.id, 'user:manage');
    if (!allowed) {
      throw authFailed('Bạn không có quyền quản lý tài khoản người dùng.');
    }
    return ctx;
  }

  /** Verifies the requesting user has audit log view permission. */
  async function requireAuditViewer(request: FastifyRequest): Promise<OperationContext> {
    const ctx = requireContext(request);
    const allowed = await hasPermission(ctx.actor.id, 'audit_log:view');
    if (!allowed) {
      throw authFailed('Bạn không có quyền xem nhật ký kiểm toán.');
    }
    return ctx;
  }

  // ── Account Management Routes ─────────────────────────────────────────────

  // GET /api/admin/users — paginated user list (Requirement 6.1)
  // Returns sanitized PublicUserDto with no password fields.
  app.get('/api/admin/users', async (request, reply) => {
    try {
      await requireUserAdmin(request);
      const query = asRecord(request.query);
      const users = await accountManagementService.listUsers();

      // Simple pagination
      const page = Math.max(1, parseInt(String(query.page ?? '1'), 10) || 1);
      const pageSize = Math.min(100, Math.max(1, parseInt(String(query.pageSize ?? '20'), 10) || 20));
      const start = (page - 1) * pageSize;
      const paginatedUsers = users.slice(start, start + pageSize);

      return reply.status(200).send({
        items: paginatedUsers,
        total: users.length,
        page,
        pageSize,
      });
    } catch (error) {
      return sendError(reply, error);
    }
  });

  // POST /api/admin/users — create a new user (Requirement 6.2)
  // Returns sanitized PublicUserDto (no password fields).
  app.post('/api/admin/users', async (request, reply) => {
    try {
      const ctx = await requireUserAdmin(request);
      const body = asRecord(request.body);

      const user = await accountManagementService.createUser(ctx, {
        username: body.username as string,
        email: body.email as string,
        displayName: body.displayName as string,
        password: body.password as string,
        role: body.role as string,
      });

      return reply.status(201).send(user);
    } catch (error) {
      return sendError(reply, error);
    }
  });

  // PATCH /api/admin/users/:id — update user profile or role (Requirement 6.3)
  // Returns sanitized PublicUserDto (no password fields).
  app.patch('/api/admin/users/:id', async (request, reply) => {
    try {
      const ctx = await requireUserAdmin(request);
      const { id } = request.params as { id: string };
      const body = asRecord(request.body);

      const user = await accountManagementService.updateUser(ctx, id, {
        username: body.username as string | undefined,
        email: body.email as string | undefined,
        displayName: body.displayName as string | undefined,
        role: body.role as string | undefined,
      });

      return reply.status(200).send(user);
    } catch (error) {
      return sendError(reply, error);
    }
  });

  // POST /api/admin/users/:id/disable — disable a user (Requirement 6.4)
  // Blocks login, invalidates sessions and owned MCP tokens.
  app.post('/api/admin/users/:id/disable', async (request, reply) => {
    try {
      const ctx = await requireUserAdmin(request);
      const { id } = request.params as { id: string };
      const user = await accountManagementService.disableUser(ctx, id);
      return reply.status(200).send(user);
    } catch (error) {
      return sendError(reply, error);
    }
  });

  // POST /api/admin/users/:id/enable — re-enable a user (Requirement 13.4)
  app.post('/api/admin/users/:id/enable', async (request, reply) => {
    try {
      const ctx = await requireUserAdmin(request);
      const { id } = request.params as { id: string };
      const user = await accountManagementService.enableUser(ctx, id);
      return reply.status(200).send(user);
    } catch (error) {
      return sendError(reply, error);
    }
  });

  // DELETE /api/admin/users/:id — delete/anonymize a user (Requirement 6.5)
  // Preserves audit actor identifiers. Prevents last admin deletion.
  app.delete('/api/admin/users/:id', async (request, reply) => {
    try {
      const ctx = await requireUserAdmin(request);
      const { id } = request.params as { id: string };
      await accountManagementService.deleteUser(ctx, id);
      return reply.status(204).send();
    } catch (error) {
      return sendError(reply, error);
    }
  });

  // POST /api/admin/users/:id/reset-password — admin password reset (Requirement 14.4)
  // Stores salted bcrypt hash; plaintext never in response.
  app.post('/api/admin/users/:id/reset-password', async (request, reply) => {
    try {
      const ctx = await requireUserAdmin(request);
      const { id } = request.params as { id: string };
      const body = asRecord(request.body);

      if (typeof body.password !== 'string' || body.password.length === 0) {
        throw validationError('Mật khẩu mới không được để trống.', 'password');
      }

      const user = await accountManagementService.resetPassword(ctx, id, body.password);
      return reply.status(200).send(user);
    } catch (error) {
      return sendError(reply, error);
    }
  });

  // ── Role Routes ───────────────────────────────────────────────────────────

  // GET /api/admin/roles — list roles with their permissions
  app.get('/api/admin/roles', async (request, reply) => {
    try {
      await requireUserAdmin(request);
      if (listRoles === undefined) {
        return reply.status(200).send([]);
      }
      const roles = await listRoles();
      return reply.status(200).send(roles);
    } catch (error) {
      return sendError(reply, error);
    }
  });

  // PATCH /api/admin/roles/:id/permissions — update role permissions
  app.patch('/api/admin/roles/:id/permissions', async (request, reply) => {
    try {
      await requireUserAdmin(request);
      const { id } = request.params as { id: string };
      const body = asRecord(request.body);

      if (!Array.isArray(body.permissions)) {
        throw validationError('Danh sách quyền không hợp lệ.', 'permissions');
      }
      const permissions = (body.permissions as unknown[]).filter(
        (p): p is string => typeof p === 'string',
      );

      if (updateRolePermissions === undefined) {
        throw validationError('Chức năng cập nhật quyền chưa được kích hoạt.', 'roleId');
      }

      const updated = await updateRolePermissions(id, permissions);
      // Invalidate all authorization caches so permission changes affect
      // subsequent requests within 5 seconds (Req 7.8).
      onRolePermissionChange?.();
      return reply.status(200).send(updated);
    } catch (error) {
      return sendError(reply, error);
    }
  });

  // ── Audit Log Routes ──────────────────────────────────────────────────────

  // GET /api/admin/audit-log — query audit events with filters (Requirement 8.6)
  app.get('/api/admin/audit-log', async (request, reply) => {
    try {
      await requireAuditViewer(request);

      if (auditLogService === undefined) {
        return reply.status(200).send({ items: [], total: 0, page: 1, pageSize: 50 });
      }

      const query = asRecord(request.query);
      const filter: AuditLogFilter = {};

      if (typeof query.startTime === 'string' && query.startTime.length > 0) {
        filter.startTime = query.startTime;
      }
      if (typeof query.endTime === 'string' && query.endTime.length > 0) {
        filter.endTime = query.endTime;
      }
      if (typeof query.actorId === 'string' && query.actorId.length > 0) {
        filter.actorId = query.actorId;
      }
      if (typeof query.origin === 'string' && query.origin.length > 0) {
        filter.origin = query.origin as AuditLogFilter['origin'];
      }
      if (typeof query.projectId === 'string' && query.projectId.length > 0) {
        filter.projectId = query.projectId;
      }
      if (typeof query.action === 'string' && query.action.length > 0) {
        filter.action = query.action;
      }
      if (typeof query.targetType === 'string' && query.targetType.length > 0) {
        filter.targetType = query.targetType as AuditLogFilter['targetType'];
      }
      if (typeof query.targetId === 'string' && query.targetId.length > 0) {
        filter.targetId = query.targetId;
      }
      if (typeof query.limit === 'string' && query.limit.length > 0) {
        filter.limit = parseInt(query.limit, 10) || undefined;
      }
      if (typeof query.offset === 'string' && query.offset.length > 0) {
        filter.offset = parseInt(query.offset, 10) || undefined;
      }

      const result = await auditLogService.queryEvents(filter);
      const page = parseInt(String(query.page ?? '1'), 10) || 1;
      const pageSize = parseInt(String(query.pageSize ?? '50'), 10) || 50;
      return reply.status(200).send({ items: result.events, total: result.total, page, pageSize });
    } catch (error) {
      return sendError(reply, error);
    }
  });
}
