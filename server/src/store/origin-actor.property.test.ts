// Feature: kanban-ai-agent-board, Property 18: Ghi nhận Origin và Actor cho mọi thao tác làm thay đổi dữ liệu
//
// Property statement (design.md → Property 18):
//   For any thao tác làm thay đổi dữ liệu thực hiện thành công với
//   OperationContext hợp lệ, Task_Store SHALL ghi nhận Origin thuộc đúng tập
//   {"UI", "MCP"} và Actor (id + tên hiển thị) đúng bằng Actor của context; và
//   nếu context không có Actor hợp lệ thì thao tác SHALL bị từ chối mà không
//   thay đổi dữ liệu (AUTH_FAILED).
//
// Validates: Requirements 21.1, 21.2, 21.3, 21.5
//
// Strategy: generate an arbitrary VALID OperationContext (actor id/displayName
// non-blank, type user|agent, origin UI|MCP) and an arbitrary data-changing
// operation drawn from a representative set (createTask, moveTask, addNote,
// createSubtask, updateSubtaskStatus, createTag, createColumn, assignTask,
// addTagToTask, completeTask, archiveTask). Run the op on a fresh seeded store
// and assert EVERY Change_Log_Entry it appended records origin ∈ {UI, MCP}
// equal to the context's origin and actorId/actorName equal to the context's
// actor. A second property feeds arbitrary INVALID contexts (missing/blank
// actor, bad type, bad origin) and asserts the op is rejected with AUTH_FAILED
// having written nothing at all.

import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { AppError, ErrorCode } from '@kanban/domain';
import type {
  ActorType,
  OperationContext,
  Origin,
  SubtaskStatus,
} from '@kanban/domain';
import {
  type Db,
  seededDb,
  makeStore,
  seedUser,
} from './__testkit__/taskStoreHarness.js';
import type { TaskStore } from './taskStore.js';

const actorTypeArb: fc.Arbitrary<ActorType> = fc.constantFrom('user', 'agent');
const originArb: fc.Arbitrary<Origin> = fc.constantFrom('UI', 'MCP');

/** A non-blank token (non-empty after trim) for ids / display names. */
const nonBlankArb = fc
  .string({ minLength: 1, maxLength: 24 })
  .map((s) => (s.trim().length === 0 ? `x${s}` : s));

const validCtxArb: fc.Arbitrary<OperationContext> = fc.record({
  actor: fc.record({
    id: nonBlankArb,
    displayName: nonBlankArb,
    type: actorTypeArb,
  }),
  origin: originArb,
});

/**
 * The set of data-changing operations under test. Each runs against a freshly
 * seeded store + context and returns nothing; we assert on the audit log after.
 * The seed user id 'u-assignee' is available for assignTask.
 */
type Op = (store: TaskStore, db: Db, ctx: OperationContext) => Promise<void>;

const OPERATIONS: Record<string, Op> = {
  createTask: async (store, _db, ctx) => {
    await store.createTask({ title: 'T' }, ctx);
  },
  createColumn: async (store, _db, ctx) => {
    await store.createColumn('In Review', 'Doing', ctx);
  },
  createTag: async (store, _db, ctx) => {
    await store.createTag('urgent', ctx);
  },
  moveTask: async (store, _db, ctx) => {
    const t = await store.createTask({ title: 'T' }, ctx);
    await store.moveTask(t.id, 'col-doing', ctx);
  },
  completeTask: async (store, _db, ctx) => {
    const t = await store.createTask({ title: 'T' }, ctx);
    await store.completeTask(t.id, ctx);
  },
  archiveTask: async (store, _db, ctx) => {
    const t = await store.createTask({ title: 'T' }, ctx);
    await store.archiveTask(t.id, ctx);
  },
  assignTask: async (store, _db, ctx) => {
    const t = await store.createTask({ title: 'T' }, ctx);
    await store.assignTask(t.id, 'u-assignee', ctx);
  },
  createSubtask: async (store, _db, ctx) => {
    const t = await store.createTask({ title: 'T' }, ctx);
    await store.createSubtask(t.id, 'Step', ctx);
  },
  updateSubtaskStatus: async (store, _db, ctx) => {
    const t = await store.createTask({ title: 'T' }, ctx);
    const s = await store.createSubtask(t.id, 'Step', ctx);
    await store.updateSubtaskStatus(t.id, s.id, 'doing' as SubtaskStatus, ctx);
  },
  addNote: async (store, _db, ctx) => {
    const t = await store.createTask({ title: 'T' }, ctx);
    await store.addNote(t.id, 'Looks good', ctx);
  },
  addTagToTask: async (store, _db, ctx) => {
    const t = await store.createTask({ title: 'T' }, ctx);
    await store.addTagToTask(t.id, 'tag-bug', ctx);
  },
};

