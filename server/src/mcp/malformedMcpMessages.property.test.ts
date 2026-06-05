// Feature: hosted-team-mcp-account-management, Property 4: Malformed MCP messages never execute tools
//
// Property statement (design.md → Property 4):
//   For any malformed MCP JSON-RPC message, the Streamable HTTP MCP endpoint
//   SHALL return a protocol error and SHALL not invoke any MCP tool executor.
//
// Validates: Requirements 2.7
//
// Strategy: generate arbitrary malformed JSON-RPC messages (missing jsonrpc,
// wrong jsonrpc version, missing method, non-string method, non-object messages,
// arrays with malformed entries, null/undefined bodies) and verify that:
//   - validateJsonRpcMessage returns an error object (non-null) for each malformed message
//   - validateJsonRpcBody returns error array (non-null) for malformed bodies
//   - A simulated request handler rejects malformed messages before tool dispatch

import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { validateJsonRpcMessage, validateJsonRpcBody } from './mcpHttpTransport.js';

// ---------------------------------------------------------------------------
// Arbitraries — generate various malformed JSON-RPC messages
// ---------------------------------------------------------------------------

/** JSON-RPC versions that are NOT "2.0" */
const wrongVersionArb: fc.Arbitrary<unknown> = fc.oneof(
  fc.constant('1.0'),
  fc.constant('2.1'),
  fc.constant('3.0'),
  fc.constant(2.0),
  fc.constant(2),
  fc.constant(null),
  fc.constant(undefined),
  fc.constant(true),
  fc.constant(''),
  fc.string().filter((s) => s !== '2.0'),
);

/** Objects that have wrong jsonrpc version (but may have method) */
const wrongVersionMessageArb: fc.Arbitrary<unknown> = wrongVersionArb.chain((ver) =>
  fc.record({
    jsonrpc: fc.constant(ver),
    method: fc.string({ minLength: 1, maxLength: 20 }),
    id: fc.oneof(fc.integer(), fc.string({ minLength: 1, maxLength: 10 })),
  }),
);

/** Objects that are missing jsonrpc field entirely */
const missingJsonrpcFieldArb: fc.Arbitrary<unknown> = fc.record({
  method: fc.string({ minLength: 1, maxLength: 20 }),
  id: fc.oneof(fc.integer(), fc.string({ minLength: 1, maxLength: 10 })),
  params: fc.oneof(fc.constant(undefined), fc.dictionary(fc.string(), fc.jsonValue())),
});

/** Objects with jsonrpc "2.0" but missing method (and not a response) */
const missingMethodArb: fc.Arbitrary<unknown> = fc.record({
  jsonrpc: fc.constant('2.0'),
  id: fc.oneof(fc.integer(), fc.string({ minLength: 1, maxLength: 10 })),
  params: fc.oneof(fc.constant(undefined), fc.dictionary(fc.string(), fc.jsonValue())),
});

/** Objects with jsonrpc "2.0" but method is not a string */
const nonStringMethodArb: fc.Arbitrary<unknown> = fc.record({
  jsonrpc: fc.constant('2.0'),
  method: fc.oneof(
    fc.integer(),
    fc.constant(null),
    fc.constant(true),
    fc.constant({}),
    fc.constant([]),
    fc.constant(''), // empty string method is also invalid
  ),
  id: fc.oneof(fc.integer(), fc.string({ minLength: 1, maxLength: 10 })),
});

/** Non-object values that are never valid JSON-RPC */
const nonObjectMessageArb: fc.Arbitrary<unknown> = fc.oneof(
  fc.constant(null),
  fc.constant(42),
  fc.constant(true),
  fc.constant(false),
  fc.constant('hello'),
  fc.constant(''),
  fc.array(fc.jsonValue(), { minLength: 0, maxLength: 3 }),
);

/** Combined arbitrary for any single malformed message */
const malformedMessageArb: fc.Arbitrary<unknown> = fc.oneof(
  wrongVersionMessageArb,
  missingJsonrpcFieldArb,
  missingMethodArb,
  nonStringMethodArb,
  nonObjectMessageArb,
);

