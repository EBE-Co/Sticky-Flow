// Feature: hosted-team-mcp-account-management, Property 13: User and project authorization equals effective roles and membership
//
// Property statement (design.md → Property 13):
//   For any user, role-permission assignment, project membership, and UI/API action,
//   authorization SHALL allow the action if and only if the user's active roles and
//   project membership grant the required permission for the target project.
//
// Validates: Requirements 7.2, 7.4
//
// Strategy: Use fast-check to generate arbitrary EffectivePermissionResolution
// configurations (varying status, permissions, project access) and arbitrary
// UserAuthorizationRequests. For each generated scenario, call the real
// `createAuthorizationService.authorizeUser` and verify the decision matches the
// expected outcome derived from the resolution's effective roles and membership.

import { describe, it, expect, vi } from 'vitest';
import fc from 'fast-check';
import { PERMISSION_KEYS, type PermissionKey } from '@kanban/domain';
import { createAuthorizationService } from './authorizationService.js';
import type {
  AuthorizationServiceDeps,
  OwnerStatusLookup,
  UserAuthorizationRequest,
} from './authorizationService.js';
import type {
  EffectivePermissionResolution,
  RolePermissionService,
} from './rolePermissionService.js';

// ─── Arbitraries ────────────────────────────────────────────────────────────

const permissionKeyArb: fc.Arbitrary<PermissionKey> = fc.constantFrom(...PERMISSION_KEYS);

const accountStatusArb = fc.constantFrom('active', 'disabled', 'deleted') as fc.Arbitrary<
  'active' | 'disabled' | 'deleted'
>;

const projectIdArb: fc.Arbitrary<string | null> = fc.oneof(
  fc.constant(null),
  fc.uuid(),
);

const permissionSetArb: fc.Arbitrary<PermissionKey[]> = fc
  .subarray([...PERMISSION_KEYS], { minLength: 0 })
  .map((arr) => [...new Set(arr)]);

const resolutionArb: fc.Arbitrary<EffectivePermissionResolution> = fc.record({
  userId: fc.uuid(),
  status: accountStatusArb,
  projectId: projectIdArb,
  globalRoles: fc.constantFrom(
    ['admin'] as string[],
    ['manager'] as string[],
    ['member'] as string[],
    ['viewer'] as string[],
    ['agent'] as string[],
    [] as string[],
  ),
  projectRole: fc.constantFrom(null, 'admin', 'manager', 'member', 'viewer', 'agent') as fc.Arbitrary<string | null>,
  permissions: permissionSetArb as fc.Arbitrary<string[]>,
  hasProjectMembership: fc.boolean(),
  hasProjectAccess: fc.boolean(),
});

// ─── Helpers ────────────────────────────────────────────────────────────────

function makeDeps(resolution: EffectivePermissionResolution): AuthorizationServiceDeps {
  const rolePermissionService: RolePermissionService = {
    resolveUserPermissions: vi.fn(async () => resolution),
    hasPermission: vi.fn(async (_u, perm) => resolution.permissions.includes(perm)),
    listAccessibleProjects: vi.fn(async () => []),
    resolveProjectMembership: vi.fn(async () => undefined),
    invalidate: vi.fn(),
  };

  const ownerStatusLookup: OwnerStatusLookup = {
    getUserStatus: vi.fn(async () => 'active'),
    getAgentStatus: vi.fn(async () => 'active'),
  };

  return { rolePermissionService, ownerStatusLookup };
}

/**
 * Computes the expected authorization decision given the resolution and request.
 * This is the "oracle" that mirrors the specification (Req 7.2, 7.4):
 *   - Active status is required
 *   - For project-scoped actions, project access from membership/roles is required
 *   - The required permission must be in the user's effective permissions
 */
function expectedDecision(
  resolution: EffectivePermissionResolution,
  request: UserAuthorizationRequest,
): { allowed: boolean } {
  // Non-active accounts always denied
  if (resolution.status !== 'active') return { allowed: false };

  // Project-scoped actions require project access
  if (request.projectId !== null && !resolution.hasProjectAccess) return { allowed: false };

  // Required permission must be in effective permissions
  if (!resolution.permissions.includes(request.requiredPermission)) return { allowed: false };

  return { allowed: true };
}

// ─── Property Tests ─────────────────────────────────────────────────────────

