// Environment_Config — loads and validates runtime configuration and production security defaults.

import { config as loadDotenv } from 'dotenv';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type { LegacyGlobalTokenMode, ProductionSecurityConfig, RateLimitConfig } from '@kanban/domain';
import { LEGACY_GLOBAL_TOKEN_MODES } from '@kanban/domain';

export class ConfigError extends Error {
  readonly code = 'CONFIG_ERROR' as const;
  readonly missing: readonly string[];
  readonly invalid: readonly string[];

  constructor(missing: readonly string[], invalid: readonly string[]) {
    super(ConfigError.buildMessage(missing, invalid));
    this.name = 'ConfigError';
    this.missing = missing;
    this.invalid = invalid;
    Object.setPrototypeOf(this, ConfigError.prototype);
  }

  private static buildMessage(missing: readonly string[], invalid: readonly string[]): string {
    const parts: string[] = [];
    if (missing.length > 0) parts.push(`missing or empty required variables: ${missing.join(', ')}`);
    if (invalid.length > 0) parts.push(`invalid required variables: ${invalid.join(', ')}`);
    return `Environment_Config validation failed — ${parts.join('; ')}.`;
  }
}

export const ENV_VARS = {
  NODE_ENV: 'NODE_ENV',
  DB_HOST: 'DB_HOST',
  DB_PORT: 'DB_PORT',
  DB_NAME: 'DB_NAME',
  DB_USER: 'DB_USER',
  DB_PASSWORD: 'DB_PASSWORD',
  SESSION_SECRET: 'SESSION_SECRET',
  SESSION_TTL_SECONDS: 'SESSION_TTL_SECONDS',
  MCP_AUTH_TOKEN: 'MCP_AUTH_TOKEN',
  PORT: 'PORT',
  PUBLIC_BASE_URL: 'PUBLIC_BASE_URL',
  MCP_PUBLIC_URL: 'MCP_PUBLIC_URL',
  CORS_ORIGINS: 'CORS_ORIGINS',
  LOGIN_RATE_LIMIT_ENABLED: 'LOGIN_RATE_LIMIT_ENABLED',
  LOGIN_RATE_LIMIT_MAX_ATTEMPTS: 'LOGIN_RATE_LIMIT_MAX_ATTEMPTS',
  LOGIN_RATE_LIMIT_WINDOW_SECONDS: 'LOGIN_RATE_LIMIT_WINDOW_SECONDS',
  LOGIN_RATE_LIMIT_COOLDOWN_SECONDS: 'LOGIN_RATE_LIMIT_COOLDOWN_SECONDS',
  MCP_AUTH_RATE_LIMIT_ENABLED: 'MCP_AUTH_RATE_LIMIT_ENABLED',
  MCP_AUTH_RATE_LIMIT_MAX_ATTEMPTS: 'MCP_AUTH_RATE_LIMIT_MAX_ATTEMPTS',
  MCP_AUTH_RATE_LIMIT_WINDOW_SECONDS: 'MCP_AUTH_RATE_LIMIT_WINDOW_SECONDS',
  MCP_AUTH_RATE_LIMIT_COOLDOWN_SECONDS: 'MCP_AUTH_RATE_LIMIT_COOLDOWN_SECONDS',
  LEGACY_GLOBAL_TOKEN_MODE: 'LEGACY_GLOBAL_TOKEN_MODE',
} as const;

type EnvVarName = (typeof ENV_VARS)[keyof typeof ENV_VARS];
type EnvVarKind = 'string' | 'integer';

interface EnvVarSpec { readonly name: EnvVarName; readonly secret: boolean; readonly kind: EnvVarKind; readonly min?: number; readonly max?: number; }

