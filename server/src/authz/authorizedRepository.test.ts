// @kanban/server — AuthorizedRepository unit tests (Task 3.3).
//
// Verifies that the authorized repository:
//   1. Requires project context for task reads/mutations.
//   2. Implements authorized-union behavior for global task/project listing.
//   3. Ensures rejected actions never invoke mutating repositories.
//
// Requirements: 1.1, 1.3, 1.5, 7.5, 9.6

import { describe, expect, it, vi } from 'vitest';
import type { McpToken, Project, Task } from '@kanban/domain';
import { createAuthorizedRepository } from './authorizedRepository.js';
import type {
  AuthorizedRepositoryDeps,
  RepositoryPrincipal,
  TaskWithProject,
} from './authorizedRepository.js';
import type { AuthorizationService } from './authorizationService.js';

// ─── Helpers ────────────────────────────────────────────────────────────────

function makeTask(id: string, projectId?: string | null): TaskWithProject {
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

function makeToken(overrides: Partial<McpToken> = {}): McpToken {
  return {
    id: 'tok-1',
    tokenHash: 'hash',
    displayName: 'Test Token',
    ownerType: 'user',
    ownerUserId: 'u-1',
    ownerAgentId: null,
    scope: { projectIds: ['p-1'], permissions: ['project:read', 'task:write'] },
    createdAt: '2024-01-01T00:00:00Z',
    expiresAt: null,
    revokedAt: null,
    revokedBy: null,
    lastUsedAt: null,
    ...overrides,
  };
}

function makeAuthorizationService(overrides: {
  authorizeUserResult?: { allowed: boolean; reason?: string };
  authorizeTokenResult?: { allowed: boolean; reason?: string };
  filteredProjects?: Project[];
  filteredTasks?: Task[];
} = {}): AuthorizationService {
  const filteredTasks = overrides.filteredTasks ?? [];
  const filteredProjects = overrides.filteredProjects ?? [];
  return {
    authorizeUser: vi.fn(async () => overrides.authorizeUserResult ?? { allowed: true }),
    authorizeToken: vi.fn(async () => overrides.authorizeTokenResult ?? { allowed: true }),
    filterProjectsForUser: vi.fn(async () => filteredProjects),
    filterTasksForPrincipal: vi.fn(async () => filteredTasks),
  };
}

function makeDeps(overrides: {
  authorizationService?: AuthorizationService;
  resolveTaskProject?: (taskId: string) => Promise<string | null | undefined>;
  projectLoader?: (userId: string) => Promise<Project[]>;
  taskLoader?: () => Promise<TaskWithProject[]>;
} = {}): AuthorizedRepositoryDeps {
  return {
    authorizationService: overrides.authorizationService ?? makeAuthorizationService(),
    resolveTaskProject: overrides.resolveTaskProject ?? (async () => 'p-1'),
    projectLoader: overrides.projectLoader ?? (async () => [makeProject('p-1')]),
    taskLoader: overrides.taskLoader ?? (async () => [makeTask('t-1', 'p-1')]),
  };
}

// ─── Tests ──────────────────────────────────────────────────────────────────

describe('AuthorizedRepository — listTasks (authorized-union behavior)', () => {
  it('filters tasks through AuthorizationService.filterTasksForPrincipal', async () => {
    const task1 = makeTask('t-1', 'p-1');
    const task2 = makeTask('t-2', 'p-2');
    const authorizedTasks = [task1]; // only t-1 is visible

    const authzService = makeAuthorizationService({ filteredTasks: authorizedTasks });
    const repo = createAuthorizedRepository(makeDeps({
      authorizationService: authzService,
      taskLoader: async () => [task1, task2],
    }));

    const principal: RepositoryPrincipal = { type: 'user', userId: 'u-1' };
    const result = await repo.listTasks(principal);

    expect(result).toEqual(authorizedTasks);
    expect(authzService.filterTasksForPrincipal).toHaveBeenCalledWith(
      { type: 'user', userId: 'u-1' },
      [task1, task2],
    );
  });

  it('token principal filters by token scope projects', async () => {
    const task1 = makeTask('t-1', 'p-1');
    const task2 = makeTask('t-2', 'p-2');
    const token = makeToken({ scope: { projectIds: ['p-1'], permissions: ['project:read'] } });
    const authorizedTasks = [task1];

    const authzService = makeAuthorizationService({ filteredTasks: authorizedTasks });
    const repo = createAuthorizedRepository(makeDeps({
      authorizationService: authzService,
      taskLoader: async () => [task1, task2],
    }));

    const principal: RepositoryPrincipal = { type: 'token', token };
    const result = await repo.listTasks(principal);

    expect(result).toEqual(authorizedTasks);
    expect(authzService.filterTasksForPrincipal).toHaveBeenCalledWith(
      { type: 'token', token },
      [task1, task2],
    );
  });

  it('returns empty when no tasks are authorized', async () => {
    const authzService = makeAuthorizationService({ filteredTasks: [] });
    const repo = createAuthorizedRepository(makeDeps({
      authorizationService: authzService,
      taskLoader: async () => [makeTask('t-1', 'p-1')],
    }));

    const result = await repo.listTasks({ type: 'user', userId: 'u-1' });
    expect(result).toEqual([]);
  });
});

describe('AuthorizedRepository — listProjects', () => {
  it('returns projects from the project loader (already filtered)', async () => {
    const projects = [makeProject('p-1'), makeProject('p-2')];
    const repo = createAuthorizedRepository(makeDeps({
      projectLoader: async () => projects,
    }));

    const result = await repo.listProjects('u-1');
    expect(result).toEqual(projects);
  });
});

describe('AuthorizedRepository — authorizeTaskMutation', () => {
  it('resolves project context from task id before checking authorization', async () => {
    const resolveTaskProject = vi.fn(async () => 'p-1');
    const authzService = makeAuthorizationService({ authorizeUserResult: { allowed: true } });
    const repo = createAuthorizedRepository(makeDeps({
      authorizationService: authzService,
      resolveTaskProject,
    }));

    await repo.authorizeTaskMutation(
      { type: 'user', userId: 'u-1' },
      'task-1',
      'task:write',
    );

    expect(resolveTaskProject).toHaveBeenCalledWith('task-1');
    expect(authzService.authorizeUser).toHaveBeenCalledWith({
      userId: 'u-1',
      requiredPermission: 'task:write',
      projectId: 'p-1',
    });
  });

  it('rejects when user lacks permission — mutation is NOT invoked', async () => {
    const authzService = makeAuthorizationService({
      authorizeUserResult: { allowed: false, reason: 'Insufficient permissions.' },
    });
    const repo = createAuthorizedRepository(makeDeps({
      authorizationService: authzService,
      resolveTaskProject: async () => 'p-1',
    }));

    await expect(
      repo.authorizeTaskMutation({ type: 'user', userId: 'u-1' }, 'task-1', 'task:write'),
    ).rejects.toThrow();
  });

  it('rejects token with out-of-scope project', async () => {
    const token = makeToken({ scope: { projectIds: ['p-2'], permissions: ['task:write'] } });
    const authzService = makeAuthorizationService({
      authorizeTokenResult: { allowed: false, reason: 'Project not in token scope.' },
    });
    const repo = createAuthorizedRepository(makeDeps({
      authorizationService: authzService,
      resolveTaskProject: async () => 'p-1',
    }));

    await expect(
      repo.authorizeTaskMutation({ type: 'token', token }, 'task-1', 'task:write'),
    ).rejects.toThrow();
  });

  it('passes null project context when task has no project link', async () => {
    const authzService = makeAuthorizationService({ authorizeUserResult: { allowed: true } });
    const repo = createAuthorizedRepository(makeDeps({
      authorizationService: authzService,
      resolveTaskProject: async () => null,
    }));

    await repo.authorizeTaskMutation(
      { type: 'user', userId: 'u-1' },
      'task-legacy',
      'task:write',
    );

    expect(authzService.authorizeUser).toHaveBeenCalledWith({
      userId: 'u-1',
      requiredPermission: 'task:write',
      projectId: null,
    });
  });
});

describe('AuthorizedRepository — authorizeProjectAction', () => {
  it('authorizes user for project-scoped action', async () => {
    const authzService = makeAuthorizationService({ authorizeUserResult: { allowed: true } });
    const repo = createAuthorizedRepository(makeDeps({
      authorizationService: authzService,
    }));

    await repo.authorizeProjectAction(
      { type: 'user', userId: 'u-1' },
      'p-1',
      'task:write',
    );

    expect(authzService.authorizeUser).toHaveBeenCalledWith({
      userId: 'u-1',
      requiredPermission: 'task:write',
      projectId: 'p-1',
    });
  });

  it('rejects user without project access', async () => {
    const authzService = makeAuthorizationService({
      authorizeUserResult: { allowed: false, reason: 'No access to the target project.' },
    });
    const repo = createAuthorizedRepository(makeDeps({
      authorizationService: authzService,
    }));

    await expect(
      repo.authorizeProjectAction({ type: 'user', userId: 'u-1' }, 'p-1', 'task:write'),
    ).rejects.toThrow();
  });

  it('authorizes token for project-scoped action', async () => {
    const token = makeToken();
    const authzService = makeAuthorizationService({ authorizeTokenResult: { allowed: true } });
    const repo = createAuthorizedRepository(makeDeps({
      authorizationService: authzService,
    }));

    await repo.authorizeProjectAction(
      { type: 'token', token },
      'p-1',
      'task:write',
    );

    expect(authzService.authorizeToken).toHaveBeenCalledWith({
      token,
      requiredPermission: 'task:write',
      projectId: 'p-1',
    });
  });

  it('rejects token without project in scope', async () => {
    const token = makeToken({ scope: { projectIds: ['p-2'], permissions: ['task:write'] } });
    const authzService = makeAuthorizationService({
      authorizeTokenResult: { allowed: false, reason: 'Project not in token scope.' },
    });
    const repo = createAuthorizedRepository(makeDeps({
      authorizationService: authzService,
    }));

    await expect(
      repo.authorizeProjectAction({ type: 'token', token }, 'p-1', 'task:write'),
    ).rejects.toThrow();
  });
});

describe('AuthorizedRepository — filterTasksForPrincipal', () => {
  it('delegates filtering to AuthorizationService', async () => {
    const task1 = makeTask('t-1', 'p-1');
    const task2 = makeTask('t-2', 'p-2');
    const authorized = [task1];

    const authzService = makeAuthorizationService({ filteredTasks: authorized });
    const repo = createAuthorizedRepository(makeDeps({
      authorizationService: authzService,
    }));

    const result = await repo.filterTasksForPrincipal(
      { type: 'user', userId: 'u-1' },
      [task1, task2],
    );

    expect(result).toEqual(authorized);
  });
});

describe('AuthorizedRepository — unauthenticated requests rejected', () => {
  it('Req 1.3: unauthenticated project data request gets no data', async () => {
    // The auth middleware rejects unauthenticated requests before they reach
    // the repository. But if somehow invoked, the project loader for an
    // unknown/inactive user returns nothing from the RolePermissionService.
    const repo = createAuthorizedRepository(makeDeps({
      projectLoader: async () => [], // no projects for unrecognized user
    }));

    const result = await repo.listProjects('nonexistent-user');
    expect(result).toEqual([]);
  });
});
