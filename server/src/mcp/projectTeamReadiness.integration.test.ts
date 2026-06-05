// Task 10.2 — Integration tests for project and team readiness across UI, API, and MCP task flows.
//
// Verifies:
//   1. Project records, project memberships, scoped agent tokens, and global
//      authorized-union task lists are used consistently.
//   2. Agent token creation requires at least one project in scope (Req 9.5).
//   3. Global task list returns only authorized projects/tasks (Req 9.6).
//   4. The system supports at least 1 Team with multiple Users and AI_Agents (Req 1.7).
//   5. Future addition of multiple Teams is possible without transport changes (Req 9.7).
//
// Requirements: 1.7, 9.3, 9.5, 9.6, 9.7

import { describe, it, expect, beforeEach } from 'vitest';
import type { McpToken, OwnerType, PermissionKey, Project, Task, TokenScope } from '@kanban/domain';
import {
  createTokenService,
  hashToken,
  validateCreateTokenInput,
  type TokenRepository,
  type TokenService,
  type CreateTokenInput,
} from './tokenService.js';
import {
  createAuthorizationService,
  type AuthorizationService,
  type Principal,
} from '../authz/authorizationService.js';
import {
  createAuthorizedRepository,
  type AuthorizedRepository,
  type TaskWithProject,
} from '../authz/authorizedRepository.js';
import type { RolePermissionService } from '../authz/rolePermissionService.js';

// ─── Mock Infrastructure ──────────────────────────────────────────────────────

/** Simulated project records. */
const PROJECT_ALPHA: Project = {
  id: 'project-alpha',
  name: 'Alpha',
  description: 'First project',
  active: true,
  createdAt: '2024-01-01T00:00:00Z',
  updatedAt: '2024-01-01T00:00:00Z',
};

const PROJECT_BETA: Project = {
  id: 'project-beta',
  name: 'Beta',
  description: 'Second project',
  active: true,
  createdAt: '2024-01-02T00:00:00Z',
  updatedAt: '2024-01-02T00:00:00Z',
};

/** Simulated tasks with project association. */
function makeTask(id: string, projectId: string | null): TaskWithProject {
  return {
    id,
    title: `Task ${id}`,
    description: '',
    category: '',
    assignee: null,
    creator: { id: 'user-1', displayName: 'User 1', type: 'user' },
    status: 'col-todo',
    subtasks: [],
    notes: [],
    tags: [],
    archived: false,
    createdAt: '2024-01-01T00:00:00Z',
    updatedAt: '2024-01-01T00:00:00Z',
    projectId,
  };
}

const TASKS: TaskWithProject[] = [
  makeTask('task-1', 'project-alpha'),
  makeTask('task-2', 'project-alpha'),
  makeTask('task-3', 'project-beta'),
  makeTask('task-4', null), // legacy task without project
];

/** Membership data: user-1 is member of alpha, user-2 is member of beta, user-3 has both. */
interface MembershipEntry {
  userId: string;
  projectIds: string[];
  permissions: string[];
  isAdmin: boolean;
}

const MEMBERSHIPS: MembershipEntry[] = [
  { userId: 'user-1', projectIds: ['project-alpha'], permissions: ['project:read', 'task:write'], isAdmin: false },
  { userId: 'user-2', projectIds: ['project-beta'], permissions: ['project:read', 'task:write'], isAdmin: false },
  { userId: 'user-3', projectIds: ['project-alpha', 'project-beta'], permissions: ['project:read', 'task:write', 'project:manage', 'system:admin'], isAdmin: true },
];

function getMemberEntry(userId: string): MembershipEntry | undefined {
  return MEMBERSHIPS.find((m) => m.userId === userId);
}

