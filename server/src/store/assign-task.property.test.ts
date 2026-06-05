// Feature: kanban-ai-agent-board, Property 14: Gán và gỡ người phụ trách
//
// Property statement (design.md → Property 14):
//   For any Task tồn tại, gán với một định danh người dùng tồn tại SHALL lưu
//   đúng id và tên hiển thị của người phụ trách và cập nhật `updatedAt`; gán với
//   định danh người dùng không tồn tại SHALL bị từ chối và giữ nguyên người phụ
//   trách hiện tại; sau khi gỡ người phụ trách, trường assignee của Task SHALL
//   bằng null.
//
// Validates: Requirements 6.1, 6.3, 6.5
//
// Strategy: seed an arbitrary pool of users into the in-memory engine. For an
// existing task, assign an arbitrary EXISTING user and assert the stored
// assignee equals { id, displayName } and updatedAt is bumped. Assign a
// guaranteed NON-EXISTENT user id and assert USER_NOT_FOUND with the current
// assignee preserved. Finally, assign-then-unassign (null) and assert the
// assignee ends up null. Verified across >= 100 runs.

import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { AppError, ErrorCode } from '@kanban/domain';
import {
  emptyDb,
  makeStore,
  seedBaseColumns,
  seedDefaultTags,
  seedUser,
  userCtx,
  type Db,
} from './__testutil__/memoryEngine.js';

/** A small pool of users (id + display name) seeded into the engine. */
const usersArb = fc
  .uniqueArray(
    fc.record({
      id: fc
        .string({ minLength: 1, maxLength: 10 })
        .map((s) => `u-${s.replace(/\s/g, '_')}`),
      displayName: fc
        .string({ minLength: 1, maxLength: 30 })
        .filter((s) => s.trim().length > 0),
    }),
    { minLength: 1, maxLength: 5, selector: (u) => u.id },
  );

/** A user id guaranteed not to be in the seeded pool. */
const ghostUserIdArb = fc
  .string({ minLength: 1, maxLength: 12 })
  .map((s) => `ghost-user-${s.replace(/\s/g, '_')}`);

function freshDb(users: { id: string; displayName: string }[]): Db {
  const db = emptyDb();
  seedBaseColumns(db);
  seedDefaultTags(db);
  for (const u of users) {
    seedUser(db, u.id, u.displayName);
  }
  return db;
}

describe('assignTask — Property 14: Gán và gỡ người phụ trách', () => {
  it('assigns an existing user (id + displayName) and bumps updatedAt', async () => {
    await fc.assert(
      fc.asyncProperty(usersArb, fc.nat(), async (users, pick) => {
        const db = freshDb(users);
        const store = makeStore(db);
        const user = users[pick % users.length];

        const created = await store.createTask({ title: 'T' }, userCtx);
        const assigned = await store.assignTask(created.id, user.id, userCtx);

        expect(assigned.assignee).toEqual({
          id: user.id,
          displayName: user.displayName,
        });
        // updatedAt is bumped on a successful assignment (Req 6.1).
        expect(assigned.updatedAt).not.toBe(created.updatedAt);
        // Persisted scalars match.
        expect(db.tasks.get(created.id)?.assignee_id).toBe(user.id);
        expect(db.tasks.get(created.id)?.assignee_name).toBe(user.displayName);
      }),
      { numRuns: 120 },
    );
  });

  it('rejects a non-existent user with USER_NOT_FOUND and keeps the current assignee', async () => {
    await fc.assert(
      fc.asyncProperty(
        usersArb,
        fc.nat(),
        ghostUserIdArb,
        async (users, pick, ghostId) => {
          const db = freshDb(users);
          const store = makeStore(db);
          const user = users[pick % users.length];

          // Start with an existing assignee.
          const created = await store.createTask(
            { title: 'T', assigneeId: user.id },
            userCtx,
          );

          const err = await store
            .assignTask(created.id, ghostId, userCtx)
            .catch((e: unknown) => e);

          expect(err).toBeInstanceOf(AppError);
          expect((err as AppError).code).toBe(ErrorCode.USER_NOT_FOUND);
          // Current assignee preserved (Req 6.3).
          expect(db.tasks.get(created.id)?.assignee_id).toBe(user.id);
          expect(db.tasks.get(created.id)?.assignee_name).toBe(
            user.displayName,
          );
        },
      ),
      { numRuns: 120 },
    );
  });

  it('assign then unassign (null) leaves the assignee null', async () => {
    await fc.assert(
      fc.asyncProperty(usersArb, fc.nat(), async (users, pick) => {
        const db = freshDb(users);
        const store = makeStore(db);
        const user = users[pick % users.length];

        const created = await store.createTask({ title: 'T' }, userCtx);
        await store.assignTask(created.id, user.id, userCtx);

        const cleared = await store.assignTask(created.id, null, userCtx);

        // assignee becomes null after unassign (Req 6.5).
        expect(cleared.assignee).toBeNull();
        expect(db.tasks.get(created.id)?.assignee_id ?? null).toBeNull();
      }),
      { numRuns: 120 },
    );
  });
});
