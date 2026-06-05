// archiveHide — hide an archived Task_Card with bounded retries (Req 5.2-5.4).
//
// When a Task becomes archived its card must disappear from every Column within
// 1 second (Req 5.2). If a hide attempt does not take effect, the board retries
// the hide up to 3 more times at 1-second intervals until the card is gone (Req
// 5.3); if it is still visible after those retries it surfaces an error and
// leaves `archived = true` untouched (Req 5.4).
//
// The retry loop is factored out here as a plain async function with injectable
// timing so it is unit-testable with fake timers, independent of React.

/** A delay function; defaults to a `setTimeout`-backed promise. */
export type Delay = (ms: number) => Promise<void>;

/** Default delay: resolve after `ms` milliseconds via `setTimeout`. */
export const realDelay: Delay = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

/** Options for {@link hideArchivedWithRetry}. */
export interface HideArchivedOptions {
  /**
   * Attempt to hide the card (e.g. remove the Task from rendered state). May be
   * async. Called once up front and once per retry.
   */
  attemptHide: () => void | Promise<void>;
  /**
   * Report whether the card is now hidden (no longer rendered). Checked after
   * each attempt. Returning `true` ends the loop successfully.
   */
  isHidden: () => boolean | Promise<boolean>;
  /** Max number of RETRIES after the initial attempt (Req 5.3). Default 3. */
  maxRetries?: number;
  /** Interval between attempts in milliseconds (Req 5.3). Default 1000. */
  intervalMs?: number;
  /** Injectable delay (tests pass a fake-timer-friendly delay). */
  delay?: Delay;
}

/**
 * Try to hide an archived card, retrying up to `maxRetries` times at
 * `intervalMs` intervals until {@link HideArchivedOptions.isHidden} reports it
 * is gone.
 *
 * Resolves `true` once the card is hidden (Req 5.2/5.3), or `false` if it is
 * still visible after the initial attempt plus all retries (Req 5.4). Never
 * throws for a failed hide — the boolean result drives the caller's error UI.
 */
export async function hideArchivedWithRetry({
  attemptHide,
  isHidden,
  maxRetries = 3,
  intervalMs = 1000,
  delay = realDelay,
}: HideArchivedOptions): Promise<boolean> {
  // Initial attempt (Req 5.2).
  await attemptHide();
  if (await isHidden()) {
    return true;
  }

  // Up to `maxRetries` further attempts, each `intervalMs` apart (Req 5.3).
  for (let attempt = 0; attempt < maxRetries; attempt += 1) {
    await delay(intervalMs);
    await attemptHide();
    if (await isHidden()) {
      return true;
    }
  }

  // Still visible after all retries (Req 5.4).
  return false;
}
