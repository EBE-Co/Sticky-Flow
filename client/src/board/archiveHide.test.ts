import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { hideArchivedWithRetry } from './archiveHide.js';

/** A fake delay backed by `vi.advanceTimersByTime` so retries are controllable. */
function fakeDelay(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

describe('hideArchivedWithRetry', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('succeeds on the first attempt when the card hides immediately (Req 5.2)', async () => {
    const attemptHide = vi.fn();
    const isHidden = vi.fn(() => true);

    const result = await hideArchivedWithRetry({
      attemptHide,
      isHidden,
      delay: fakeDelay,
    });

    expect(result).toBe(true);
    expect(attemptHide).toHaveBeenCalledTimes(1);
  });

  it('retries up to 3 times then errors when the card stays visible (Req 5.3, 5.4)', async () => {
    const attemptHide = vi.fn();
    // Always reports still-visible: forces the full retry budget.
    const isHidden = vi.fn(() => false);

    const promise = hideArchivedWithRetry({
      attemptHide,
      isHidden,
      delay: fakeDelay,
    });

    // Drive all the 1-second retry intervals to completion.
    await vi.runAllTimersAsync();
    const result = await promise;

    expect(result).toBe(false);
    // 1 initial attempt + 3 retries (Req 5.3).
    expect(attemptHide).toHaveBeenCalledTimes(4);
    expect(isHidden).toHaveBeenCalledTimes(4);
  });

  it('stops retrying as soon as a retry succeeds', async () => {
    const attemptHide = vi.fn();
    // Visible on the first two checks, hidden on the third.
    const isHidden = vi
      .fn<() => boolean>()
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(false)
      .mockReturnValue(true);

    const promise = hideArchivedWithRetry({
      attemptHide,
      isHidden,
      delay: fakeDelay,
    });

    await vi.runAllTimersAsync();
    const result = await promise;

    expect(result).toBe(true);
    // initial + 2 retries (the 2nd retry hides it).
    expect(attemptHide).toHaveBeenCalledTimes(3);
  });

  it('waits the configured interval between attempts (Req 5.3)', async () => {
    const order: string[] = [];
    const attemptHide = vi.fn(() => {
      order.push('attempt');
    });
    const isHidden = vi.fn(() => false);

    const promise = hideArchivedWithRetry({
      attemptHide,
      isHidden,
      maxRetries: 1,
      intervalMs: 1000,
      delay: fakeDelay,
    });

    // Initial attempt has run synchronously up to the first delay.
    await Promise.resolve();
    expect(attemptHide).toHaveBeenCalledTimes(1);

    // Before the interval elapses, no retry has fired.
    await vi.advanceTimersByTimeAsync(999);
    expect(attemptHide).toHaveBeenCalledTimes(1);

    // After 1 second the single retry runs.
    await vi.advanceTimersByTimeAsync(1);
    await promise;
    expect(attemptHide).toHaveBeenCalledTimes(2);
  });
});
