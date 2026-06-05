// Feature: hosted-team-mcp-account-management, Property 21: Rate limit state machine enforces cooldown
//
// Property statement (design.md → Property 21):
//   For any sequence of login or MCP authentication attempts over time, once
//   failed attempts exceed the configured limit, additional attempts SHALL be
//   rejected until the configured cooldown interval has elapsed.
//
// Validates: Requirements 10.10
//
// Strategy: generate valid RateLimitConfig values and sequences of
// recordFailure calls. Verify that:
// 1) After exceeding maxAttempts failures, the state machine rejects (allowed=false).
// 2) While in cooldown, check() returns allowed=false with retryAfterSeconds > 0.
// 3) After the cooldown has fully elapsed, check() returns allowed=true.
// 4) A successful authentication (recordSuccess) resets the limiter.

import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import type { RateLimitConfig } from '@kanban/domain';
import { createRateLimitStateMachine } from './rateLimit.js';

// ---------------------------------------------------------------------------
// Arbitraries
// ---------------------------------------------------------------------------

/** A valid enabled rate limit config with positive values. */
const enabledConfigArb: fc.Arbitrary<RateLimitConfig> = fc.record({
  enabled: fc.constant(true),
  maxAttempts: fc.integer({ min: 1, max: 20 }),
  windowSeconds: fc.integer({ min: 1, max: 300 }),
  cooldownSeconds: fc.integer({ min: 1, max: 600 }),
});

/** A key to identify the rate-limited principal. */
const keyArb = fc.stringMatching(/^[a-z0-9]{1,20}$/);

/** A starting timestamp in milliseconds. */
const startTimeArb = fc.integer({ min: 1_000_000, max: 10_000_000_000 });

// ---------------------------------------------------------------------------
// Property 21 — Rate limit state machine enforces cooldown
// ---------------------------------------------------------------------------

