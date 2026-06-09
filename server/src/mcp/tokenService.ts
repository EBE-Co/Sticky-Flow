// StickyFlow — TokenService for per-user/per-agent MCP token management.
//
// Responsibilities (design.md § TokenService):
//   * Create, rotate, revoke, list, and update MCP tokens.
//   * Generate high-entropy plaintext token values.
//   * Store non-reversible token hashes and a stable token identifier.
//   * Enforce exactly-one owner: User or AI_Agent.
//   * Validate token scopes against existing projects and permission keys.
//   * Update `lastUsedAt` on successful authentication within 5 seconds.
//   * Reject expired, revoked, disabled-owner, and out-of-scope tokens.
//
// Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 5.1, 5.2, 11.2, 11.3, 11.6, 11.7

import { randomBytes, randomUUID, createHash } from 'node:crypto';
import {
  type McpToken,
  type OwnerType,
  type PermissionKey,
  type TokenScope,
  validateMcpTokenOwner,
  normalizeTokenScope,
} from '@kanban/domain';
import { authFailed, validationError } from '@kanban/domain';

// ─── Token plaintext format ────────────────────────────────────────────────────
// Tokens are 32 bytes of crypto-random data, hex-encoded = 64 chars.
// This provides 256 bits of entropy — well beyond brute-force feasibility.

const TOKEN_BYTE_LENGTH = 32;
const TOKEN_PREFIX = 'sftkn_'; // human-recognizable prefix for logs/scanners

// ─── Hashing ───────────────────────────────────────────────────────────────────
// SHA-256 is used for token hashing. Unlike passwords, MCP tokens are
// high-entropy random values, so salted slow hashes (bcrypt) are unnecessary.
// The hash is non-reversible and collision-resistant.

/**
 * Generates a high-entropy plaintext token value.
 * Returns the full prefixed token string.
 */
export function generateTokenPlaintext(): string {
  const randomHex = randomBytes(TOKEN_BYTE_LENGTH).toString('hex');
  return `${TOKEN_PREFIX}${randomHex}`;
}

/**
 * Produces a non-reversible SHA-256 hash of a token plaintext value.
 * This is stored in the database; the plaintext is never persisted.
 */
export function hashToken(plaintext: string): string {
  return createHash('sha256').update(plaintext, 'utf8').digest('hex');
}

// ─── Token creation input validation ──────────────────────────────────────────

export interface CreateTokenInput {
  displayName?: string | null;
  ownerType?: OwnerType | null;
  ownerUserId?: string | null;
  ownerAgentId?: string | null;
  scope?: TokenScope | null;
  expiresAt?: string | null;
}

export interface CreateTokenResult {
  /** Plaintext token value — shown exactly once at creation time. */
  plaintext: string;
  /** The persisted token metadata record. */
  token: McpToken;
}

export interface RotateTokenResult {
  /** New plaintext token value — shown exactly once at rotation time. */
  plaintext: string;
  /** The updated token metadata (new hash, previous revoked). */
  token: McpToken;
}

export interface TokenAuthenticationResult {
  token: McpToken;
}

export interface TokenScopeValidationContext {
  /** The set of project IDs that exist in the database. */
  existingProjectIds: Set<string>;
  /** The set of valid permission keys from the Role_Permission_Model. */
  existingPermissionKeys: Set<string>;
}

/**
 * Validates required fields for token creation (Requirement 11.2).
 * Throws a validation error identifying missing fields.
 */
