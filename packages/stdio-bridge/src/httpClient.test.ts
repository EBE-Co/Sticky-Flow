// StickyFlow — LocalStdioBridge HTTP client tests (Task 5.3)

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { forwardJsonRpcRequest, BridgeConnectionError } from './httpClient.js';
import type { BridgeConfig } from './config.js';

function createTestConfig(overrides?: Partial<BridgeConfig>): BridgeConfig {
  return {
    serverUrl: 'https://test-server.example.com/mcp',
    mcpToken: 'test-token-123',
    timeoutMs: 5000,
    ...overrides,
  };
}

describe('forwardJsonRpcRequest', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.useRealTimers();
  });

  it('sends POST with correct headers and body', async () => {
    const mockResponse = {
      status: 200,
      text: () => Promise.resolve(JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} })),
      headers: new Headers(),
    };
    globalThis.fetch = vi.fn().mockResolvedValue(mockResponse);

    const config = createTestConfig();
    const message = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} };

    const result = await forwardJsonRpcRequest(message, config);

    expect(globalThis.fetch).toHaveBeenCalledWith(
      'https://test-server.example.com/mcp',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify(message),
      }),
    );

    // Check headers
    const callArgs = vi.mocked(globalThis.fetch).mock.calls[0][1]!;
    const headers = callArgs.headers as Record<string, string>;
    expect(headers['Authorization']).toBe('Bearer test-token-123');
    expect(headers['Content-Type']).toBe('application/json');
    expect(headers['Accept']).toBe('application/json');

    expect(result.status).toBe(200);
    expect(result.body).toEqual({ jsonrpc: '2.0', id: 1, result: {} });
  });

  it('includes session ID header when provided', async () => {
    const mockResponse = {
      status: 200,
      text: () => Promise.resolve(JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} })),
      headers: new Headers(),
    };
    globalThis.fetch = vi.fn().mockResolvedValue(mockResponse);

    const config = createTestConfig();
    await forwardJsonRpcRequest({ jsonrpc: '2.0', id: 1, method: 'test' }, config, 'session-123');

    const callArgs = vi.mocked(globalThis.fetch).mock.calls[0][1]!;
    const headers = callArgs.headers as Record<string, string>;
    expect(headers['Mcp-Session-Id']).toBe('session-123');
  });

  it('extracts session ID from response headers', async () => {
    const responseHeaders = new Headers();
    responseHeaders.set('mcp-session-id', 'new-session-456');
    const mockResponse = {
      status: 200,
      text: () => Promise.resolve(JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} })),
      headers: responseHeaders,
    };
    globalThis.fetch = vi.fn().mockResolvedValue(mockResponse);

    const config = createTestConfig();
    const result = await forwardJsonRpcRequest({ jsonrpc: '2.0', id: 1, method: 'test' }, config);

    expect(result.sessionId).toBe('new-session-456');
  });

  it('throws BridgeConnectionError on fetch network failure', async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new TypeError('fetch failed'));

    const config = createTestConfig();

    await expect(
      forwardJsonRpcRequest({ jsonrpc: '2.0', id: 1, method: 'test' }, config),
    ).rejects.toThrow(BridgeConnectionError);
  });

  it('throws BridgeConnectionError on timeout (Req 3.4)', async () => {
    // Simulate a fetch that never resolves before timeout
    globalThis.fetch = vi.fn().mockImplementation((_url, options) => {
      return new Promise((_resolve, reject) => {
        if (options?.signal) {
          options.signal.addEventListener('abort', () => {
            const abortError = new Error('The operation was aborted');
            abortError.name = 'AbortError';
            reject(abortError);
          });
        }
      });
    });

    const config = createTestConfig({ timeoutMs: 100 });

    const promise = forwardJsonRpcRequest({ jsonrpc: '2.0', id: 1, method: 'test' }, config);
    vi.advanceTimersByTime(150);

    await expect(promise).rejects.toThrow(BridgeConnectionError);
    await expect(promise).rejects.toThrow(/timed out/);
  });

  it('wraps non-JSON response in protocol error', async () => {
    const mockResponse = {
      status: 502,
      text: () => Promise.resolve('<html>Bad Gateway</html>'),
      headers: new Headers(),
    };
    globalThis.fetch = vi.fn().mockResolvedValue(mockResponse);

    const config = createTestConfig();
    const result = await forwardJsonRpcRequest({ jsonrpc: '2.0', id: 1, method: 'test' }, config);

    expect(result.status).toBe(502);
    expect(result.body).toEqual({
      jsonrpc: '2.0',
      id: null,
      error: {
        code: -32603,
        message: expect.stringContaining('non-JSON response'),
      },
    });
  });

  it('does not retry on failure (Req 3.4)', async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new TypeError('Connection refused'));

    const config = createTestConfig();

    await expect(
      forwardJsonRpcRequest({ jsonrpc: '2.0', id: 1, method: 'test' }, config),
    ).rejects.toThrow(BridgeConnectionError);

    // Verify fetch was called exactly once — no retries
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });
});
