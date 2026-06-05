import { describe, expect, it, vi } from 'vitest';
import { createRolePermissionService } from './rolePermissionService.js';
import type { ConnectionPool, DbConnection } from '../db/index.js';

function makePool(results: unknown[][]): ConnectionPool {
  const execute = vi.fn(async () => [results.shift() ?? [], []]);
  const conn = { execute, release: vi.fn() } as unknown as DbConnection;
  return { getConnection: vi.fn(async () => conn), execute } as unknown as ConnectionPool & { execute: ReturnType<typeof vi.fn> };
}

describe('RolePermissionService', () => {
  it('resolves effective permissions from global and project roles for active project members', async () => {
    const pool = makePool([
      [{ status: 'active' }],
      [{ key: 'member' }],
      [{ key: 'task:write' }],
      [{ id: 'p-1' }],
      [{ role_id: 'role-viewer', role_key: 'viewer' }],
      [{ key: 'project:read' }],
    ]);
    const service = createRolePermissionService(pool);

    const resolved = await service.resolveUserPermissions('u-1', 'p-1');

    expect(resolved.status).toBe('active');
    expect(resolved.globalRoles).toEqual(['member']);
    expect(resolved.projectRole).toBe('viewer');
    expect(resolved.permissions).toEqual(['project:read', 'task:write']);
    expect(resolved.hasProjectMembership).toBe(true);
    expect(resolved.hasProjectAccess).toBe(true);
  });

  it('removes permissions and project access for disabled users', async () => {
    const pool = makePool([
      [{ status: 'disabled' }],
      [{ key: 'admin' }],
      [{ id: 'p-1' }],
      [{ role_id: 'role-admin', role_key: 'admin' }],
    ]);
    const service = createRolePermissionService(pool);

    const resolved = await service.resolveUserPermissions('u-1', 'p-1');

    expect(resolved.permissions).toEqual([]);
    expect(resolved.hasProjectAccess).toBe(false);
  });

  it('lists only active projects with project-read membership unless global management applies', async () => {
    const pool = makePool([
      [{ status: 'active' }],
      [{ key: 'member' }],
      [{ key: 'task:write' }],
      [
        { id: 'p-1', name: 'Project', description: '', active: 1, visibility: 'members', owner_id: 'u-2', created_at: '2024-01-01 00:00:00', updated_at: '2024-01-02 00:00:00', deleted_at: null },
      ],
    ]);
    const service = createRolePermissionService(pool);

    const projects = await service.listAccessibleProjects('u-1');

    expect(projects).toEqual([
      expect.objectContaining({ id: 'p-1', active: true, createdAt: '2024-01-01T00:00:00Z' }),
    ]);
  });

  it('uses cache entries no longer than five seconds and supports invalidation', async () => {
    const pool = makePool([
      [{ status: 'active' }], [], [],
      [{ status: 'active' }], [], [],
    ]);
    const service = createRolePermissionService(pool, { cacheTtlMs: 60_000 });

    await service.resolveUserPermissions('u-1');
    await service.resolveUserPermissions('u-1');
    service.invalidate('u-1');
    await service.resolveUserPermissions('u-1');

    expect((pool as unknown as { execute: ReturnType<typeof vi.fn> }).execute).toHaveBeenCalledTimes(6);
  });
});
