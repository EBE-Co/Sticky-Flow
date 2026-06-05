import { describe, it, expect } from 'vitest';
import { hashId, stickyColorClass, stickyTilt } from './sticky.js';

describe('sticky-note derivation', () => {
  it('hashId is deterministic and non-negative', () => {
    expect(hashId('task-1')).toBe(hashId('task-1'));
    expect(hashId('task-1')).toBeGreaterThanOrEqual(0);
    expect(hashId('')).toBeGreaterThanOrEqual(0);
  });

  it('stickyColorClass is stable per id and a valid bg-* class', () => {
    const a = stickyColorClass('abc');
    expect(a).toBe(stickyColorClass('abc'));
    expect(a).toMatch(/^bg-\[#[0-9A-Fa-f]{6}\]$/);
  });

  it('stickyTilt is stable per id and within [-2, 2]', () => {
    const tilt = stickyTilt('xyz');
    expect(tilt).toBe(stickyTilt('xyz'));
    expect(tilt).toBeGreaterThanOrEqual(-2);
    expect(tilt).toBeLessThanOrEqual(2);
  });
});
