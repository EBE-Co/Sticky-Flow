// Feature: kanban-ai-agent-board, Property 5: Lọc không làm thay đổi dữ liệu
//
// Property statement (design.md → Property 5):
//   For any danh sách Task và Task_Filter, việc áp dụng `applyTaskFilter` SHALL
//   KHÔNG thay đổi dữ liệu hay Status của bất kỳ Task nào trong danh sách đầu
//   vào (chỉ thay đổi tập Task được trả về để hiển thị).
//
// Validates: Requirements 20.7, 18.6
//
// Strategy: generate an arbitrary Task[] together with an arbitrary TaskFilter.
// Take a deep, structural snapshot of the input array BEFORE invoking
// applyTaskFilter, invoke it, then assert:
//   1. the input array length is unchanged;
//   2. the deep contents of the input array (every Task field, including
//      `status`) are byte-for-byte identical to the snapshot — i.e. no Task was
//      mutated and the input ordering is preserved;
//   3. the function is non-destructive in the sense that the returned display
//      set is a SUBSET of the original references in their original order, and
//      the original references themselves still deep-equal the snapshot (the
//      returned array shares no mutated state with the input).

import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { applyTaskFilter } from './filter.js';
import type {
  Assignee,
  Creator,
  Note,
  Subtask,
  SubtaskStatus,
  Tag,
  Task,
  TaskFilter,
} from './types.js';

const SUBTASK_STATUSES: readonly SubtaskStatus[] = [
  'not done',
  'doing',
  'waiting for input',
  'done',
  'disabled',
];

/** Short identifier-like token used for ids / names. */
const idArb = fc
  .array(fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz0123456789'.split('')), {
    minLength: 1,
    maxLength: 8,
  })
  .map((chars) => chars.join(''));

/** Free-form short text that may contain mixed case and spaces. */
const textArb = fc.string({ minLength: 0, maxLength: 24 });

const isoDateArb = fc
  .date({ min: new Date('2020-01-01T00:00:00Z'), max: new Date('2030-12-31T23:59:59Z') })
  .map((d) => `${d.toISOString().slice(0, 19)}Z`);

const subtaskArb: fc.Arbitrary<Subtask> = fc.record({
  id: idArb,
  title: fc.string({ minLength: 1, maxLength: 30 }),
  status: fc.constantFrom(...SUBTASK_STATUSES),
});

const noteArb: fc.Arbitrary<Note> = fc.record({
  id: idArb,
  content: fc.string({ minLength: 1, maxLength: 50 }),
  authorId: idArb,
  authorName: idArb,
  createdAt: isoDateArb,
});

const tagArb: fc.Arbitrary<Tag> = fc.record({
  id: idArb,
  name: fc.string({ minLength: 1, maxLength: 20 }),
});

const assigneeArb: fc.Arbitrary<Assignee | null> = fc.option(
  fc.record({
    id: idArb,
    displayName: idArb,
    avatarUrl: fc.option(fc.webUrl(), { nil: undefined }),
  }),
  { nil: null },
);

// Constrain creator ids to a small pool so the creator filter sometimes
// matches and sometimes does not — exercising both filtered and unfiltered
// branches without changing the immutability obligation.
const creatorArb: fc.Arbitrary<Creator> = fc.record({
  id: fc.constantFrom('u1', 'u2', 'a1', 'a2'),
  displayName: idArb,
  type: fc.constantFrom('user', 'agent'),
});

const taskArb: fc.Arbitrary<Task> = fc.record({
  id: idArb,
  // Bias some titles toward shared substrings so the title filter can match.
  title: fc.oneof(
    fc.constantFrom('Fix login bug', 'Add FEATURE', 'login flow', 'refactor'),
    fc.string({ minLength: 1, maxLength: 40 }),
  ),
  description: textArb,
  category: fc.string({ minLength: 0, maxLength: 20 }),
  assignee: assigneeArb,
  creator: creatorArb,
  status: idArb,
  subtasks: fc.array(subtaskArb, { maxLength: 4 }),
  notes: fc.array(noteArb, { maxLength: 3 }),
  tags: fc.array(tagArb, { maxLength: 3 }),
  archived: fc.boolean(),
  createdAt: isoDateArb,
  updatedAt: isoDateArb,
});

const tasksArb: fc.Arbitrary<Task[]> = fc.array(taskArb, { maxLength: 12 });

const filterArb: fc.Arbitrary<TaskFilter> = fc.record({
  titleQuery: fc.oneof(
    fc.constant(''),
    fc.constantFrom('login', 'LOGIN', 'feature', '  login  ', '   '),
    fc.string({ minLength: 0, maxLength: 10 }),
  ),
  creatorId: fc.option(fc.constantFrom('u1', 'u2', 'a1', 'a2', 'ghost'), {
    nil: null,
  }),
});

describe('applyTaskFilter — Property 5: filtering never mutates input data', () => {
  it('leaves the input array and every Task (including Status) unchanged', () => {
    fc.assert(
      fc.property(tasksArb, filterArb, (tasks, filter) => {
        // Deep, structural snapshot taken BEFORE filtering.
        const snapshot = structuredClone(tasks);
        const lengthBefore = tasks.length;

        const result = applyTaskFilter(tasks, filter);

        // (1) The input array length is preserved.
        expect(tasks.length).toBe(lengthBefore);

        // (2) Every Task field — including `status` — is unchanged, in order.
        expect(tasks).toEqual(snapshot);

        // (3) The returned display set is a subset of the ORIGINAL references,
        //     preserving relative order (the function returns original refs in
        //     a new array). Combined with (2), this proves no Task was mutated
        //     and the result shares no mutated state with the input.
        for (const task of result) {
          expect(tasks).toContain(task);
        }
        const resultIndices = result.map((task) => tasks.indexOf(task));
        const ascending = [...resultIndices].sort((a, b) => a - b);
        expect(resultIndices).toEqual(ascending);
      }),
      { numRuns: 200 },
    );
  });
});
