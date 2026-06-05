import { describe, it, expect } from 'vitest';
import type { Subtask, SubtaskStatus } from './types.js';
import { computeProgress, deriveTitleIcon } from './progress.js';

// Sanity unit tests for the pure progress/title-icon logic (task 3.1).
// Exhaustive property coverage lives in tasks 3.2 (computeProgress) and
// 3.3 (deriveTitleIcon); these examples pin down the documented behavior.

function sub(status: SubtaskStatus, id = status): Subtask {
  return { id, title: `subtask ${id}`, status };
}

describe('computeProgress', () => {
  it('returns 0 when there are no subtasks', () => {
    expect(computeProgress([])).toBe(0);
  });

  it('returns 0 when every subtask is disabled', () => {
    expect(computeProgress([sub('disabled', 'a'), sub('disabled', 'b')])).toBe(0);
  });

  it('maps single-status weights correctly', () => {
    expect(computeProgress([sub('not done')])).toBe(0);
    expect(computeProgress([sub('doing')])).toBe(50);
    expect(computeProgress([sub('waiting for input')])).toBe(50);
    expect(computeProgress([sub('done')])).toBe(100);
  });

  it('returns 100 when all countable subtasks are done (ignoring disabled)', () => {
    expect(computeProgress([sub('done', 'a'), sub('done', 'b'), sub('disabled', 'c')])).toBe(100);
  });

  it('averages weights and rounds to the nearest integer', () => {
    // weights 0, 50, 100 -> mean 50
    expect(computeProgress([sub('not done', 'a'), sub('doing', 'b'), sub('done', 'c')])).toBe(50);
    // weights 0, 100 -> mean 50
    expect(computeProgress([sub('not done', 'a'), sub('done', 'b')])).toBe(50);
    // weights 0, 0, 100 -> mean 33.33 -> 33
    expect(
      computeProgress([sub('not done', 'a'), sub('not done', 'b'), sub('done', 'c')]),
    ).toBe(33);
  });

  it('excludes disabled subtasks from the average', () => {
    // countable: done(100), not done(0) -> mean 50; disabled ignored
    expect(
      computeProgress([sub('done', 'a'), sub('not done', 'b'), sub('disabled', 'c')]),
    ).toBe(50);
  });

  it('always returns an integer within [0,100]', () => {
    const result = computeProgress([sub('doing', 'a'), sub('done', 'b'), sub('not done', 'c')]);
    expect(Number.isInteger(result)).toBe(true);
    expect(result).toBeGreaterThanOrEqual(0);
    expect(result).toBeLessThanOrEqual(100);
  });
});

describe('deriveTitleIcon', () => {
  it('returns none for an empty list', () => {
    expect(deriveTitleIcon([])).toBe('none');
  });

  it('prioritizes waiting over everything else', () => {
    expect(
      deriveTitleIcon([sub('waiting for input', 'a'), sub('doing', 'b'), sub('done', 'c')]),
    ).toBe('waiting');
  });

  it('returns doing when there is a doing but no waiting', () => {
    expect(deriveTitleIcon([sub('doing', 'a'), sub('done', 'b'), sub('not done', 'c')])).toBe(
      'doing',
    );
  });

  it('returns done only when all countable subtasks are done', () => {
    expect(deriveTitleIcon([sub('done', 'a'), sub('done', 'b'), sub('disabled', 'c')])).toBe(
      'done',
    );
  });

  it('returns none when only disabled subtasks exist', () => {
    expect(deriveTitleIcon([sub('disabled', 'a'), sub('disabled', 'b')])).toBe('none');
  });

  it('returns none when not all countable subtasks are done', () => {
    expect(deriveTitleIcon([sub('done', 'a'), sub('not done', 'b')])).toBe('none');
  });
});
