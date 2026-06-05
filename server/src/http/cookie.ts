// StickyFlow (kanban-ai-agent-board) — session cookie (de)serialization (task 13.1).
//
// Small, dependency-free helpers to read the session id from a request's
// `Cookie` header and to build the `Set-Cookie` header value for issuing /
// clearing the session cookie. `@fastify/cookie` is not a project dependency,
// so the REST layer parses/sets cookies directly through these pure helpers
// (which keeps them unit-testable without an HTTP server).

import { SESSION_COOKIE_NAME, type SessionCookieDescriptor } from '../auth/index.js';

/**
 * Reads a single cookie's value from a raw `Cookie` request header. Returns
 * `undefined` when the header is absent or the named cookie is not present.
 * Values are URL-decoded best-effort (a malformed encoding falls back to the
 * raw value rather than throwing). Mirrors the Sync_Channel's
 * `readSessionCookie` so REST and WebSocket parse cookies identically.
 */
export function readSessionCookie(
  cookieHeader: string | undefined,
  cookieName: string = SESSION_COOKIE_NAME,
): string | undefined {
  if (cookieHeader === undefined || cookieHeader.length === 0) {
    return undefined;
  }
  for (const part of cookieHeader.split(';')) {
    const separatorIndex = part.indexOf('=');
    if (separatorIndex === -1) {
      continue;
    }
    const name = part.slice(0, separatorIndex).trim();
    if (name !== cookieName) {
      continue;
    }
    const rawValue = part.slice(separatorIndex + 1).trim();
    try {
      return decodeURIComponent(rawValue);
    } catch {
      return rawValue;
    }
  }
  return undefined;
}

/**
 * Serializes a {@link SessionCookieDescriptor} into a `Set-Cookie` header value
 * for issuing the session cookie after login. Includes `HttpOnly`, `SameSite`,
 * `Path`, `Max-Age` and (when requested) `Secure` so the cookie is safe by
 * default. The value is URL-encoded.
 */
export function serializeSessionCookie(
  descriptor: SessionCookieDescriptor,
): string {
  const parts = [
    `${descriptor.name}=${encodeURIComponent(descriptor.value)}`,
    `Path=${descriptor.path}`,
    `Max-Age=${descriptor.maxAgeSeconds}`,
    `SameSite=${capitalize(descriptor.sameSite)}`,
  ];
  if (descriptor.httpOnly) {
    parts.push('HttpOnly');
  }
  if (descriptor.secure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

/**
 * Builds a `Set-Cookie` header value that clears the session cookie on logout
 * (empty value + `Max-Age=0` so the browser drops it immediately).
 */
export function serializeClearedSessionCookie(
  cookieName: string = SESSION_COOKIE_NAME,
  options: { secure?: boolean } = {},
): string {
  const parts = [
    `${cookieName}=`,
    'Path=/',
    'Max-Age=0',
    'SameSite=Lax',
    'HttpOnly',
  ];
  if (options.secure === true) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

/** Title-cases the SameSite attribute value (`lax` → `Lax`). */
function capitalize(value: string): string {
  return value.length === 0
    ? value
    : value.charAt(0).toUpperCase() + value.slice(1);
}