describe('Property 21: Rate limit state machine enforces cooldown', () => {
  it('rejects attempts after maxAttempts failures are exceeded within the window', () => {
    fc.assert(
      fc.property(
        enabledConfigArb,
        keyArb,
        startTimeArb,
        (config, key, startMs) => {
          const machine = createRateLimitStateMachine(config);
          let nowMs = startMs;

          // Compute a safe time increment that keeps all failures within the window.
          // Total time for maxAttempts+1 calls must be < windowSeconds * 1000.
          const safeIncrement = Math.max(1, Math.floor((config.windowSeconds * 1000) / (config.maxAttempts + 2)));

          // Record maxAttempts failures — these should still be allowed
          for (let i = 0; i < config.maxAttempts; i++) {
            const decision = machine.recordFailure(key, nowMs);
            expect(decision.allowed).toBe(true);
            // Advance time within the window
            nowMs += safeIncrement;
          }

          // The next failure (maxAttempts + 1) should trigger cooldown
          const triggerDecision = machine.recordFailure(key, nowMs);
          expect(triggerDecision.allowed).toBe(false);
          expect(triggerDecision.retryAfterSeconds).toBeGreaterThan(0);
          expect(triggerDecision.retryAfterSeconds).toBeLessThanOrEqual(config.cooldownSeconds);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('rejects check() calls during the cooldown period', () => {
    fc.assert(
      fc.property(
        enabledConfigArb,
        keyArb,
        startTimeArb,
        fc.integer({ min: 1, max: 98 }),
        (config, key, startMs, fractionPercent) => {
          const machine = createRateLimitStateMachine(config);
          let nowMs = startMs;

          // Compute safe increment to stay within the window
          const safeIncrement = Math.max(1, Math.floor((config.windowSeconds * 1000) / (config.maxAttempts + 2)));

          // Record maxAttempts failures (all allowed)
          for (let i = 0; i < config.maxAttempts; i++) {
            machine.recordFailure(key, nowMs);
            nowMs += safeIncrement;
          }

          // The (maxAttempts + 1)th failure triggers cooldown.
          // Record the time of cooldown trigger.
          const cooldownTriggerMs = nowMs;
          machine.recordFailure(key, cooldownTriggerMs);

          // Now check at a fraction of the cooldown elapsed from the trigger point
          const cooldownMs = config.cooldownSeconds * 1000;
          const timeInCooldown = Math.floor(cooldownMs * (fractionPercent / 100));
          const checkTime = cooldownTriggerMs + timeInCooldown;

          const decision = machine.check(key, checkTime);
          expect(decision.allowed).toBe(false);
          expect(decision.retryAfterSeconds).toBeGreaterThan(0);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('allows attempts after the cooldown interval has fully elapsed', () => {
    fc.assert(
      fc.property(
        enabledConfigArb,
        keyArb,
        startTimeArb,
        fc.integer({ min: 1, max: 5000 }),
        (config, key, startMs, extraMs) => {
          const machine = createRateLimitStateMachine(config);
          let nowMs = startMs;

          // Compute safe increment to stay within the window
          const safeIncrement = Math.max(1, Math.floor((config.windowSeconds * 1000) / (config.maxAttempts + 2)));

          // Exceed the limit
          for (let i = 0; i <= config.maxAttempts; i++) {
            machine.recordFailure(key, nowMs);
            nowMs += safeIncrement;
          }

          // Advance past the full cooldown
          const cooldownMs = config.cooldownSeconds * 1000;
          nowMs += cooldownMs + extraMs;

          const decision = machine.check(key, nowMs);
          expect(decision.allowed).toBe(true);
          expect(decision.retryAfterSeconds).toBe(0);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('resets the limiter on recordSuccess, allowing subsequent attempts', () => {
    fc.assert(
      fc.property(
        enabledConfigArb,
        keyArb,
        startTimeArb,
        fc.integer({ min: 1, max: 10 }),
        (config, key, startMs, failuresBefore) => {
          const machine = createRateLimitStateMachine(config);
          let nowMs = startMs;

          // Record some failures (but not necessarily exceeding the limit)
          const actualFailures = Math.min(failuresBefore, config.maxAttempts);
          for (let i = 0; i < actualFailures; i++) {
            machine.recordFailure(key, nowMs);
            nowMs += 100;
          }

          // Record success — resets state
          machine.recordSuccess(key);
          nowMs += 100;

          // After success, check should be allowed
          const decision = machine.check(key, nowMs);
          expect(decision.allowed).toBe(true);
          expect(decision.retryAfterSeconds).toBe(0);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('disabled rate limiter always allows attempts regardless of failures', () => {
    fc.assert(
      fc.property(
        fc.record({
          enabled: fc.constant(false as const),
          maxAttempts: fc.integer({ min: 1, max: 20 }),
          windowSeconds: fc.integer({ min: 1, max: 300 }),
          cooldownSeconds: fc.integer({ min: 0, max: 600 }),
        }),
        keyArb,
        startTimeArb,
        fc.integer({ min: 5, max: 50 }),
        (config, key, startMs, numFailures) => {
          const machine = createRateLimitStateMachine(config);
          let nowMs = startMs;

          // Record many failures — should never reject when disabled
          for (let i = 0; i < numFailures; i++) {
            const decision = machine.recordFailure(key, nowMs);
            expect(decision.allowed).toBe(true);
            expect(decision.retryAfterSeconds).toBe(0);
            nowMs += 100;
          }

          // Check should still be allowed
          const checkDecision = machine.check(key, nowMs);
          expect(checkDecision.allowed).toBe(true);
          expect(checkDecision.retryAfterSeconds).toBe(0);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('rejects creation of enabled rate limiter with non-positive cooldownSeconds', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -100, max: 0 }),
        fc.integer({ min: 1, max: 20 }),
        fc.integer({ min: 1, max: 300 }),
        (badCooldown, maxAttempts, windowSeconds) => {
          const config: RateLimitConfig = {
            enabled: true,
            maxAttempts,
            windowSeconds,
            cooldownSeconds: badCooldown,
          };

          expect(() => createRateLimitStateMachine(config)).toThrow();
        },
      ),
      { numRuns: 100 },
    );
  });
});
