// Feature: kanban-ai-agent-board, Property 4: Lọc hiển thị đúng (giao điều kiện, không archived)
//
// Property statement (design.md → Property 4):
//   For any danh sách Task và một Task_Filter bất kỳ, tập kết quả của
//   `applyTaskFilter` SHALL chỉ gồm các Task có `archived=false`, đồng thời
//   (khi có chuỗi lọc tiêu đề sau trim) có tiêu đề chứa chuỗi đó theo kiểu
//   không phân biệt hoa/thường, và (khi chọn Creator) có Creator trùng đúng
//   Creator được chọn; khi Task_Filter rỗng, kết quả gồm đúng tất cả Task có
//   `archived=false`.
//
// Validates: Requirements 20.2, 20.3, 20.4, 20.5, 20.8, 20.9
//
// Strategy: generate arbitrary Task[] varying the archived flag, titles (mixed
// case, drawn from a tiny alphabet so substring matches occur frequently) and
// creators (drawn from a small pool). Generate an arbitrary TaskFilter whose
// titleQuery may be empty / whitespace-only / a mixed-case token (with random
// surrounding whitespace) and whose creatorId may be null, a pool id, or a
// non-existent ("ghost") id. The property is verified bidirectionally:
//   (soundness)     every returned Task satisfies all active sub-conditions;
//   (completeness)  every input Task satisfying all conditions is returned;
// plus exact order/length equality against an independent expected set.

import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { applyTaskFilter } from './filter.js';
import type { ActorType, Creator, Task, TaskFilter } from './types.js';

/** Small pool of creators so the Creator filter can both hit and miss. */
const CREATOR_POOL: readonly Creator[] = [
  { id: 'u1', displayName: 'Ann', type: 'user' as ActorType },
  { id: 'u2', displayName: 'Bob', type: 'user' as ActorType },
  { id: 'a1', displayName: 'Agent One', type: 'agent' as ActorType },
];
const POOL_IDS = CREATOR_POOL.map((c) => c.id);
/** An id that is never present on any generated Task (Req 20.9). */
const GHOST_ID = 'ghost-creator-id';

/** Mixed-case letters from a tiny alphabet → frequent substring overlap. */
const letterArb = fc.constantFrom('a', 'b', 'c', 'A', 'B', 'C');

/** Realistic non-empty title (domain allows 1..200 chars). */
const titleArb = fc
  .array(letterArb, { minLength: 1, maxLength: 6 })
  .map((chars) => chars.join(''));

/** A non-empty whitespace-only string (trims to empty → no title filter). */
const whitespaceArb = fc
  .array(fc.constantFrom(' ', '\t', '\n'), { minLength: 1, maxLength: 4 })
  .map((chars) => chars.join(''));

/** A short mixed-case search token, optionally padded with whitespace. */
const tokenQueryArb = fc
  .tuple(
    fc.array(letterArb, { minLength: 1, maxLength: 3 }).map((c) => c.join('')),
    whitespaceArb,
    whitespaceArb,
  )
  .map(([token, lead, trail]) => `${lead}${token}${trail}`);

/** titleQuery: empty | whitespace-only | mixed-case (maybe padded) token. */
const titleQueryArb = fc.oneof(
  fc.constant(''),
  whitespaceArb,
  tokenQueryArb,
);

/** creatorId: null | an existing pool id | a non-existent ghost id. */
const creatorIdArb = fc.oneof(
  fc.constant(null),
  fc.constantFrom(...POOL_IDS),
  fc.constant(GHOST_ID),
);

const filterArb: fc.Arbitrary<TaskFilter> = fc.record({
  titleQuery: titleQueryArb,
  creatorId: creatorIdArb,
});

let taskCounter = 0;
function makeTask(title: string, creator: Creator, archived: boolean): Task {
  taskCounter += 1;
  return {
    id: `t${taskCounter}`,
    title,
    description: '',
    category: '',
    assignee: null,
    creator,
    status: 'c1',
    subtasks: [],
    notes: [],
    tags: [],
    archived,
    createdAt: '2024-01-01T00:00:00Z',
    updatedAt: '2024-01-01T00:00:00Z',
  };
}