export const REQUIRED_ENV_VARS: readonly EnvVarSpec[] = [
  { name: ENV_VARS.DB_HOST, secret: false, kind: 'string' },
  { name: ENV_VARS.DB_PORT, secret: false, kind: 'integer', min: 1, max: 65535 },
  { name: ENV_VARS.DB_NAME, secret: false, kind: 'string' },
  { name: ENV_VARS.DB_USER, secret: false, kind: 'string' },
  { name: ENV_VARS.DB_PASSWORD, secret: true, kind: 'string' },
  { name: ENV_VARS.SESSION_SECRET, secret: true, kind: 'string' },
  { name: ENV_VARS.SESSION_TTL_SECONDS, secret: false, kind: 'integer', min: 1 },
  { name: ENV_VARS.PORT, secret: false, kind: 'integer', min: 1, max: 65535 },
] as const;

/**
 * MCP_AUTH_TOKEN is optional — when absent, the system operates in per-user/per-agent
 * token mode (Req 12.5). When present, it serves as the legacy global token for
 * backward compatibility governed by LEGACY_GLOBAL_TOKEN_MODE.
 */
export const OPTIONAL_SECRET_ENV_VARS: readonly EnvVarSpec[] = [
  { name: ENV_VARS.MCP_AUTH_TOKEN, secret: true, kind: 'string' },
] as const;

export const SECRET_ENV_VARS: readonly string[] = [
  ...REQUIRED_ENV_VARS.filter((spec) => spec.secret).map((spec) => spec.name),
  ...OPTIONAL_SECRET_ENV_VARS.map((spec) => spec.name),
];

export interface DatabaseConfig { readonly host: string; readonly port: number; readonly database: string; readonly user: string; readonly password: string; }
export interface SessionConfig { readonly secret: string; readonly ttlSeconds: number; readonly cookieSecure: boolean; readonly cookieHttpOnly: true; readonly cookieSameSite: 'lax'; }
export interface McpConfig { readonly authToken: string | null; readonly publicUrl: string; }
export interface CorsConfig { readonly trustedOrigins: readonly string[]; }
export interface Config { readonly environment: string; readonly isProduction: boolean; readonly database: DatabaseConfig; readonly session: SessionConfig; readonly mcp: McpConfig; readonly cors: CorsConfig; readonly productionSecurity: ProductionSecurityConfig; readonly security: ProductionSecurityConfig; readonly port: number; }
export interface LoadConfigOptions { readonly env?: Record<string, string | undefined>; readonly loadDotenv?: boolean; }

function readRequired(env: Record<string, string | undefined>, name: string): string | undefined {
  const raw = env[name];
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function parseOptionalInteger(env: Record<string, string | undefined>, name: string, invalid: string[], fallback: number, min = 0): number {
  const value = readRequired(env, name);
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min) {
    invalid.push(name);
    return fallback;
  }
  return parsed;
}

function parseBoolean(env: Record<string, string | undefined>, name: string): boolean {
  const value = readRequired(env, name)?.toLowerCase();
  return value === 'true' || value === '1' || value === 'yes';
}

function parseOrigins(value: string | undefined): string[] {
  return value === undefined ? [] : value.split(',').map((origin) => origin.trim()).filter(Boolean);
}

function isHttpsUrl(value: string | undefined): boolean {
  if (value === undefined) return false;
  try { return new URL(value).protocol === 'https:'; } catch { return false; }
}

function isUnsafeCorsOrigin(origin: string): boolean {
  return origin === '*' || origin.toLowerCase() === 'null' || !isHttpsUrl(origin);
}

function validateRateLimit(config: RateLimitConfig, prefix: string, invalid: string[]): void {
  if (config.enabled && config.cooldownSeconds <= 0) invalid.push(`${prefix}_COOLDOWN_SECONDS`);
}

