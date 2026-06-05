// Unit tests for the authenticated Streamable HTTP MCP protocol handler (Task 5.1).
//
// Tests cover:
//   - Bearer token extraction from Authorization header
//   - JSON-RPC message validation (single and batch)
//   - Protocol error responses for malformed messages
//   - Authentication gating (missing/invalid token rejection)
//   - No exposure of internal credentials or environment variables

import { describe, it, expect } from 'vitest';
import {
  extractBearerToken,
  validateJsonRpcMessage,
  validateJsonRpcBody,
} from './mcpHttpTransport.js';

describe('extractBearerToken', () => {
  it('returns undefined for missing header', () => {
    expect(extractBearerToken(undefined)).toBeUndefined();
  });

  it('returns undefined for empty header', () => {
    expect(extractBearerToken('')).toBeUndefined();
  });

  it('returns undefined for non-Bearer scheme', () => {
    expect(extractBearerToken('Basic abc123')).toBeUndefined();
  });

  it('returns undefined for malformed Bearer (no token)', () => {
    expect(extractBearerToken('Bearer ')).toBeUndefined();
  });

  it('returns undefined for Bearer with extra parts', () => {
    expect(extractBearerToken('Bearer token extra')).toBeUndefined();
  });

  it('returns the token for valid Bearer header', () => {
    expect(extractBearerToken('Bearer sftkn_abc123')).toBe('sftkn_abc123');
  });

  it('is case-insensitive for Bearer keyword', () => {
    expect(extractBearerToken('bearer my-token')).toBe('my-token');
    expect(extractBearerToken('BEARER my-token')).toBe('my-token');
  });

  it('returns undefined for double space between Bearer and token', () => {
    // Strict parsing: "Bearer  token" splits into 3+ parts, so it's rejected
    expect(extractBearerToken('Bearer  token-with-spaces')).toBeUndefined();
  });
});

describe('validateJsonRpcMessage', () => {
  it('rejects null', () => {
    const result = validateJsonRpcMessage(null);
    expect(result).not.toBeNull();
    expect(result!.error.code).toBe(-32600);
  });

  it('rejects non-object (string)', () => {
    const result = validateJsonRpcMessage('hello');
    expect(result).not.toBeNull();
    expect(result!.error.code).toBe(-32600);
  });

  it('rejects array', () => {
    const result = validateJsonRpcMessage([1, 2, 3]);
    expect(result).not.toBeNull();
    expect(result!.error.code).toBe(-32600);
  });

  it('rejects missing jsonrpc field', () => {
    const result = validateJsonRpcMessage({ method: 'initialize', id: 1 });
    expect(result).not.toBeNull();
    expect(result!.error.code).toBe(-32600);
    expect(result!.error.message).toContain('jsonrpc');
  });

  it('rejects wrong jsonrpc version', () => {
    const result = validateJsonRpcMessage({ jsonrpc: '1.0', method: 'test', id: 1 });
    expect(result).not.toBeNull();
    expect(result!.error.code).toBe(-32600);
  });

  it('rejects empty method string', () => {
    const result = validateJsonRpcMessage({ jsonrpc: '2.0', method: '', id: 1 });
    expect(result).not.toBeNull();
    expect(result!.error.code).toBe(-32600);
    expect(result!.error.message).toContain('method');
  });

  it('rejects non-string method', () => {
    const result = validateJsonRpcMessage({ jsonrpc: '2.0', method: 123, id: 1 });
    expect(result).not.toBeNull();
    expect(result!.error.code).toBe(-32600);
  });

  it('rejects message with neither method, result, nor error', () => {
    const result = validateJsonRpcMessage({ jsonrpc: '2.0', id: 1 });
    expect(result).not.toBeNull();
    expect(result!.error.code).toBe(-32600);
  });

  it('accepts valid request', () => {
    const result = validateJsonRpcMessage({ jsonrpc: '2.0', method: 'initialize', id: 1, params: {} });
    expect(result).toBeNull();
  });

  it('accepts valid notification (no id)', () => {
    const result = validateJsonRpcMessage({ jsonrpc: '2.0', method: 'notifications/initialized' });
    expect(result).toBeNull();
  });

  it('accepts valid response with result', () => {
    const result = validateJsonRpcMessage({ jsonrpc: '2.0', id: 1, result: {} });
    expect(result).toBeNull();
  });

  it('accepts valid error response', () => {
    const result = validateJsonRpcMessage({ jsonrpc: '2.0', id: 1, error: { code: -32600, message: 'err' } });
    expect(result).toBeNull();
  });
});

describe('validateJsonRpcBody', () => {
  it('returns parse error for null body', () => {
    const errors = validateJsonRpcBody(null);
    expect(errors).not.toBeNull();
    expect(errors![0]).toHaveProperty('error');
    expect((errors![0] as any).error.code).toBe(-32700);
  });

  it('returns parse error for undefined body', () => {
    const errors = validateJsonRpcBody(undefined);
    expect(errors).not.toBeNull();
    expect((errors![0] as any).error.code).toBe(-32700);
  });

  it('returns error for empty batch array', () => {
    const errors = validateJsonRpcBody([]);
    expect(errors).not.toBeNull();
    expect((errors![0] as any).error.code).toBe(-32600);
    expect((errors![0] as any).error.message).toContain('empty batch');
  });

  it('returns null for valid single message', () => {
    const result = validateJsonRpcBody({ jsonrpc: '2.0', method: 'initialize', id: 1 });
    expect(result).toBeNull();
  });

  it('returns null for valid batch', () => {
    const result = validateJsonRpcBody([
      { jsonrpc: '2.0', method: 'initialize', id: 1 },
      { jsonrpc: '2.0', method: 'tools/list', id: 2 },
    ]);
    expect(result).toBeNull();
  });

  it('returns errors for batch with malformed messages', () => {
    const errors = validateJsonRpcBody([
      { jsonrpc: '2.0', method: 'ok', id: 1 },
      { jsonrpc: '1.0', method: 'bad', id: 2 },  // wrong version
      { method: 'no_version', id: 3 },             // missing jsonrpc
    ]);
    expect(errors).not.toBeNull();
    expect(errors!.length).toBe(2);
  });

  it('detects malformed single messages (non-object)', () => {
    const errors = validateJsonRpcBody('just a string');
    expect(errors).not.toBeNull();
    expect((errors![0] as any).error.code).toBe(-32600);
  });

  it('validates that no internal secrets are leaked in error messages', () => {
    // Ensure error messages never contain DB credentials, paths, or env vars
    const errors = validateJsonRpcBody({ jsonrpc: '1.0', method: 'test' });
    expect(errors).not.toBeNull();
    const errorText = JSON.stringify(errors);
    expect(errorText).not.toContain('DB_PASSWORD');
    expect(errorText).not.toContain('SESSION_SECRET');
    expect(errorText).not.toContain('MCP_AUTH_TOKEN');
    expect(errorText).not.toContain('mysql');
    expect(errorText).not.toContain('/home/');
    expect(errorText).not.toContain('C:\\');
  });
});