/** Batch body containing at least one malformed message */
const malformedBatchArb: fc.Arbitrary<unknown[]> = fc
  .tuple(
    fc.array(malformedMessageArb, { minLength: 1, maxLength: 5 }),
    fc.array(
      fc.record({
        jsonrpc: fc.constant('2.0'),
        method: fc.string({ minLength: 1, maxLength: 20 }),
        id: fc.integer(),
      }),
      { minLength: 0, maxLength: 2 },
    ),
  )
  .map(([malformed, valid]) => {
    // Shuffle malformed and valid together so malformed entries appear
    const combined = [...malformed, ...valid];
    // Put malformed first to ensure at least one invalid entry
    return combined;
  });

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('Property 4: Malformed MCP messages never execute tools', () => {
  // Feature: hosted-team-mcp-account-management, Property 4: Malformed MCP messages never execute tools

  it('validateJsonRpcMessage rejects all non-object values (Req 2.7)', () => {
    // Feature: hosted-team-mcp-account-management, Property 4: Malformed MCP messages never execute tools
    fc.assert(
      fc.property(nonObjectMessageArb, (msg) => {
        const result = validateJsonRpcMessage(msg);
        expect(result).not.toBeNull();
        expect(result!.error).toBeDefined();
        expect(result!.error.code).toBe(-32600);
      }),
      { numRuns: 100 },
    );
  });

  it('validateJsonRpcMessage rejects objects with wrong jsonrpc version (Req 2.7)', () => {
    // Feature: hosted-team-mcp-account-management, Property 4: Malformed MCP messages never execute tools
    fc.assert(
      fc.property(wrongVersionMessageArb, (msg) => {
        const result = validateJsonRpcMessage(msg);
        expect(result).not.toBeNull();
        expect(result!.error).toBeDefined();
        expect(result!.error.code).toBe(-32600);
        expect(result!.error.message).toContain('jsonrpc');
      }),
      { numRuns: 100 },
    );
  });

  it('validateJsonRpcMessage rejects objects missing method and not a response (Req 2.7)', () => {
    // Feature: hosted-team-mcp-account-management, Property 4: Malformed MCP messages never execute tools
    fc.assert(
      fc.property(missingMethodArb, (msg) => {
        const result = validateJsonRpcMessage(msg);
        expect(result).not.toBeNull();
        expect(result!.error).toBeDefined();
        expect(result!.error.code).toBe(-32600);
      }),
      { numRuns: 100 },
    );
  });

  it('validateJsonRpcMessage rejects objects with non-string or empty method (Req 2.7)', () => {
    // Feature: hosted-team-mcp-account-management, Property 4: Malformed MCP messages never execute tools
    fc.assert(
      fc.property(nonStringMethodArb, (msg) => {
        const result = validateJsonRpcMessage(msg);
        expect(result).not.toBeNull();
        expect(result!.error).toBeDefined();
        expect(result!.error.code).toBe(-32600);
      }),
      { numRuns: 100 },
    );
  });

  it('validateJsonRpcBody rejects null and undefined bodies (Req 2.7)', () => {
    // Feature: hosted-team-mcp-account-management, Property 4: Malformed MCP messages never execute tools
    for (const body of [null, undefined]) {
      const result = validateJsonRpcBody(body);
      expect(result).not.toBeNull();
      expect(result!.length).toBeGreaterThan(0);
      expect(result![0]).toHaveProperty('error');
    }
  });

  it('validateJsonRpcBody rejects empty batch arrays (Req 2.7)', () => {
    // Feature: hosted-team-mcp-account-management, Property 4: Malformed MCP messages never execute tools
    const result = validateJsonRpcBody([]);
    expect(result).not.toBeNull();
    expect(result!.length).toBe(1);
    expect((result![0] as any).error.message).toContain('empty batch');
  });

  it('validateJsonRpcBody rejects batches containing malformed messages (Req 2.7)', () => {
    // Feature: hosted-team-mcp-account-management, Property 4: Malformed MCP messages never execute tools
    fc.assert(
      fc.property(malformedBatchArb, (batch) => {
        const result = validateJsonRpcBody(batch);
        // Since malformed entries are always at the front, there must be errors
        expect(result).not.toBeNull();
        expect(result!.length).toBeGreaterThan(0);
        for (const errObj of result!) {
          expect(errObj).toHaveProperty('jsonrpc', '2.0');
          expect(errObj).toHaveProperty('error');
        }
      }),
      { numRuns: 100 },
    );
  });

  it('malformed messages never reach tool execution - validation always returns error before dispatch (Req 2.7)', () => {
    // Feature: hosted-team-mcp-account-management, Property 4: Malformed MCP messages never execute tools
    //
    // This property verifies that for ANY malformed message, the validation layer
    // produces an error response, ensuring no downstream tool executor is invoked.
    // The transport handler code checks `validateJsonRpcBody(body)` and returns 400
    // with error response if non-null — meaning tools/call never executes.
    let toolExecutorCalled = false;
    const mockToolExecutor = () => {
      toolExecutorCalled = true;
    };

    fc.assert(
      fc.property(malformedMessageArb, (msg) => {
        toolExecutorCalled = false;

        // Simulate the transport handler flow:
        // 1. Body comes in as single message or batch
        const bodyAsSingle = msg;
        const validationErrors = validateJsonRpcBody(bodyAsSingle);

        if (validationErrors !== null) {
          // Handler returns 400 with protocol error — tool executor never called
          expect(toolExecutorCalled).toBe(false);
          // Verify error structure is a proper JSON-RPC error response
          for (const errObj of validationErrors) {
            expect(errObj).toHaveProperty('jsonrpc', '2.0');
            expect(errObj).toHaveProperty('error');
          }
        } else {
          // If validation somehow passes, call executor (should not happen for our malformed arbs)
          mockToolExecutor();
        }

        // The key invariant: tool executor must NOT have been called
        expect(toolExecutorCalled).toBe(false);
      }),
      { numRuns: 200 },
    );
  });

  it('valid JSON-RPC messages pass validation (sanity check for test correctness)', () => {
    // Feature: hosted-team-mcp-account-management, Property 4: Malformed MCP messages never execute tools
    //
    // Ensures our validation functions correctly accept well-formed messages,
    // proving the property test generators target truly malformed inputs.
    const validRequestArb = fc.record({
      jsonrpc: fc.constant('2.0' as const),
      method: fc.string({ minLength: 1, maxLength: 30 }),
      id: fc.oneof(fc.integer({ min: 1, max: 10000 }), fc.string({ minLength: 1, maxLength: 10 })),
      params: fc.oneof(fc.constant(undefined), fc.dictionary(fc.string(), fc.jsonValue())),
    });

    fc.assert(
      fc.property(validRequestArb, (msg) => {
        const result = validateJsonRpcMessage(msg);
        expect(result).toBeNull(); // null means valid
      }),
      { numRuns: 100 },
    );
  });
});
