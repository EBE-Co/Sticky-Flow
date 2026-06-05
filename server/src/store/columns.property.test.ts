// Feature: kanban-ai-agent-board, Property 7: Sắp xếp và tính toàn vẹn của danh sách Column
//
// Property statement (design.md → Property 7):
//   For any tập Column, `listColumns` SHALL trả về danh sách sắp theo
//   `position` không giảm, kèm đầy đủ các trường (id, name, position,
//   baseGroup) của từng Column, và luôn chứa ba Column cơ sở "To Do", "Doing",
//   "Done".
//
// Validates: Requirements 1.1, 17.1, 17.4
//
// Strategy: start from the seeded baseline (three base Columns) and apply an
// arbitrary sequence of additional `createColumn` calls with valid names
// (1..50 after trim, made unique via an index prefix so they never clash with
// each other or the base Columns) and arbitrary Base_Groups drawn from the
// valid set {"To Do", "Doing", "Done"}. After the creations, `listColumns()`
// must: (a) be sorted by non-decreasing position; (b) expose every field on
// every Column with well-formed values; and (c) still contain the three base
// Columns by name. Verified across >= 100 runs.

import { describe, it, expect, beforeEach } from 'vitest';
import fc from 'fast-check';
import type { BaseGroup } from '@kanban/domain';
import {
  emptyDb,
  makeStore,
  seedBaseColumns,
  seedDefaultTags,
  userCtx,
  type Db,
} from './__testutil__/memoryEngine.js';

const BASE_GROUPS: readonly BaseGroup[] = ['To Do', 'Doing', 'Done'];
const BASE_NAMES = ['To Do', 'Doing', 'Done'];

/** A short alphanumeric token used as the variable part of a column name. */
const tokenArb = fc
  .array(fc.constantFrom(...'abcdefXYZ 1234'.split('')), {
    minLength: 0,
    maxLength: 8,
  })
  .map((chars) => chars.join(''));

/**
 * An arbitrary list of column specs. Names are made unique (and guaranteed not
 * to collide with the base Columns case-insensitively) by prefixing the index,
 * so every `createColumn` call succeeds and we exercise ordering/integrity
 * rather than the duplicate-name rejection path (covered by example tests).
 */
const columnSpecsArb = fc.array(
  fc.record({
    token: tokenArb,
    baseGroup: fc.constantFrom(...BASE_GROUPS),
  }),
  { minLength: 0, maxLength: 8 },
);

let db: Db;

beforeEach(() => {
  db = emptyDb();
  seedBaseColumns(db);
  seedDefaultTags(db);
});

describe('listColumns — Property 7: Sắp xếp và tính toàn vẹn của danh sách Column', () => {
  it('returns columns sorted by non-decreasing position, with all fields, always including the three base columns', async () => {
    await fc.assert(
      fc.asyncProperty(columnSpecsArb, async (specs) => {
        const freshDb = emptyDb();
        seedBaseColumns(freshDb);
        seedDefaultTags(freshDb);
        const store = makeStore(freshDb);

        for (let i = 0; i < specs.length; i += 1) {
          // `col-${i}-${token}` is unique per index and never equals a base
          // column name, so creation always succeeds (1..50 chars after trim).
          const name = `col-${i}-${specs[i].token}`.slice(0, 50);
          await store.createColumn(name, specs[i].baseGroup, userCtx);
        }

        const columns = await store.listColumns();

        // Always contains exactly the three base columns by name (Req 1.1, 17.1).
        for (const baseName of BASE_NAMES) {
          expect(columns.some((c) => c.name === baseName)).toBe(true);
        }

        // Cardinality: three base + every created column.
        expect(columns).toHaveLength(BASE_NAMES.length + specs.length);

        // Sorted by non-decreasing position (Req 17.4).
        const positions = columns.map((c) => c.position);
        for (let i = 1; i < positions.length; i += 1) {
          expect(positions[i] >= positions[i - 1]).toBe(true);
        }

        // Every column carries all four fields with well-formed values.
        const seenIds = new Set<string>();
        for (const c of columns) {
          expect(typeof c.id).toBe('string');
          expect(c.id.length).toBeGreaterThan(0);
          expect(seenIds.has(c.id)).toBe(false); // ids are unique
          seenIds.add(c.id);

          expect(typeof c.name).toBe('string');
          expect(c.name.length).toBeGreaterThan(0);

          expect(Number.isInteger(c.position)).toBe(true);

          expect(BASE_GROUPS).toContain(c.baseGroup);

          // No extra/unknown fields leak out.
          expect(Object.keys(c).sort()).toEqual([
            'baseGroup',
            'id',
            'name',
            'position',
          ]);
        }
      }),
      { numRuns: 150 },
    );
  });
});
