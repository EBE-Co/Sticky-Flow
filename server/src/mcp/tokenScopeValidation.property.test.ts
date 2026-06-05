// Feature: hosted-team-mcp-account-management, Property 9: Token scopes validate against existing projects and permissions
//
// Property statement (design.md → Property 9):
//   For any token scope and any known set of project identifiers and permission
//   values, scope validation SHALL accept the scope only when every project
//   identifier exists and every permission value exists in the Role Permission Model.
//
// **Validates: Requirements 5.1, 5.2, 9.5**
//
// Strategy: Generate arbitrary TokenScope values (project IDs and permission keys)
// alongside arbitrary sets of "existing" project IDs and permission keys. Assert
// that validateTokenScope accepts the scope if and only if all projectIds are in
// the existing set AND all permissions are in the existing permission keys set.
// Uses fast-check with at least 100 iterations.

import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { PERMISSION_KEYS, type PermissionKey, type TokenScope } from '@kanban/domain';
import { validateTokenScope, type TokenScopeValidationContext } from './tokenService.js';

// ─── Arbitraries ──────────────────────────────────────────────────────────────

/** Arbitrary project ID (simple identifier strings). */
const projectIdArb = fc.stringMatching(/^[a-z0-9-]{1,36}$/);

/** Arbitrary permission key — either a real one or a fabricated one. */
const anyPermissionArb = fc.oneof(
  fc.constantFrom(...PERMISSION_KEYS),
  fc.stringMatching(/^[a-z_]+:[a-z_]+$/),
);

/** Arbitrary token scope with a mix of project IDs and permissions. */
const tokenScopeArb: fc.Arbitrary<TokenScope> = fc.record({
  projectIds: fc.array(projectIdArb, { minLength: 0, maxLength: 8 }),
  permissions: fc.array(anyPermissionArb, { minLength: 0, maxLength: 5 }) as fc.Arbitrary<PermissionKey[]>,
});

/** Arbitrary set of existing project IDs (superset or subset of scope). */
const existingProjectIdsArb = fc.array(projectIdArb, { minLength: 0, maxLength: 15 })
  .map((ids) => new Set(ids));

/** Arbitrary set of existing permission keys (superset or subset of scope). */
const existingPermissionKeysArb = fc.array(anyPermissionArb, { minLength: 0, maxLength: 10 })
  .map((keys) => new Set(keys));

// ─── Property Tests ───────────────────────────────────────────────────────────

describe('Property 9: Token scopes validate against existing projects and permissions', () => {
  it('accepts scope only when all project IDs exist in the known set', () => {
    fc.assert(
      fc.property(
        tokenScopeArb,
        existingProjectIdsArb,
        existingPermissionKeysArb,
        (scope, existingProjectIds, existingPermissionKeys) => {
          const context: TokenScopeValidationContext = {
            existingProjectIds,
            existingPermissionKeys,
          };
          const result = validateTokenScope(scope, context);

          const allProjectsExist = scope.projectIds.every((id) => existingProjectIds.has(id));
          const allPermissionsExist = scope.permissions.every((p) => existingPermissionKeys.has(p));

          if (allProjectsExist && allPermissionsExist) {
            expect(result.valid).toBe(true);
            expect(result.errors).toHaveLength(0);
          } else {
            expect(result.valid).toBe(false);
            expect(result.errors.length).toBeGreaterThan(0);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it('reports an error for every non-existent project ID in scope', () => {
    fc.assert(
      fc.property(
        tokenScopeArb,
        existingProjectIdsArb,
        (scope, existingProjectIds) => {
          // Provide all permissions as existing so we isolate project validation
          const context: TokenScopeValidationContext = {
            existingProjectIds,
            existingPermissionKeys: new Set(scope.permissions),
          };
          const result = validateTokenScope(scope, context);

          const missingProjects = scope.projectIds.filter((id) => !existingProjectIds.has(id));

          if (missingProjects.length === 0) {
            expect(result.valid).toBe(true);
          } else {
            expect(result.valid).toBe(false);
            // Each missing project should generate an error mentioning that project
            for (const missing of missingProjects) {
              expect(result.errors.some((e) => e.includes(missing))).toBe(true);
            }
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it('reports an error for every invalid permission key in scope', () => {
    fc.assert(
      fc.property(
        tokenScopeArb,
        existingPermissionKeysArb,
        (scope, existingPermissionKeys) => {
          // Provide all project IDs as existing so we isolate permission validation
          const context: TokenScopeValidationContext = {
            existingProjectIds: new Set(scope.projectIds),
            existingPermissionKeys,
          };
          const result = validateTokenScope(scope, context);

          const missingPermissions = scope.permissions.filter((p) => !existingPermissionKeys.has(p));

          if (missingPermissions.length === 0) {
            expect(result.valid).toBe(true);
          } else {
            expect(result.valid).toBe(false);
            // Each missing permission should generate an error mentioning that permission
            for (const missing of missingPermissions) {
              expect(result.errors.some((e) => e.includes(missing))).toBe(true);
            }
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it('always accepts empty scope (no projects, no permissions)', () => {
    fc.assert(
      fc.property(
        existingProjectIdsArb,
        existingPermissionKeysArb,
        (existingProjectIds, existingPermissionKeys) => {
          const emptyScope: TokenScope = { projectIds: [], permissions: [] };
          const context: TokenScopeValidationContext = {
            existingProjectIds,
            existingPermissionKeys,
          };
          const result = validateTokenScope(emptyScope, context);

          // Empty scope has no requirements to violate
          expect(result.valid).toBe(true);
          expect(result.errors).toHaveLength(0);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('accepts scope when all real PERMISSION_KEYS are in the existing set', () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom(...PERMISSION_KEYS), { minLength: 1, maxLength: 7 }),
        fc.array(projectIdArb, { minLength: 0, maxLength: 5 }),
        (permissions, projectIds) => {
          // All canonical permission keys are in the existing set
          const context: TokenScopeValidationContext = {
            existingProjectIds: new Set(projectIds),
            existingPermissionKeys: new Set(PERMISSION_KEYS),
          };
          const scope: TokenScope = {
            projectIds,
            permissions: permissions as PermissionKey[],
          };
          const result = validateTokenScope(scope, context);

          // Permissions are always valid since we use the full PERMISSION_KEYS set
          // Validity depends only on whether all project IDs exist
          const allProjectsExist = projectIds.every((id) => context.existingProjectIds.has(id));
          expect(result.valid).toBe(allProjectsExist);
        },
      ),
      { numRuns: 100 },
    );
  });
});