const opNameArb = fc.constantFrom(...Object.keys(OPERATIONS));

describe('Property 18: Ghi nhận Origin và Actor cho mọi thao tác làm thay đổi dữ liệu', () => {
  it('records every Change_Log_Entry with the context Origin and Actor', async () => {
    await fc.assert(
      fc.asyncProperty(validCtxArb, opNameArb, async (ctx, opName) => {
        const db = seededDb();
        seedUser(db, 'u-assignee', 'Bình');
        const store = makeStore(db);

        await OPERATIONS[opName](store, db, ctx);

        // At least one audit entry was written for a data-changing op.
        expect(db.changeLog.length).toBeGreaterThan(0);

        // Every entry carries the context's Origin (∈ {UI, MCP}) and Actor.
        for (const entry of db.changeLog) {
          expect(entry.origin).toBe(ctx.origin);
          expect(['UI', 'MCP']).toContain(entry.origin);
          expect(entry.actor_id).toBe(ctx.actor.id);
          expect(entry.actor_name).toBe(ctx.actor.displayName);
        }
      }),
      { numRuns: 150 },
    );
  });

  it('rejects an invalid context with AUTH_FAILED and writes nothing', async () => {
    // Invalid contexts: missing/blank actor fields, bad type, or bad origin.
    const blankArb = fc.constantFrom('', '   ', '\t', '\n');
    const invalidCtxArb: fc.Arbitrary<unknown> = fc.oneof(
      fc.constant(null),
      fc.constant(undefined),
      fc.constant({}),
      // Missing actor entirely.
      fc.record({ origin: originArb }),
      // Blank actor id.
      fc.record({
        actor: fc.record({
          id: blankArb,
          displayName: nonBlankArb,
          type: actorTypeArb,
        }),
        origin: originArb,
      }),
      // Blank display name.
      fc.record({
        actor: fc.record({
          id: nonBlankArb,
          displayName: blankArb,
          type: actorTypeArb,
        }),
        origin: originArb,
      }),
      // Invalid actor type.
      fc.record({
        actor: fc.record({
          id: nonBlankArb,
          displayName: nonBlankArb,
          type: fc.constantFrom('robot', 'admin', ''),
        }),
        origin: originArb,
      }),
      // Invalid origin.
      fc.record({
        actor: fc.record({
          id: nonBlankArb,
          displayName: nonBlankArb,
          type: actorTypeArb,
        }),
        origin: fc.constantFrom('API', 'cli', ''),
      }),
    );

    await fc.assert(
      fc.asyncProperty(invalidCtxArb, async (badCtx) => {
        const db = seededDb();
        const store = makeStore(db);

        const err = await store
          .createTask({ title: 'T' }, badCtx as OperationContext)
          .catch((e: unknown) => e);

        expect(err).toBeInstanceOf(AppError);
        expect((err as AppError).code).toBe(ErrorCode.AUTH_FAILED);
        // Nothing written: no task and no audit entry.
        expect(db.tasks.size).toBe(0);
        expect(db.changeLog).toHaveLength(0);
      }),
      { numRuns: 150 },
    );
  });
});
