// Feature: kanban-ai-agent-board, Property 12: Idempotence của lưu trữ công việc
//
// Property statement (design.md → Property 12):
//   For any Task tồn tại, gọi thao tác lưu trữ SHALL đặt `archived=true` và bảo
//   toàn mọi trường khác (ngoại trừ `archived` và `updatedAt`); gọi lại trên
//   một Task đã `archived=true` SHALL giữ nguyên `archived=true`, không thay đổi
//   thuộc tính nào khác (kể cả `updatedAt`), và trả về kết quả thành công kèm
//   trạng thái hiện tại.
//
// Validates: Requirements 5.1, 5.5, 10.1
//
// Strategy: create a task with arbitrary description/category/title, optionally
// move it so its status varies across runs. Snapshot the pre-archive state.
// The first archiveTask must set archived=true while preserving every other
// field except archived/updatedAt (title, description, category, status,
// creator, assignee, createdAt, subtasks, notes, tags all unchanged). Then call
// archiveTask one or more additional times and assert the returned Task
// deep-equals the post-first-archive snapshot every time (incl. updatedAt), the
// persisted row is unchanged, and no further audit entry / Sync event occurs.
// Verified across >= 100 runs.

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

const COLUMN_IDS = ['col-todo', 'col-doing', 'col-done'];

const shortTextArb = fc.string({ minLength: 0, maxLength: 30 });

describe('archiveTask — Property 12: Idempotence của lưu trữ công việc', () => {
  it('sets archived=true preserving other fields, then repeated archives leave every field (incl. updatedAt) unchanged', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          title: fc
            .string({ minLength: 1, maxLength: 40 })
            .map((s) => s.replace(/\s/g, '.'))
            .filter((s) => s.trim().length >= 1),
          description: shortTextArb,
          category: shortTextArb,
          startColumn: fc.constantFrom(...COLUMN_IDS),
          extraCalls: fc.integer({ min: 1, max: 4 }),
        }),
        async ({ title, description, category, startColumn, extraCalls }) => {
          const db = emptyDb();
          seedBaseColumns(db);
          seedDefaultTags(db);
          const emitter = makeEmitter();
          const store = makeStore(db, emitter);

          const created = await store.createTask(
            { title, description, category },
            userCtx,
          );
          const positioned =
            startColumn === created.status
              ? created
              : await store.moveTask(created.id, startColumn, userCtx);

          expect(positioned.archived).toBe(false);

          // First archive: a real transition (Req 5.1, 5.5).
          const archived = await store.archiveTask(created.id, userCtx);
          expect(archived.archived).toBe(true);

          // Every non-archived/updatedAt field is preserved.
          expect(archived.title).toBe(positioned.title);
          expect(archived.description).toBe(positioned.description);
          expect(archived.category).toBe(positioned.category);
          expect(archived.status).toBe(positioned.status);
          expect(archived.creator).toEqual(positioned.creator);
          expect(archived.assignee).toEqual(positioned.assignee);
          expect(archived.createdAt).toBe(positioned.createdAt);
          expect(archived.subtasks).toEqual(positioned.subtasks);
          expect(archived.notes).toEqual(positioned.notes);
          expect(archived.tags).toEqual(positioned.tags);

          // Snapshot post-archive state, persisted row, audit length, events.
          const snapshot = structuredClone(archived);
          const rowBefore = structuredClone(db.tasks.get(created.id));
          const changeLogBefore = db.changeLog.length;
          emitter.events.length = 0;

          // Repeated archives are no-ops (Req 10.1).
          for (let i = 0; i < extraCalls; i += 1) {
            const again = await store.archiveTask(created.id, userCtx);
            expect(again).toEqual(snapshot);
            expect(again.archived).toBe(true);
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
