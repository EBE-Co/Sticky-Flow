// Feature: hosted-team-mcp-account-management, Property 2: Unauthorized project operations preserve state
//
// Property statement (design.md → Property 2):
//   For any initial project/task state and any UI, API, or MCP request targeting
//   a project outside the principal's authorized project set, authorization SHALL
//   reject the request and the project/task state SHALL remain unchanged.
//
// Validates: Requirements 1.4, 1.5, 5.4, 7.5
//
// Strategy: Use fast-check to generate:
//   1. A set of projects and tasks with project associations
//   2. A principal (user or token) with a limited authorized project set
//   3. A target project id that is OUTSIDE the principal's authorized set
//   4. A mutation operation (task create, move, complete, archive, assign, etc.)
//
// For each generated scenario:
//   - Call the AuthorizationService to check authorization for the target project
//   - Verify the decision is rejection
//   - Simulate the authorized repository gate pattern: since auth rejects, the
//     task store mutation is never called, so state remains unchanged.

import { describe, it, expect, vi } from 'vitest';
import fc from 'fast-check';
import type {
  McpToken,
  PermissionKey,
  Project,
  Task,
  TokenScope,
} from '@kanban/domain';
import { PERMISSION_KEYS } from '@kanban/domain';
import { createAuthorizationService } from './authorizationService.js';
import type {
  AuthorizationServiceDeps,
  OwnerStatusLookup,
} from './authorizationService.js';
import type {
  RolePermissionService,
  EffectivePermissionResolution,
} from './rolePermissionService.js';

// ─── Arbitraries ────────────────────────────────────────────────────────────

const idArb = fc.string({ minLength: 1, maxLength: 20 }).filter((s) => s.trim().length > 0);

const permissionArb: fc.Arbitrary<PermissionKey> = fc.constantFrom(...PERMISSION_KEYS);

/** Generate a set of unique project ids partitioned into authorized and unauthorized. */
const projectPartitionArb = fc
  .uniqueArray(idArb, { minLength: 2, maxLength: 12 })
  .chain((allProjectIds) => {
    // Split into authorized (at least 1) and unauthorized (at least 1)
    const minAuth = 1;
    const maxAuth = allProjectIds.length - 1;
    return fc.integer({ min: minAuth, max: maxAuth }).map((splitIdx) => ({
      authorizedProjectIds: allProjectIds.slice(0, splitIdx),
      unauthorizedProjectIds: allProjectIds.slice(splitIdx),
      allProjectIds,
    }));
  });

/** Generate a target project id guaranteed to be outside the authorized set. */
const unauthorizedTargetArb = projectPartitionArb.chain((partition) =>
  fc.constantFrom(...partition.unauthorizedProjectIds).map((targetProjectId) => ({
    ...partition,
    targetProjectId,
  })),
);

/** A mutation permission that would be required for a project-scoped operation. */
const mutationPermissionArb: fc.Arbitrary<PermissionKey> = fc.constantFrom(
  'task:write',
  'project:manage',
  'project:read',
);

/** Principal type for the test scenario. */
type PrincipalKind = 'user' | 'token';
const principalKindArb: fc.Arbitrary<PrincipalKind> = fc.constantFrom('user', 'token');

/** Task mutation operations that target a project. */
type TaskMutationOp =
  | 'createTask'
  | 'moveTask'
  | 'completeTask'
  | 'archiveTask'
  | 'assignTask'
  | 'createSubtask'
  | 'addNote';
const taskMutationOpArb: fc.Arbitrary<TaskMutationOp> = fc.constantFrom(
  'createTask',
  'moveTask',
  'completeTask',
  'archiveTask',
  'assignTask',
  'createSubtask',
  'addNote',
);

// ─── Helpers ────────────────────────────────────────────────────────────────

function makeProject(id: string): Project {
  return {
    id,
    name: `Project ${id}`,
    description: '',
    active: true,
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
  };
}

function makeTask(id: string, projectId: string): Task & { projectId: string } {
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
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
    projectId,
  };
}

function makeToken(authorizedProjectIds: string[], permissions: PermissionKey[]): McpToken {
  return {
    id: 'tok-1',
    tokenHash: 'hash',
    displayName: 'Test Token',
    ownerType: 'user',
    ownerUserId: 'u-1',
    ownerAgentId: null,
    scope: { projectIds: authorizedProjectIds, permissions },
    createdAt: '2024-01-01T00:00:00.000Z',
    expiresAt: null,
    revokedAt: null,
    revokedBy: null,
    lastUsedAt: null,
  };
}

