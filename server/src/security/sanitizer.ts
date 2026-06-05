const REDACTED = '[REDACTED]';

const SECRET_KEY_PATTERN = /(?:password|passwd|pwd|token|secret|authorization|cookie|session|credential|database_url|db_url|mysql_url|connection_string)/i;
const AUTH_HEADER_PATTERN = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi;
const URL_CREDENTIAL_PATTERN = /([a-z][a-z0-9+.-]*:\/\/)([^\s:@/]+):([^\s@/]+)@/gi;
const KEY_VALUE_SECRET_PATTERN = /\b(password|passwd|pwd|token|secret|session(?:Id|_id|-id)?|authorization)=([^\s&;,]+)/gi;
const MCP_TOKEN_PATTERN = /\bmcp[_-][A-Za-z0-9._~+/=-]{12,}\b/gi;

export type Sanitized<T> = T extends string
  ? string
  : T extends readonly (infer U)[]
    ? Sanitized<U>[]
    : T extends Record<string, unknown>
      ? { [K in keyof T]: Sanitized<T[K]> }
      : T;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Object.prototype.toString.call(value) === '[object Object]';
}

function sanitizeString(value: string): string {
  return value
    .replace(AUTH_HEADER_PATTERN, `$1 ${REDACTED}`)
    .replace(URL_CREDENTIAL_PATTERN, `$1${REDACTED}:${REDACTED}@`)
    .replace(KEY_VALUE_SECRET_PATTERN, `$1=${REDACTED}`)
    .replace(MCP_TOKEN_PATTERN, REDACTED);
}

export function isSecretKey(key: string): boolean {
  return SECRET_KEY_PATTERN.test(key);
}

export function sanitizeForOutput<T>(value: T): Sanitized<T> {
  if (typeof value === 'string') {
    return sanitizeString(value) as Sanitized<T>;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeForOutput(item)) as Sanitized<T>;
  }
  if (isPlainObject(value)) {
    const sanitized: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      sanitized[key] = isSecretKey(key) ? REDACTED : sanitizeForOutput(child);
    }
    return sanitized as Sanitized<T>;
  }
  if (value instanceof Error) {
    return {
      name: value.name,
      message: sanitizeString(value.message),
    } as Sanitized<T>;
  }
  return value as Sanitized<T>;
}

export function sanitizeErrorMessage(message: string): string {
  return sanitizeString(message);
}

export interface HealthStatus {
  status: 'ok' | 'degraded' | 'error';
  timestamp?: string;
  uptime?: number;
  version?: string;
  services?: Record<string, 'ok' | 'degraded' | 'error'>;
}

/**
 * Creates a health response that reports service status without disclosing
 * secret configuration values (Req 10.8). The response includes operational
 * metadata (timestamp, uptime, version) that aids monitoring tools while
 * excluding passwords, tokens, database credentials, and internal URLs.
 */
export function createHealthResponse(input: Partial<HealthStatus> = {}): HealthStatus {
  const response: HealthStatus = {
    status: input.status ?? 'ok',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
  };
  if (input.version !== undefined) {
    response.version = input.version;
  }
  if (input.services !== undefined) {
    response.services = input.services;
  }
  // Final pass through the sanitizer to ensure no secrets leak even if
  // caller accidentally passed secret-like keys in the services map.
  return sanitizeForOutput(response) as HealthStatus;
}
