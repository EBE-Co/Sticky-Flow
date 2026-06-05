// Small, dependency-free date formatters for the detail panel and change log.
//
// Timestamps in the domain are ISO 8601 strings with second precision. These
// helpers render them in a stable, locale-independent form so tests assert on
// deterministic output regardless of the runner's locale/timezone settings.
// Formatting is pure and never mutates data (read-only display — Req 13.7).

/** Pad a number to two digits (e.g. 3 → "03"). */
function pad2(value: number): string {
  return value.toString().padStart(2, '0');
}

/**
 * Format an ISO timestamp as `YYYY-MM-DD` in UTC. Returns the raw input when it
 * is not a parseable date so the UI degrades gracefully rather than showing
 * "Invalid Date".
 */
export function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

/**
 * Format an ISO timestamp as `YYYY-MM-DD HH:mm` in UTC. Falls back to the raw
 * input for unparseable values.
 */
export function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  const day = formatDate(iso);
  return `${day} ${pad2(date.getUTCHours())}:${pad2(date.getUTCMinutes())}`;
}