/** Creates a mock RolePermissionService that uses MEMBERSHIPS. */
function createMockRolePermissionService(): RolePermissionService {
  return {
    async resolveUserPermissions(userId, projectId) {
      const entry = getMemberEntry(userId);
      if (!entry) {
        return {
          userId,
          status: 'active' as const,
          projectId: projectId ?? null,
          globalRoles: [],
          projectRole: null,
          permissions: [],
          hasProjectMembership: false,
          hasProjectAccess: false,
        };
      }
      const hasProjectMembership = projectId !== null ? entry.projectIds.includes(projectId) : false;
      const hasProjectAccess = projectId === null || entry.isAdmin || hasProjectMembership;
      return {
        userId,
        status: 'active' as const,
        projectId: projectId ?? null,
        globalRoles: entry.isAdmin ? ['admin' as const] : ['member' as const],
        projectRole: hasProjectMembership ? 'member' as const : null,
        permissions: entry.permissions,
        hasProjectMembership,
        hasProjectAccess,
      };
    },
    async hasPermission(userId, permission, projectId) {
      const resolution = await this.resolveUserPermissions(userId, projectId);
      if (projectId !== null && !resolution.hasProjectAccess) return false;
      return resolution.permissions.includes(permission);
    },
    async listAccessibleProjects(userId) {
      const entry = getMemberEntry(userId);
      if (!entry) return [];
      if (entry.isAdmin) return [PROJECT_ALPHA, PROJECT_BETA];
      return [PROJECT_ALPHA, PROJECT_BETA].filter((p) => entry.projectIds.includes(p.id));
    },
    async resolveProjectMembership(userId, projectId) {
      const entry = getMemberEntry(userId);
      if (!entry || !entry.projectIds.includes(projectId)) return undefined;
      return {
        projectId,
        userId,
        projectRoleId: 'role-member',
        addedBy: 'user-admin',
        createdAt: '2024-01-01T00:00:00Z',
      };
    },
    invalidate() {},
  };
}

function createMockTokenRepository(): TokenRepository & { tokens: McpToken[] } {
  const tokens: McpToken[] = [];
  return {
    tokens,
    async findByHash(tokenHash) { return tokens.find((t) => t.tokenHash === tokenHash); },
    async findById(id) { return tokens.find((t) => t.id === id); },
    async listTokens(filter) {
      return tokens.filter((t) => {
        if (filter?.ownerUserId && t.ownerUserId !== filter.ownerUserId) return false;
        if (filter?.ownerAgentId && t.ownerAgentId !== filter.ownerAgentId) return false;
        return true;
      });
    },
    async insert(token) { tokens.push(token); },
    async updateLastUsedAt(tokenId, lastUsedAt) {
      const token = tokens.find((t) => t.id === tokenId);
      if (token) (token as { lastUsedAt: string | null }).lastUsedAt = lastUsedAt;
    },
    async revoke(tokenId, revokedAt, revokedBy) {
      const token = tokens.find((t) => t.id === tokenId);
      if (token) {
        (token as { revokedAt: string | null }).revokedAt = revokedAt;
        (token as { revokedBy: string | null }).revokedBy = revokedBy;
      }
    },
    async update(tokenId, fields) {
      const token = tokens.find((t) => t.id === tokenId);
      if (token) {
        if (fields.displayName !== undefined) (token as { displayName: string }).displayName = fields.displayName;
        if (fields.scope !== undefined) (token as { scope: TokenScope }).scope = fields.scope;
      }
    },
    async getOwnerStatus() { return 'active'; },
    async getExistingProjectIds(projectIds) {
      const allProjects = new Set(['project-alpha', 'project-beta']);
      return new Set(projectIds.filter((id) => allProjects.has(id)));
    },
    async getExistingPermissionKeys() {
      return new Set(['project:read', 'task:write', 'project:manage', 'user:manage', 'mcp_token:manage', 'audit_log:view', 'system:admin']);
    },
  };
}

// ─── Test Suite ───────────────────────────────────────────────────────────────

