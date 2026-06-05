// @kanban/domain — shared pure logic and domain types.
//
// This package is consumed by both the server (Fastify + MySQL + MCP + WS)
// and the client (React + Vite). It contains only pure, I/O-free logic:
// domain types, validation, progress computation, view-mode mapping, tag
// normalization, and the Task serializer. Subsequent tasks populate it.

/**
 * Package version marker. Replaced/expanded by later tasks that add the
 * real domain types and pure functions (computeProgress, deriveTitleIcon,
 * applyTaskFilter, resolveLane, normalizeTagName, etc.).
 */
export const DOMAIN_PACKAGE = '@kanban/domain';

// Domain data types (Task, Column, Subtask, Tag, OperationContext, ...).
export * from './types.js';
// Coded error system (ErrorCode, AppError, factory helpers).
export * from './errors.js';
// Task_Serializer (serialize/deserialize Task with structural validation).
export * from './serializer.js';
// Display filtering (applyTaskFilter — Req 20).
export * from './filter.js';
// View_Mode mapping (resolveLane, rollupLane, SPEC_STAGES — Req 18).
export * from './viewmode.js';
// Input validation for Task title/subtask/note/description/category.
export * from './validation.js';
// Tag name normalization and validation.
export * from './tags.js';
// Logic tiến độ và biểu tượng trạng thái (computeProgress, deriveTitleIcon).
export * from './progress.js';
// MCP token validation helpers.
export * from './mcpToken.js';
// Project membership validation helpers.
export * from './projectMembership.js';
// Account validation and DTO sanitization helpers.
export * from './accountValidation.js';
