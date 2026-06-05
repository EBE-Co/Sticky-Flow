// Feature: kanban-ai-agent-board, Property 10: Di chuyển công việc hợp lệ và điều kiện lỗi Column
//
// Property statement (design.md → Property 10):
//   For any Task tồn tại và Column đích tồn tại, thao tác di chuyển SHALL đặt
//   Status của Task bằng định danh Column đích và cập nhật `updatedAt`; nếu
//   Column đích không tồn tại thì SHALL từ chối, giữ nguyên Status hiện tại và
//   trả về lỗi "Column đích không tồn tại".
//
// Validates: Requirements 3.2, 3.3, 17.6, 17.8
//
// Strategy: seed the three base columns plus an arbitrary set of extra columns
// (giving a non-trivial pool of existing column ids). Create a task, then pick
// an arbitrary EXISTING target column id and assert moveTask sets status to it
// and bumps updatedAt. Separately pick an arbitrary NON-EXISTENT column id and
// assert COLUMN_NOT_FOUND with the status preserved. Also assert a non-existent
// task id rejects with TASK_NOT_FOUND. Verified across >= 100 runs.

import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { AppError, ErrorCode } from '@kanban/domain';
import {
  emptyDb,
  makeStore,
  seedBaseColumns,
  seedDefaultTags,
  userCtx,
} from './__testutil__/memoryEngine.js';

const BASE_COLUMN_IDS = ['col-todo', 'col-doing', 'col-done'];

/** A short unique token for an extra column name. */
const tokenArb = fc
  .array(fc.constantFrom(...'abcXYZ012'.split('')), {
    minLength: 0,
    maxLength: 6,
  })
  .map((c) => c.join(''));

const extraColumnsArb = fc.array(tokenArb, { minLength: 0, maxLength: 5 });

/** A column id that is guaranteed never to exist in the store. */
const ghostColumnIdArb = fc
  .string({ minLength: 1, maxLength: 12 })
  .map((s) => `ghost-col-${s.replace(/\s/g, '_')}`);

describe('moveTask — Property 10: Di chuyển công việc hợp lệ và điều kiện lỗi Column', () => {
  it('moves a task to any existing target column, setting status and bumping updatedAt', async () => {
    await fc.assert(
      fc.asyncProperty(extraColumnsArb, async (tokens) => {
        const db = emptyDb();
        seedBaseColumns(db);
        seedDefaultTags(db);
        const store = makeStore(db);

        // Create the extra columns and collect every existing column id.
        const existingIds = [...BASE_COLUMN_IDS];
        for (let i = 0; i < tokens.length; i += 1) {
          const col = await store.createColumn(
            `extra-${i}-${tokens[i]}`.slice(0, 50),
            'Doing',
            userCtx,
          );
          existingIds.push(col.id);
        }

        const created = await store.createTask({ title: 'T' }, userCtx);

        // Move to each existing target in turn (covers same-column and cross).
        let previous = created;
        for (const targetId of existingIds) {
          const moved = await store.moveTask(created.id, targetId, userCtx);
          expect(moved.status).toBe(targetId);
          if (targetId !== previous.status) {
            // A real move bumps updatedAt (Req 3.2).
            expect(moved.updatedAt).not.toBe(previous.updatedAt);
          }
          previous = moved;
        }
      }),
      { numRuns: 120 },
    );
  });

  it('rejects a non-existent target column with COLUMN_NOT_FOUND and keeps the current status', async () => {
    await fc.assert(
      fc.asyncProperty(ghostColumnIdArb, async (ghostId) => {
        const db = emptyDb();
        seedBaseColumns(db);
        seedDefaultTags(db);
        const store = makeStore(db);

        const created = await store.createTask({ title: 'T' }, userCtx);
        const statusBefore = created.status;

        const err = await store
          .moveTask(created.id, ghostId, userCtx)
          .catch((e: unknown) => e);

        expect(err).toBeInstanceOf(AppError);
        expect((err as AppError).code).toBe(ErrorCode.COLUMN_NOT_FOUND);
        // Status preserved (Req 3.3, 17.8).
        expect(db.tasks.get(created.id)?.status).toBe(statusBefore);
      }),
      { numRuns: 120 },
    );
  });

  it('rejects a non-existent task with TASK_NOT_FOUND', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.string({ minLength: 1, maxLength: 12 }),
        fc.constantFrom(...BASE_COLUMN_IDS),
        async (taskToken, targetId) => {
          const db = emptyDb();
          seedBaseColumns(db);
          seedDefaultTags(db);
          const store = makeStore(db);

          const err = await store
            .moveTask(`ghost-task-${taskToken}`, targetId, userCtx)
            .catch((e: unknown) => e);

          expect(err).toBeInstanceOf(AppError);
          expect((err as AppError).code).toBe(ErrorCode.TASK_NOT_FOUND);
        },
      ),
      { numRuns: 100 },
    );
  });
});