describe('Task 10.2: Project and team readiness integration', () => {
  let tokenService: TokenService;
  let tokenRepo: ReturnType<typeof createMockTokenRepository>;
  let authorizationService: AuthorizationService;
  let authorizedRepository: AuthorizedRepository;

  beforeEach(() => {
    tokenRepo = createMockTokenRepository();
    tokenService = createTokenService({
      repository: tokenRepo,
      now: () => new Date('2024-06-15T12:00:00Z'),
      generateId: (() => { let c = 0; return () => `tok-${++c}`; })(),
    });

    const rolePermissionService = createMockRolePermissionService();
    authorizationService = createAuthorizationService({
      rolePermissionService,
      ownerStatusLookup: {
        async getUserStatus() { return 'active'; },
        async getAgentStatus() { return 'active'; },
      },
    });

    authorizedRepository = createAuthorizedRepository({
      authorizationService,
      resolveTaskProject: async (taskId) => {
        const task = TASKS.find((t) => t.id === taskId);
        return task?.projectId ?? null;
      },
      projectLoader: async (userId) => {
        return rolePermissionService.listAccessibleProjects(userId);
      },
      taskLoader: async () => TASKS,
    });
  });

  // ─── Requirement 9.5: Agent token requires at least one project ───────────

  describe('Requirement 9.5: Agent token project scope requirement', () => {
    it('rejects creating an agent token with empty projectIds', async () => {
      const input: CreateTokenInput = {
        displayName: 'Agent without projects',
        ownerType: 'agent',
        ownerUserId: null,
        ownerAgentId: 'agent-1',
        scope: { projectIds: [], permissions: ['project:read', 'task:write'] },
        expiresAt: null,
      };

      await expect(tokenService.create(input)).rejects.toThrow(/scope\.projectIds/);
    });

    it('accepts creating an agent token with at least one project', async () => {
      const input: CreateTokenInput = {
        displayName: 'Agent with project',
        ownerType: 'agent',
        ownerUserId: null,
        ownerAgentId: 'agent-1',
        scope: { projectIds: ['project-alpha'], permissions: ['project:read', 'task:write'] },
        expiresAt: null,
      };

      const result = await tokenService.create(input);
      expect(result.token.scope.projectIds).toContain('project-alpha');
      expect(result.token.ownerType).toBe('agent');
    });

    it('allows user tokens with empty projectIds (only agents are restricted)', async () => {
      const input: CreateTokenInput = {
        displayName: 'User token',
        ownerType: 'user',
        ownerUserId: 'user-1',
        ownerAgentId: null,
        scope: { projectIds: [], permissions: ['project:read'] },
        expiresAt: null,
      };

      const result = await tokenService.create(input);
      expect(result.token.scope.projectIds).toHaveLength(0);
      expect(result.token.ownerType).toBe('user');
    });

    it('validates at input level before scope existence check', () => {
      expect(() => validateCreateTokenInput({
        displayName: 'Agent Token',
        ownerType: 'agent',
        ownerUserId: null,
        ownerAgentId: 'agent-1',
        scope: { projectIds: [], permissions: ['project:read'] },
        expiresAt: null,
      })).toThrow(/scope\.projectIds/);
    });
  });

  // ─── Requirement 9.6: Global task list returns only authorized tasks ──────

  describe('Requirement 9.6: Authorized-union task list filtering', () => {
    it('user-1 (alpha only) sees only alpha tasks and legacy tasks', async () => {
      const principal: Principal = { type: 'user', userId: 'user-1' };
      const visibleTasks = await authorizedRepository.listTasks(principal);

      const visibleIds = visibleTasks.map((t) => t.id);
      expect(visibleIds).toContain('task-1'); // alpha
      expect(visibleIds).toContain('task-2'); // alpha
      expect(visibleIds).not.toContain('task-3'); // beta — not accessible
      // legacy tasks (null projectId) are included if user has at least one project
      expect(visibleIds).toContain('task-4');
    });

    it('user-2 (beta only) sees only beta tasks and legacy tasks', async () => {
      const principal: Principal = { type: 'user', userId: 'user-2' };
      const visibleTasks = await authorizedRepository.listTasks(principal);

      const visibleIds = visibleTasks.map((t) => t.id);
      expect(visibleIds).not.toContain('task-1'); // alpha — not accessible
      expect(visibleIds).not.toContain('task-2'); // alpha — not accessible
      expect(visibleIds).toContain('task-3'); // beta
      expect(visibleIds).toContain('task-4'); // legacy
    });

    it('admin user-3 (both projects) sees all tasks', async () => {
      const principal: Principal = { type: 'user', userId: 'user-3' };
      const visibleTasks = await authorizedRepository.listTasks(principal);

      const visibleIds = visibleTasks.map((t) => t.id);
      expect(visibleIds).toContain('task-1');
      expect(visibleIds).toContain('task-2');
      expect(visibleIds).toContain('task-3');
      expect(visibleIds).toContain('task-4');
    });

    it('token scoped to alpha sees only alpha tasks and legacy tasks', async () => {
      const result = await tokenService.create({
        displayName: 'Alpha token',
        ownerType: 'agent',
        ownerAgentId: 'agent-1',
        scope: { projectIds: ['project-alpha'], permissions: ['project:read', 'task:write'] },
      });

      const principal: Principal = { type: 'token', token: result.token };
      const visibleTasks = await authorizedRepository.filterTasksForPrincipal(principal, TASKS);

      const visibleIds = visibleTasks.map((t) => t.id);
      expect(visibleIds).toContain('task-1');
      expect(visibleIds).toContain('task-2');
      expect(visibleIds).not.toContain('task-3');
      expect(visibleIds).toContain('task-4'); // legacy with at least one scoped project
    });

    it('token scoped to both projects sees all tasks', async () => {
      const result = await tokenService.create({
        displayName: 'Both projects token',
        ownerType: 'agent',
        ownerAgentId: 'agent-2',
        scope: { projectIds: ['project-alpha', 'project-beta'], permissions: ['project:read'] },
      });

      const principal: Principal = { type: 'token', token: result.token };
      const visibleTasks = await authorizedRepository.filterTasksForPrincipal(principal, TASKS);

      expect(visibleTasks).toHaveLength(4);
    });
  });

  // ─── Requirement 9.3: Project membership grants access ────────────────────

  describe('Requirement 9.3: Project membership grants access', () => {
    it('project list returns only accessible projects for user-1', async () => {
      const projects = await authorizedRepository.listProjects('user-1');
      expect(projects.map((p) => p.id)).toEqual(['project-alpha']);
    });

    it('project list returns only accessible projects for user-2', async () => {
      const projects = await authorizedRepository.listProjects('user-2');
      expect(projects.map((p) => p.id)).toEqual(['project-beta']);
    });

    it('admin sees all projects', async () => {
      const projects = await authorizedRepository.listProjects('user-3');
      expect(projects).toHaveLength(2);
    });

    it('unknown user sees no projects', async () => {
      const projects = await authorizedRepository.listProjects('user-unknown');
      expect(projects).toHaveLength(0);
    });
  });

  // ─── Requirement 1.7: Team supports multiple Users and AI_Agents ──────────

  describe('Requirement 1.7: Multiple Users and AI_Agents per team', () => {
    it('supports multiple user tokens on the same team', async () => {
      const token1 = await tokenService.create({
        displayName: 'User 1 token',
        ownerType: 'user',
        ownerUserId: 'user-1',
        scope: { projectIds: ['project-alpha'], permissions: ['project:read'] },
      });
      const token2 = await tokenService.create({
        displayName: 'User 2 token',
        ownerType: 'user',
        ownerUserId: 'user-2',
        scope: { projectIds: ['project-beta'], permissions: ['project:read'] },
      });

      expect(token1.token.id).not.toBe(token2.token.id);
      expect(tokenRepo.tokens).toHaveLength(2);
    });

    it('supports multiple agent tokens scoped to different projects', async () => {
      const agentAlpha = await tokenService.create({
        displayName: 'Agent Alpha',
        ownerType: 'agent',
        ownerAgentId: 'agent-alpha',
        scope: { projectIds: ['project-alpha'], permissions: ['project:read', 'task:write'] },
      });
      const agentBeta = await tokenService.create({
        displayName: 'Agent Beta',
        ownerType: 'agent',
        ownerAgentId: 'agent-beta',
        scope: { projectIds: ['project-beta'], permissions: ['project:read', 'task:write'] },
      });

      expect(agentAlpha.token.ownerAgentId).toBe('agent-alpha');
      expect(agentBeta.token.ownerAgentId).toBe('agent-beta');
      expect(agentAlpha.token.scope.projectIds).toEqual(['project-alpha']);
      expect(agentBeta.token.scope.projectIds).toEqual(['project-beta']);
    });

    it('user tokens and agent tokens can coexist', async () => {
      await tokenService.create({
        displayName: 'User Token',
        ownerType: 'user',
        ownerUserId: 'user-1',
        scope: { projectIds: ['project-alpha'], permissions: ['project:read'] },
      });
      await tokenService.create({
        displayName: 'Agent Token',
        ownerType: 'agent',
        ownerAgentId: 'agent-1',
        scope: { projectIds: ['project-alpha'], permissions: ['project:read', 'task:write'] },
      });

      const all = await tokenService.list();
      expect(all).toHaveLength(2);
      expect(all.some((t) => t.ownerType === 'user')).toBe(true);
      expect(all.some((t) => t.ownerType === 'agent')).toBe(true);
    });
  });

  // ─── Requirement 9.7: Future multiple Teams without transport changes ─────

  describe('Requirement 9.7: Multi-team readiness', () => {
    it('data model supports independent project sets for future teams', async () => {
      // Verify that projects are identified independently and memberships are
      // per-project, so multiple teams can each own different projects without
      // changing the MCP transport contract.
      const alphaAgent = await tokenService.create({
        displayName: 'Team A Agent',
        ownerType: 'agent',
        ownerAgentId: 'agent-team-a',
        scope: { projectIds: ['project-alpha'], permissions: ['project:read', 'task:write'] },
      });
      const betaAgent = await tokenService.create({
        displayName: 'Team B Agent',
        ownerType: 'agent',
        ownerAgentId: 'agent-team-b',
        scope: { projectIds: ['project-beta'], permissions: ['project:read', 'task:write'] },
      });

      // Both tokens authenticate via the same MCP transport (Bearer token)
      const authResultA = await tokenService.authenticate(alphaAgent.plaintext);
      const authResultB = await tokenService.authenticate(betaAgent.plaintext);

      // Scope isolation: each sees only their team's projects
      expect(authResultA.token.scope.projectIds).toEqual(['project-alpha']);
      expect(authResultB.token.scope.projectIds).toEqual(['project-beta']);

      // Filtering works per-token scope
      const tasksForA = await authorizedRepository.filterTasksForPrincipal(
        { type: 'token', token: authResultA.token },
        TASKS,
      );
      const tasksForB = await authorizedRepository.filterTasksForPrincipal(
        { type: 'token', token: authResultB.token },
        TASKS,
      );

      // Each agent sees only their team's tasks (plus legacy)
      expect(tasksForA.some((t) => t.id === 'task-1')).toBe(true); // alpha
      expect(tasksForA.some((t) => t.id === 'task-3')).toBe(false); // beta
      expect(tasksForB.some((t) => t.id === 'task-3')).toBe(true); // beta
      expect(tasksForB.some((t) => t.id === 'task-1')).toBe(false); // alpha
    });
  });

  // ─── Consistency across UI, API, and MCP paths ────────────────────────────

  describe('Consistent authorization across UI/API and MCP paths', () => {
    it('user authorization rejects access to unassigned project', async () => {
      // user-1 tries to access a task in project-beta
      const decision = await authorizationService.authorizeUser({
        userId: 'user-1',
        requiredPermission: 'task:write',
        projectId: 'project-beta',
      });
      expect(decision.allowed).toBe(false);
    });

    it('user authorization allows access to assigned project', async () => {
      const decision = await authorizationService.authorizeUser({
        userId: 'user-1',
        requiredPermission: 'task:write',
        projectId: 'project-alpha',
      });
      expect(decision.allowed).toBe(true);
    });

    it('token authorization rejects access to unscoped project', async () => {
      const result = await tokenService.create({
        displayName: 'Alpha-only token',
        ownerType: 'agent',
        ownerAgentId: 'agent-1',
        scope: { projectIds: ['project-alpha'], permissions: ['project:read', 'task:write'] },
      });

      const decision = await authorizationService.authorizeToken({
        token: result.token,
        requiredPermission: 'task:write',
        projectId: 'project-beta',
      });
      expect(decision.allowed).toBe(false);
    });

    it('token authorization allows access to scoped project', async () => {
      const result = await tokenService.create({
        displayName: 'Alpha token',
        ownerType: 'agent',
        ownerAgentId: 'agent-1',
        scope: { projectIds: ['project-alpha'], permissions: ['project:read', 'task:write'] },
      });

      const decision = await authorizationService.authorizeToken({
        token: result.token,
        requiredPermission: 'task:write',
        projectId: 'project-alpha',
      });
      expect(decision.allowed).toBe(true);
    });

    it('authorized repository gates task mutations with project context', async () => {
      const principal = { type: 'user' as const, userId: 'user-1' };

      // user-1 can mutate alpha tasks
      await expect(
        authorizedRepository.authorizeTaskMutation(principal, 'task-1', 'task:write'),
      ).resolves.toBeUndefined();

      // user-1 cannot mutate beta tasks
      await expect(
        authorizedRepository.authorizeTaskMutation(principal, 'task-3', 'task:write'),
      ).rejects.toThrow();
    });

    it('token principal is rejected for out-of-scope task mutations', async () => {
      const result = await tokenService.create({
        displayName: 'Alpha-only',
        ownerType: 'agent',
        ownerAgentId: 'agent-1',
        scope: { projectIds: ['project-alpha'], permissions: ['project:read', 'task:write'] },
      });

      const principal = { type: 'token' as const, token: result.token };

      // Can access alpha tasks
      await expect(
        authorizedRepository.authorizeTaskMutation(principal, 'task-1', 'task:write'),
      ).resolves.toBeUndefined();

      // Cannot access beta tasks
      await expect(
        authorizedRepository.authorizeTaskMutation(principal, 'task-3', 'task:write'),
      ).rejects.toThrow();
    });
  });
});
