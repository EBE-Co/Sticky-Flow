// Feature: kanban-ai-agent-board, Property 2: Tính đúng đắn của Progress
//
// Property statement (design.md → Property 2):
//   For any danh sách Subtask, `computeProgress` SHALL trả về một số nguyên
//   trong [0,100] bằng làm tròn trung bình cộng các trọng số
//   (`not done`=0, `doing`=50, `waiting for input`=50, `done`=100) của các
//   Subtask không ở trạng thái `disabled`; nếu không có Subtask đếm được thì
//   kết quả bằng 0; và nếu có ít nhất một Subtask đếm được và tất cả Subtask
//   đếm được đều `done` thì kết quả bằng 100.
//
// Validates: Requirements 15.1, 15.2, 15.3, 15.5, 15.6
//
// Strategy: generate arbitrary arrays of Subtask with random statuses drawn
// from the full Subtask_Status set (including `disabled`). The expected
// Progress is recomputed independently inside the test from the documented
// weight table so the assertion never reuses the production formula. We also
// generate the all-disabled / empty case and the all-`done` case with high
// enough frequency that the dedicated invariants are exercised, and add
// explicit targeted runs for those two boundary classes.

import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import type { Subtask, SubtaskStatus } from './types.js';
import { computeProgress } from './progress.js';

/** Every Subtask_Status, including the excluded `disabled` value. */
const ALL_STATUSES: readonly SubtaskStatus[] = [
  'not done',
  'doing',
  'waiting for input',
  'done',
  'disabled',
];

/**
 * Independent re-implementation of the documented Progress rule, written from
 * the acceptance criteria (Req 15.1–15.3, 15.6) rather than reusing the
 * production code. Used as the oracle the property checks against.
 */
function expectedProgress(subtasks: readonly Subtask[]): number {
  const weightFor = (status: SubtaskStatus): number => {
    switch (status) {
      case 'not done':
        return 0;
      case 'doing':
        return 50;
      case 'waiting for input':
        return 50;
      case 'done':
        return 100;
      default:
        // `disabled` carries no weight — it is excluded from the average.
        throw new Error(`disabled has no weight: ${status}`);
    }
  };
  const countable = subtasks.filter((s) => s.status !== 'disabled');
  if (countable.length === 0) {
    return 0;
  }
  const sum = countable.reduce((acc, s) => acc + weightFor(s.status), 0);
  return Math.round(sum / countable.length);
}

/** Arbitrary single Subtask with an arbitrary status and id/title. */
const subtaskArb: fc.Arbitrary<Subtask> = fc.record({
  id: fc.string({ minLength: 1, maxLength: 12 }),
  title: fc.string({ minLength: 1, maxLength: 24 }),
  status: fc.constantFrom(...ALL_STATUSES),
});

/** Arbitrary list of Subtask, including the empty list. */
const subtasksArb: fc.Arbitrary<Subtask[]> = fc.array(subtaskArb, {
  minLength: 0,
  maxLength: 20,
});

describe('computeProgress — Property 2: Tính đúng đắn của Progress', () => {
  it('always returns an integer within [0,100] equal to the rounded mean of countable weights', () => {
    fc.assert(
      fc.property(subtasksArb, (subtasks) => {
        const result = computeProgress(subtasks);

        // Integer in the closed range [0,100] (Req 15.2).
        expect(Number.isInteger(result)).toBe(true);
        expect(result).toBeGreaterThanOrEqual(0);
        expect(result).toBeLessThanOrEqual(100);

        // Equals the independently-recomputed rounded mean (Req 15.1, 15.2).
        expect(result).toBe(expectedProgress(subtasks));
      }),
      { numRuns: 300 },
    );
  });

  it('returns 0 when there is no countable subtask (empty list or all disabled)', () => {
    // Arbitrary-length lists composed solely of `disabled` subtasks, plus the
    // empty list at minLength 0 (Req 15.3).
    const allDisabledArb: fc.Arbitrary<Subtask[]> = fc.array(
      fc.record({
        id: fc.string({ minLength: 1, maxLength: 12 }),
        title: fc.string({ minLength: 1, maxLength: 24 }),
        status: fc.constant<SubtaskStatus>('disabled'),
      }),
      { minLength: 0, maxLength: 20 },
    );

    fc.assert(
      fc.property(allDisabledArb, (subtasks) => {
        expect(computeProgress(subtasks)).toBe(0);
      }),
      { numRuns: 150 },
    );
  });

  it('returns 100 when at least one subtask is countable and all countable subtasks are done', () => {
    // A guaranteed-non-empty block of `done` subtasks, mixed with an arbitrary
    // number of `disabled` (excluded) subtasks (Req 15.6).
    const doneAndDisabledArb: fc.Arbitrary<Subtask[]> = fc
      .tuple(
        fc.array(
          fc.record({
            id: fc.string({ minLength: 1, maxLength: 12 }),
            title: fc.string({ minLength: 1, maxLength: 24 }),
            status: fc.constant<SubtaskStatus>('done'),
          }),
          { minLength: 1, maxLength: 12 },
        ),
        fc.array(
          fc.record({
            id: fc.string({ minLength: 1, maxLength: 12 }),
            title: fc.string({ minLength: 1, maxLength: 24 }),
            status: fc.constant<SubtaskStatus>('disabled'),
          }),
          { minLength: 0, maxLength: 8 },
        ),
      )
      .chain(([done, disabled]) =>
        // Shuffle so the `done` and `disabled` chips are interleaved.
        fc.shuffledSubarray([...done, ...disabled], {
          minLength: done.length + disabled.length,
          maxLength: done.length + disabled.length,
        }),
      );

    fc.assert(
      fc.property(doneAndDisabledArb, (subtasks) => {
        expect(computeProgress(subtasks)).toBe(100);
      }),
      { numRuns: 150 },
    );
  });
});
