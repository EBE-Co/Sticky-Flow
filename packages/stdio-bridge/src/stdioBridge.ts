// StickyFlow — Local Stdio Bridge Core (Task 5.3)
//
// Accepts MCP stdio messages from IDE_Client, forwards equivalent HTTP MCP
// requests to the Streamable_HTTP_MCP_Endpoint, and returns equivalent stdio
// responses. Implements the full stdio-to-HTTP bridge lifecycle.
//
// Requirements: 3.1, 3.2, 3.3, 3.4, 3.5

import type { BridgeConfig } from './config.js';
import { BridgeConnectionError, forwardJsonRpcRequest } from './httpClient.js';
import type { ForwardResult } from './httpClient.js';

/** Options for creating a stdio bridge instance. */
export interface StdioBridgeOptions {
  /** Bridge configuration (server URL, token, timeout). */
  config: BridgeConfig;
  /** Input stream to read JSON-RPC messages from. Defaults to process.stdin. */
  input?: NodeJS.ReadableStream;
  /** Output stream to write JSON-RPC responses to. Defaults to process.stdout. */
  output?: NodeJS.WritableStream;
  /** Error stream for diagnostics. Defaults to process.stderr. */
  errorOutput?: NodeJS.WritableStream;
}

/**
 * Creates a JSON-RPC error response for a connection failure.
 * Preserves the request id for proper JSON-RPC correlation.
 */
function makeConnectionErrorResponse(requestId: unknown, errorMessage: string): object {
  return {
    jsonrpc: '2.0',
    id: requestId ?? null,
    error: {
      code: -32000,
      message: errorMessage,
    },
  };
}

/**
 * Extracts the JSON-RPC id from a parsed message. Returns null for
 * notifications (no id field) or if the message isn't a proper object.
 */
function extractRequestId(message: unknown): unknown {
  if (message !== null && typeof message === 'object' && !Array.isArray(message)) {
    return (message as Record<string, unknown>).id ?? null;
  }
  return null;
}

/**
 * The LocalStdioBridge class.
 *
 * Reads newline-delimited JSON-RPC messages from stdin (or provided input),
 * forwards each message to the hosted Streamable HTTP MCP endpoint, and
 * writes the server's response back to stdout (or provided output).
 *
 * Design notes:
 *   - This is a client-side adapter with no direct database access (Req 3.5).
 *   - It is optional compatibility infrastructure for stdio-only IDEs (Req 3.5).
 *   - It enforces bounded timeout without indefinite retries (Req 3.4).
 *   - Configuration is read from local uncommitted files (Req 3.2).
 */
export class LocalStdioBridge {
  private readonly config: BridgeConfig;
  private readonly input: NodeJS.ReadableStream;
  private readonly output: NodeJS.WritableStream;
  private readonly errorOutput: NodeJS.WritableStream;
  private sessionId: string | undefined;
  private running = false;
  private buffer = '';
  private keepAliveInterval: ReturnType<typeof setInterval> | undefined;
  private messageQueue: Promise<void> = Promise.resolve();

  constructor(options: StdioBridgeOptions) {
    this.config = options.config;
    this.input = options.input ?? process.stdin;
    this.output = options.output ?? process.stdout;
    this.errorOutput = options.errorOutput ?? process.stderr;
  }

  /**
   * Starts the bridge. Begins reading from stdin and processing messages.
   * The bridge runs until the input stream closes or stop() is called.
   */
  start(): void {
    if (this.running) return;
    this.running = true;

    this.input.setEncoding?.('utf-8' as BufferEncoding);
    this.input.on('data', (chunk: Buffer | string) => this.onData(chunk.toString()));
    this.input.on('end', () => {
      // Keep the process alive — Kiro may close stdin briefly between messages.
      // The process should only exit on SIGINT/SIGTERM.
    });
    this.input.on('error', (err: Error) => {
      this.writeError(`Input stream error: ${err.message}`);
    });

    // Keep the event loop alive indefinitely so the process doesn't exit.
    this.keepAliveInterval = setInterval(() => {}, 60_000);
  }

  /** Stops the bridge gracefully. */
  stop(): void {
    this.running = false;
    if (this.keepAliveInterval) {
      clearInterval(this.keepAliveInterval);
      this.keepAliveInterval = undefined;
    }
  }

  /** Whether the bridge is currently running. */
  get isRunning(): boolean {
    return this.running;
  }

  /**
   * Processes a single JSON-RPC message: forwards it to the HTTP endpoint
   * and writes the response back to the output stream.
   *
   * Exported for testing purposes.
   */
  async processMessage(message: unknown): Promise<void> {
    const requestId = Array.isArray(message)
      ? (message[0] as Record<string, unknown>)?.id ?? null
      : extractRequestId(message);

    // JSON-RPC notifications have no id — forward but don't expect a meaningful response
    const isNotification = requestId === null || requestId === undefined;

    let result: ForwardResult;
    try {
      result = await forwardJsonRpcRequest(message, this.config, this.sessionId);
    } catch (error: unknown) {
      // Req 3.4: Return connection error to IDE without retrying
      if (isNotification) return; // Don't send error responses for notifications
      const errorMessage = error instanceof BridgeConnectionError
        ? error.message
        : `Bridge error: ${error instanceof Error ? error.message : 'Unknown error'}`;

      const errorResponse = makeConnectionErrorResponse(requestId, errorMessage);
      this.writeResponse(errorResponse);
      return;
    }

    // Track session ID for subsequent requests
    if (result.sessionId) {
      this.sessionId = result.sessionId;
      this.writeError(`Session established: ${this.sessionId}`);
    }

    // Don't write response for notifications (no id = no response expected by client)
    if (isNotification) return;

    // Req 3.3: Return equivalent stdio response to IDE_Client
    this.writeResponse(result.body);
  }

  // ─── Private helpers ───────────────────────────────────────────────────────

  private onData(chunk: string): void {
    this.buffer += chunk;
    // Process complete lines (newline-delimited JSON)
    const lines = this.buffer.split('\n');
    // Keep the incomplete last line in the buffer
    this.buffer = lines.pop() ?? '';

    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed.length === 0) continue;
      this.handleLine(trimmed);
    }
  }

  private handleLine(line: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      // Return parse error for malformed JSON
      const errorResponse = {
        jsonrpc: '2.0',
        id: null,
        error: {
          code: -32700,
          message: 'Parse error: invalid JSON received by stdio bridge',
        },
      };
      this.writeResponse(errorResponse);
      return;
    }

    // Serialize message processing to maintain session ordering
    this.messageQueue = this.messageQueue.then(() => this.processMessage(parsed));
  }

  private writeResponse(response: unknown): void {
    try {
      const serialized = JSON.stringify(response);
      this.output.write(serialized + '\n');
    } catch (err: unknown) {
      this.writeError(`Failed to serialize response: ${err instanceof Error ? err.message : 'Unknown error'}`);
    }
  }

  private writeError(message: string): void {
    try {
      this.errorOutput.write(`[kanban-stdio-bridge] ${message}\n`);
    } catch {
      // Silently ignore write failures on error stream
    }
  }
}
