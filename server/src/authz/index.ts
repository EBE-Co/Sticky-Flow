export {
  createRolePermissionService,
  type EffectivePermissionResolution,
  type RolePermissionService,
} from './rolePermissionService.js';

export {
  createAuthorizationService,
  type AuthorizationService,
  type AuthorizationServiceDeps,
  type AuthorizationDecision,
  type UserAuthorizationRequest,
  type TokenAuthorizationRequest,
  type Principal,
  type OwnerStatusLookup,
} from './authorizationService.js';

export {
  createAuthorizedRepository,
  type AuthorizedRepository,
  type AuthorizedRepositoryDeps,
  type GatedTaskStore,
  type RepositoryPrincipal,
  type TaskLoader,
  type TaskProjectResolver,
  type ProjectLoader,
  type TaskWithProject,
} from './authorizedRepository.js';
