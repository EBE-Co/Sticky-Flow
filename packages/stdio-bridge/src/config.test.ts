// StickyFlow — LocalStdioBridge configuration tests (Task 5.3)

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { loadBridgeConfig, BridgeConfigError } from './config.js';
import { writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';

describe('loadBridgeConfig', () => {
  const originalEnv = process.env;
  let testDir: string;

  beforeEach(() => {
    process.env = { ...originalEnv };
    // Remove any env vars that might interfere
    delete process.env.KANBAN_MCP_SERVER_URL;
    delete process.env.KANBAN_MCP_TOKEN;
    delete process.env.KANBAN_MCP_TIMEOUT_MS;
    // Create a unique temp directory
    testDir = join(tmpdir(), `stdio-bridge-test-${randomUUID()}`);
    mkdirSync(testDir, { recursive: true });
  });

  afterEach(() => {
    process.env = originalEnv;
    try { rmSync(testDir, { recursive: true, force: true }); } catch { /* ignore */ }
  });

  it('loads config from environment variables', () => {
    process.env.KANBAN_MCP_SERVER_URL = 'https://server.example.com/mcp';
    process.env.KANBAN_MCP_TOKEN = 'test-token-123';

    const config = loadBridgeConfig(testDir);
    expect(config.serverUrl).toBe('https://server.example.com/mcp');
    expect(config.mcpToken).toBe('test-token-123');
    expect(config.timeoutMs).toBe(30_000);
  });

  it('loads config from .kanban-bridge.local file', () => {
    const configContent = [
      'KANBAN_MCP_SERVER_URL=https://file-server.example.com/mcp',
      'KANBAN_MCP_TOKEN=file-token-abc',
      'KANBAN_MCP_TIMEOUT_MS=15000',
    ].join('\n');
    writeFileSync(join(testDir, '.kanban-bridge.local'), configContent);

    const config = loadBridgeConfig(testDir);
    expect(config.serverUrl).toBe('https://file-server.example.com/mcp');
    expect(config.mcpToken).toBe('file-token-abc');
    expect(config.timeoutMs).toBe(15_000);
  });

  it('loads config from .env.local file', () => {
    const configContent = [
      'KANBAN_MCP_SERVER_URL=https://envlocal.example.com/mcp',
      'KANBAN_MCP_TOKEN=envlocal-token',
    ].join('\n');
    writeFileSync(join(testDir, '.env.local'), configContent);

    const config = loadBridgeConfig(testDir);
    expect(config.serverUrl).toBe('https://envlocal.example.com/mcp');
    expect(config.mcpToken).toBe('envlocal-token');
  });

  it('environment variables override file values', () => {
    const configContent = [
      'KANBAN_MCP_SERVER_URL=https://file.example.com/mcp',
      'KANBAN_MCP_TOKEN=file-token',
    ].join('\n');
    writeFileSync(join(testDir, '.kanban-bridge.local'), configContent);

    process.env.KANBAN_MCP_SERVER_URL = 'https://env-override.example.com/mcp';
    process.env.KANBAN_MCP_TOKEN = 'env-override-token';

    const config = loadBridgeConfig(testDir);
    expect(config.serverUrl).toBe('https://env-override.example.com/mcp');
    expect(config.mcpToken).toBe('env-override-token');
  });

  it('throws BridgeConfigError when server URL is missing', () => {
    process.env.KANBAN_MCP_TOKEN = 'token';

    expect(() => loadBridgeConfig(testDir)).toThrow(BridgeConfigError);
    expect(() => loadBridgeConfig(testDir)).toThrow(/KANBAN_MCP_SERVER_URL/);
  });

  it('throws BridgeConfigError when MCP token is missing', () => {
    process.env.KANBAN_MCP_SERVER_URL = 'https://server.example.com/mcp';

    expect(() => loadBridgeConfig(testDir)).toThrow(BridgeConfigError);
    expect(() => loadBridgeConfig(testDir)).toThrow(/KANBAN_MCP_TOKEN/);
  });

  it('throws BridgeConfigError for invalid timeout value', () => {
    process.env.KANBAN_MCP_SERVER_URL = 'https://server.example.com/mcp';
    process.env.KANBAN_MCP_TOKEN = 'token';
    process.env.KANBAN_MCP_TIMEOUT_MS = 'not-a-number';

    expect(() => loadBridgeConfig(testDir)).toThrow(BridgeConfigError);
    expect(() => loadBridgeConfig(testDir)).toThrow(/KANBAN_MCP_TIMEOUT_MS/);
  });

  it('throws BridgeConfigError for zero timeout', () => {
    process.env.KANBAN_MCP_SERVER_URL = 'https://server.example.com/mcp';
    process.env.KANBAN_MCP_TOKEN = 'token';
    process.env.KANBAN_MCP_TIMEOUT_MS = '0';

    expect(() => loadBridgeConfig(testDir)).toThrow(BridgeConfigError);
  });

  it('throws BridgeConfigError for negative timeout', () => {
    process.env.KANBAN_MCP_SERVER_URL = 'https://server.example.com/mcp';
    process.env.KANBAN_MCP_TOKEN = 'token';
    process.env.KANBAN_MCP_TIMEOUT_MS = '-5000';

    expect(() => loadBridgeConfig(testDir)).toThrow(BridgeConfigError);
  });

  it('handles quoted values in config files', () => {
    const configContent = [
      'KANBAN_MCP_SERVER_URL="https://quoted.example.com/mcp"',
      "KANBAN_MCP_TOKEN='quoted-token'",
    ].join('\n');
    writeFileSync(join(testDir, '.kanban-bridge.local'), configContent);

    const config = loadBridgeConfig(testDir);
    expect(config.serverUrl).toBe('https://quoted.example.com/mcp');
    expect(config.mcpToken).toBe('quoted-token');
  });

  it('ignores comments and blank lines in config files', () => {
    const configContent = [
      '# This is a comment',
      '',
      'KANBAN_MCP_SERVER_URL=https://server.example.com/mcp',
      '# Another comment',
      'KANBAN_MCP_TOKEN=my-token',
      '',
    ].join('\n');
    writeFileSync(join(testDir, '.kanban-bridge.local'), configContent);

    const config = loadBridgeConfig(testDir);
    expect(config.serverUrl).toBe('https://server.example.com/mcp');
    expect(config.mcpToken).toBe('my-token');
  });

  it('prefers .kanban-bridge.local over .env.local', () => {
    writeFileSync(join(testDir, '.kanban-bridge.local'), [
      'KANBAN_MCP_SERVER_URL=https://preferred.example.com/mcp',
      'KANBAN_MCP_TOKEN=preferred-token',
    ].join('\n'));
    writeFileSync(join(testDir, '.env.local'), [
      'KANBAN_MCP_SERVER_URL=https://fallback.example.com/mcp',
      'KANBAN_MCP_TOKEN=fallback-token',
    ].join('\n'));

    const config = loadBridgeConfig(testDir);
    expect(config.serverUrl).toBe('https://preferred.example.com/mcp');
    expect(config.mcpToken).toBe('preferred-token');
  });
});
