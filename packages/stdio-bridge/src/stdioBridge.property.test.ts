// Feature: hosted-team-mcp-account-management, Property 5: Stdio bridge request/response equivalence
//
// Property statement (design.md → Property 5):
//   For any valid MCP JSON-RPC request and any valid MCP JSON-RPC response,
//   the Local Stdio Bridge SHALL forward an equivalent HTTP MCP request and
//   SHALL return an equivalent stdio response preserving JSON-RPC id, result,
//   and error semantics.
//
// Validates: Requirements 3.1, 3.3
//
// Strategy: generate random valid JSON-RPC requests (with id, method, params)
// and random valid responses (with id, result or error). Mock the HTTP transport
// and verify that:
//   1. The forwarded HTTP request body is the same JSON-RPC message.
//   2. The stdio response output preserves the JSON-RPC id, result/error from
//      the HTTP response.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Writable } from 'node:stream';
import fc from 'fast-check';
import { LocalStdioBridge } from './stdioBridge.js';
import type { BridgeConfig } from './config.js';

// Mock the httpClient module
vi.mock('./httpClient.js', () => ({
  BridgeConnectionError: class BridgeConnectionError extends Error {
    constructor(message: string) {
      super(message);
      this.name = 'BridgeConnectionError';
    }
  },
  forwardJsonRpcRequest: vi.fn(),
}));

import { forwardJsonRpcRequest } from './httpClient.js';
const mockForward = vi.mocked(forwardJsonRpcRequest);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function createTestConfig(): BridgeConfig {
  return {
    serverUrl: 'https://test-server.example.com/mcp',
    mcpToken: 'test-token-bridge-prop',
    timeoutMs: 5000,
  };
}

function createOutputCapture(): { stream: Writable; getOutput: () => string[] } {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(chunk.toString());
      callback();
    },
  });
  return {
    stream,
    getOutput: () => chunks.flatMap(c => c.split('\n').filter(l => l.trim().length > 0)),
  };
}

// ---------------------------------------------------------------------------
// Arbitraries — generate valid JSON-RPC requests and responses
// ---------------------------------------------------------------------------

/** Arbitrary for JSON-RPC id: integer or string (per JSON-RPC 2.0 spec) */
const jsonRpcIdArb: fc.Arbitrary<string | number> = fc.oneof(
  fc.integer({ min: 1, max: 999999 }),
  fc.string({ minLength: 1, maxLength: 20 }).filter(s => s.trim().length > 0),
);

/** Arbitrary for method names (non-empty alphanumeric strings like MCP uses) */
const methodArb: fc.Arbitrary<string> = fc.oneof(
  fc.constantFrom('tools/list', 'tools/call', 'initialize', 'notifications/initialized'),
  fc.string({ minLength: 1, maxLength: 30 }).filter(s => /^[a-zA-Z][a-zA-Z0-9_/]*$/.test(s)),
);

/** Arbitrary for simple params objects (keep small for performance) */
const paramsArb: fc.Arbitrary<Record<string, unknown>> = fc.oneof(
  fc.constant({}),
  fc.record({
    name: fc.string({ minLength: 0, maxLength: 20 }),
  }),
  fc.record({
    projectId: fc.string({ minLength: 1, maxLength: 10 }),
    limit: fc.integer({ min: 1, max: 100 }),
  }),
);

/** Arbitrary for a valid JSON-RPC request message */
const validRequestArb = fc.record({
  jsonrpc: fc.constant('2.0' as const),
  id: jsonRpcIdArb,
  method: methodArb,
  params: paramsArb,
});

/** Arbitrary for a successful JSON-RPC response result */
const resultValueArb: fc.Arbitrary<unknown> = fc.oneof(
  fc.constant({}),
  fc.record({ tools: fc.array(fc.string(), { minLength: 0, maxLength: 3 }) }),
  fc.record({ status: fc.constantFrom('ok', 'created', 'updated') }),
  fc.record({ id: fc.string({ minLength: 1, maxLength: 10 }), title: fc.string({ minLength: 1, maxLength: 30 }) }),
  fc.constant(null),
  fc.boolean(),
);

