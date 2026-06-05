// Feature: kanban-ai-agent-board, Property 24: Kiểm tra cấu hình fail-fast (fail-fast config validation)
//
// Property statement (design.md → Property 24):
//   For any environment missing at least one required variable, loadConfig
//   SHALL fail (stop startup) and list exactly the NAMES of every missing
//   required variable; for any complete environment, loadConfig SHALL return a
//   valid configuration.
//
// Validates: Requirements 11.3, 11.4
//
// Strategy: starting from a randomly-generated but fully-valid baseline
// environment, pick an arbitrary subset of the required variables and either
// delete them or blank them out with whitespace-only values. The thrown
// ConfigError's `missing` list must equal exactly that subset; when the subset
// is empty the call must succeed. Tests are hermetic — an explicit `env` object
// is always supplied and `loadDotenv` is false, so `process.env` is never read
// or mutated.

import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import {
  loadConfig,
  ConfigError,
  REQUIRED_ENV_VARS,
  SECRET_ENV_VARS,
  type Config,
} from './environment.js';

const REQUIRED_NAMES: readonly string[] = REQUIRED_ENV_VARS.map(
  (spec) => spec.name,
);

/** Lowercase alphanumeric token — never empty and free of whitespace. */
const tokenArb = fc
  .array(fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz0123456789'.split('')), {
    minLength: 4,
    maxLength: 12,
  })
  .map((chars) => chars.join(''));

/** A non-empty string composed solely of whitespace (trims to empty). */
const whitespaceArb = fc
  .array(fc.constantFrom(' ', '\t', '\n', '\r'), { minLength: 1, maxLength: 5 })
  .map((chars) => chars.join(''));

/**
 * Generates a valid string value for a single required variable, honoring its
 * declared kind/range. Secret variables receive a distinctive prefix so the
 * "no secret value in the error message" assertion is meaningful and stable.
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

type Action = 'keep' | 'delete' | 'blank';

/** Per-variable action deciding how (or whether) it is removed/blanked. */
const actionsArb: fc.Arbitrary<Record<string, Action>> = fc.record(
  Object.fromEntries(
    REQUIRED_NAMES.map((name) => [
      name,
      fc.constantFrom<Action>('keep', 'delete', 'blank'),
    ]),
  ),
);

describe('Environment_Config — Property 24: fail-fast config validation', () => {
  it('throws ConfigError listing exactly the removed required vars, else succeeds', () => {
    fc.assert(
      fc.property(
        baselineArb,
        actionsArb,
        whitespaceArb,
        (baseline, actions, blank) => {
          // --- Success invariant: the untouched, fully-valid baseline loads. ---
          const config: Config = loadConfig({
            env: { ...baseline },
            loadDotenv: false,
          });
          // Returns a structurally-valid, typed configuration.
          expect(config.database.host).toBe(baseline.DB_HOST);
          expect(config.database.port).toBe(Number(baseline.DB_PORT));
          expect(config.port).toBe(Number(baseline.PORT));
          expect(config.session.ttlSeconds).toBe(
            Number(baseline.SESSION_TTL_SECONDS),
          );

          // --- Build the mutated environment from the chosen actions. ---
          const env: Record<string, string> = {};
          for (const spec of REQUIRED_ENV_VARS) {
            const action = actions[spec.name];
            if (action === 'delete') {
              continue; // omit the key entirely
            }
            if (action === 'blank') {
              env[spec.name] = blank; // whitespace-only → treated as empty
              continue;
            }
            env[spec.name] = baseline[spec.name]; // keep a valid value
          }

          const removed = REQUIRED_NAMES.filter(
            (name) => actions[name] !== 'keep',
          );

          if (removed.length === 0) {
            // No required variable removed ⇒ must succeed (not throw).
            expect(() =>
              loadConfig({ env, loadDotenv: false }),
            ).not.toThrow();
            return;
          }

          // At least one required variable removed/blanked ⇒ fail fast.
          let thrown: unknown;
          try {
            loadConfig({ env, loadDotenv: false });
          } catch (err) {
            thrown = err;
          }

          expect(thrown).toBeInstanceOf(ConfigError);
          const error = thrown as ConfigError;
          expect(error.code).toBe('CONFIG_ERROR');

          // `missing` must contain EXACTLY the removed names (set equality).
          expect([...error.missing].sort()).toEqual([...removed].sort());
          // Removals are reported as missing, never as invalid.
          expect(error.invalid).toHaveLength(0);

          // The message enumerates each missing variable NAME (Req 11.4).
          for (const name of removed) {
            expect(error.message).toContain(name);
          }

          // Bonus (Req 11.5 adjacent): no secret VALUE ever leaks into the
          // message — only NAMES appear.
          for (const secretName of SECRET_ENV_VARS) {
            expect(error.message).not.toContain(baseline[secretName]);
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});
