import type { McpToken, OwnerType, TokenScope } from './types.js';

export interface McpTokenOwnerInput {
  ownerType?: OwnerType | null;
  ownerUserId?: string | null;
  ownerAgentId?: string | null;
}

export interface McpTokenOwnerValidationResult {
  accepted: boolean;
  errors: string[];
}

export function validateMcpTokenOwner(input: McpTokenOwnerInput): McpTokenOwnerValidationResult {
  const hasUserOwner = input.ownerUserId !== null && input.ownerUserId !== undefined;
  const hasAgentOwner = input.ownerAgentId !== null && input.ownerAgentId !== undefined;
  const ownerCount = Number(hasUserOwner) + Number(hasAgentOwner);
  const errors: string[] = [];

  if (ownerCount !== 1) {
    errors.push('mcp_token_owner_must_be_exactly_one_identity');
  }

  if (input.ownerType === 'user' && !hasUserOwner) {
    errors.push('mcp_token_owner_type_user_requires_user_owner');
  }

  if (input.ownerType === 'agent' && !hasAgentOwner) {
    errors.push('mcp_token_owner_type_agent_requires_agent_owner');
  }

  return {
    accepted: errors.length === 0,
    errors,
  };
}

export interface CreateMcpTokenMetadataInput {
  id: string;
  tokenHash: string;
  displayName: string;
  ownerType: OwnerType;
  ownerUserId: string | null;
  ownerAgentId: string | null;
  scope: TokenScope;
  createdAt: string;
  expiresAt?: string | null;
}

export function normalizeTokenScope(scope: TokenScope): TokenScope {
  return {
    projectIds: [...new Set(scope.projectIds)].sort(),
    permissions: [...new Set(scope.permissions)].sort(),
  };
}

export function createMcpTokenMetadata(input: CreateMcpTokenMetadataInput): McpToken {
  return {
    id: input.id,
    tokenHash: input.tokenHash,
    displayName: input.displayName,
    ownerType: input.ownerType,
    ownerUserId: input.ownerUserId,
    ownerAgentId: input.ownerAgentId,
    scope: normalizeTokenScope(input.scope),
    createdAt: input.createdAt,
    expiresAt: input.expiresAt ?? null,
    revokedAt: null,
    revokedBy: null,
    lastUsedAt: null,
  };
}
