// StickyFlow — Local Stdio Bridge Configuration (Task 5.3)
//
// Reads server URL and MCP token from local uncommitted configuration.
// The configuration must reside outside committed repository files
// (e.g., .env.local, .kanban-bridge.local, or environment variables).
//
// Requirements: 3.2

import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';

/** Configuration required by the local stdio bridge. */
export interface BridgeConfig {
  /** The base URL of the hosted Kanban MCP Streamable HTTP endpoint. */
  serverUrl: string;
  /** The MCP Bearer token for authentication. */
  mcpToken: string;
  /** Request timeout in milliseconds. Defaults to 30000 (30s). */
  timeoutMs: number;
}

/** Errors thrown when configuration is missing or invalid. */
export class BridgeConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BridgeConfigError';
  }
}

/**
 * Default config file names to search for (all should be gitignored).
 * Searched in order from the working directory upward.
 */
const LOCAL_CONFIG_FILES = [
  '.kanban-bridge.local',
  '.env.local',
];

/** Default timeout in ms (30 seconds). */
const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * Parses a simple KEY=VALUE env-style file into a Record.
 * Supports comments (#) and quoted values.
 */
function parseEnvFile(content: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx < 1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let value = trimmed.slice(eqIdx + 1).trim();
    // Remove surrounding quotes if present
    if ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    result[key] = value;
  }
  return result;
}

/**
 * Searches for a local config file starting from `startDir` and walking up
 * to the filesystem root. Returns the parsed key-value pairs or null.
 */
function findLocalConfigFile(startDir: string): Record<string, string> | null {
  let dir = resolve(startDir);
  const root = dirname(dir) === dir ? dir : undefined;

  // Walk up at most 10 levels to avoid infinite loops
  for (let i = 0; i < 10; i++) {
    for (const filename of LOCAL_CONFIG_FILES) {
      const filePath = resolve(dir, filename);
      if (existsSync(filePath)) {
        try {
          const content = readFileSync(filePath, 'utf-8');
          return parseEnvFile(content);
        } catch {
          // File exists but unreadable — continue searching
        }
      }
    }
    const parent = dirname(dir);
    if (parent === dir || parent === root) break;
    dir = parent;
  }
  return null;
}

/**
 * Loads the bridge configuration from environment variables and/or local
 * config files. Environment variables take precedence over file values.
 *
 * Expected keys:
 *   - KANBAN_MCP_SERVER_URL — the hosted server MCP endpoint URL
 *   - KANBAN_MCP_TOKEN — the Bearer token for authentication
 *   - KANBAN_MCP_TIMEOUT_MS — optional request timeout in ms
 *
 * Req 3.2: Read from local configuration outside committed repository files.
 */
export function loadBridgeConfig(cwd?: string): BridgeConfig {
  const workDir = cwd ?? process.cwd();

  // Try to load from local config file
  const fileVars = findLocalConfigFile(workDir) ?? {};

  // Environment variables override file values
  const serverUrl = process.env.KANBAN_MCP_SERVER_URL ?? fileVars.KANBAN_MCP_SERVER_URL;
  const mcpToken = process.env.KANBAN_MCP_TOKEN ?? fileVars.KANBAN_MCP_TOKEN;
  const timeoutRaw = process.env.KANBAN_MCP_TIMEOUT_MS ?? fileVars.KANBAN_MCP_TIMEOUT_MS;

  if (!serverUrl || serverUrl.trim().length === 0) {
    throw new BridgeConfigError(
      'Missing KANBAN_MCP_SERVER_URL. Set it in environment variables or a local config file (.kanban-bridge.local / .env.local).',
    );
  }

  if (!mcpToken || mcpToken.trim().length === 0) {
    throw new BridgeConfigError(
      'Missing KANBAN_MCP_TOKEN. Set it in environment variables or a local config file (.kanban-bridge.local / .env.local).',
    );
  }

  let timeoutMs = DEFAULT_TIMEOUT_MS;
  if (timeoutRaw !== undefined && timeoutRaw.trim().length > 0) {
    const parsed = parseInt(timeoutRaw, 10);
    if (isNaN(parsed) || parsed <= 0) {
      throw new BridgeConfigError(
        `Invalid KANBAN_MCP_TIMEOUT_MS value "${timeoutRaw}". Must be a positive integer.`,
      );
    }
    timeoutMs = parsed;
  }

  return {
    serverUrl: serverUrl.trim(),
    mcpToken: mcpToken.trim(),
    timeoutMs,
  };
}
