// Feature: kanban-ai-agent-board, Property 19: Audit log đầy đủ và chỉ-thêm-mới (append-only)
//
// Property statement (design.md → Property 19):
//   For any dãy thao tác làm thay đổi dữ liệu thành công trên một Task, mỗi
//   thao tác SHALL ghi thêm đúng một (hoặc đúng số) Change_Log_Entry và những
//   bản ghi trước đó SHALL KHÔNG bị sửa hay xóa bởi thao tác sau (append-only:
//   tiền tố các bản ghi cũ ổn định), getChangeLog SHALL trả về theo thứ tự mới
//   nhất trước, và mỗi bản ghi có đủ trường (id, entityType, entityId,
//   operationType, actor, origin, createdAt).
//
// Validates: Requirements 22.1, 22.2, 22.3
//
// Strategy: run an arbitrary sequence of successful data-changing operations on
// a single Task while maintaining an independent MODEL of the Task's state
// (status, archived, subtask ids, linked tags). For each operation the model
// predicts the EXACT number of audit rows appended — 1 for an effective change,
// 0 for an idempotent no-op (same-column move, complete-when-done,
// archive-when-archived, re-add of a present tag). After every step we assert:
//   (append-only)   the prefix of all previously-recorded entries is byte-for-
//                   byte unchanged (earlier rows never mutated or removed);
//   (exact count)   db.changeLog grew by exactly the predicted delta;
//   (newest-first)  getChangeLog(taskId) is ordered by createdAt descending;
//   (completeness)  every returned entry has all required fields and is scoped
//                   to this Task (entityType 'task', entityId = taskId).

import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import type { SubtaskStatus } from '@kanban/domain';
import {
  type Db,
  seededDb,
  makeStore,
  seedUser,
  userCtx,
  BASE_COLUMN_IDS,
} from './__testkit__/taskStoreHarness.js';
import type { TaskStore } from './taskStore.js';

const TAG_IDS = ['tag-bug', 'tag-feature'] as const;
const DONE_COLUMN = 'col-done';

type Operation =
  | { kind: 'addNote' }
  | { kind: 'createSubtask' }
  | { kind: 'updateSubtask'; status: SubtaskStatus }
  | { kind: 'move'; target: string }
  | { kind: 'complete' }
  | { kind: 'archive' }
  | { kind: 'assign'; userId: string | null }
  | { kind: 'addTag'; tagId: string }
  | { kind: 'removeTag'; tagId: string };

const operationArb: fc.Arbitrary<Operation> = fc.oneof(
  fc.constant<Operation>({ kind: 'addNote' }),
  fc.constant<Operation>({ kind: 'createSubtask' }),
  fc
    .constantFrom<SubtaskStatus>('not done', 'doing', 'waiting for input', 'done', 'disabled')
    .map((status): Operation => ({ kind: 'updateSubtask', status })),
  fc.constantFrom(...BASE_COLUMN_IDS).map((target): Operation => ({ kind: 'move', target })),
  fc.constant<Operation>({ kind: 'complete' }),
  fc.constant<Operation>({ kind: 'archive' }),
  fc.constantFrom('u-assignee', null).map((userId): Operation => ({ kind: 'assign', userId })),
  fc.constantFrom(...TAG_IDS).map((tagId): Operation => ({ kind: 'addTag', tagId })),
  fc.constantFrom(...TAG_IDS).map((tagId): Operation => ({ kind: 'removeTag', tagId })),
);

/** Mutable model of the Task used to predict audit deltas. */
interface Model {
  status: string;
  archived: boolean;
  subtaskIds: string[];
  tags: Set<string>;
}

const REQUIRED_OP_TYPES = new Set([
  'create',
  'move',
  'complete',
  'archive',
  'assign',
  'tag_add',
  'tag_remove',
]);

/**
 * Executes one operation and returns how many audit rows it should have
 * appended (the model is mutated to reflect the new state). Returns 0 for
 * operations skipped because their precondition is unmet (kept out of the
 * applied sequence so the count stays exact).
 */
