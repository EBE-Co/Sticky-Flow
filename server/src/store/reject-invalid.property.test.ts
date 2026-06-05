// Feature: kanban-ai-agent-board, Property 9: Từ chối tiêu đề/nội dung không hợp lệ
//
// Property statement (design.md → Property 9):
//   For any chuỗi chỉ gồm khoảng trắng, `isValidTaskTitle`, kiểm tra tiêu đề
//   Subtask và kiểm tra nội dung Note SHALL trả về không hợp lệ và thao tác
//   tương ứng SHALL bị từ chối mà không thay đổi dữ liệu; tương tự, tiêu đề
//   Task quá 200, mô tả quá 2000, hoặc category quá 50 ký tự SHALL bị từ chối.
//
// Validates: Requirements 2.4, 2.5, 13.5, 14.2
//
// Strategy: this property has two faces — the pure domain validators and the
// TaskStore operations that gate on them. We generate:
//   * whitespace-only strings (trim to empty), and
//   * over-limit strings (title > 200, description > 2000, category > 50,
//     subtask title > 200, note content > 2000),
// and assert (a) the matching domain validator returns false, and (b) the
// corresponding TaskStore write is rejected with VALIDATION_ERROR while NO data
// is written (no task row, no subtask row, no note row, no audit entry). For
// the subtask/note cases we seed a valid task first and assert the rejection
// touches nothing beyond what the seed created. We also confirm a control valid
// input is accepted, so the validators are not vacuously rejecting everything.

import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import {
  AppError,
  ErrorCode,
  isValidTaskTitle,
  isValidSubtaskTitle,
  isValidNoteContent,
  isValidDescription,
  isValidCategory,
} from '@kanban/domain';
import {
  seededDb,
  makeStore,
  userCtx,
} from './__testkit__/taskStoreHarness.js';

/** A non-empty whitespace-only string (trims to empty). */
const whitespaceArb = fc
  .array(fc.constantFrom(' ', '\t', '\n', '\r', '\f', '\v'), {
    minLength: 1,
    maxLength: 8,
  })
  .map((cs) => cs.join(''));

/** A string strictly longer than `max` (after counting raw .length). */
function overLimitArb(max: number): fc.Arbitrary<string> {
  return fc
    .integer({ min: max + 1, max: max + 50 })
    .map((n) => 'x'.repeat(n));
}

