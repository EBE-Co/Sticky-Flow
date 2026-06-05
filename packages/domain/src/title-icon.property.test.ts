// Feature: kanban-ai-agent-board, Property 3: Suy biểu tượng trạng thái theo thứ tự ưu tiên
//
// Property statement (design.md → Property 3):
//   For any danh sách Subtask, `deriveTitleIcon` SHALL trả về `waiting` khi có
//   ít nhất một Subtask `waiting for input`; ngược lại trả về `doing` khi có ít
//   nhất một Subtask `doing`; ngược lại trả về `done` khi có ít nhất một Subtask
//   không `disabled` và mọi Subtask không `disabled` đều `done`; ngược lại trả
//   về `none`.
//
// Validates: Requirements 16.1, 16.2, 16.3, 16.5
//
// Strategy: generate arbitrary Subtask arrays drawn from the full status space
// (including the empty list and all-`disabled` lists), then independently
// recompute the expected icon by re-applying the priority rules in order and
// assert exact equality. A second targeted property biases generation toward
// the "done" branch (only `done`/`disabled` statuses, with ≥1 non-disabled) so
// that outcome is exercised densely rather than relying on chance.

import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import type { Subtask, SubtaskStatus, TitleIcon } from './types.js';
import { deriveTitleIcon } from './progress.js';

const ALL_STATUSES: readonly SubtaskStatus[] = [
  'not done',
  'doing',
  'waiting for input',
  'done',
  'disabled',
];

/** Arbitrary Subtask with an arbitrary status and a stable, unique-ish id. */
const subtaskArb: fc.Arbitrary<Subtask> = fc.record({
  id: fc.string({ minLength: 1, maxLength: 8 }),
  title: fc.string({ minLength: 1, maxLength: 20 }),
  status: fc.constantFrom(...ALL_STATUSES),
});

/** Lists across the whole status space, including the empty list. */
const subtaskListArb: fc.Arbitrary<Subtask[]> = fc.array(subtaskArb, {
  minLength: 0,
  maxLength: 12,
});

/**
 * Independent reference implementation of the priority order. Deliberately
 * written separately from the production code so the test cannot inherit a
 * production bug. Mirrors design.md Property 3 / Req 16.1, 16.2, 16.5, 16.3.
 */
function expectedIcon(subtasks: readonly Subtask[]): TitleIcon {
  const hasWaiting = subtasks.some((s) => s.status === 'waiting for input');
  if (hasWaiting) {
    return 'waiting'; // Req 16.1 — highest priority
  }
  const hasDoing = subtasks.some((s) => s.status === 'doing');
  if (hasDoing) {
    return 'doing'; // Req 16.2
  }
  const countable = subtasks.filter((s) => s.status !== 'disabled');
  if (countable.length > 0 && countable.every((s) => s.status === 'done')) {
    return 'done'; // Req 16.5
  }
  return 'none'; // Req 16.3 — fallthrough
}

describe('deriveTitleIcon — Property 3: priority-ordered title status icon', () => {
  it('matches the independently-recomputed priority order for arbitrary subtask lists', () => {
    fc.assert(
      fc.property(subtaskListArb, (subtasks) => {
        const actual = deriveTitleIcon(subtasks);
        const expected = expectedIcon(subtasks);

        // Exact agreement with the priority rules (Req 16.1/16.2/16.5/16.3).
        expect(actual).toBe(expected);

        // The result is always one of the four legal icons.
        expect(['waiting', 'doing', 'done', 'none']).toContain(actual);

        // Cross-check the discriminating conditions explicitly so a mismatch
        // points at the exact rule that broke.
        const hasWaiting = subtasks.some((s) => s.status === 'waiting for input');
        const hasDoing = subtasks.some((s) => s.status === 'doing');
        const countable = subtasks.filter((s) => s.status !== 'disabled');
        const allCountableDone =
          countable.length > 0 && countable.every((s) => s.status === 'done');

        if (hasWaiting) {
          // waiting dominates regardless of any doing/done/disabled present.
          expect(actual).toBe('waiting');
        } else if (hasDoing) {
          expect(actual).toBe('doing');
        } else if (allCountableDone) {
          expect(actual).toBe('done');
        } else {
          expect(actual).toBe('none');
        }
      }),
      { numRuns: 300 },
    );
  });

  it('returns "none" for the empty list and for all-disabled lists', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            id: fc.string({ minLength: 1, maxLength: 8 }),
            title: fc.string({ minLength: 1, maxLength: 20 }),
            status: fc.constant<SubtaskStatus>('disabled'),
          }),
          { minLength: 0, maxLength: 8 },
        ),
        (disabledOrEmpty) => {
          // No countable subtask exists ⇒ icon is "none" (Req 16.3).
          expect(deriveTitleIcon(disabledOrEmpty)).toBe('none');
        },
      ),
      { numRuns: 100 },
    );
  });

  it('returns "done" when ≥1 non-disabled subtask exists and all non-disabled are done', () => {
    fc.assert(
      fc.property(
        // ≥1 `done`, any number of `disabled`, shuffled together.
        fc
          .tuple(
            fc.array(
              fc.record({
                id: fc.string({ minLength: 1, maxLength: 8 }),
                title: fc.string({ minLength: 1, maxLength: 20 }),
                status: fc.constant<SubtaskStatus>('done'),
              }),
              { minLength: 1, maxLength: 8 },
            ),
            fc.array(
              fc.record({
                id: fc.string({ minLength: 1, maxLength: 8 }),
                title: fc.string({ minLength: 1, maxLength: 20 }),
                status: fc.constant<SubtaskStatus>('disabled'),
              }),
              { minLength: 0, maxLength: 8 },
            ),
          )
          .chain(([dones, disableds]) =>
            fc.shuffledSubarray([...dones, ...disableds], {
              minLength: dones.length + disableds.length,
            }),
          ),
        (subtasks) => {
          // Some non-disabled subtask exists and every non-disabled one is
          // done ⇒ "done" (Req 16.5), with no waiting/doing to preempt it.
          expect(deriveTitleIcon(subtasks)).toBe('done');
        },
      ),
      { numRuns: 100 },
    );
  });
});
