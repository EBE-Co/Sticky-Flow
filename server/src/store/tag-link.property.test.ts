// Feature: kanban-ai-agent-board, Property 17: Gán/gỡ Tag — round-trip và idempotence
//
// Property statement (design.md → Property 17):
//   For any Task tồn tại và Tag tồn tại, gán Tag vào Task chưa có Tag đó SHALL
//   thêm đúng Tag vào danh sách tags (cập nhật updatedAt); gán lại cùng Tag
//   SHALL giữ nguyên danh sách tags không phát sinh bản sao và trả về thành
//   công; và gán rồi gỡ cùng Tag SHALL khôi phục danh sách tags về trạng thái
//   không chứa Tag đó.
//
// Validates: Requirements 23.5, 23.6, 23.7
//
// Strategy: seed a Task with an arbitrary INITIAL set of tags, then exercise an
// arbitrary tag id and assert three behaviours over many runs:
//   (1) add-when-absent: addTagToTask adds exactly that tag (set = before ∪
//       {tag}), no duplicates, and bumps updatedAt (Req 23.5).
//   (2) idempotent re-add: a second addTagToTask leaves the tag list unchanged
//       (no duplicate), returns success, and does NOT bump updatedAt (Req 23.6).
//   (3) add-then-remove round-trip: after add then remove, the tag list no
//       longer contains the tag, and the SET of tags equals the original set
//       minus the tag (Req 23.7).

import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import {
  seededDb,
  makeStore,
  makeEmitter,
  userCtx,
} from './__testkit__/taskStoreHarness.js';

/** All tag ids available in a freshly seeded DB (the two defaults). */
const ALL_TAG_IDS = ['tag-bug', 'tag-feature'] as const;

/** An arbitrary subset of the seeded tag ids to pre-link onto the task. */
const initialTagsArb = fc
  .subarray([...ALL_TAG_IDS], { minLength: 0, maxLength: ALL_TAG_IDS.length });

const targetTagArb = fc.constantFrom(...ALL_TAG_IDS);

describe('addTagToTask / removeTagFromTask — Property 17: Gán/gỡ Tag — round-trip và idempotence', () => {
  it('add-when-absent adds exactly the tag (no duplicate) and bumps updatedAt', async () => {
    await fc.assert(
      fc.asyncProperty(initialTagsArb, targetTagArb, async (initial, tagId) => {
        const db = seededDb();
        const emitter = makeEmitter();
        const store = makeStore(db, emitter);

        const created = await store.createTask({ title: 'T' }, userCtx);
        for (const t of initial) {
          await store.addTagToTask(created.id, t, userCtx);
        }

        // Snapshot a clean baseline (tags + updatedAt) via a no-op move.
        const baseline = await store.moveTask(created.id, created.status, userCtx);
        const beforeIds = new Set(baseline.tags.map((t) => t.id));

        const result = await store.addTagToTask(created.id, tagId, userCtx);
        const afterIds = result.tags.map((t) => t.id);

        // No duplicates ever.
        expect(new Set(afterIds).size).toBe(afterIds.length);

        if (beforeIds.has(tagId)) {
          // Already present ⇒ idempotent: set unchanged, updatedAt unchanged.
          expect(new Set(afterIds)).toEqual(beforeIds);
          expect(result.updatedAt).toBe(baseline.updatedAt);
        } else {
          // Absent ⇒ added exactly, set grew by just this tag, updatedAt bumped.
          expect(new Set(afterIds)).toEqual(new Set([...beforeIds, tagId]));
          expect(afterIds).toContain(tagId);
          expect(result.updatedAt).not.toBe(baseline.updatedAt);
        }
      }),
      { numRuns: 150 },
    );
  });

  it('re-adding the same tag is idempotent: list unchanged, no duplicate, no updatedAt bump', async () => {
    await fc.assert(
      fc.asyncProperty(initialTagsArb, targetTagArb, async (initial, tagId) => {
        const db = seededDb();
        const emitter = makeEmitter();
        const store = makeStore(db, emitter);

        const created = await store.createTask({ title: 'T' }, userCtx);
        for (const t of initial) {
          await store.addTagToTask(created.id, t, userCtx);
        }

        // Ensure the tag is present (first add may or may not bump).
        const afterFirst = await store.addTagToTask(created.id, tagId, userCtx);
        const idsAfterFirst = afterFirst.tags.map((t) => t.id).sort();
        emitter.events.length = 0;

        const afterSecond = await store.addTagToTask(created.id, tagId, userCtx);
        const idsAfterSecond = afterSecond.tags.map((t) => t.id).sort();

        // No duplicate row in the link table for this tag.
        expect(
          db.taskTags.filter(
            (tt) => tt.task_id === created.id && tt.tag_id === tagId,
          ),
        ).toHaveLength(1);
        // Tag list unchanged and updatedAt not bumped, no event emitted.
        expect(idsAfterSecond).toEqual(idsAfterFirst);
        expect(afterSecond.updatedAt).toBe(afterFirst.updatedAt);
        expect(emitter.events).toHaveLength(0);
      }),
      { numRuns: 150 },
    );
  });

  it('add-then-remove restores the tag list to not containing the tag', async () => {
    await fc.assert(
      fc.asyncProperty(initialTagsArb, targetTagArb, async (initial, tagId) => {
        const db = seededDb();
        const store = makeStore(db);

        const created = await store.createTask({ title: 'T' }, userCtx);
        for (const t of initial) {
          await store.addTagToTask(created.id, t, userCtx);
        }
        const baseline = await store.moveTask(created.id, created.status, userCtx);
        const beforeIds = new Set(baseline.tags.map((t) => t.id));

        await store.addTagToTask(created.id, tagId, userCtx);
        const afterRemove = await store.removeTagFromTask(
          created.id,
          tagId,
          userCtx,
        );
        const afterIds = afterRemove.tags.map((t) => t.id);

        // The tag is absent after add-then-remove (round-trip), regardless of
        // whether it was present initially.
        expect(afterIds).not.toContain(tagId);
        // The resulting set equals the original set minus the tag.
        const expected = new Set(beforeIds);
        expected.delete(tagId);
        expect(new Set(afterIds)).toEqual(expected);
        // No stray link rows for this tag remain.
        expect(
          db.taskTags.filter(
            (tt) => tt.task_id === created.id && tt.tag_id === tagId,
          ),
        ).toHaveLength(0);
      }),
      { numRuns: 150 },
    );
  });
});