const taskArb: fc.Arbitrary<Task> = fc
  .tuple(titleArb, fc.constantFrom(...CREATOR_POOL), fc.boolean())
  .map(([title, creator, archived]) => makeTask(title, creator, archived));

const tasksArb: fc.Arbitrary<Task[]> = fc.array(taskArb, {
  minLength: 0,
  maxLength: 20,
});

/** Independent re-statement of the filtering rule (Req 20.2–20.5, 20.8). */
function matchesFilter(task: Task, filter: TaskFilter): boolean {
  if (task.archived) return false; // Req 20.8 — always drop archived.
  const query = filter.titleQuery.trim().toLowerCase();
  if (query.length > 0 && !task.title.toLowerCase().includes(query)) {
    return false; // Req 20.2 — case-insensitive title match.
  }
  if (filter.creatorId !== null && task.creator.id !== filter.creatorId) {
    return false; // Req 20.3 — exact Creator match.
  }
  return true; // Req 20.4 — intersection of active sub-filters.
}

describe('applyTaskFilter — Property 4: Lọc hiển thị đúng (giao điều kiện, không archived)', () => {
  it('returns exactly the non-archived tasks satisfying every active sub-filter', () => {
    fc.assert(
      fc.property(tasksArb, filterArb, (tasks, filter) => {
        const result = applyTaskFilter(tasks, filter);
        const resultIds = new Set(result.map((t) => t.id));

        const trimmedQuery = filter.titleQuery.trim().toLowerCase();
        const hasTitleFilter = trimmedQuery.length > 0;
        const hasCreatorFilter = filter.creatorId !== null;

        // (Soundness) Every returned task obeys all active conditions.
        for (const task of result) {
          expect(task.archived).toBe(false); // Req 20.8
          if (hasTitleFilter) {
            expect(task.title.toLowerCase()).toContain(trimmedQuery); // Req 20.2
          }
          if (hasCreatorFilter) {
            expect(task.creator.id).toBe(filter.creatorId); // Req 20.3 / 20.4
          }
        }

        // (Completeness) Every qualifying input task is present in the result.
        for (const task of tasks) {
          if (matchesFilter(task, filter)) {
            expect(resultIds.has(task.id)).toBe(true);
          }
        }

        // Exact set + order equality against the independent expected list.
        const expected = tasks.filter((t) => matchesFilter(t, filter));
        expect(result).toEqual(expected);

        // Result is a fresh array of original references (no clones).
        result.forEach((t) => expect(tasks).toContain(t));
      }),
      { numRuns: 200 },
    );
  });

  it('returns all non-archived tasks when the filter is empty (Req 20.5)', () => {
    const emptyFilterArb = fc.oneof(
      fc.record({ titleQuery: fc.constant(''), creatorId: fc.constant(null) }),
      fc.record({ titleQuery: whitespaceArb, creatorId: fc.constant(null) }),
    );
    fc.assert(
      fc.property(tasksArb, emptyFilterArb, (tasks, filter) => {
        const result = applyTaskFilter(tasks, filter);
        const expected = tasks.filter((t) => !t.archived);
        expect(result).toEqual(expected);
      }),
      { numRuns: 100 },
    );
  });

  it('returns an empty result when filtering by a non-existent creator (Req 20.9)', () => {
    const ghostFilterArb: fc.Arbitrary<TaskFilter> = fc.record({
      titleQuery: titleQueryArb,
      creatorId: fc.constant(GHOST_ID),
    });
    fc.assert(
      fc.property(tasksArb, ghostFilterArb, (tasks, filter) => {
        // No generated task ever carries GHOST_ID as its creator.
        expect(applyTaskFilter(tasks, filter)).toEqual([]);
      }),
      { numRuns: 100 },
    );
  });
});
