// Public surface of the MCP_Server module.
//
// Task 12.1 contributes the static MCP_Tool catalog. The call-handling
// pipeline (Task 12.3) and other MCP wiring re-export from here as they land.
export {
  MCP_TOOLS,
  MCP_TOOL_COUNT,
  MCP_TOOL_NAMES,
  MCP_TOOL_REGISTRY,
  getMcpTool,
} from './tools.js';
export type {
  McpToolDefinition,
  McpToolInputSchema,
  JsonSchemaProperty,
  JsonSchemaType,
} from './tools.js';

// Task 12.3 — the `tools/call` handling pipeline (authenticate → match name →
// validate args → execute via Task_Store with origin='MCP').
export { createMcpToolDispatcher } from './handler.js';
export type {
  McpToolDispatcher,
  McpToolDispatcherDeps,
  McpToolCallRequest,
  McpToolCallResult,
  McpEntityResult,
  McpListResult,
  McpAuthenticator,
  McpTaskStore,
} from './handler.js';
export { validateToolArguments } from './schemaValidation.js';
export type {
  ValidationOutcome,
  FieldValidationError,
} from './schemaValidation.js';

// Task 5.2 — MCP_Tool authorization gate: permission, schema, and project gates.
export {
  createToolAuthorizationGate,
  filterToolsByTokenScope,
  filterToolNamesByTokenScope,
  getToolPermission,
  getToolProjectResolution,
  TOOL_AUTHORIZATION_MAP,
} from './toolAuthorizationGate.js';
export type {
  ToolAuthorizationGate,
  ToolAuthorizationGateDeps,
  ToolAuthorizationMapping,
  ProjectResolutionRule,
  ProjectResolver,
  GateCheckInput,
  GateResult,
  GatePassResult,
  GateRejectResult,
} from './toolAuthorizationGate.js';

// Task 4.1 — TokenService: per-user/per-agent MCP token management.
export {
  createTokenService,
  generateTokenPlaintext,
  hashToken,
  authenticateToken,
  validateCreateTokenInput,
  validateTokenScope,
  isPermissionInScope,
  isProjectInScope,
  validateActionScope,
} from './tokenService.js';
export type {
  TokenService,
  TokenServiceDeps,
  TokenRepository,
  CreateTokenInput,
  CreateTokenResult,
  RotateTokenResult,
  TokenAuthenticationResult,
  TokenAuthenticationInput,
  TokenScopeValidationContext,
} from './tokenService.js';

// Task 5.1 — Authenticated Streamable HTTP MCP protocol handler.
export {
  registerMcpHttpTransport,
  extractBearerToken,
  validateJsonRpcMessage,
  validateJsonRpcBody,
} from './mcpHttpTransport.js';
export type {
  McpHttpTransportOptions,
  McpHttpTransportHandle,
} from './mcpHttpTransport.js';

// Task 4.3 — Legacy global MCP token conversion.
export { createLegacyTokenConversionService } from './legacyTokenConversion.js';
export type {
  LegacyTokenConversionService,
  LegacyTokenConversionDeps,
  LegacyTokenConversionInput,
  LegacyTokenConversionResult,
  LegacyTokenWarningState,
} from './legacyTokenConversion.js';