describe('Property 13: User and project authorization equals effective roles and membership', () => {
  // Feature: hosted-team-mcp-account-management, Property 13: User and project authorization equals effective roles and membership

  it('authorization allows action iff user has active status, required permission, and project access (Req 7.2)', async () => {
    // Feature: hosted-team-mcp-account-management, Property 13: User and project authorization equals effective roles and membership
    await fc.assert(
      fc.asyncProperty(
        resolutionArb,
        permissionKeyArb,
        projectIdArb,
        async (resolution, requiredPermission, projectId) => {
          const deps = makeDeps(resolution);
          const service = createAuthorizationService(deps);

          const request: UserAuthorizationRequest = {
            userId: resolution.userId,
            requiredPermission,
            projectId,
          };

          const actual = await service.authorizeUser(request);
          const expected = expectedDecision(resolution, request);

          expect(actual.allowed).toBe(expected.allowed);
        },
      ),
      { numRuns: 200 },
    );
  });

  it('disabled or deleted users are always denied regardless of permissions or membership (Req 7.4)', async () => {
    // Feature: hosted-team-mcp-account-management, Property 13: User and project authorization equals effective roles and membership
    await fc.assert(
      fc.asyncProperty(
        resolutionArb.filter((r) => r.status !== 'active'),
        permissionKeyArb,
        projectIdArb,
        async (resolution, requiredPermission, projectId) => {
          const deps = makeDeps(resolution);
          const service = createAuthorizationService(deps);

          const request: UserAuthorizationRequest = {
            userId: resolution.userId,
            requiredPermission,
            projectId,
          };

          const actual = await service.authorizeUser(request);
          expect(actual.allowed).toBe(false);
          expect(actual.reason).toBeDefined();
        },
      ),
      { numRuns: 100 },
    );
  });

  it('active users with matching permission and project access are always allowed (Req 7.2, 7.4)', async () => {
    // Feature: hosted-team-mcp-account-management, Property 13: User and project authorization equals effective roles and membership
    await fc.assert(
      fc.asyncProperty(
        permissionKeyArb,
        projectIdArb,
        fc.uuid(),
        async (requiredPermission, projectId, userId) => {
          // Construct a resolution where all conditions are met
          const resolution: EffectivePermissionResolution = {
            userId,
            status: 'active',
            projectId,
            globalRoles: ['member'],
            projectRole: 'member',
            permissions: [requiredPermission], // has the needed permission
            hasProjectMembership: true,
            hasProjectAccess: true, // has project access
          };

          const deps = makeDeps(resolution);
          const service = createAuthorizationService(deps);

          const request: UserAuthorizationRequest = {
            userId,
            requiredPermission,
            projectId,
          };

          const actual = await service.authorizeUser(request);
          expect(actual.allowed).toBe(true);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('active users without project access are denied project-scoped actions even with the permission (Req 7.2)', async () => {
    // Feature: hosted-team-mcp-account-management, Property 13: User and project authorization equals effective roles and membership
    await fc.assert(
      fc.asyncProperty(
        permissionKeyArb,
        fc.uuid(), // always use a non-null projectId for project-scoped actions
        fc.uuid(),
        async (requiredPermission, projectId, userId) => {
          // Has the permission but no project access
          const resolution: EffectivePermissionResolution = {
            userId,
            status: 'active',
            projectId,
            globalRoles: ['member'],
            projectRole: null,
            permissions: [requiredPermission],
            hasProjectMembership: false,
            hasProjectAccess: false,
          };

          const deps = makeDeps(resolution);
          const service = createAuthorizationService(deps);

          const request: UserAuthorizationRequest = {
            userId,
            requiredPermission,
            projectId,
          };

          const actual = await service.authorizeUser(request);
          expect(actual.allowed).toBe(false);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('Agent role users are authorized according to their Agent permissions (Req 7.4)', async () => {
    // Feature: hosted-team-mcp-account-management, Property 13: User and project authorization equals effective roles and membership
    await fc.assert(
      fc.asyncProperty(
        permissionKeyArb,
        permissionSetArb,
        projectIdArb,
        fc.uuid(),
        async (requiredPermission, agentPermissions, projectId, userId) => {
          // Simulate a user with Agent role — their authorization depends on
          // the agent role's permission set, not on a special treatment.
          const resolution: EffectivePermissionResolution = {
            userId,
            status: 'active',
            projectId,
            globalRoles: ['agent'],
            projectRole: null,
            permissions: agentPermissions,
            hasProjectMembership: projectId !== null,
            hasProjectAccess: projectId === null || agentPermissions.includes('project:read') || agentPermissions.includes('project:manage') || agentPermissions.includes('system:admin'),
          };

          const deps = makeDeps(resolution);
          const service = createAuthorizationService(deps);

          const request: UserAuthorizationRequest = {
            userId,
            requiredPermission,
            projectId,
          };

          const actual = await service.authorizeUser(request);
          const expected = expectedDecision(resolution, request);

          expect(actual.allowed).toBe(expected.allowed);
        },
      ),
      { numRuns: 100 },
    );
  });
});
