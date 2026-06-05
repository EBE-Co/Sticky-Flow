import { describe, expect, it } from 'vitest';
import { createHealthResponse, sanitizeForOutput } from './sanitizer.js';

describe('sanitizer utilities', () => {
  it('redacts secret keys and known secret patterns before serialization', () => {
    const sanitized = sanitizeForOutput({
      password: 'plain-password',
      mcpToken: 'mcp_abcdefghijklmnopqrstuvwxyz123456',
      sessionId: 'session-123',
      headers: { Authorization: 'Bearer raw-token-value' },
      message: 'failed password=hunter2 token=mcp_abcdefghijklmnopqrstuvwxyz123456 mysql://root:dbpass@localhost/app',
      nested: [{ databaseUrl: 'mysql://user:pass@db/app' }],
    });

    const serialized = JSON.stringify(sanitized);
    expect(serialized).not.toContain('plain-password');
    expect(serialized).not.toContain('abcdefghijklmnopqrstuvwxyz123456');
    expect(serialized).not.toContain('session-123');
    expect(serialized).not.toContain('raw-token-value');
    expect(serialized).not.toContain('hunter2');
    expect(serialized).not.toContain('dbpass');
    expect(serialized).toContain('[REDACTED]');
  });

  it('keeps health responses limited to service status without secrets', () => {
    const health = createHealthResponse({ status: 'ok', services: { database: 'ok' } });
    expect(health.status).toBe('ok');
    expect(health.services).toEqual({ database: 'ok' });
    expect(health.timestamp).toBeDefined();
    expect(health.uptime).toBeGreaterThanOrEqual(0);
    expect(JSON.stringify(health)).not.toMatch(/password|token|secret|authorization/i);
  });

  it('health response includes timestamp and uptime metadata', () => {
    const health = createHealthResponse({ status: 'ok', version: '1.0.0' });
    expect(health.status).toBe('ok');
    expect(health.version).toBe('1.0.0');
    expect(typeof health.timestamp).toBe('string');
    expect(typeof health.uptime).toBe('number');
  });
});
