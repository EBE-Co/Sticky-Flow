// StickyFlow — LocalStdioBridge core tests (Task 5.3)

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Readable, Writable } from 'node:stream';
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

import { forwardJsonRpcRequest, BridgeConnectionError } from './httpClient.js';
const mockForward = vi.mocked(forwardJsonRpcRequest);

function createTestConfig(overrides?: Partial<BridgeConfig>): BridgeConfig {
  return {
    serverUrl: 'https://test-server.example.com/mcp',
    mcpToken: 'test-token-123',
    timeoutMs: 5000,
    ...overrides,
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

function createInput(): { stream: Readable; push: (data: string) => void; end: () => void } {
  const stream = new Readable({
    read() { /* noop — we push manually */ },
  });
  return {
    stream,
    push: (data: string) => stream.push(data),
    end: () => stream.push(null),
  };
}

describe('LocalStdioBridge', () => {
  let config: BridgeConfig;

  beforeEach(() => {
    vi.clearAllMocks();
    config = createTestConfig();
  });

  it('forwards a valid JSON-RPC request and returns the response', async () => {
    const output = createOutputCapture();
    const input = createInput();

    mockForward.mockResolvedValueOnce({
      status: 200,
      body: { jsonrpc: '2.0', id: 1, result: { tools: [] } },
      sessionId: 'session-abc',
    });

    const bridge = new LocalStdioBridge({
      config,
      input: input.stream,
      output: output.stream,
      errorOutput: output.stream,
    });

    bridge.start();
    expect(bridge.isRunning).toBe(true);

    // Send a JSON-RPC request
    const request = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} };
    input.push(JSON.stringify(request) + '\n');

    // Wait for async processing
    await new Promise(resolve => setTimeout(resolve, 50));

    const lines = output.getOutput();
    expect(lines.length).toBeGreaterThanOrEqual(1);
    const response = JSON.parse(lines[0]);
    expect(response).toEqual({ jsonrpc: '2.0', id: 1, result: { tools: [] } });

    // Verify the request was forwarded correctly
    expect(mockForward).toHaveBeenCalledWith(request, config, undefined);

    bridge.stop();
    expect(bridge.isRunning).toBe(false);
  });

  it('includes session ID in subsequent requests', async () => {
    const output = createOutputCapture();
    const input = createInput();

    // First request returns a session ID
    mockForward.mockResolvedValueOnce({
      status: 200,
      body: { jsonrpc: '2.0', id: 1, result: {} },
      sessionId: 'session-xyz',
    });
    // Second request
    mockForward.mockResolvedValueOnce({
      status: 200,
      body: { jsonrpc: '2.0', id: 2, result: { tools: [] } },
    });

    const bridge = new LocalStdioBridge({
      config,
      input: input.stream,
      output: output.stream,
      errorOutput: output.stream,
    });

    bridge.start();

    // First message
    input.push(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) + '\n');
    await new Promise(resolve => setTimeout(resolve, 50));

    // Second message should include session ID
    input.push(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n');
    await new Promise(resolve => setTimeout(resolve, 50));

    expect(mockForward).toHaveBeenCalledTimes(2);
    expect(mockForward).toHaveBeenNthCalledWith(2,
      { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
      config,
      'session-xyz',
    );

    bridge.stop();
  });

  it('returns connection error when server is unreachable (Req 3.4)', async () => {
    const output = createOutputCapture();
    const input = createInput();

    mockForward.mockRejectedValueOnce(
      new BridgeConnectionError('Connection to https://test-server.example.com/mcp timed out after 5000ms.'),
    );

    const bridge = new LocalStdioBridge({
      config,
      input: input.stream,
      output: output.stream,
      errorOutput: output.stream,
    });

    bridge.start();

    const request = { jsonrpc: '2.0', id: 42, method: 'tools/call', params: { name: 'test' } };
    input.push(JSON.stringify(request) + '\n');
    await new Promise(resolve => setTimeout(resolve, 50));

    const lines = output.getOutput();
    expect(lines.length).toBeGreaterThanOrEqual(1);
    const response = JSON.parse(lines[0]);
    expect(response.jsonrpc).toBe('2.0');
    expect(response.id).toBe(42);
    expect(response.error).toBeDefined();
    expect(response.error.code).toBe(-32000);
    expect(response.error.message).toContain('timed out');

    bridge.stop();
  });

  it('returns parse error for malformed JSON input', async () => {
    const output = createOutputCapture();
    const input = createInput();

    const bridge = new LocalStdioBridge({
      config,
      input: input.stream,
      output: output.stream,
      errorOutput: output.stream,
    });

    bridge.start();

    // Send invalid JSON
    input.push('not valid json at all\n');
    await new Promise(resolve => setTimeout(resolve, 50));

    const lines = output.getOutput();
    expect(lines.length).toBeGreaterThanOrEqual(1);
    const response = JSON.parse(lines[0]);
    expect(response.jsonrpc).toBe('2.0');
    expect(response.id).toBe(null);
    expect(response.error.code).toBe(-32700);
    expect(response.error.message).toContain('Parse error');

    bridge.stop();
  });

  it('handles multiple messages in sequence', async () => {
    const output = createOutputCapture();
    const input = createInput();

    mockForward.mockResolvedValue({
      status: 200,
      body: { jsonrpc: '2.0', id: 1, result: {} },
    });

    const bridge = new LocalStdioBridge({
      config,
      input: input.stream,
      output: output.stream,
      errorOutput: output.stream,
    });

    bridge.start();

    // Send multiple messages at once
    input.push(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'a' }) + '\n');
    input.push(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'b' }) + '\n');
    await new Promise(resolve => setTimeout(resolve, 100));

    expect(mockForward).toHaveBeenCalledTimes(2);

    bridge.stop();
  });

  it('ignores empty lines', async () => {
    const output = createOutputCapture();
    const input = createInput();

    const bridge = new LocalStdioBridge({
      config,
      input: input.stream,
      output: output.stream,
      errorOutput: output.stream,
    });

    bridge.start();

    // Send empty lines mixed with valid data
    input.push('\n\n   \n');
    await new Promise(resolve => setTimeout(resolve, 50));

    expect(mockForward).not.toHaveBeenCalled();

    bridge.stop();
  });

  it('stops when input stream ends', async () => {
    const output = createOutputCapture();
    const input = createInput();

    const bridge = new LocalStdioBridge({
      config,
      input: input.stream,
      output: output.stream,
      errorOutput: output.stream,
    });

    bridge.start();
    expect(bridge.isRunning).toBe(true);

    input.end();
    await new Promise(resolve => setTimeout(resolve, 50));

    expect(bridge.isRunning).toBe(false);
  });

  it('processMessage preserves JSON-RPC id in error responses', async () => {
    const output = createOutputCapture();
    const input = createInput();

    mockForward.mockRejectedValueOnce(new BridgeConnectionError('Network down'));

    const bridge = new LocalStdioBridge({
      config,
      input: input.stream,
      output: output.stream,
      errorOutput: output.stream,
    });

    bridge.start();

    // Call processMessage directly with a specific id
    await bridge.processMessage({ jsonrpc: '2.0', id: 'req-abc', method: 'tools/list' });

    const lines = output.getOutput();
    const response = JSON.parse(lines[0]);
    expect(response.id).toBe('req-abc');
    expect(response.error).toBeDefined();

    bridge.stop();
  });
});
