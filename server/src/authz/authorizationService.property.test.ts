// Feature: hosted-team-mcp-account-management, Property 1: User-visible projects equal authorized project set
//
// Property statement (design.md → Property 1):
//   For any user, role assignments, project memberships, and project collection,
//   the projects returned to that authenticated user SHALL be exactly the active
//   projects for which the user has project access permission.
//
// Validates: Requirements 1.2, 9.3, 9.6

import { describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import type { Project } from '@kanban/domain';
import { createAuthorizationService } from './authorizationService.js';
import type {
  AuthorizationServiceDeps,
  OwnerStatusLookup,
} from './authorizationService.js';
import type { RolePermissionService } from './rolePermissionService.js';

// ─── Arbitraries ────────────────────────────────────────────────────────────

const idArb = fc.string({ minLength: 1, maxLength: 24 }).filter((s) => s.trim().length > 0);
const isoArb = fc.date().map((d) => d.toISOString());

/** Generate a Project with a specific id and active status. */
function makeProject(id: string, active: boolean): Project {
  return {
    id,
    name: `Project ${id}`,
    description: '',
    active,
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
  };
}

/**
 * Generate a scenario with:
 * - A user id
 * - A set of all projects (some active, some inactive)
 * - A subset of active project ids representing the user's authorized set
 *   (listAccessibleProjects only returns active projects per the implementation)
 */
const scenarioArb = fc
  .tuple(
    idArb,
    fc.uniqueArray(idArb, { minLength: 1, maxLength: 15 }),
  )
  .chain(([userId, projectIds]) =>
    fc.tuple(
      fc.constant(userId),
      fc.constant(projectIds),
      // Active flags for each project
      fc.tuple(...projectIds.map(() => fc.boolean())),
      // Which subset of indices the user is authorized for (may include inactive ones,
      // but we'll filter to active only since listAccessibleProjects returns active only)
      fc.subarray(projectIds.map((_, i) => i), { minLength: 0 }),
    ),
  )
  .map(([userId, projectIds, activeFlags, authorizedIndices]) => {
    const projects = projectIds.map((id, i) => makeProject(id, activeFlags[i]));

    // Only active projects can be in the accessible set
    // (listAccessibleProjects filters to active in the real implementation)
    const authorizedProjectIds = [...new Set(
      authorizedIndices
        .filter((i) => activeFlags[i])
        .map((i) => projectIds[i]),
    )];

    return { userId, projects, authorizedProjectIds };
  });

// ─── Helper to build service with mocked deps ──────────────────────────────

function buildService(authorizedProjects: Project[]) {
  const rolePermissionService: RolePermissionService = {
    resolveUserPermissions: vi.fn(async () => ({
      userId: 'ignored',
      status: 'active' as const,
      projectId: null,
      globalRoles: ['member' as const],
      projectRole: null,
      permissions: ['project:read'],
      hasProjectMembership: false,
      hasProjectAccess: true,
    })),
    hasPermission: vi.fn(async () => true),
    listAccessibleProjects: vi.fn(async () => authorizedProjects),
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

// ─── Tests ──────────────────────────────────────────────────────────────────

describe('Property 1: User-visible projects equal authorized project set', () => {
  it('filterProjectsForUser returns exactly the intersection of input projects and authorized active projects', async () => {
    await fc.assert(
      fc.asyncProperty(scenarioArb, async ({ userId, projects, authorizedProjectIds }) => {
        // Build mock accessible projects from the projects list
        const accessibleProjects = projects.filter((p) => authorizedProjectIds.includes(p.id));
        const service = buildService(accessibleProjects);

        // Act: filter projects for the user
        const result = await service.filterProjectsForUser(userId, projects);

        // The result set ids
        const resultIds = result.map((p) => p.id).sort();
        // Expected: authorized project ids that are present in input
        const inputIds = new Set(projects.map((p) => p.id));
        const expectedIds = authorizedProjectIds.filter((id) => inputIds.has(id)).sort();

        // The sets must be equal
        expect(resultIds).toEqual(expectedIds);
      }),
      { numRuns: 100 },
    );
  });

  it('filterProjectsForUser returns empty when user has no authorized projects', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(idArb, { minLength: 1, maxLength: 10 }),
        async (projectIds) => {
          const projects = projectIds.map((id) => makeProject(id, true));

          // User has zero accessible projects
          const service = buildService([]);

          const result = await service.filterProjectsForUser('any-user', projects);

          // No projects should be visible
          expect(result).toEqual([]);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('filterProjectsForUser never returns projects outside the authorized set regardless of input', async () => {
    await fc.assert(
      fc.asyncProperty(scenarioArb, async ({ userId, projects, authorizedProjectIds }) => {
        const accessibleProjects = projects.filter((p) => authorizedProjectIds.includes(p.id));
        const service = buildService(accessibleProjects);

        const result = await service.filterProjectsForUser(userId, projects);

        // No project in the result should be outside the authorized project set
        const authorizedSet = new Set(authorizedProjectIds);
        for (const project of result) {
          expect(authorizedSet.has(project.id)).toBe(true);
        }
      }),
      { numRuns: 100 },
    );
  });
});
