// Feature: kanban-ai-agent-board, Property 8: Tạo Task với mặc định đúng và Creator = Actor
//
// Property statement (design.md → Property 8):
//   For any tiêu đề hợp lệ (1..200 ký tự sau trim) và OperationContext bất kỳ,
//   `createTask` SHALL tạo Task có id duy nhất, Status mặc định là Column cơ sở
//   "To Do", `archived=false`, Creator bằng Actor của context, `createdAt` bằng
//   `updatedAt`, và các trường tùy chọn không cung cấp được đặt mặc định
//   (description='', category='', assignee=null).
//
// Validates: Requirements 2.1, 2.2, 2.3, 2.7, 21.4
//
// Strategy: generate arbitrary valid titles (1..200 chars after trim, padded
// with surrounding whitespace to exercise the trim path) and arbitrary
// OperationContexts (user/agent actors with arbitrary id + display name, origin
// "UI" or "MCP"). For each generated case we issue MULTIPLE createTask calls on
// one store to assert ids are unique ACROSS creates, and check every documented
// default + Creator = Actor invariant on each created Task. Verified across
// >= 100 runs.

import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import type { ActorType, OperationContext, Origin } from '@kanban/domain';
import {
  emptyDb,
  makeStore,
  seedBaseColumns,
  seedDefaultTags,
} from './__testutil__/memoryEngine.js';

/** The base "To Do" column id (default Status of a new Task, Req 2.1). */
const TODO_COLUMN_ID = 'col-todo';

/** Whitespace fragment used to pad titles so the trim path is exercised. */
const wsArb = fc
  .array(fc.constantFrom(' ', '\t', '\n'), { minLength: 0, maxLength: 3 })
  .map((c) => c.join(''));

/** A valid title core: 1..200 visible chars after trim. */
const titleCoreArb = fc
  .string({ minLength: 1, maxLength: 200 })
  .map((s) => s.replace(/\s/g, '.')) // keep it non-whitespace so trim keeps 1..200
  .filter((s) => s.trim().length >= 1 && s.trim().length <= 200);

/** A valid title, optionally padded with leading/trailing whitespace. */
const titleArb = fc
  .tuple(wsArb, titleCoreArb, wsArb)
  .map(([lead, core, trail]) => `${lead}${core}${trail}`)
  .filter((t) => {
    const trimmed = t.trim();
    return trimmed.length >= 1 && trimmed.length <= 200;
  });

const actorTypeArb = fc.constantFrom<ActorType>('user', 'agent');
const originArb = fc.constantFrom<Origin>('UI', 'MCP');

const ctxArb: fc.Arbitrary<OperationContext> = fc.record({
  actor: fc.record({
    id: fc.string({ minLength: 1, maxLength: 20 }).filter((s) => s.trim().length > 0),
    displayName: fc.string({ minLength: 1, maxLength: 40 }).filter((s) => s.trim().length > 0),
    type: actorTypeArb,
  }),
  origin: originArb,
});

describe('createTask — Property 8: Tạo Task với mặc định đúng và Creator = Actor', () => {
  it('creates tasks with correct defaults, Creator = Actor, createdAt === updatedAt, and unique ids', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(titleArb, { minLength: 1, maxLength: 5 }),
        ctxArb,
        async (titles, ctx) => {
          const db = emptyDb();
          seedBaseColumns(db);
          seedDefaultTags(db);
          const store = makeStore(db);

          const ids = new Set<string>();
          for (const title of titles) {
            const task = await store.createTask({ title }, ctx);

            // Status defaults to the base "To Do" column (Req 2.1).
            expect(task.status).toBe(TODO_COLUMN_ID);
            // archived defaults to false (Req 2.1).
            expect(task.archived).toBe(false);

            // Optional fields default correctly (Req 2.7).
            expect(task.description).toBe('');
            expect(task.category).toBe('');
            expect(task.assignee).toBeNull();
            expect(task.subtasks).toEqual([]);
            expect(task.notes).toEqual([]);
            expect(task.tags).toEqual([]);

            // Title is stored as supplied (Req 2.1 accepts the value).
            expect(task.title).toBe(title);

            // Creator = the context Actor (Req 2.3, 21.4).
            expect(task.creator).toEqual({
              id: ctx.actor.id,
              displayName: ctx.actor.displayName,
              type: ctx.actor.type,
            });

            // createdAt === updatedAt on creation (Req 2.3).
            expect(task.createdAt).toBe(task.updatedAt);

            // Unique id, not colliding with any prior create (Req 2.2).
            expect(typeof task.id).toBe('string');
            expect(task.id.length).toBeGreaterThan(0);
            expect(ids.has(task.id)).toBe(false);
            ids.add(task.id);
          }

          // All generated tasks persisted with distinct ids.
          expect(ids.size).toBe(titles.length);
        },
      ),
      { numRuns: 150 },
    );
  });
});
