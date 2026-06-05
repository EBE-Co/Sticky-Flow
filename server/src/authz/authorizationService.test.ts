import { describe, expect, it, vi } from 'vitest';
import type { McpToken, PermissionKey, Project, Task } from '@kanban/domain';
import { createAuthorizationService } from './authorizationService.js';
import type {
  AuthorizationServiceDeps,
  OwnerStatusLookup,
  Principal,
} from './authorizationService.js';
import type {
  EffectivePermissionResolution,
  RolePermissionService,
} from './rolePermissionService.js';

// ─── Helpers ────────────────────────────────────────────────────────────────

function makeResolution(
  overrides: Partial<EffectivePermissionResolution> = {},
): EffectivePermissionResolution {
  return {
    userId: 'u-1',
    status: 'active',
    projectId: null,
    globalRoles: ['member'],
    projectRole: null,
    permissions: ['project:read', 'task:write'],
    hasProjectMembership: true,
    hasProjectAccess: true,
    ...overrides,
  };
}

function makeProject(id: string): Project {
  return {
    id,
    name: `Project ${id}`,
    description: '',
    active: true,
    createdAt: '2024-01-01T00:00:00Z',
    updatedAt: '2024-01-02T00:00:00Z',
  };
}

function makeTask(id: string, projectId?: string): Task & { projectId?: string } {
  return {
    id,
    title: `Task ${id}`,
    description: '',
    category: '',
    assignee: null,
    creator: { id: 'u-1', displayName: 'User', type: 'user' },
    status: 'col-1',
    subtasks: [],
    notes: [],
    tags: [],
    archived: false,
    createdAt: '2024-01-01T00:00:00Z',
    updatedAt: '2024-01-01T00:00:00Z',
    projectId,
  };
}

function makeToken(overrides: Partial<McpToken> = {}): McpToken {
  return {
    id: 'tok-1',
    tokenHash: 'hash',
    displayName: 'Test Token',
    ownerType: 'user',
    ownerUserId: 'u-1',
    ownerAgentId: null,
    scope: { projectIds: ['p-1', 'p-2'], permissions: ['project:read', 'task:write'] },
    createdAt: '2024-01-01T00:00:00Z',
    expiresAt: null,
    revokedAt: null,
    revokedBy: null,
    lastUsedAt: null,
    ...overrides,
  };
}

function makeDeps(overrides: {
  resolution?: EffectivePermissionResolution;
  accessibleProjects?: Project[];
  userStatus?: 'active' | 'disabled' | 'deleted';
  agentStatus?: 'active' | 'disabled' | 'deleted';
} = {}): AuthorizationServiceDeps {
  const resolution = overrides.resolution ?? makeResolution();
  const accessibleProjects = overrides.accessibleProjects ?? [makeProject('p-1'), makeProject('p-2')];

  const rolePermissionService: RolePermissionService = {
    resolveUserPermissions: vi.fn(async () => resolution),
    hasPermission: vi.fn(async (_u, perm) => resolution.permissions.includes(perm)),
    listAccessibleProjects: vi.fn(async () => accessibleProjects),
    resolveProjectMembership: vi.fn(async () => undefined),
    invalidate: vi.fn(),
  };

  const ownerStatusLookup: OwnerStatusLookup = {
    getUserStatus: vi.fn(async () => overrides.userStatus ?? 'active'),
    getAgentStatus: vi.fn(async () => overrides.agentStatus ?? 'active'),
  };

  return { rolePermissionService, ownerStatusLookup };
}

// ─── Tests ──────────────────────────────────────────────────────────────────

