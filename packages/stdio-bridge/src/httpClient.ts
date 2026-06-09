// StickyFlow — Local Stdio Bridge HTTP Client (Task 5.3)
//
// Forwards JSON-RPC requests to the Streamable HTTP MCP endpoint and returns
// the responses. Enforces bounded timeout without indefinite retries.
//
// Requirements: 3.1, 3.3, 3.4

import type { BridgeConfig } from './config.js';

/** Error thrown when the bridge cannot reach the hosted server within timeout. */
export class BridgeConnectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BridgeConnectionError';
  }
}

/** Result of forwarding a JSON-RPC request. */
export interface ForwardResult {
  /** HTTP status code from the server. */
  status: number;
  /** Parsed JSON-RPC response body. */
  body: unknown;
  /** Session ID from the server (if returned in Mcp-Session-Id header). */
  sessionId?: string;
}

/**
 * Forwards a JSON-RPC message to the Streamable HTTP MCP endpoint.
 *
 * This function:
 *   - Sends the message as POST with Authorization: Bearer header
 *   - Enforces the configured timeout using AbortController
 *   - Does NOT retry on failure (Req 3.4: no indefinite retries)
 *   - Returns a connection error to the caller if the server is unreachable
 *
 * @param message - The JSON-RPC message (object or array for batch)
 * @param config - Bridge configuration with server URL, token, and timeout
 * @param sessionId - Optional existing session ID to include
 * @returns The parsed response from the server
 */
export async function forwardJsonRpcRequest(
  message: unknown,
  config: BridgeConfig,
  sessionId?: string,
): Promise<ForwardResult> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), config.timeoutMs);

  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Accept': 'application/json, text/event-stream',
      'Authorization': `Bearer ${config.mcpToken}`,
    };

    if (sessionId) {
      headers['Mcp-Session-Id'] = sessionId;
    }

    const response = await fetch(config.serverUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(message),
      signal: controller.signal,
    });

    const responseSessionId = response.headers.get('mcp-session-id') ?? undefined;
    const contentType = response.headers.get('content-type') ?? '';

    let body: unknown;
    try {
      if (contentType.includes('text/event-stream')) {
        // Read SSE stream and extract the first complete "data:" message
        const reader = response.body?.getReader();
        if (!reader) {
          body = { jsonrpc: '2.0', id: null, error: { code: -32603, message: 'No response body' } };
        } else {
          const decoder = new TextDecoder();
          let accumulated = '';
          let done = false;
          while (!done) {
            const chunk = await reader.read();
            if (chunk.done) { done = true; break; }
            accumulated += decoder.decode(chunk.value, { stream: true });
            // Check if we have a complete SSE message (ends with double newline)
            if (accumulated.includes('\n\n')) {
              done = true;
              // Cancel the rest of the stream
              reader.cancel().catch(() => {});
            }
          }
          const dataLines = accumulated.split('\n')
            .filter((line) => line.startsWith('data: '))
            .map((line) => line.slice(6));
          if (dataLines.length > 0) {
            body = JSON.parse(dataLines.join(''));
          } else {
            // No data lines — might be a 202 Accepted for notifications
            body = null;
          }
        }
      } else {
        const responseText = await response.text();
        if (responseText.length === 0) {
          body = null;
        } else {
          body = JSON.parse(responseText);
        }
      }
    } catch {
      body = {
        jsonrpc: '2.0',
        id: null,
        error: {
          code: -32603,
          message: `Server returned non-JSON response (HTTP ${response.status})`,
        },
      };
    }

    return {
      status: response.status,
      body,
      sessionId: responseSessionId,
    };
  } catch (error: unknown) {
    // Req 3.4: Return a connection error without retrying indefinitely
    if (error instanceof Error && error.name === 'AbortError') {
      throw new BridgeConnectionError(
        `Connection to ${config.serverUrl} timed out after ${config.timeoutMs}ms. The hosted server may be unreachable.`,
      );
    }
    if (error instanceof BridgeConnectionError) {
      throw error;
    }
    const detail = error instanceof Error ? error.message : 'Unknown network error';
    throw new BridgeConnectionError(
      `Cannot reach hosted server at ${config.serverUrl}: ${detail}`,
    );
  } finally {
    clearTimeout(timeoutId);
  }
}
