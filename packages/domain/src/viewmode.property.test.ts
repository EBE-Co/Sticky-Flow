// Feature: kanban-ai-agent-board, Property 6: Ánh xạ nhất quán giữa hai chế độ xem
//
// Property statement (design.md → Property 6):
//   For any Task và tập Column hợp lệ, nhóm cơ sở của lane mà Task được xếp vào
//   ở chế độ "Dev/Agent" (sau khi rollup mọi Spec_Stage về "Doing") SHALL bằng
//   đúng lane mà Task được xếp vào ở chế độ "Humanize"; và lane Humanize của
//   Task SHALL bằng Base_Group của Column hiện tại của Task.
//
// Validates: Requirements 18.2, 18.3, 18.4, 18.5
//
// Strategy: generate an arbitrary-but-valid set of Columns (unique ids, every
// BaseGroup represented at least once, some "Doing" columns named exactly after
// a Spec_Stage and some named arbitrarily), then generate Tasks whose `status`
// always references one of those columns. For every Task we assert:
//   • Humanize lane === current Column's baseGroup            (Req 18.2)
//   • rollupLane(Dev/Agent lane) === Humanize lane            (Req 18.5)
//   • Dev/Agent: a "Doing" column resolves to a Spec_Stage    (Req 18.3, 18.4)
//   • Dev/Agent: "To Do" / "Done" columns map unchanged       (Req 18.3)
// The function is pure, so neither Task nor Column is mutated by resolveLane.

import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import {
  resolveLane,
  rollupLane,
  isSpecStage,
  SPEC_STAGES,
} from './viewmode.js';
import type { BaseGroup, Column, Creator, Task } from './types.js';

const BASE_GROUPS: readonly BaseGroup[] = ['To Do', 'Doing', 'Done'];

const creator: Creator = { id: 'u1', displayName: 'Ann', type: 'user' };

/** Arbitrary non-empty trimmed column name that is NOT one of the Spec_Stages. */
const nonStageNameArb: fc.Arbitrary<string> = fc
  .string({ minLength: 1, maxLength: 30 })
  .map((s) => s.trim())
  .filter((s) => s.length > 0 && !isSpecStage(s.toLowerCase()));

/**
 * Arbitrary name for a "Doing" column: either exactly a Spec_Stage (so Dev/Agent
 * mapping uses that stage) or an arbitrary non-stage name (so it falls back to
 * the default first stage). We exercise both branches.
 */
const doingNameArb: fc.Arbitrary<string> = fc.oneof(
  fc.constantFrom(...SPEC_STAGES),
  nonStageNameArb,
);

/** Name arbitrary for a column given its base group. */
function nameArbFor(baseGroup: BaseGroup): fc.Arbitrary<string> {
  return baseGroup === 'Doing' ? doingNameArb : nonStageNameArb;
}

/**
 * A valid set of Columns: every BaseGroup appears at least once (the three
 * mandatory ones), plus 0..6 extra columns of random base groups. Ids are made
 * unique by index; positions are sequential.
 */
const columnsArb: fc.Arbitrary<Column[]> = fc
  .array(fc.constantFrom<BaseGroup>(...BASE_GROUPS), {
    minLength: 0,
    maxLength: 6,
  })
  .chain((extraGroups) => {
    // Guarantee coverage of all three base groups, then append extras.
    const groups: BaseGroup[] = [...BASE_GROUPS, ...extraGroups];
    return fc
      .tuple(...groups.map((g) => nameArbFor(g)))
      .map((names) =>
        groups.map((baseGroup, i) => ({
          id: `col-${i}`,
          name: names[i],
          position: i,
          baseGroup,
        })),
      );
  });

function taskInColumn(columnId: string): Task {
  return {
    id: 't1',
    title: 'T',
    description: '',
    category: '',
    assignee: null,
    creator,
    status: columnId,
    subtasks: [],
    notes: [],
    tags: [],
    archived: false,
    createdAt: '2024-01-01T00:00:00Z',
    updatedAt: '2024-01-01T00:00:00Z',
  };
}

describe('View_Mode mapping — Property 6: cross-mode consistency', () => {
  it('rollup(Dev/Agent lane) === Humanize lane === current Column base group', () => {
    fc.assert(
      fc.property(
        columnsArb.chain((columns) =>
          fc.record({
            columns: fc.constant(columns),
            // A task in one of the existing columns (status references a real column).
            statusIndex: fc.integer({ min: 0, max: columns.length - 1 }),
          }),
        ),
        ({ columns, statusIndex }) => {
          const column = columns[statusIndex];
          const task = taskInColumn(column.id);

          const humanize = resolveLane(task, columns, 'Humanize');
          const devAgent = resolveLane(task, columns, 'Dev/Agent');

          // Req 18.2: Humanize lane is exactly the current column's base group.
          expect(humanize).toBe(column.baseGroup);

          // Req 18.5: every Dev/Agent lane rolls up to the Humanize lane.
          expect(rollupLane(devAgent)).toBe(humanize);

          if (column.baseGroup === 'Doing') {
            // Req 18.3 / 18.4: a "Doing" column splits into a Spec_Stage.
            expect(isSpecStage(devAgent)).toBe(true);
          } else {
            // Req 18.3: "To Do" and "Done" are shown unchanged across modes.
            expect(devAgent).toBe(column.baseGroup);
            expect(isSpecStage(devAgent)).toBe(false);
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});