describe('AuthorizationService', () => {
  describe('authorizeUser', () => {
    it('allows action when user has required permission and project access', async () => {
      const deps = makeDeps();
      const service = createAuthorizationService(deps);

      const result = await service.authorizeUser({
        userId: 'u-1',
        requiredPermission: 'task:write',
        projectId: 'p-1',
      });

      expect(result).toEqual({ allowed: true });
    });

    it('rejects action when user account is disabled', async () => {
      const deps = makeDeps({ resolution: makeResolution({ status: 'disabled', permissions: [], hasProjectAccess: false }) });
      const service = createAuthorizationService(deps);

      const result = await service.authorizeUser({
        userId: 'u-1',
        requiredPermission: 'task:write',
        projectId: 'p-1',
      });

      expect(result.allowed).toBe(false);
      expect(result.reason).toMatch(/not active/i);
    });

    it('rejects action when user has no project access', async () => {
      const deps = makeDeps({ resolution: makeResolution({ hasProjectAccess: false }) });
      const service = createAuthorizationService(deps);

      const result = await service.authorizeUser({
        userId: 'u-1',
        requiredPermission: 'task:write',
        projectId: 'p-1',
      });

      expect(result.allowed).toBe(false);
      expect(result.reason).toMatch(/project/i);
    });

    it('rejects action when user lacks required permission', async () => {
      const deps = makeDeps({ resolution: makeResolution({ permissions: ['project:read'] }) });
      const service = createAuthorizationService(deps);

      const result = await service.authorizeUser({
        userId: 'u-1',
        requiredPermission: 'user:manage',
        projectId: null,
      });

      expect(result.allowed).toBe(false);
      expect(result.reason).toMatch(/permission/i);
    });

    it('allows non-project-scoped action when user has the permission', async () => {
      const deps = makeDeps({ resolution: makeResolution({ permissions: ['user:manage'] }) });
      const service = createAuthorizationService(deps);

      const result = await service.authorizeUser({
        userId: 'u-1',
        requiredPermission: 'user:manage',
        projectId: null,
      });

      expect(result).toEqual({ allowed: true });
    });
  });

  describe('authorizeToken', () => {
    it('allows action when token has permission and project in scope with active owner', async () => {
      const deps = makeDeps();
      const service = createAuthorizationService(deps);

      const result = await service.authorizeToken({
        token: makeToken(),
        requiredPermission: 'task:write',
        projectId: 'p-1',
      });

      expect(result).toEqual({ allowed: true });
    });

    it('rejects revoked tokens', async () => {
      const deps = makeDeps();
      const service = createAuthorizationService(deps);

      const result = await service.authorizeToken({
        token: makeToken({ revokedAt: '2024-01-05T00:00:00Z' }),
        requiredPermission: 'task:write',
        projectId: 'p-1',
      });

      expect(result.allowed).toBe(false);
      expect(result.reason).toMatch(/revoked/i);
    });

    it('rejects expired tokens', async () => {
      const deps = makeDeps();
      const service = createAuthorizationService(deps);

      const result = await service.authorizeToken({
        token: makeToken({ expiresAt: '2020-01-01T00:00:00Z' }),
        requiredPermission: 'task:write',
        projectId: 'p-1',
      });

      expect(result.allowed).toBe(false);
      expect(result.reason).toMatch(/expired/i);
    });

    it('rejects when owner account is disabled', async () => {
      const deps = makeDeps({ userStatus: 'disabled' });
      const service = createAuthorizationService(deps);

      const result = await service.authorizeToken({
        token: makeToken(),
        requiredPermission: 'task:write',
        projectId: 'p-1',
      });

      expect(result.allowed).toBe(false);
      expect(result.reason).toMatch(/owner/i);
    });

    it('rejects when agent owner is disabled', async () => {
      const deps = makeDeps({ agentStatus: 'disabled' });
      const service = createAuthorizationService(deps);

      const result = await service.authorizeToken({
        token: makeToken({ ownerType: 'agent', ownerUserId: null, ownerAgentId: 'agent-1' }),
        requiredPermission: 'task:write',
        projectId: 'p-1',
      });

      expect(result.allowed).toBe(false);
      expect(result.reason).toMatch(/owner/i);
    });

    it('rejects when permission is not in token scope', async () => {
      const deps = makeDeps();
      const service = createAuthorizationService(deps);

      const result = await service.authorizeToken({
        token: makeToken({ scope: { projectIds: ['p-1'], permissions: ['project:read'] } }),
        requiredPermission: 'task:write',
        projectId: 'p-1',
      });

      expect(result.allowed).toBe(false);
      expect(result.reason).toMatch(/permission/i);
    });

    it('rejects when project is not in token scope', async () => {
      const deps = makeDeps();
      const service = createAuthorizationService(deps);

      const result = await service.authorizeToken({
        token: makeToken({ scope: { projectIds: ['p-1'], permissions: ['task:write'] } }),
        requiredPermission: 'task:write',
        projectId: 'p-99',
      });

      expect(result.allowed).toBe(false);
      expect(result.reason).toMatch(/project/i);
    });

    it('allows non-project-scoped action with matching permission', async () => {
      const deps = makeDeps();
      const service = createAuthorizationService(deps);

      const result = await service.authorizeToken({
        token: makeToken(),
        requiredPermission: 'project:read',
        projectId: null,
      });

      expect(result).toEqual({ allowed: true });
    });
  });

  describe('filterProjectsForUser', () => {
    it('returns only projects the user has access to', async () => {
      const deps = makeDeps({ accessibleProjects: [makeProject('p-1')] });
      const service = createAuthorizationService(deps);

      const result = await service.filterProjectsForUser('u-1', [
        makeProject('p-1'),
        makeProject('p-2'),
        makeProject('p-3'),
      ]);

      expect(result.map((p) => p.id)).toEqual(['p-1']);
    });

    it('returns empty array when user has no accessible projects', async () => {
      const deps = makeDeps({ accessibleProjects: [] });
      const service = createAuthorizationService(deps);

      const result = await service.filterProjectsForUser('u-1', [
        makeProject('p-1'),
        makeProject('p-2'),
      ]);

      expect(result).toEqual([]);
    });
  });

  describe('filterTasksForPrincipal', () => {
    it('filters tasks by user accessible projects', async () => {
      const deps = makeDeps({ accessibleProjects: [makeProject('p-1')] });
      const service = createAuthorizationService(deps);

      const principal: Principal = { type: 'user', userId: 'u-1' };
      const tasks = [
        makeTask('t-1', 'p-1'),
        makeTask('t-2', 'p-2'),
        makeTask('t-3', 'p-1'),
      ];

      const result = await service.filterTasksForPrincipal(principal, tasks as Task[]);

      expect(result.map((t) => t.id)).toEqual(['t-1', 't-3']);
    });

    it('filters tasks by token scope project ids', async () => {
      const deps = makeDeps();
      const service = createAuthorizationService(deps);

      const token = makeToken({ scope: { projectIds: ['p-2'], permissions: ['project:read'] } });
      const principal: Principal = { type: 'token', token };
      const tasks = [
        makeTask('t-1', 'p-1'),
        makeTask('t-2', 'p-2'),
        makeTask('t-3', 'p-3'),
      ];

      const result = await service.filterTasksForPrincipal(principal, tasks as Task[]);

      expect(result.map((t) => t.id)).toEqual(['t-2']);
    });

    it('includes legacy tasks without projectId when user has accessible projects', async () => {
      const deps = makeDeps({ accessibleProjects: [makeProject('p-1')] });
      const service = createAuthorizationService(deps);

      const principal: Principal = { type: 'user', userId: 'u-1' };
      const tasks = [makeTask('t-legacy', undefined)];

      const result = await service.filterTasksForPrincipal(principal, tasks as Task[]);

      expect(result.map((t) => t.id)).toEqual(['t-legacy']);
    });

    it('excludes legacy tasks without projectId when token has empty scope', async () => {
      const deps = makeDeps();
      const service = createAuthorizationService(deps);

      const token = makeToken({ scope: { projectIds: [], permissions: ['project:read'] } });
      const principal: Principal = { type: 'token', token };
      const tasks = [makeTask('t-legacy', undefined)];

      const result = await service.filterTasksForPrincipal(principal, tasks as Task[]);

      expect(result).toEqual([]);
    });
  });
});
