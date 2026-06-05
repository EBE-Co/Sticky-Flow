// Feature: hosted-team-mcp-account-management, Property 19: Production config rejects missing secrets and unsafe rate limits
//
// Property statement (design.md → Property 19):
//   For any production configuration, startup validation SHALL reject the
//   configuration if any required secret is missing or empty, or if rate
//   limiting is enabled with a cooldown interval less than or equal to zero
//   seconds.
//
// Validates: Requirements 10.2, 10.11
//
// Strategy: generate production environment maps with arbitrary subsets of
// required secrets removed/blanked and rate-limit configs that may have
// non-positive cooldown. Verify that loadConfig throws ConfigError identifying
// the offending variables when secrets are missing or rate limits are unsafe,
// and succeeds when all secrets are present and rate limits are valid.

import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import {
  loadConfig,
  ConfigError,
  REQUIRED_ENV_VARS,
  SECRET_ENV_VARS,
} from './environment.js';

/**
 * Required secrets that MUST be present for startup to succeed.
 * MCP_AUTH_TOKEN is excluded because it is optional (per-token mode, Req 12.5).
 */
const TRULY_REQUIRED_SECRETS = SECRET_ENV_VARS.filter((name) => name !== 'MCP_AUTH_TOKEN');

// ---------------------------------------------------------------------------
// Arbitraries
// ---------------------------------------------------------------------------

/** Lowercase alphanumeric token — never empty and free of whitespace. */
const tokenArb = fc
  .array(fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz0123456789'.split('')), {
    minLength: 4,
    maxLength: 12,
  })
  .map((chars) => chars.join(''));

/**
 * Generates a valid string value for a single required variable, honoring its
 * declared kind/range.
 */
function validValueArb(spec: (typeof REQUIRED_ENV_VARS)[number]): fc.Arbitrary<string> {
  if (spec.kind === 'integer') {
    const min = spec.min ?? 1;
    const max = spec.max ?? 1_000_000;
    return fc.integer({ min, max }).map(String);
  }
  return tokenArb.map((token) =>
    spec.secret ? `SECRET_VALUE_${token}` : `value_${token}`,
  );
}

/** A fully-valid baseline environment with arbitrary (but valid) values. */
const baselineArb: fc.Arbitrary<Record<string, string>> = fc.record(
  Object.fromEntries(
    REQUIRED_ENV_VARS.map((spec) => [spec.name, validValueArb(spec)]),
  ),
);

/** A non-empty string composed solely of whitespace (trims to empty). */
const whitespaceArb = fc
  .array(fc.constantFrom(' ', '\t', '\n', '\r'), { minLength: 1, maxLength: 5 })
  .map((chars) => chars.join(''));

/**
 * Builds a valid production environment: NODE_ENV=production, HTTPS URLs,
 * valid CORS origins, and valid rate-limit settings.
 */
function makeProductionEnv(baseline: Record<string, string>): Record<string, string> {
  return {
    ...baseline,
    NODE_ENV: 'production',
    PUBLIC_BASE_URL: 'https://app.example.com',
    MCP_PUBLIC_URL: 'https://mcp.example.com',
    CORS_ORIGINS: 'https://app.example.com',
    LOGIN_RATE_LIMIT_ENABLED: 'true',
    LOGIN_RATE_LIMIT_MAX_ATTEMPTS: '5',
    LOGIN_RATE_LIMIT_WINDOW_SECONDS: '60',
    LOGIN_RATE_LIMIT_COOLDOWN_SECONDS: '30',
    MCP_AUTH_RATE_LIMIT_ENABLED: 'true',
    MCP_AUTH_RATE_LIMIT_MAX_ATTEMPTS: '5',
    MCP_AUTH_RATE_LIMIT_WINDOW_SECONDS: '60',
    MCP_AUTH_RATE_LIMIT_COOLDOWN_SECONDS: '30',
  };
}

// ---------------------------------------------------------------------------
// Property 19 — Production config rejects missing secrets and unsafe rate limits
// ---------------------------------------------------------------------------

describe('Property 19: Production config rejects missing secrets and unsafe rate limits', () => {
  it('rejects production startup when any required secret env var is missing or empty', () => {
    fc.assert(
      fc.property(
        baselineArb,
        fc.subarray([...TRULY_REQUIRED_SECRETS], { minLength: 1 }),
        fc.boolean(),
        whitespaceArb,
        (baseline, secretsToRemove, useBlank, blank) => {
          const env = makeProductionEnv(baseline);

          // Remove or blank selected secret variables
          for (const secretName of secretsToRemove) {
            if (useBlank) {
              env[secretName] = blank; // whitespace-only → treated as empty
            } else {
              delete env[secretName]; // remove entirely
            }
          }

          let thrown: unknown;
          try {
            loadConfig({ env, loadDotenv: false });
          } catch (err) {
            thrown = err;
          }

          // Must reject startup
          expect(thrown).toBeInstanceOf(ConfigError);
          const error = thrown as ConfigError;

          // Each removed secret must appear in the missing list
          for (const secretName of secretsToRemove) {
            expect(error.missing).toContain(secretName);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it('rejects production startup when rate limiting is enabled with cooldown <= 0', () => {
    fc.assert(
      fc.property(
        baselineArb,
        fc.constantFrom('login', 'mcp') as fc.Arbitrary<'login' | 'mcp'>,
        fc.integer({ min: -100, max: 0 }),
        (baseline, rateLimitType, badCooldown) => {
          const env = makeProductionEnv(baseline);

          // Set rate limiting enabled with non-positive cooldown
          if (rateLimitType === 'login') {
            env.LOGIN_RATE_LIMIT_ENABLED = 'true';
            env.LOGIN_RATE_LIMIT_COOLDOWN_SECONDS = String(badCooldown);
          } else {
            env.MCP_AUTH_RATE_LIMIT_ENABLED = 'true';
            env.MCP_AUTH_RATE_LIMIT_COOLDOWN_SECONDS = String(badCooldown);
          }

          let thrown: unknown;
          try {
            loadConfig({ env, loadDotenv: false });
          } catch (err) {
            thrown = err;
          }

          // Must reject startup
          expect(thrown).toBeInstanceOf(ConfigError);
          const error = thrown as ConfigError;

          // The offending cooldown variable must appear in the invalid list
          const expectedVar =
            rateLimitType === 'login'
              ? 'LOGIN_RATE_LIMIT_COOLDOWN_SECONDS'
              : 'MCP_AUTH_RATE_LIMIT_COOLDOWN_SECONDS';
          expect(error.invalid).toContain(expectedVar);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('accepts production startup when all secrets are present and rate limits have positive cooldown', () => {
    fc.assert(
      fc.property(
        baselineArb,
        fc.integer({ min: 1, max: 600 }),
        fc.integer({ min: 1, max: 600 }),
        (baseline, loginCooldown, mcpCooldown) => {
          const env = makeProductionEnv(baseline);

          // Ensure valid positive cooldowns
          env.LOGIN_RATE_LIMIT_COOLDOWN_SECONDS = String(loginCooldown);
          env.MCP_AUTH_RATE_LIMIT_COOLDOWN_SECONDS = String(mcpCooldown);

          // Should NOT throw
          const config = loadConfig({ env, loadDotenv: false });
          expect(config).toBeDefined();
          expect(config.isProduction).toBe(true);
          expect(config.productionSecurity.loginRateLimit.cooldownSeconds).toBe(loginCooldown);
          expect(config.productionSecurity.mcpAuthRateLimit.cooldownSeconds).toBe(mcpCooldown);
        },
      ),
      { numRuns: 100 },
    );
  });
});
