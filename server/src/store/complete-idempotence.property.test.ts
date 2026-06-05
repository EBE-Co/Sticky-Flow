// Feature: kanban-ai-agent-board, Property 11: Idempotence của hoàn thành công việc
//
// Property statement (design.md → Property 11):
//   For any Task tồn tại, gọi thao tác đánh dấu hoàn thành SHALL đặt Status
//   thành "Done"; và gọi lại thao tác này trên một Task đã ở "Done" SHALL giữ
//   nguyên Status "Done", không thay đổi bất kỳ thuộc tính nào khác (kể cả
//   `updatedAt`), và trả về kết quả thành công kèm trạng thái hiện tại.
//
// Validates: Requirements 4.1, 4.2, 4.4, 10.2
//
// Strategy: create a task, optionally move it to an arbitrary starting column
// (To Do / Doing / a non-Done column) so the first completeTask exercises a
// real transition across runs. Assert the first call sets Status to the base
// "Done" column. Then call completeTask one or more additional times and assert
// the returned Task deep-equals the post-first-completion snapshot every time
// (status stays "Done", updatedAt and all other fields unchanged), the
// persisted row is unchanged, and no further audit entry / Sync event is
// produced. Verified across >= 100 runs.

import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import {
  emptyDb,
  makeStore,
  makeEmitter,
  seedBaseColumns,
  seedDefaultTags,
  userCtx,
} from './__testutil__/memoryEngine.js';

const DONE_COLUMN_ID = 'col-done';
/** Non-Done starting columns to vary the first (real) completion. */
const START_COLUMN_IDS = ['col-todo', 'col-doing'];

describe('completeTask — Property 11: Idempotence của hoàn thành công việc', () => {
  it('sets status to Done, then repeated completes leave every field (incl. updatedAt) unchanged', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...START_COLUMN_IDS),
        fc.integer({ min: 1, max: 4 }),
        async (startColumnId, extraCalls) => {
          const db = emptyDb();
          seedBaseColumns(db);
          seedDefaultTags(db);
          const emitter = makeEmitter();
          const store = makeStore(db, emitter);

          const created = await store.createTask({ title: 'T' }, userCtx);
          if (startColumnId !== created.status) {
            await store.moveTask(created.id, startColumnId, userCtx);
          }

          // First completion: a real transition to "Done" (Req 4.1).
          const completed = await store.completeTask(created.id, userCtx);
          expect(completed.status).toBe(DONE_COLUMN_ID);

          // Snapshot post-completion state, persisted row, audit length, events.
          const snapshot = structuredClone(completed);
          const rowBefore = structuredClone(db.tasks.get(created.id));
          const changeLogBefore = db.changeLog.length;
          emitter.events.length = 0;

          // Repeated completes are no-ops (Req 4.4, 10.2).
          for (let i = 0; i < extraCalls; i += 1) {
            const again = await store.completeTask(created.id, userCtx);
            expect(again).toEqual(snapshot);
            expect(again.status).toBe(DONE_COLUMN_ID);
          }

          expect(db.tasks.get(created.id)).toEqual(rowBefore);
          expect(db.changeLog).toHaveLength(changeLogBefore);
          expect(emitter.events).toHaveLength(0);
        },
      ),
      { numRuns: 120 },
    );
  });
});
