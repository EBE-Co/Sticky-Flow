// Feature: kanban-ai-agent-board, Property 13: Idempotence của di chuyển về cùng cột
//
// Property statement (design.md → Property 13):
//   For any Task tồn tại, gọi thao tác di chuyển với Column đích bằng đúng
//   Column hiện tại của Task SHALL giữ nguyên Status và mọi thuộc tính khác, và
//   trả về kết quả thành công kèm trạng thái hiện tại.
//
// Validates: Requirements 3.7, 10.3
//
// Strategy: create a task, then move it to an arbitrary EXISTING column so its
// "current column" is varied across runs. Snapshot the full task. Then call
// moveTask with the task's CURRENT column id (a no-op move) one or more times
// and assert the returned Task deep-equals the snapshot every time — status,
// updatedAt and every other field unchanged. We also assert the persisted row
// is byte-for-byte unchanged. Verified across >= 100 runs.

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

const BASE_COLUMN_IDS = ['col-todo', 'col-doing', 'col-done'];

describe('moveTask — Property 13: Idempotence của di chuyển về cùng cột', () => {
  it('moving to the current column leaves status and every field (incl. updatedAt) unchanged', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...BASE_COLUMN_IDS),
        fc.integer({ min: 1, max: 4 }),
        async (currentColumnId, repeats) => {
          const db = emptyDb();
          seedBaseColumns(db);
          seedDefaultTags(db);
          const emitter = makeEmitter();
          const store = makeStore(db, emitter);

          const created = await store.createTask(
            { title: 'T', description: 'd', category: 'c' },
            userCtx,
          );
          // Establish an arbitrary current column for the task.
          const positioned = await store.moveTask(
            created.id,
            currentColumnId,
            userCtx,
          );

          // Snapshot full state + persisted row + audit length after setup.
          const snapshot = structuredClone(positioned);
          const rowBefore = structuredClone(db.tasks.get(created.id));
          const changeLogBefore = db.changeLog.length;
          emitter.events.length = 0;

          // No-op move(s) to the same column.
          for (let i = 0; i < repeats; i += 1) {
            const result = await store.moveTask(
              created.id,
              currentColumnId,
              userCtx,
            );
            // Returns success with the current, unchanged state (Req 3.7, 10.3).
            expect(result).toEqual(snapshot);
            expect(result.status).toBe(currentColumnId);
          }

          // Persisted row untouched; no new audit entry; no Sync event.
          expect(db.tasks.get(created.id)).toEqual(rowBefore);
          expect(db.changeLog).toHaveLength(changeLogBefore);
          expect(emitter.events).toHaveLength(0);
        },
      ),
      { numRuns: 120 },
    );
  });
});
