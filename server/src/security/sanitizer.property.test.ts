// Feature: hosted-team-mcp-account-management, Property 20: Sanitizers remove secrets from logs and metadata
//
// Property statement (design.md → Property 20):
//   For any log payload, audit metadata, health response, or error object
//   containing plaintext MCP tokens, passwords, session identifiers, database
//   credentials, or Authorization header values, sanitization SHALL remove or
//   replace those values before output.
//
// Validates: Requirements 10.3, 10.8, 14.6

import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { sanitizeForOutput, sanitizeErrorMessage, createHealthResponse, isSecretKey } from './sanitizer.js';

// --- Generators for secret values ---

/** 
 * Generates a realistic MCP token value (mcp_ or mcp- prefix + 12+ chars).
 * The regex `\bmcp[_-][A-Za-z0-9._~+/=-]{12,}\b` requires the token to end
 * on a word-boundary character (alphanumeric or underscore) for `\b` to match.
 * Generators constrain to tokens ending with a word char to match real token formats.
 */
const mcpTokenArb: fc.Arbitrary<string> = fc
  .tuple(
    fc.constantFrom('mcp_', 'mcp-'),
    fc.stringOf(fc.constantFrom(...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'.split('')), { minLength: 12, maxLength: 64 }),
  )
  .map(([prefix, body]) => `${prefix}${body}`);

/** Generates plaintext password values. */
const passwordArb: fc.Arbitrary<string> = fc.string({ minLength: 4, maxLength: 64 }).filter((s) => s.trim().length > 0 && !s.includes('\x00'));

/** Generates session identifier values. */
const sessionIdArb: fc.Arbitrary<string> = fc
  .stringOf(fc.constantFrom(...'abcdef0123456789'.split('')), { minLength: 8, maxLength: 64 })
  .map((s) => `sess_${s}`);

/** Generates Authorization header values with Bearer or Basic scheme. */
const authHeaderArb: fc.Arbitrary<string> = fc
  .tuple(
    fc.constantFrom('Bearer', 'Basic'),
    fc.stringOf(fc.constantFrom(...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._~+/=-'.split('')), { minLength: 8, maxLength: 64 }),
  )
  .map(([scheme, value]) => `${scheme} ${value}`);

/** Generates database credential URLs. */
const dbCredentialUrlArb: fc.Arbitrary<string> = fc
  .tuple(
    fc.constantFrom('mysql', 'postgres', 'mongodb'),
    fc.stringOf(fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz'.split('')), { minLength: 3, maxLength: 12 }),
    fc.stringOf(fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz0123456789'.split('')), { minLength: 4, maxLength: 20 }),
    fc.constantFrom('localhost', 'db.internal', '10.0.0.5'),
    fc.constantFrom('mydb', 'kanban', 'app'),
  )
  .map(([proto, user, pass, host, db]) => `${proto}://${user}:${pass}@${host}/${db}`);

/** Generates key=value pairs where the key is a secret-like key. */
const keyValueSecretArb: fc.Arbitrary<string> = fc
  .tuple(
    fc.constantFrom('password', 'token', 'secret', 'sessionId', 'authorization'),
    fc.stringOf(fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz0123456789ABCDEF'.split('')), { minLength: 4, maxLength: 32 }),
  )
  .map(([key, val]) => `${key}=${val}`);

/** Secret key names that should be detected by isSecretKey. */
const secretKeyArb: fc.Arbitrary<string> = fc.constantFrom(
  'password', 'passwordHash', 'passwd', 'pwd',
  'token', 'mcpToken', 'accessToken', 'refreshToken',
  'secret', 'clientSecret', 'appSecret',
  'authorization', 'Authorization',
  'cookie', 'sessionCookie',
  'session', 'sessionId', 'session_id',
  'credential', 'credentials',
  'database_url', 'DATABASE_URL', 'db_url', 'mysql_url', 'connection_string',
);

/** Non-secret key names that should NOT be detected by isSecretKey. */
const nonSecretKeyArb: fc.Arbitrary<string> = fc.constantFrom(
  'id', 'username', 'email', 'displayName', 'status', 'createdAt',
  'updatedAt', 'role', 'projectId', 'action', 'origin', 'result',
);

const REDACTED = '[REDACTED]';

describe('Sanitizer property tests — Property 20: Sanitizers remove secrets from logs and metadata', () => {
  it('sanitizeForOutput removes MCP tokens from string values', () => {
    fc.assert(
      fc.property(mcpTokenArb, (token) => {
        const input = `Log entry: user authenticated with ${token} at 2024-01-01`;
        const output = sanitizeForOutput(input);
        expect(output).not.toContain(token);
        expect(output).toContain(REDACTED);
      }),
      { numRuns: 150 },
    );
  });

  it('sanitizeForOutput removes Authorization header values from strings', () => {
    fc.assert(
      fc.property(authHeaderArb, (header) => {
        const input = `Request headers: ${header} for /api/tasks`;
        const output = sanitizeForOutput(input);
        // The credential part after Bearer/Basic must be redacted
        const parts = header.split(' ');
        const credentialPart = parts[1];
        expect(output).not.toContain(credentialPart);
        expect(output).toContain(REDACTED);
      }),
      { numRuns: 150 },
    );
  });

  it('sanitizeForOutput removes database credentials from URL strings', () => {
    fc.assert(
      fc.property(dbCredentialUrlArb, (url) => {
        const input = `Connection failed: ${url}`;
        const output = sanitizeForOutput(input);
        // Extract user:pass from the URL and verify neither appears
        const match = url.match(/:\/\/([^:]+):([^@]+)@/);
        if (match) {
          const [, , password] = match;
          expect(output).not.toContain(`:${password}@`);
        }
        expect(output).toContain(REDACTED);
      }),
      { numRuns: 150 },
    );
  });

  it('sanitizeForOutput removes key=value secret patterns from strings', () => {
    fc.assert(
      fc.property(keyValueSecretArb, (kvPair) => {
        const input = `Debug: ${kvPair} extra=context`;
        const output = sanitizeForOutput(input);
        // The value after the = sign should be redacted
        const eqIndex = kvPair.indexOf('=');
        const secretValue = kvPair.slice(eqIndex + 1);
        expect(output).not.toContain(`=${secretValue}`);
        expect(output).toContain(REDACTED);
      }),
      { numRuns: 150 },
    );
  });

  it('sanitizeForOutput redacts values at secret-named object keys', () => {
    fc.assert(
      fc.property(
        fc.record({
          secretKey: secretKeyArb,
          secretValue: fc.string({ minLength: 1, maxLength: 50 }),
          safeKey: nonSecretKeyArb,
          safeValue: fc.string({ minLength: 1, maxLength: 50 }),
        }),
        ({ secretKey, secretValue, safeKey, safeValue }) => {
          const input: Record<string, unknown> = {
            [secretKey]: secretValue,
            [safeKey]: safeValue,
          };

          const output = sanitizeForOutput(input);

          // Secret key values should be fully replaced with REDACTED
          expect((output as Record<string, unknown>)[secretKey]).toBe(REDACTED);
          // Non-secret keys should preserve their values
          expect((output as Record<string, unknown>)[safeKey]).toBe(safeValue);
        },
      ),
      { numRuns: 200 },
    );
  });

  it('sanitizeForOutput handles nested objects and arrays with secrets', () => {
    fc.assert(
      fc.property(
        fc.record({
          token: mcpTokenArb,
          password: passwordArb,
          authHeader: authHeaderArb,
        }),
        ({ token, password, authHeader }) => {
          const input = {
            user: { id: 'u-1', password },
            logs: [`Auth: ${authHeader}`, `Token used: ${token}`],
            metadata: { nested: { sessionId: 'secret-sess-value' } },
          };

          const output = sanitizeForOutput(input);
          const serialized = JSON.stringify(output);

          // Password at secret key is redacted
          expect((output as any).user.password).toBe(REDACTED);
          // Auth header credential in string is redacted
          const authCred = authHeader.split(' ')[1];
          expect(serialized).not.toContain(authCred);
          // MCP token in string is redacted
          expect(serialized).not.toContain(token);
          // Session ID at secret key is redacted
          expect((output as any).metadata.nested.sessionId).toBe(REDACTED);
        },
      ),
      { numRuns: 150 },
    );
  });

  it('sanitizeErrorMessage removes secrets from error message strings', () => {
    fc.assert(
      fc.property(
        fc.tuple(mcpTokenArb, authHeaderArb, dbCredentialUrlArb),
        ([token, authHeader, dbUrl]) => {
          // Test each secret type independently to avoid false positives
          // from substring overlaps between generated values.

          // MCP tokens are removed from strings
          const msgWithToken = `Error: connecting with ${token} at host`;
          const outToken = sanitizeErrorMessage(msgWithToken);
          expect(outToken).not.toContain(token);
          expect(outToken).toContain(REDACTED);

          // Authorization headers have their credential portion removed
          const msgWithAuth = `Request: ${authHeader} for /api`;
          const outAuth = sanitizeErrorMessage(msgWithAuth);
          const authScheme = authHeader.split(' ')[0];
          // The scheme (Bearer/Basic) should be preserved but credential redacted
          expect(outAuth).toContain(authScheme);
          expect(outAuth).toContain(REDACTED);

          // Database URL credentials are removed
          const msgWithDb = `Connection: ${dbUrl} timeout`;
          const outDb = sanitizeErrorMessage(msgWithDb);
          const urlMatch = dbUrl.match(/:\/\/([^:]+):([^@]+)@/);
          if (urlMatch) {
            expect(outDb).not.toContain(`:${urlMatch[2]}@`);
          }
          expect(outDb).toContain(REDACTED);
        },
      ),
      { numRuns: 150 },
    );
  });

  it('createHealthResponse never includes secret values in output', () => {
    fc.assert(
      fc.property(
        fc.record({
          status: fc.constantFrom<'ok' | 'degraded' | 'error'>('ok', 'degraded', 'error'),
          version: fc.option(fc.string({ minLength: 1, maxLength: 20 }), { nil: undefined }),
        }),
        ({ status, version }) => {
          const health = createHealthResponse({ status, version });
          const serialized = JSON.stringify(health);

          // Health response should never contain secret-like patterns
          expect(serialized).not.toMatch(/password|secret|authorization|credential/i);
          // Should contain expected fields
          expect(health.status).toBe(status);
          expect(typeof health.timestamp).toBe('string');
          expect(typeof health.uptime).toBe('number');
        },
      ),
      { numRuns: 100 },
    );
  });

  it('isSecretKey identifies all secret-category keys', () => {
    fc.assert(
      fc.property(secretKeyArb, (key) => {
        expect(isSecretKey(key)).toBe(true);
      }),
      { numRuns: 100 },
    );
  });

  it('isSecretKey does not flag normal operational keys', () => {
    fc.assert(
      fc.property(nonSecretKeyArb, (key) => {
        expect(isSecretKey(key)).toBe(false);
      }),
      { numRuns: 100 },
    );
  });
});
