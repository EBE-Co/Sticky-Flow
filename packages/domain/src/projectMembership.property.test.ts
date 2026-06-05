// Feature: hosted-team-mcp-account-management, Property 18: Project and membership references remain valid
//
// Property statement (design.md → Property 18):
//   For any generated users, projects, project roles, and membership records,
//   every membership SHALL link an existing user to an existing project with an
//   existing project role.
//
// Validates: Requirements 9.1, 9.2

import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { ManagedUser, Project, ProjectMember, Role } from './types.js';
import { validateProjectMembershipReferences } from './projectMembership.js';

const isoArb = fc.date().map((date) => date.toISOString());
const idArb = fc.string({ minLength: 1, maxLength: 24 }).filter((value) => value.trim().length > 0);

const userArb = (id: string): fc.Arbitrary<ManagedUser> =>
  fc.record({
    id: fc.constant(id),
    username: idArb,
    email: fc.emailAddress(),
    displayName: idArb,
    passwordHash: idArb,
    status: fc.constantFrom('active', 'disabled', 'deleted'),
    createdAt: isoArb,
    updatedAt: isoArb,
    lastLoginAt: fc.option(isoArb, { nil: null }),
    deletedAt: fc.option(isoArb, { nil: null }),
  });

const projectArb = (id: string): fc.Arbitrary<Project> =>
  fc.record({
    id: fc.constant(id),
    name: idArb,
    description: fc.string({ maxLength: 120 }),
    active: fc.boolean(),
    visibility: fc.constantFrom('private', 'members', 'public'),
    ownerId: idArb,
    createdAt: isoArb,
    updatedAt: isoArb,
    deletedAt: fc.option(isoArb, { nil: null }),
  });

const roleArb = (id: string): fc.Arbitrary<Role> =>
  fc.record({
    id: fc.constant(id),
    key: idArb,
    name: idArb,
    description: fc.string({ maxLength: 120 }),
    editable: fc.boolean(),
  });

const validReferenceSetArb = fc
  .tuple(
    fc.uniqueArray(idArb, { minLength: 1, maxLength: 12 }),
    fc.uniqueArray(idArb, { minLength: 1, maxLength: 12 }),
    fc.uniqueArray(idArb, { minLength: 1, maxLength: 8 }),
  )
  .chain(([userIds, projectIds, roleIds]) =>
    fc.record({
      users: fc.tuple(...userIds.map(userArb)).map((users) => [...users]),
      projects: fc.tuple(...projectIds.map(projectArb)).map((projects) => [...projects]),
      projectRoles: fc.tuple(...roleIds.map(roleArb)).map((roles) => [...roles]),
      memberships: fc.array(
        fc.record({
          projectId: fc.constantFrom(...projectIds),
          userId: fc.constantFrom(...userIds),
          projectRoleId: fc.constantFrom(...roleIds),
          roleId: fc.option(fc.constantFrom(...roleIds), { nil: null }),
          addedBy: fc.option(fc.constantFrom(...userIds), { nil: null }),
          createdAt: isoArb,
        }),
        { minLength: 0, maxLength: 30 },
      ),
    }),
  );

describe('Project membership references — Property 18: Project and membership references remain valid', () => {
  it('accepts only memberships whose user, project, and project role ids exist', () => {
    fc.assert(
      fc.property(validReferenceSetArb, ({ users, projects, projectRoles, memberships }) => {
        const result = validateProjectMembershipReferences({ users, projects, projectRoles, memberships });

        expect(result.accepted).toBe(true);
        expect(result.invalidMemberships).toEqual([]);

        const userIds = new Set(users.map((user) => user.id));
        const projectIds = new Set(projects.map((project) => project.id));
        const roleIds = new Set(projectRoles.map((role) => role.id));

        for (const membership of memberships) {
          expect(userIds.has(membership.userId)).toBe(true);
          expect(projectIds.has(membership.projectId)).toBe(true);
          expect(roleIds.has(membership.projectRoleId)).toBe(true);
        }
      }),
      { numRuns: 100 },
    );
  });

  it('identifies generated memberships containing a missing user, project, or project role reference', () => {
    fc.assert(
      fc.property(validReferenceSetArb, fc.constantFrom('user', 'project', 'role'), ({ users, projects, projectRoles, memberships }, missingKind) => {
        const validBase: ProjectMember = memberships[0] ?? {
          projectId: projects[0].id,
          userId: users[0].id,
          projectRoleId: projectRoles[0].id,
          roleId: projectRoles[0].id,
          addedBy: null,
          createdAt: new Date(0).toISOString(),
        };
        const invalidMembership: ProjectMember = {
          ...validBase,
          userId: missingKind === 'user' ? '__missing_user__' : validBase.userId,
          projectId: missingKind === 'project' ? '__missing_project__' : validBase.projectId,
          projectRoleId: missingKind === 'role' ? '__missing_role__' : validBase.projectRoleId,
        };

        const result = validateProjectMembershipReferences({
          users,
          projects,
          projectRoles,
          memberships: [...memberships, invalidMembership],
        });

        expect(result.accepted).toBe(false);
        expect(result.invalidMemberships).toContainEqual(invalidMembership);
      }),
      { numRuns: 100 },
    );
  });
});