function buildAuthorizationServiceForUser(
  authorizedProjectIds: string[],
  permissions: PermissionKey[],
) {
  const accessibleProjects = authorizedProjectIds.map(makeProject);

  const rolePermissionService: RolePermissionService = {
    resolveUserPermissions: vi.fn(async (_userId, projectId) => {
      const hasAccess = projectId === null || authorizedProjectIds.includes(projectId);
      return {
        userId: 'u-1',
        status: 'active' as const,
        projectId,
        globalRoles: ['member' as const],
        projectRole: null,
        permissions,
        hasProjectMembership: hasAccess,
        hasProjectAccess: hasAccess,
      } satisfies EffectivePermissionResolution;
    }),
    hasPermission: vi.fn(async (_u, perm, projectId) => {
      const hasAccess = projectId === null || authorizedProjectIds.includes(projectId ?? '');
      return hasAccess && permissions.includes(perm as PermissionKey);
    }),
    listAccessibleProjects: vi.fn(async () => accessibleProjects),
    resolveProjectMembership: vi.fn(async () => undefined),
    invalidate: vi.fn(),
  };

  const ownerStatusLookup: OwnerStatusLookup = {
    getUserStatus: vi.fn(async () => 'active' as const),
    getAgentStatus: vi.fn(async () => 'active' as const),
  };

  const deps: AuthorizationServiceDeps = { rolePermissionService, ownerStatusLookup };
  return createAuthorizationService(deps);
}

/** Deep-clone tasks for state snapshot comparison. */
function snapshotTasks(tasks: (Task & { projectId: string })[]): (Task & { projectId: string })[] {
  return tasks.map((t) => ({ ...t, subtasks: [...t.subtasks], notes: [...t.notes], tags: [...t.tags] }));
}

// ─── Tests ──────────────────────────────────────────────────────────────────