/** Arbitrary for a JSON-RPC error object */
const jsonRpcErrorArb = fc.record({
  code: fc.oneof(
    fc.constant(-32600),
    fc.constant(-32601),
    fc.constant(-32602),
    fc.constant(-32603),
    fc.constant(-32700),
    fc.integer({ min: -32099, max: -32000 }),
  ),
  message: fc.string({ minLength: 1, maxLength: 60 }),
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('Property 5: Stdio bridge request/response equivalence', () => {
  // Feature: hosted-team-mcp-account-management, Property 5: Stdio bridge request/response equivalence

  const config = createTestConfig();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('forwarded HTTP request body is the same JSON-RPC message (Req 3.1)', async () => {
    // Feature: hosted-team-mcp-account-management, Property 5: Stdio bridge request/response equivalence
    await fc.assert(
      fc.asyncProperty(validRequestArb, async (request) => {
        mockForward.mockReset();
        const output = createOutputCapture();

        // Mock returns a matching success response
        mockForward.mockResolvedValueOnce({
          status: 200,
          body: { jsonrpc: '2.0', id: request.id, result: {} },
        });

        const bridge = new LocalStdioBridge({
          config,
          input: new Writable() as any,
          output: output.stream,
          errorOutput: output.stream,
        });

        bridge.start();
        await bridge.processMessage(request);
        bridge.stop();

        // Verify: the forwarded request is the exact same JSON-RPC message
        expect(mockForward).toHaveBeenCalledTimes(1);
        const [forwardedMessage, forwardedConfig] = mockForward.mock.calls[0];
        expect(forwardedMessage).toEqual(request);
        expect(forwardedConfig).toEqual(config);
      }),
      { numRuns: 100 },
    );
  });

  it('stdio response preserves JSON-RPC id and result from success HTTP response (Req 3.3)', async () => {
    // Feature: hosted-team-mcp-account-management, Property 5: Stdio bridge request/response equivalence
    await fc.assert(
      fc.asyncProperty(
        validRequestArb,
        resultValueArb,
        async (request, result) => {
          mockForward.mockReset();
          const output = createOutputCapture();

          const httpResponseBody = { jsonrpc: '2.0', id: request.id, result };

          mockForward.mockResolvedValueOnce({
            status: 200,
            body: httpResponseBody,
          });

          const bridge = new LocalStdioBridge({
            config,
            input: new Writable() as any,
            output: output.stream,
            errorOutput: output.stream,
          });

          bridge.start();
          await bridge.processMessage(request);
          bridge.stop();

          // Parse the stdio output
          const lines = output.getOutput();
          expect(lines.length).toBe(1);
          const stdioResponse = JSON.parse(lines[0]);

          // Verify: JSON-RPC id is preserved
          expect(stdioResponse.id).toEqual(request.id);
          // Verify: result is preserved exactly
          expect(stdioResponse.result).toEqual(result);
          // Verify: jsonrpc version is preserved
          expect(stdioResponse.jsonrpc).toBe('2.0');
        },
      ),
      { numRuns: 100 },
    );
  });

  it('stdio response preserves JSON-RPC id and error from error HTTP response (Req 3.3)', async () => {
    // Feature: hosted-team-mcp-account-management, Property 5: Stdio bridge request/response equivalence
    await fc.assert(
      fc.asyncProperty(
        validRequestArb,
        jsonRpcErrorArb,
        async (request, error) => {
          mockForward.mockReset();
          const output = createOutputCapture();

          const httpResponseBody = { jsonrpc: '2.0', id: request.id, error };

          mockForward.mockResolvedValueOnce({
            status: 400,
            body: httpResponseBody,
          });

          const bridge = new LocalStdioBridge({
            config,
            input: new Writable() as any,
            output: output.stream,
            errorOutput: output.stream,
          });

          bridge.start();
          await bridge.processMessage(request);
          bridge.stop();

          // Parse the stdio output
          const lines = output.getOutput();
          expect(lines.length).toBe(1);
          const stdioResponse = JSON.parse(lines[0]);

          // Verify: JSON-RPC id is preserved
          expect(stdioResponse.id).toEqual(request.id);
          // Verify: error object is preserved (code, message)
          expect(stdioResponse.error.code).toEqual(error.code);
          expect(stdioResponse.error.message).toEqual(error.message);
          // Verify: jsonrpc version is preserved
          expect(stdioResponse.jsonrpc).toBe('2.0');
        },
      ),
      { numRuns: 100 },
    );
  });

  it('equivalence holds for both integer and string JSON-RPC ids (Req 3.1, 3.3)', async () => {
    // Feature: hosted-team-mcp-account-management, Property 5: Stdio bridge request/response equivalence
    await fc.assert(
      fc.asyncProperty(
        validRequestArb,
        fc.boolean(), // true = success response, false = error response
        async (request, isSuccess) => {
          mockForward.mockReset();
          const output = createOutputCapture();

          const httpResponseBody = isSuccess
            ? { jsonrpc: '2.0', id: request.id, result: { ok: true } }
            : { jsonrpc: '2.0', id: request.id, error: { code: -32601, message: 'Method not found' } };

          mockForward.mockResolvedValueOnce({
            status: isSuccess ? 200 : 400,
            body: httpResponseBody,
          });

          const bridge = new LocalStdioBridge({
            config,
            input: new Writable() as any,
            output: output.stream,
            errorOutput: output.stream,
          });

          bridge.start();
          await bridge.processMessage(request);
          bridge.stop();

          // Parse the stdio output
          const lines = output.getOutput();
          expect(lines.length).toBe(1);
          const stdioResponse = JSON.parse(lines[0]);

          // Key invariant: the id in the stdio response matches the request id
          // regardless of whether it's a string or integer
          expect(stdioResponse.id).toEqual(request.id);
          expect(typeof stdioResponse.id).toEqual(typeof request.id);

          // The HTTP response body is relayed as-is to stdio
          expect(stdioResponse).toEqual(httpResponseBody);
        },
      ),
      { numRuns: 100 },
    );
  });
});
