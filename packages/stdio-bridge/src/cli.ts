#!/usr/bin/env node
// StickyFlow — Local Stdio Bridge CLI Entry Point (Task 5.3)
//
// Optional CLI that launches the LocalStdioBridge for IDEs that only support
// MCP stdio transport. Reads configuration from local uncommitted files and
// bridges stdio MCP messages to the hosted Streamable HTTP MCP endpoint.
//
// Usage:
//   npx @kanban/stdio-bridge
//   node packages/stdio-bridge/dist/cli.js
//
// Configuration (in .kanban-bridge.local or .env.local, or env vars):
//   KANBAN_MCP_SERVER_URL=https://your-server.example.com/mcp
//   KANBAN_MCP_TOKEN=your-mcp-token
//   KANBAN_MCP_TIMEOUT_MS=30000  (optional, defaults to 30s)
//
// Requirements: 3.1, 3.2, 3.3, 3.4, 3.5

import { loadBridgeConfig, BridgeConfigError } from './config.js';
import { LocalStdioBridge } from './stdioBridge.js';

function main(): void {
  try {
    const config = loadBridgeConfig();

    const bridge = new LocalStdioBridge({
      config,
      input: process.stdin,
      output: process.stdout,
      errorOutput: process.stderr,
    });

    // Handle graceful shutdown
    process.on('SIGINT', () => {
      bridge.stop();
      process.exit(0);
    });
    process.on('SIGTERM', () => {
      bridge.stop();
      process.exit(0);
    });

    bridge.start();

    process.stderr.write('[kanban-stdio-bridge] Bridge started. Waiting for MCP messages on stdin...\n');
  } catch (error: unknown) {
    if (error instanceof BridgeConfigError) {
      process.stderr.write(`[kanban-stdio-bridge] Configuration error: ${error.message}\n`);
      process.exit(1);
    }
    const message = error instanceof Error ? error.message : 'Unknown startup error';
    process.stderr.write(`[kanban-stdio-bridge] Fatal error: ${message}\n`);
    process.exit(1);
  }
}

main();
