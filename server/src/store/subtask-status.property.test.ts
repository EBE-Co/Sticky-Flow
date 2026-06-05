// Feature: kanban-ai-agent-board, Property 15: Cập nhật trạng thái Subtask chỉ theo lệnh của Actor
//
// Property statement (design.md → Property 15):
//   For any Task có Subtask và một dãy lệnh cập nhật trạng thái với giá trị
//   thuộc tập hợp lệ {not done, doing, waiting for input, done, disabled},
//   Subtask_Status sau cùng SHALL bằng đúng giá trị của lệnh hợp lệ cuối cùng
//   đặt cho nó (hoặc 'not done' nếu chưa có lệnh nào); Task_Store SHALL KHÔNG
//   tự ý thay đổi trạng thái khi không có lệnh; và một giá trị ngoài tập hợp lệ
//   SHALL bị từ chối, giữ nguyên trạng thái hiện tại.
//
// Validates: Requirements 14.4, 14.5, 14.6, 14.7, 14.10, 14.11
//
// Strategy: create a Task with N (1..4) subtasks, then drive an arbitrary
// sequence of updateSubtaskStatus commands. Each command targets one of the
// existing subtasks with a VALID status drawn from the 5-element set. We track
// an independent expectation map (last valid command per subtask, defaulting to
// 'not done') and assert, after every command and at the end, that the store's
// state equals the expectation — proving the final status equals the LAST valid
// command and that no subtask is auto-changed without a command of its own.
// A separate property feeds INVALID statuses and asserts each is rejected with
// VALIDATION_ERROR (field 'status') leaving the current status untouched.

import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { AppError, ErrorCode } from '@kanban/domain';
import type { SubtaskStatus } from '@kanban/domain';
import {
  seededDb,
  makeStore,
  userCtx,
} from './__testkit__/taskStoreHarness.js';

const VALID_STATUSES: readonly SubtaskStatus[] = [
  'not done',
  'doing',
  'waiting for input',
  'done',
  'disabled',
];

/** Invalid Subtask_Status values (outside the valid 5-element set). */
const INVALID_STATUSES = [
  'paused',
  'NOT DONE',
  'Done',
  'in progress',
  '',
  ' done ',
  'blocked',
  'todo',
];

describe('updateSubtaskStatus — Property 15: Cập nhật trạng thái Subtask chỉ theo lệnh của Actor', () => {
  it('final status of each subtask equals the last valid command applied (default not done); no auto-change', async () => {
    await fc.assert(
      fc.asyncProperty(
        // Number of subtasks the task starts with.
        fc.integer({ min: 1, max: 4 }),
        // A sequence of (subtaskIndex, status) commands.
        fc.array(
          fc.record({
            index: fc.nat(),
            status: fc.constantFrom(...VALID_STATUSES),
          }),
          { minLength: 0, maxLength: 20 },
        ),
        async (subtaskCount, rawCommands) => {
          const db = seededDb();
          const store = makeStore(db);

          const created = await store.createTask({ title: 'T' }, userCtx);
          const subtaskIds: string[] = [];
          for (let i = 0; i < subtaskCount; i += 1) {
            const sub = await store.createSubtask(
              created.id,
              `Step ${i}`,
              userCtx,
            );
            subtaskIds.push(sub.id);
          }

          // Independent expectation: default 'not done', no command yet.
          const expected = new Map<string, SubtaskStatus>(
            subtaskIds.map((id) => [id, 'not done' as SubtaskStatus]),
          );

          // No command applied yet ⇒ store must already reflect the defaults
          // (the store never auto-changes a status — Req 14.5, 14.6).
          for (const id of subtaskIds) {
            expect(db.subtasks.get(id)?.status).toBe('not done');
          }

          for (const cmd of rawCommands) {
            const targetId = subtaskIds[cmd.index % subtaskIds.length];

            const task = await store.updateSubtaskStatus(
              created.id,
              targetId,
              cmd.status,
              userCtx,
            );
            expected.set(targetId, cmd.status);

            // After each valid command, EVERY subtask equals its expectation:
            // the commanded one changed, the others kept their last value.
            for (const id of subtaskIds) {
              const want = expected.get(id);
              expect(db.subtasks.get(id)?.status).toBe(want);
              expect(
                task.subtasks.find((s) => s.id === id)?.status,
              ).toBe(want);
            }
          }

          // Final state equals the last-valid-command expectation throughout.
          for (const id of subtaskIds) {
            expect(db.subtasks.get(id)?.status).toBe(expected.get(id));
          }
        },
      ),
      { numRuns: 150 },
    );
  });

  it('rejects a value outside the valid set with VALIDATION_ERROR, leaving the current status unchanged', async () => {
    await fc.assert(
      fc.asyncProperty(
        // Establish an arbitrary CURRENT valid status first.
        fc.constantFrom(...VALID_STATUSES),
        fc.constantFrom(...INVALID_STATUSES),
        async (currentStatus, invalidStatus) => {
          const db = seededDb();
          const store = makeStore(db);

          const created = await store.createTask({ title: 'T' }, userCtx);
          const sub = await store.createSubtask(created.id, 'Step', userCtx);
          // Move it to an arbitrary valid current status.
          await store.updateSubtaskStatus(
            created.id,
            sub.id,
            currentStatus,
            userCtx,
          );
          const changeLogBefore = db.changeLog.length;

          const err = await store
            .updateSubtaskStatus(
              created.id,
              sub.id,
              invalidStatus as SubtaskStatus,
              userCtx,
            )
            .catch((e: unknown) => e);

          expect(err).toBeInstanceOf(AppError);
          expect((err as AppError).code).toBe(ErrorCode.VALIDATION_ERROR);
          expect((err as AppError).field).toBe('status');
          // Current status unchanged and nothing was appended to the audit log.
          expect(db.subtasks.get(sub.id)?.status).toBe(currentStatus);
          expect(db.changeLog).toHaveLength(changeLogBefore);
        },
      ),
      { numRuns: 150 },
    );
  });
});