export function loadConfig(options: LoadConfigOptions = {}): Config {
  const { loadDotenv: shouldLoadDotenv = true } = options;
  if (shouldLoadDotenv) {
    const rootEnv = resolve(process.cwd(), '.env');
    const parentEnv = resolve(process.cwd(), '..', '.env');
    loadDotenv({ path: existsSync(rootEnv) ? rootEnv : parentEnv });
  }

  const env = options.env ?? process.env;
  const missing: string[] = [];
  const invalid: string[] = [];
  const values = new Map<string, string>();
  const integers = new Map<string, number>();

  for (const spec of REQUIRED_ENV_VARS) {
    const value = readRequired(env, spec.name);
    if (value === undefined) { missing.push(spec.name); continue; }
    if (spec.kind === 'integer') {
      const parsed = Number(value);
      const inRange = Number.isInteger(parsed) && (spec.min === undefined || parsed >= spec.min) && (spec.max === undefined || parsed <= spec.max);
      if (!inRange) { invalid.push(spec.name); continue; }
      integers.set(spec.name, parsed);
    }
    values.set(spec.name, value);
  }

  const environment = readRequired(env, ENV_VARS.NODE_ENV) ?? 'development';
  const isProduction = environment === 'production';
  const publicBaseUrl = readRequired(env, ENV_VARS.PUBLIC_BASE_URL) ?? 'http://localhost:5173';
  const mcpPublicUrl = readRequired(env, ENV_VARS.MCP_PUBLIC_URL) ?? publicBaseUrl;
  const trustedCorsOrigins = parseOrigins(readRequired(env, ENV_VARS.CORS_ORIGINS));
  const loginRateLimit: RateLimitConfig = {
    enabled: parseBoolean(env, ENV_VARS.LOGIN_RATE_LIMIT_ENABLED),
    maxAttempts: parseOptionalInteger(env, ENV_VARS.LOGIN_RATE_LIMIT_MAX_ATTEMPTS, invalid, 5, 1),
    windowSeconds: parseOptionalInteger(env, ENV_VARS.LOGIN_RATE_LIMIT_WINDOW_SECONDS, invalid, 60, 1),
    cooldownSeconds: parseOptionalInteger(env, ENV_VARS.LOGIN_RATE_LIMIT_COOLDOWN_SECONDS, invalid, 60, 0),
  };
  const mcpAuthRateLimit: RateLimitConfig = {
    enabled: parseBoolean(env, ENV_VARS.MCP_AUTH_RATE_LIMIT_ENABLED),
    maxAttempts: parseOptionalInteger(env, ENV_VARS.MCP_AUTH_RATE_LIMIT_MAX_ATTEMPTS, invalid, 5, 1),
    windowSeconds: parseOptionalInteger(env, ENV_VARS.MCP_AUTH_RATE_LIMIT_WINDOW_SECONDS, invalid, 60, 1),
    cooldownSeconds: parseOptionalInteger(env, ENV_VARS.MCP_AUTH_RATE_LIMIT_COOLDOWN_SECONDS, invalid, 60, 0),
  };

  if (isProduction) {
    for (const name of [ENV_VARS.PUBLIC_BASE_URL, ENV_VARS.MCP_PUBLIC_URL, ENV_VARS.CORS_ORIGINS]) {
      if (readRequired(env, name) === undefined) missing.push(name);
    }
    if (!isHttpsUrl(publicBaseUrl)) invalid.push(ENV_VARS.PUBLIC_BASE_URL);
    if (!isHttpsUrl(mcpPublicUrl)) invalid.push(ENV_VARS.MCP_PUBLIC_URL);
    if (trustedCorsOrigins.length === 0 || trustedCorsOrigins.some(isUnsafeCorsOrigin)) invalid.push(ENV_VARS.CORS_ORIGINS);
    validateRateLimit(loginRateLimit, 'LOGIN_RATE_LIMIT', invalid);
    validateRateLimit(mcpAuthRateLimit, 'MCP_AUTH_RATE_LIMIT', invalid);
  }

  if (missing.length > 0 || invalid.length > 0) {
    const error = new ConfigError([...new Set(missing)], [...new Set(invalid)]);
    try { process.stderr.write(`${error.message}\n`); } catch {}
    throw error;
  }

  // Parse optional MCP_AUTH_TOKEN (Req 12.5: system supports per-token mode without it)
  const mcpAuthToken = readRequired(env, ENV_VARS.MCP_AUTH_TOKEN) ?? null;

  // Parse LEGACY_GLOBAL_TOKEN_MODE (defaults to 'disabled' when MCP_AUTH_TOKEN is absent,
  // 'enabled-with-warning' when MCP_AUTH_TOKEN is present for backward compatibility)
  const rawLegacyMode = readRequired(env, ENV_VARS.LEGACY_GLOBAL_TOKEN_MODE);
  let legacyGlobalTokenMode: LegacyGlobalTokenMode;
  if (rawLegacyMode !== undefined && (LEGACY_GLOBAL_TOKEN_MODES as readonly string[]).includes(rawLegacyMode)) {
    legacyGlobalTokenMode = rawLegacyMode as LegacyGlobalTokenMode;
  } else if (mcpAuthToken !== null) {
    // Backward compatibility: if MCP_AUTH_TOKEN is set but no explicit mode, default to enabled-with-warning
    legacyGlobalTokenMode = 'enabled-with-warning';
  } else {
    // Per-token mode: no legacy token, mode is disabled
    legacyGlobalTokenMode = 'disabled';
  }

  const productionSecurity: ProductionSecurityConfig = {
    publicBaseUrl,
    trustedCorsOrigins,
    requiredSecrets: [...SECRET_ENV_VARS],
    minPasswordLength: 12,
    loginRateLimit,
    mcpAuthRateLimit,
    legacyGlobalTokenMode,
  };

  return {
    environment,
    isProduction,
    database: { host: values.get(ENV_VARS.DB_HOST)!, port: integers.get(ENV_VARS.DB_PORT)!, database: values.get(ENV_VARS.DB_NAME)!, user: values.get(ENV_VARS.DB_USER)!, password: values.get(ENV_VARS.DB_PASSWORD)! },
    session: { secret: values.get(ENV_VARS.SESSION_SECRET)!, ttlSeconds: integers.get(ENV_VARS.SESSION_TTL_SECONDS)!, cookieSecure: isProduction, cookieHttpOnly: true, cookieSameSite: 'lax' },
    mcp: { authToken: mcpAuthToken, publicUrl: mcpPublicUrl },
    cors: { trustedOrigins: trustedCorsOrigins },
    productionSecurity,
    security: productionSecurity,
    port: integers.get(ENV_VARS.PORT)!,
  };
}

