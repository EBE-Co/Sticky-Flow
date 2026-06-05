import { authFailed, type RateLimitConfig } from '@kanban/domain';

const RATE_LIMIT_ERROR = 'Quá nhiều lần xác thực thất bại. Vui lòng thử lại sau.';

export interface RateLimitDecision {
  readonly allowed: boolean;
  readonly retryAfterSeconds: number;
}

interface BucketState {
  readonly firstAttemptAtMs: number;
  readonly failedAttempts: number;
  readonly cooldownUntilMs: number | null;
}

export interface RateLimitStateMachine {
  readonly config: RateLimitConfig;
  check(key: string, nowMs: number): RateLimitDecision;
  recordFailure(key: string, nowMs: number): RateLimitDecision;
  recordSuccess(key: string): void;
  reset(key: string): void;
}

function disabledMachine(config: RateLimitConfig): RateLimitStateMachine {
  return {
    config,
    check: () => ({ allowed: true, retryAfterSeconds: 0 }),
    recordFailure: () => ({ allowed: true, retryAfterSeconds: 0 }),
    recordSuccess: () => undefined,
    reset: () => undefined,
  };
}

function retryAfter(cooldownUntilMs: number, nowMs: number): number {
  return Math.max(0, Math.ceil((cooldownUntilMs - nowMs) / 1000));
}

export function createRateLimitStateMachine(
  config: RateLimitConfig,
): RateLimitStateMachine {
  if (!config.enabled) {
    return disabledMachine(config);
  }
  if (config.cooldownSeconds <= 0) {
    throw new Error('Rate limit cooldownSeconds must be greater than zero when enabled.');
  }
  if (config.maxAttempts < 1 || config.windowSeconds < 1) {
    throw new Error('Rate limit maxAttempts and windowSeconds must be positive when enabled.');
  }

  const buckets = new Map<string, BucketState>();
  const windowMs = config.windowSeconds * 1000;
  const cooldownMs = config.cooldownSeconds * 1000;

  function currentState(key: string, nowMs: number): BucketState | undefined {
    const state = buckets.get(key);
    if (state === undefined) {
      return undefined;
    }
    if (state.cooldownUntilMs !== null) {
      if (nowMs < state.cooldownUntilMs) {
        return state;
      }
      buckets.delete(key);
      return undefined;
    }
    if (nowMs - state.firstAttemptAtMs >= windowMs) {
      buckets.delete(key);
      return undefined;
    }
    return state;
  }

  return {
    config,
    check(key, nowMs) {
      const state = currentState(key, nowMs);
      if (state?.cooldownUntilMs !== null && state?.cooldownUntilMs !== undefined) {
        return {
          allowed: false,
          retryAfterSeconds: retryAfter(state.cooldownUntilMs, nowMs),
        };
      }
      return { allowed: true, retryAfterSeconds: 0 };
    },

    recordFailure(key, nowMs) {
      const state = currentState(key, nowMs);
      if (state?.cooldownUntilMs !== null && state?.cooldownUntilMs !== undefined) {
        return {
          allowed: false,
          retryAfterSeconds: retryAfter(state.cooldownUntilMs, nowMs),
        };
      }

      const failedAttempts = (state?.failedAttempts ?? 0) + 1;
      const firstAttemptAtMs = state?.firstAttemptAtMs ?? nowMs;
      if (failedAttempts > config.maxAttempts) {
        const cooldownUntilMs = nowMs + cooldownMs;
        buckets.set(key, { firstAttemptAtMs, failedAttempts, cooldownUntilMs });
        return {
          allowed: false,
          retryAfterSeconds: retryAfter(cooldownUntilMs, nowMs),
        };
      }

      buckets.set(key, { firstAttemptAtMs, failedAttempts, cooldownUntilMs: null });
      return { allowed: true, retryAfterSeconds: 0 };
    },

    recordSuccess(key) {
      buckets.delete(key);
    },

    reset(key) {
      buckets.delete(key);
    },
  };
}

export function rateLimitedAuthFailed(): Error {
  return authFailed(RATE_LIMIT_ERROR);
}