export function validateCreateTokenInput(input: CreateTokenInput): {
  displayName: string;
  ownerType: OwnerType;
  ownerUserId: string | null;
  ownerAgentId: string | null;
  scope: TokenScope;
  expiresAt: string | null;
} {
  const missingFields: string[] = [];

  if (!input.displayName || typeof input.displayName !== 'string' || input.displayName.trim().length === 0) {
    missingFields.push('displayName');
  }
  if (!input.ownerType || (input.ownerType !== 'user' && input.ownerType !== 'agent')) {
    missingFields.push('ownerType');
  }

  const hasOwnerId = input.ownerType === 'user'
    ? typeof input.ownerUserId === 'string' && input.ownerUserId.trim().length > 0
    : typeof input.ownerAgentId === 'string' && input.ownerAgentId.trim().length > 0;
  if (!hasOwnerId) {
    missingFields.push('ownerIdentifier');
  }

  if (!input.scope || !Array.isArray(input.scope.permissions) || input.scope.permissions.length === 0) {
    missingFields.push('scope');
  }

  // Requirement 9.5: Project-scoped AI_Agent tokens MUST have at least one project.
  // When creating an MCP_Token for a Project-scoped AI_Agent, require at least one
  // Project in Token_Scope.
  if (
    input.ownerType === 'agent' &&
    input.scope &&
    Array.isArray(input.scope.projectIds) &&
    input.scope.projectIds.length === 0
  ) {
    missingFields.push('scope.projectIds');
  }

  if (missingFields.length > 0) {
    throw validationError(
      `Missing required fields: ${missingFields.join(', ')}`,
      missingFields.join(','),
    );
  }

  // Validate owner invariant
  const ownerUserId = input.ownerType === 'user'
    ? (input.ownerUserId?.trim() ?? null)
    : null;
  const ownerAgentId = input.ownerType === 'agent'
    ? (input.ownerAgentId?.trim() ?? null)
    : null;

  const ownerValidation = validateMcpTokenOwner({
    ownerType: input.ownerType!,
    ownerUserId,
    ownerAgentId,
  });
  if (!ownerValidation.accepted) {
    throw validationError(
      `Token owner validation failed: ${ownerValidation.errors.join(', ')}`,
      'owner',
    );
  }

  return {
    displayName: input.displayName!.trim(),
    ownerType: input.ownerType as OwnerType,
    ownerUserId,
    ownerAgentId,
    scope: normalizeTokenScope(input.scope!),
    expiresAt: typeof input.expiresAt === 'string' && input.expiresAt.trim().length > 0
      ? input.expiresAt.trim()
      : null,
  };
}

/**
 * Validates token scope against existing projects and permissions (Requirement 5.1, 5.2).
 * Returns validation errors for any project ID that doesn't exist or permission that isn't in the model.
 */
export function validateTokenScope(
  scope: TokenScope,
  context: TokenScopeValidationContext,
): { valid: boolean; errors: string[] } {
  const errors: string[] = [];

  for (const projectId of scope.projectIds) {
    if (!context.existingProjectIds.has(projectId)) {
      errors.push(`Project '${projectId}' does not exist`);
    }
  }

  for (const permission of scope.permissions) {
    if (!context.existingPermissionKeys.has(permission)) {
      errors.push(`Permission '${permission}' is not a valid permission key`);
    }
  }

  return { valid: errors.length === 0, errors };
}

// ─── Token authentication logic (pure) ────────────────────────────────────────

export interface TokenAuthenticationInput {
  /** The plaintext token submitted by the MCP client. */
  plaintext: string;
  /** The stored token record (looked up by hash). */
  storedToken: McpToken | undefined;
  /** Current UTC time for expiration check. */
  now: Date;
  /** Owner account status (resolved externally). */
  ownerStatus: 'active' | 'disabled' | 'deleted' | undefined;
}

/**
 * Pure authentication decision. Returns the token if authentication succeeds,
 * otherwise throws an authFailed error.
 *
 * Rejection reasons:
 *   - No matching token hash found (invalid token)
 *   - Token is revoked
 *   - Token is expired
 *   - Owner account is disabled or deleted
 */
export function authenticateToken(input: TokenAuthenticationInput): McpToken {
  const { storedToken, now, ownerStatus } = input;

  // Invalid token — no match
  if (storedToken === undefined) {
    throw authFailed('Invalid MCP token.');
  }

  // Revoked token
  if (storedToken.revokedAt !== null) {
    throw authFailed('MCP token has been revoked.');
  }

  // Expired token
  if (storedToken.expiresAt !== null) {
    const expiresAtMs = Date.parse(storedToken.expiresAt);
    if (!Number.isNaN(expiresAtMs) && expiresAtMs <= now.getTime()) {
      throw authFailed('MCP token has expired.');
    }
  }

  // Disabled or deleted owner
  if (ownerStatus !== 'active') {
    throw authFailed('MCP token owner account is not active.');
  }

  return storedToken;
}

/**
 * Checks whether a requested permission is within the token's scope.
 * Used to gate MCP tool execution (Requirement 5.3).
 */
export function isPermissionInScope(token: McpToken, permission: PermissionKey): boolean {
  return token.scope.permissions.includes(permission);
}

/**
 * Checks whether a project ID is within the token's scope.
 * Used to gate MCP tool execution (Requirement 5.4).
 */
export function isProjectInScope(token: McpToken, projectId: string): boolean {
  return token.scope.projectIds.includes(projectId);
}

/**
 * Validates that a requested action (permission + optional project) is within
 * the token's authorized scope. Returns false if the action should be rejected.
 */
export function validateActionScope(
  token: McpToken,
  permission: PermissionKey,
  projectId?: string | null,
): boolean {
  if (!isPermissionInScope(token, permission)) return false;
  if (projectId !== null && projectId !== undefined && !isProjectInScope(token, projectId)) return false;
  return true;
}