/**
 * A log-safe projection of {@link Config} with every secret field replaced by
 * `[REDACTED]`. Non-secret fields (host, port, environment, URLs) remain
 * visible for startup diagnostics. The MCP auth token stays `null` in per-token
 * mode and is redacted when a legacy global token is configured.
 */
export interface ConfigSummary {
  readonly environment: string;
  readonly isProduction: boolean;
  readonly port: number;
  readonly database: { readonly host: string; readonly port: number; readonly database: string; readonly user: string; readonly password: string };
  readonly session: { readonly secret: string; readonly ttlSeconds: number; readonly cookieSecure: boolean; readonly cookieHttpOnly: boolean; readonly cookieSameSite: string };
  readonly mcp: { readonly authToken: string | null; readonly publicUrl: string };
  readonly cors: { readonly trustedOrigins: readonly string[] };
}

const REDACTED = '[REDACTED]' as const;

export function summarizeConfig(config: Config): ConfigSummary {
  return {
    environment: config.environment,
    isProduction: config.isProduction,
    port: config.port,
    database: { ...config.database, password: REDACTED },
    session: { ...config.session, secret: REDACTED },
    mcp: { authToken: config.mcp.authToken === null ? null : REDACTED, publicUrl: config.mcp.publicUrl },
    cors: { trustedOrigins: config.cors.trustedOrigins },
  };
}