async function applyOp(
  store: TaskStore,
  taskId: string,
  model: Model,
  op: Operation,
): Promise<number> {
  switch (op.kind) {
    case 'addNote':
      await store.addNote(taskId, 'a note', userCtx);
      return 1; // note/create — always appends exactly one.
    case 'createSubtask': {
      const sub = await store.createSubtask(taskId, 'step', userCtx);
      model.subtaskIds.push(sub.id);
      return 1; // subtask/create.
    }
    case 'updateSubtask': {
      if (model.subtaskIds.length === 0) return 0; // skip: nothing to update.
      const id = model.subtaskIds[model.subtaskIds.length - 1];
      await store.updateSubtaskStatus(taskId, id, op.status, userCtx);
      return 1; // subtask/status — recorded unconditionally.
    }
    case 'move': {
      const willChange = model.status !== op.target;
      await store.moveTask(taskId, op.target, userCtx);
      if (willChange) {
        model.status = op.target;
        return 1;
      }
      return 0; // idempotent same-column move (Req 10.3): no entry.
    }
    case 'complete': {
      const willChange = model.status !== DONE_COLUMN;
      await store.completeTask(taskId, userCtx);
      if (willChange) {
        model.status = DONE_COLUMN;
        return 1;
      }
      return 0; // already done (Req 10.2): no entry.
    }
    case 'archive': {
      const willChange = !model.archived;
      await store.archiveTask(taskId, userCtx);
      if (willChange) {
        model.archived = true;
        return 1;
      }
      return 0; // already archived (Req 10.1): no entry.
    }
    case 'assign':
      await store.assignTask(taskId, op.userId, userCtx);
      return 1; // assign — recorded unconditionally.
    case 'addTag': {
      const present = model.tags.has(op.tagId);
      await store.addTagToTask(taskId, op.tagId, userCtx);
      if (!present) {
        model.tags.add(op.tagId);
        return 1;
      }
      return 0; // idempotent re-add (Req 23.6): no entry.
    }
    case 'removeTag':
      await store.removeTagFromTask(taskId, op.tagId, userCtx);
      model.tags.delete(op.tagId);
      return 1; // tag_remove — recorded unconditionally.
  }
}

function setupStore(): { db: Db; store: TaskStore } {
  const db = seededDb();
  seedUser(db, 'u-assignee', 'Bình');
  const store = makeStore(db);
  return { db, store };
}

describe('Audit log — Property 19: Audit log đầy đủ và chỉ-thêm-mới (append-only)', () => {
  it('appends the exact number of rows, keeps earlier rows stable, and reads newest-first with full fields', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(operationArb, { minLength: 1, maxLength: 25 }),
        async (operations) => {
          const { db, store } = setupStore();

          const created = await store.createTask({ title: 'T' }, userCtx);
          const model: Model = {
            status: created.status,
            archived: created.archived,
            subtaskIds: [],
            tags: new Set(),
          };

          // createTask itself recorded exactly one task/create entry.
          expect(db.changeLog).toHaveLength(1);

          for (const op of operations) {
            // Snapshot the entire current log to prove append-only stability.
            const before = structuredClone(db.changeLog);

            const delta = await applyOp(store, created.id, model, op);

            // (exact count) the log grew by exactly the predicted delta.
            expect(db.changeLog).toHaveLength(before.length + delta);

            // (append-only) every previously-recorded row is byte-for-byte
            // unchanged — earlier entries are neither modified nor removed.
            expect(db.changeLog.slice(0, before.length)).toEqual(before);
          }

          // (newest-first) getChangeLog returns this Task's entries ordered by
          // createdAt descending, each complete and scoped to the Task.
          const log = await store.getChangeLog(created.id);
          expect(log.length).toBeGreaterThan(0);
          for (let i = 1; i < log.length; i += 1) {
            expect(log[i - 1].createdAt >= log[i].createdAt).toBe(true);
          }
          for (const entry of log) {
            expect(typeof entry.id).toBe('string');
            expect(entry.id.length).toBeGreaterThan(0);
            expect(entry.entityType).toBe('task');
            expect(entry.entityId).toBe(created.id);
            expect(REQUIRED_OP_TYPES.has(entry.operationType)).toBe(true);
            expect(typeof entry.actorId).toBe('string');
            expect(entry.actorId.length).toBeGreaterThan(0);
            expect(typeof entry.actorName).toBe('string');
            expect(entry.actorName.length).toBeGreaterThan(0);
            expect(['UI', 'MCP']).toContain(entry.origin);
            // createdAt: ISO-8601 second precision (Req 22.1).
            expect(entry.createdAt).toMatch(
              /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/,
            );
          }

          // getChangeLog is exactly the task-scoped entries, newest-first.
          const taskScoped = db.changeLog.filter(
            (e) => e.entity_type === 'task' && e.entity_id === created.id,
          );
          expect(log).toHaveLength(taskScoped.length);
        },
      ),
      { numRuns: 150 },
    );
  });
});