// ─── TokenService (stateful, wraps repository) ────────────────────────────────

/**
 * Repository abstraction for token persistence. Decoupled from the MySQL pool
 * so the service is testable with mocks.
 */
export interface TokenRepository {
  /** Find token by its SHA-256 hash. */
  findByHash(tokenHash: string): Promise<McpToken | undefined>;
  /** Find token by id. */
  findById(id: string): Promise<McpToken | undefined>;
  /** List all tokens (optionally filtered by owner). */
  listTokens(filter?: { ownerUserId?: string; ownerAgentId?: string }): Promise<McpToken[]>;
  /** Persist a new token record. */
  insert(token: McpToken): Promise<void>;
  /** Update `lastUsedAt` for a token. */
  updateLastUsedAt(tokenId: string, lastUsedAt: string): Promise<void>;
  /** Mark a token as revoked. */
  revoke(tokenId: string, revokedAt: string, revokedBy: string): Promise<void>;
  /** Update token display name and/or scope. */
  update(tokenId: string, fields: { displayName?: string; scope?: TokenScope }): Promise<void>;
  /** Look up owner status by token's owner type and id. */
  getOwnerStatus(ownerType: OwnerType, ownerId: string): Promise<'active' | 'disabled' | 'deleted' | undefined>;
  /**
   * Resolve the token owner's display name for attribution
   * (`ownerAgentId → ai_agent.display_name`, `ownerUserId → user.display_name`).
   * Returns `undefined` when the owner cannot be found.
   */
  getOwnerDisplayName?(ownerType: OwnerType, ownerId: string): Promise<string | undefined>;
  /** Get existing project IDs (for scope validation). */
  getExistingProjectIds(projectIds: string[]): Promise<Set<string>>;
  /** Get all valid permission keys (for scope validation). */
  getExistingPermissionKeys(): Promise<Set<string>>;
}

export interface TokenServiceDeps {
  repository: TokenRepository;
  /** Clock injection for testing. Defaults to `() => new Date()`. */
  now?: () => Date;
  /** Token plaintext generator. Defaults to crypto-random. */
  generatePlaintext?: () => string;
  /** Token id generator. Defaults to `crypto.randomUUID`. */
  generateId?: () => string;
}

export interface TokenService {
  /** Create a new MCP token. Returns plaintext exactly once. */
  create(input: CreateTokenInput, actorId?: string): Promise<CreateTokenResult>;
  /** Authenticate a plaintext token. Updates lastUsedAt on success. */
  authenticate(plaintext: string): Promise<TokenAuthenticationResult>;
  /** Revoke a token by id. */
  revoke(tokenId: string, revokedBy: string): Promise<McpToken>;
  /** Rotate a token: revoke old, create new with same metadata. Returns new plaintext exactly once. */
  rotate(tokenId: string, rotatedBy: string): Promise<RotateTokenResult>;
  /** Update token display name or scope. */
  update(tokenId: string, fields: { displayName?: string; scope?: TokenScope }): Promise<McpToken>;
  /** List tokens (metadata only, no plaintext). */
  list(filter?: { ownerUserId?: string; ownerAgentId?: string }): Promise<McpToken[]>;
  /** Get a single token by id (metadata only, no plaintext). */
  getById(tokenId: string): Promise<McpToken | undefined>;
  /** Validate a scope against existing data. */
  validateScope(scope: TokenScope): Promise<{ valid: boolean; errors: string[] }>;
}

/** Formats a Date as an ISO-8601 instant with second precision (no millis). */
function toIsoSeconds(date: Date): string {
  return `${date.toISOString().slice(0, 19)}Z`;
}

/**
 * Creates a TokenService instance with injected dependencies.
 */
