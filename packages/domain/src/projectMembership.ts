import type { Project, ProjectMember, Role, ManagedUser } from './types.js';

export interface ProjectMembershipReferenceValidationResult {
  accepted: boolean;
  invalidMemberships: ProjectMember[];
}

/**
 * Validates that every ProjectMember links an existing user to an existing
 * project with an existing project role.
 */
export function validateProjectMembershipReferences(input: {
  users: readonly Pick<ManagedUser, 'id'>[];
  projects: readonly Pick<Project, 'id'>[];
  projectRoles: readonly Pick<Role, 'id'>[];
  memberships: readonly ProjectMember[];
}): ProjectMembershipReferenceValidationResult {
  const userIds = new Set(input.users.map((user) => user.id));
  const projectIds = new Set(input.projects.map((project) => project.id));
  const projectRoleIds = new Set(input.projectRoles.map((role) => role.id));

  const invalidMemberships = input.memberships.filter(
    (membership) =>
      !userIds.has(membership.userId) ||
      !projectIds.has(membership.projectId) ||
      !projectRoleIds.has(membership.projectRoleId),
  );

  return {
    accepted: invalidMemberships.length === 0,
    invalidMemberships,
  };
}