describe('Property 9: Từ chối tiêu đề/nội dung không hợp lệ', () => {
  // --- Domain validators reject whitespace-only and over-limit inputs. ------

  it('domain validators reject whitespace-only title/subtask-title/note-content', () => {
    fc.assert(
      fc.property(whitespaceArb, (ws) => {
        expect(isValidTaskTitle(ws)).toBe(false);
        expect(isValidSubtaskTitle(ws)).toBe(false);
        expect(isValidNoteContent(ws)).toBe(false);
      }),
      { numRuns: 150 },
    );
  });

  it('domain validators reject over-limit title/description/category/note-content', () => {
    fc.assert(
      fc.property(
        overLimitArb(200),
        overLimitArb(2000),
        overLimitArb(50),
        (longTitle, longText, longCategory) => {
          expect(isValidTaskTitle(longTitle)).toBe(false);
          expect(isValidSubtaskTitle(longTitle)).toBe(false);
          expect(isValidDescription(longText)).toBe(false);
          expect(isValidNoteContent(longText)).toBe(false);
          expect(isValidCategory(longCategory)).toBe(false);
        },
      ),
      { numRuns: 150 },
    );
  });

  // --- createTask: invalid title / description / category are rejected. -----

  it('createTask rejects whitespace-only or over-limit title and writes nothing', async () => {
    const badTitleArb = fc.oneof(whitespaceArb, overLimitArb(200));
    await fc.assert(
      fc.asyncProperty(badTitleArb, async (title) => {
        const db = seededDb();
        const store = makeStore(db);

        const err = await store
          .createTask({ title }, userCtx)
          .catch((e: unknown) => e);

        expect(err).toBeInstanceOf(AppError);
        expect((err as AppError).code).toBe(ErrorCode.VALIDATION_ERROR);
        expect((err as AppError).field).toBe('title');
        expect(db.tasks.size).toBe(0);
        expect(db.changeLog).toHaveLength(0);
      }),
      { numRuns: 150 },
    );
  });

  it('createTask rejects an over-limit description (field description) and writes nothing', async () => {
    await fc.assert(
      fc.asyncProperty(overLimitArb(2000), async (description) => {
        const db = seededDb();
        const store = makeStore(db);

        const err = await store
          .createTask({ title: 'Valid', description }, userCtx)
          .catch((e: unknown) => e);

        expect((err as AppError).code).toBe(ErrorCode.VALIDATION_ERROR);
        expect((err as AppError).field).toBe('description');
        expect(db.tasks.size).toBe(0);
        expect(db.changeLog).toHaveLength(0);
      }),
      { numRuns: 100 },
    );
  });

  it('createTask rejects an over-limit category (field category) and writes nothing', async () => {
    await fc.assert(
      fc.asyncProperty(overLimitArb(50), async (category) => {
        const db = seededDb();
        const store = makeStore(db);

        const err = await store
          .createTask({ title: 'Valid', category }, userCtx)
          .catch((e: unknown) => e);

        expect((err as AppError).code).toBe(ErrorCode.VALIDATION_ERROR);
        expect((err as AppError).field).toBe('category');
        expect(db.tasks.size).toBe(0);
        expect(db.changeLog).toHaveLength(0);
      }),
      { numRuns: 100 },
    );
  });

  // --- createSubtask: invalid title is rejected, parent task untouched. -----

  it('createSubtask rejects whitespace-only or over-limit title and writes nothing', async () => {
    const badTitleArb = fc.oneof(whitespaceArb, overLimitArb(200));
    await fc.assert(
      fc.asyncProperty(badTitleArb, async (title) => {
        const db = seededDb();
        const store = makeStore(db);
        const task = await store.createTask({ title: 'Parent' }, userCtx);
        const changeLogBefore = db.changeLog.length;

        const err = await store
          .createSubtask(task.id, title, userCtx)
          .catch((e: unknown) => e);

        expect((err as AppError).code).toBe(ErrorCode.VALIDATION_ERROR);
        expect((err as AppError).field).toBe('title');
        // No subtask row written and no new audit entry.
        expect(db.subtasks.size).toBe(0);
        expect(db.changeLog).toHaveLength(changeLogBefore);
      }),
      { numRuns: 150 },
    );
  });

  // --- addNote: invalid content is rejected, parent task untouched. ---------

  it('addNote rejects whitespace-only or over-limit content and writes nothing', async () => {
    const badContentArb = fc.oneof(whitespaceArb, overLimitArb(2000));
    await fc.assert(
      fc.asyncProperty(badContentArb, async (content) => {
        const db = seededDb();
        const store = makeStore(db);
        const task = await store.createTask({ title: 'Parent' }, userCtx);
        const changeLogBefore = db.changeLog.length;

        const err = await store
          .addNote(task.id, content, userCtx)
          .catch((e: unknown) => e);

        expect((err as AppError).code).toBe(ErrorCode.VALIDATION_ERROR);
        // No note row written and no new audit entry.
        expect(db.notes).toHaveLength(0);
        expect(db.changeLog).toHaveLength(changeLogBefore);
      }),
      { numRuns: 150 },
    );
  });

  // --- Control: valid inputs are accepted (validators are not vacuous). -----

  it('accepts a representative valid title / subtask title / note content (control)', async () => {
    const db = seededDb();
    const store = makeStore(db);

    expect(isValidTaskTitle('Build login')).toBe(true);
    expect(isValidSubtaskTitle('Step 1')).toBe(true);
    expect(isValidNoteContent('Looks good')).toBe(true);

    const task = await store.createTask(
      { title: 'Build login', description: 'd', category: 'c' },
      userCtx,
    );
    expect(db.tasks.size).toBe(1);
    const sub = await store.createSubtask(task.id, 'Step 1', userCtx);
    expect(db.subtasks.get(sub.id)?.title).toBe('Step 1');
    const note = await store.addNote(task.id, 'Looks good', userCtx);
    expect(note.content).toBe('Looks good');
  });
});