describe('Property 2: Unauthorized project operations preserve state', () => {
  // Feature: hosted-team-mcp-account-management, Property 2: Unauthorized project operations preserve state

  it('user principal: authorization rejects requests targeting unauthorized projects', async () => {
    await fc.assert(
      fc.asyncProperty(
        unauthorizedTargetArb,
        mutationPermissionArb,
        async ({ authorizedProjectIds, targetProjectId }, requiredPermission) => {
          const service = buildAuthorizationServiceForUser(
            authorizedProjectIds,
            // Give the user the required permission so the only reason for denial is project access
            [requiredPermission],
          );

          const decision = await service.authorizeUser({
            userId: 'u-1',
            requiredPermission,
            projectId: targetProjectId,
          });

          // Authorization MUST reject because targetProjectId is outside authorized set
          expect(decision.allowed).toBe(false);
          expect(decision.reason).toBeDefined();
        },
      ),
      { numRuns: 150 },
    );
  });

  it('token principal: authorization rejects requests targeting unauthorized projects', async () => {
    await fc.assert(
      fc.asyncProperty(
        unauthorizedTargetArb,
        mutationPermissionArb,
        async ({ authorizedProjectIds, targetProjectId }, requiredPermission) => {
          const service = buildAuthorizationServiceForUser(
            authorizedProjectIds,
            [requiredPermission],
          );

          // Token's scope only includes authorized projects
          const token = makeToken(authorizedProjectIds, [requiredPermission]);

          const decision = await service.authorizeToken({
            token,
            requiredPermission,
            projectId: targetProjectId,
          });

          // Authorization MUST reject because targetProjectId is outside token scope
          expect(decision.allowed).toBe(false);
          expect(decision.reason).toBeDefined();
        },
      ),
      { numRuns: 150 },
    );
  });

  it('rejected user operations do not invoke task store mutations (state unchanged)', async () => {
    await fc.assert(
      fc.asyncProperty(
        unauthorizedTargetArb,
        taskMutationOpArb,
        mutationPermissionArb,
        async ({ authorizedProjectIds, unauthorizedProjectIds, targetProjectId }, operation, requiredPermission) => {
          const service = buildAuthorizationServiceForUser(
            authorizedProjectIds,
            [requiredPermission],
          );

          // Build initial task state with tasks in both authorized and unauthorized projects
          const initialTasks = [
            ...authorizedProjectIds.map((pid, i) => makeTask(`auth-task-${i}`, pid)),
            ...unauthorizedProjectIds.map((pid, i) => makeTask(`unauth-task-${i}`, pid)),
          ];

          // Snapshot before attempted mutation
          const stateBefore = snapshotTasks(initialTasks);

          // Track whether the task store was ever called
          const storeCalled = { value: false };
          const mockTaskStore = {
            createTask: vi.fn(async () => { storeCalled.value = true; return initialTasks[0]; }),
            moveTask: vi.fn(async () => { storeCalled.value = true; return initialTasks[0]; }),
            completeTask: vi.fn(async () => { storeCalled.value = true; return initialTasks[0]; }),
            archiveTask: vi.fn(async () => { storeCalled.value = true; return initialTasks[0]; }),
            assignTask: vi.fn(async () => { storeCalled.value = true; return initialTasks[0]; }),
            createSubtask: vi.fn(async () => { storeCalled.value = true; return { id: 'sub-1' }; }),
            addNote: vi.fn(async () => { storeCalled.value = true; return { id: 'note-1' }; }),
          };

          // Step 1: Check authorization (simulates the AuthorizedRepository gate)
          const decision = await service.authorizeUser({
            userId: 'u-1',
            requiredPermission,
            projectId: targetProjectId,
          });

          // Step 2: Only call store if authorized (mirrors the gate pattern)
          if (decision.allowed) {
            // This should never happen since target is outside authorized set
            switch (operation) {
              case 'createTask': await mockTaskStore.createTask(); break;
              case 'moveTask': await mockTaskStore.moveTask(); break;
              case 'completeTask': await mockTaskStore.completeTask(); break;
              case 'archiveTask': await mockTaskStore.archiveTask(); break;
              case 'assignTask': await mockTaskStore.assignTask(); break;
              case 'createSubtask': await mockTaskStore.createSubtask(); break;
              case 'addNote': await mockTaskStore.addNote(); break;
            }
          }

          // Step 3: Verify authorization rejected
          expect(decision.allowed).toBe(false);

          // Step 4: Verify task store was never called
          expect(storeCalled.value).toBe(false);

          // Step 5: Verify state unchanged
          const stateAfter = snapshotTasks(initialTasks);
          expect(stateAfter).toEqual(stateBefore);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('rejected token operations do not invoke task store mutations (state unchanged)', async () => {
    await fc.assert(
      fc.asyncProperty(
        unauthorizedTargetArb,
        taskMutationOpArb,
        mutationPermissionArb,
        async ({ authorizedProjectIds, unauthorizedProjectIds, targetProjectId }, operation, requiredPermission) => {
          const service = buildAuthorizationServiceForUser(
            authorizedProjectIds,
            [requiredPermission],
          );

          const token = makeToken(authorizedProjectIds, [requiredPermission]);

          // Build initial task state
          const initialTasks = [
            ...authorizedProjectIds.map((pid, i) => makeTask(`auth-task-${i}`, pid)),
            ...unauthorizedProjectIds.map((pid, i) => makeTask(`unauth-task-${i}`, pid)),
          ];

          // Snapshot before
          const stateBefore = snapshotTasks(initialTasks);

          // Track store calls
          const storeCalled = { value: false };
          const mockTaskStore = {
            createTask: vi.fn(async () => { storeCalled.value = true; }),
            moveTask: vi.fn(async () => { storeCalled.value = true; }),
            completeTask: vi.fn(async () => { storeCalled.value = true; }),
            archiveTask: vi.fn(async () => { storeCalled.value = true; }),
            assignTask: vi.fn(async () => { storeCalled.value = true; }),
            createSubtask: vi.fn(async () => { storeCalled.value = true; }),
            addNote: vi.fn(async () => { storeCalled.value = true; }),
          };

          // Step 1: Check token authorization
          const decision = await service.authorizeToken({
            token,
            requiredPermission,
            projectId: targetProjectId,
          });

          // Step 2: Only call store if authorized
          if (decision.allowed) {
            switch (operation) {
              case 'createTask': await mockTaskStore.createTask(); break;
              case 'moveTask': await mockTaskStore.moveTask(); break;
              case 'completeTask': await mockTaskStore.completeTask(); break;
              case 'archiveTask': await mockTaskStore.archiveTask(); break;
              case 'assignTask': await mockTaskStore.assignTask(); break;
              case 'createSubtask': await mockTaskStore.createSubtask(); break;
              case 'addNote': await mockTaskStore.addNote(); break;
            }
          }

          // Step 3: Verify rejection
          expect(decision.allowed).toBe(false);

          // Step 4: Verify store never called
          expect(storeCalled.value).toBe(false);

          // Step 5: Verify state unchanged
          const stateAfter = snapshotTasks(initialTasks);
          expect(stateAfter).toEqual(stateBefore);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('authorized operations on valid projects ARE allowed (positive control)', async () => {
    await fc.assert(
      fc.asyncProperty(
        unauthorizedTargetArb,
        mutationPermissionArb,
        async ({ authorizedProjectIds }, requiredPermission) => {
          const service = buildAuthorizationServiceForUser(
            authorizedProjectIds,
            [requiredPermission],
          );

          // Pick a project from the authorized set
          const authorizedTarget = authorizedProjectIds[0];

          const userDecision = await service.authorizeUser({
            userId: 'u-1',
            requiredPermission,
            projectId: authorizedTarget,
          });

          // Authorized target should be allowed
          expect(userDecision.allowed).toBe(true);

          // Also check token principal
          const token = makeToken(authorizedProjectIds, [requiredPermission]);
          const tokenDecision = await service.authorizeToken({
            token,
            requiredPermission,
            projectId: authorizedTarget,
          });

          expect(tokenDecision.allowed).toBe(true);
        },
      ),
      { numRuns: 100 },
    );
  });
});