export function createTokenService(deps: TokenServiceDeps): TokenService {
  const {
    repository,
    now = () => new Date(),
    generatePlaintext = generateTokenPlaintext,
    generateId = () => randomUUID(),
  } = deps;

  return {
    async create(input) {
      // Validate required fields (Req 11.2)
      const validated = validateCreateTokenInput(input);

      // Validate scope against existing data (Req 5.1, 5.2)
      const scopeValidation = await validateScopeAgainstRepository(validated.scope);
      if (!scopeValidation.valid) {
        throw validationError(
          `Token scope validation failed: ${scopeValidation.errors.join('; ')}`,
          'scope',
        );
      }

      // Generate high-entropy plaintext (Req 4.2)
      const plaintext = generatePlaintext();
      const tokenHash = hashToken(plaintext);
      const createdAt = toIsoSeconds(now());

      const token: McpToken = {
        id: generateId(),
        tokenHash,
        displayName: validated.displayName,
        ownerType: validated.ownerType,
        ownerUserId: validated.ownerUserId,
        ownerAgentId: validated.ownerAgentId,
        scope: validated.scope,
        createdAt,
        expiresAt: validated.expiresAt,
        revokedAt: null,
        revokedBy: null,
        lastUsedAt: null,
      };

      await repository.insert(token);

      // Return plaintext exactly once (Req 4.2, 11.7)
      return { plaintext, token };
    },

    async authenticate(plaintext) {
      // Hash the presented credential and look up
      const tokenHash = hashToken(plaintext);
      const storedToken = await repository.findByHash(tokenHash);

      // Resolve owner status
      let ownerStatus: 'active' | 'disabled' | 'deleted' | undefined;
      if (storedToken !== undefined) {
        const ownerId = storedToken.ownerType === 'user'
          ? storedToken.ownerUserId!
          : storedToken.ownerAgentId!;
        ownerStatus = await repository.getOwnerStatus(storedToken.ownerType, ownerId);
      }

      // Pure authentication decision (Req 4.5, 13.3)
      const authenticatedToken = authenticateToken({
        plaintext,
        storedToken,
        now: now(),
        ownerStatus,
      });

      // Update lastUsedAt (Req 4.4) — fire-and-forget within 5 seconds
      const lastUsedAt = toIsoSeconds(now());
      repository.updateLastUsedAt(authenticatedToken.id, lastUsedAt).catch(() => {
        // Best-effort update; token authentication is still valid
      });

      return {
        token: { ...authenticatedToken, lastUsedAt },
      };
    },

    async revoke(tokenId, revokedBy) {
      const existing = await repository.findById(tokenId);
      if (existing === undefined) {
        throw validationError('Token not found.', 'tokenId');
      }
      if (existing.revokedAt !== null) {
        throw validationError('Token is already revoked.', 'tokenId');
      }

      const revokedAt = toIsoSeconds(now());
      await repository.revoke(tokenId, revokedAt, revokedBy);

      return {
        ...existing,
        revokedAt,
        revokedBy,
      };
    },

    async rotate(tokenId, rotatedBy) {
      // Revoke the existing token first (Req 11.3)
      const revoked = await this.revoke(tokenId, rotatedBy);

      // Create a new token with same metadata
      const plaintext = generatePlaintext();
      const tokenHash = hashToken(plaintext);
      const createdAt = toIsoSeconds(now());

      const newToken: McpToken = {
        id: generateId(),
        tokenHash,
        displayName: revoked.displayName,
        ownerType: revoked.ownerType,
        ownerUserId: revoked.ownerUserId,
        ownerAgentId: revoked.ownerAgentId,
        scope: revoked.scope,
        createdAt,
        expiresAt: revoked.expiresAt,
        revokedAt: null,
        revokedBy: null,
        lastUsedAt: null,
      };

      await repository.insert(newToken);

      // Return new plaintext exactly once (Req 11.3)
      return { plaintext, token: newToken };
    },

    async update(tokenId, fields) {
      const existing = await repository.findById(tokenId);
      if (existing === undefined) {
        throw validationError('Token not found.', 'tokenId');
      }

      // If scope is being updated, validate it
      if (fields.scope !== undefined) {
        const normalized = normalizeTokenScope(fields.scope);
        const scopeValidation = await validateScopeAgainstRepository(normalized);
        if (!scopeValidation.valid) {
          throw validationError(
            `Token scope validation failed: ${scopeValidation.errors.join('; ')}`,
            'scope',
          );
        }
        fields = { ...fields, scope: normalized };
      }

      await repository.update(tokenId, fields);

      // Return updated token
      const updated = await repository.findById(tokenId);
      return updated!;
    },

    async list(filter) {
      return repository.listTokens(filter);
    },

    async getById(tokenId) {
      return repository.findById(tokenId);
    },

    async validateScope(scope) {
      return validateScopeAgainstRepository(scope);
    },
  };

  async function validateScopeAgainstRepository(scope: TokenScope): Promise<{ valid: boolean; errors: string[] }> {
    const [existingProjectIds, existingPermissionKeys] = await Promise.all([
      scope.projectIds.length > 0
        ? repository.getExistingProjectIds(scope.projectIds)
        : Promise.resolve(new Set<string>()),
      repository.getExistingPermissionKeys(),
    ]);

    return validateTokenScope(scope, { existingProjectIds, existingPermissionKeys });
  }
}
