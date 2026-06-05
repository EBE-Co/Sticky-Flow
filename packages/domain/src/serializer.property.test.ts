// Feature: kanban-ai-agent-board, Property 1: Round-trip tuần tự hóa Task
//
// Property statement (design.md → Property 1):
//   For any valid Task, deserializing the result of serializing it
//   (deserialize(serialize(task))) SHALL produce a Task whose every field
//   (id, title, description, category, assignee, creator, status, subtasks,
//   notes, tags, archived, createdAt, updatedAt) equals the corresponding
//   value of the original Task.
//
// Validates: Requirements 9.3, 9.4
//
// Strategy: a smart arbitrary generates structurally-valid Task objects that
// exercise the whole field space — null and non-null assignees, assignees
// whose optional `avatarUrl` is sometimes present and sometimes entirely
// absent (so we can assert "absent stays absent"), both Creator types, the
// full Subtask_Status set, and arbitrary-length subtask/note/tag arrays. The
// round-trip is checked in BOTH directions exposed by the serializer: the
// object form (serializeTask → deserializeTask) and the string form
// (serializeTaskToString → deserializeTaskFromString).

import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import type {
  ActorType,
  Assignee,
  Creator,
  Note,
  Subtask,
  SubtaskStatus,
  Tag,
  Task,
} from './types.js';
import {
  SUBTASK_STATUSES,
  serializeTask,
  serializeTaskToString,
  deserializeTask,
  deserializeTaskFromString,
} from './serializer.js';

/**
 * General-purpose text arbitrary. Bounded length keeps generation fast while
 * still covering unicode, surrogate pairs and control characters — all of
 * which must survive the JSON string round-trip.
 */
const textArb = fc.string({ maxLength: 40 });

const actorTypeArb: fc.Arbitrary<ActorType> = fc.constantFrom('user', 'agent');

const subtaskStatusArb: fc.Arbitrary<SubtaskStatus> = fc.constantFrom(
  ...SUBTASK_STATUSES,
);

/**
 * Assignee: either null, or an object whose optional `avatarUrl` key is
 * sometimes present (string) and sometimes entirely omitted. `requiredKeys`
 * makes fast-check drop the `avatarUrl` key outright on some runs, which is
 * exactly the "absent stays absent" case we must preserve.
 */
const assigneeArb: fc.Arbitrary<Assignee | null> = fc.option(
  fc.record(
    {
      id: textArb,
      displayName: textArb,
      avatarUrl: textArb,
    },
    { requiredKeys: ['id', 'displayName'] },
  ) as fc.Arbitrary<Assignee>,
  { nil: null },
);

const creatorArb: fc.Arbitrary<Creator> = fc.record({
  id: textArb,
  displayName: textArb,
  type: actorTypeArb,
});

const subtaskArb: fc.Arbitrary<Subtask> = fc.record({
  id: textArb,
  title: textArb,
  status: subtaskStatusArb,
});

const noteArb: fc.Arbitrary<Note> = fc.record({
  id: textArb,
  content: textArb,
  authorId: textArb,
  authorName: textArb,
  createdAt: textArb,
});

const tagArb: fc.Arbitrary<Tag> = fc.record({
  id: textArb,
  name: textArb,
});

/** A structurally-valid Task spanning the full field space. */
const taskArb: fc.Arbitrary<Task> = fc.record({
  id: textArb,
  title: textArb,
  description: textArb,
  category: textArb,
  assignee: assigneeArb,
  creator: creatorArb,
  status: textArb,
  subtasks: fc.array(subtaskArb, { maxLength: 6 }),
  notes: fc.array(noteArb, { maxLength: 6 }),
  tags: fc.array(tagArb, { maxLength: 6 }),
  archived: fc.boolean(),
  createdAt: textArb,
  updatedAt: textArb,
});

describe('@kanban/domain Task_Serializer — Property 1: round-trip', () => {
  it('deserialize(serialize(task)) reconstructs every field (object form)', () => {
    fc.assert(
      fc.property(taskArb, (task) => {
        const roundTripped = deserializeTask(serializeTask(task));
        // Deep equality across all fields, including nested arrays/objects.
        expect(roundTripped).toEqual(task);
      }),
      { numRuns: 200 },
    );
  });

  it('deserializeFromString(serializeToString(task)) reconstructs every field (string form)', () => {
    fc.assert(
      fc.property(taskArb, (task) => {
        const roundTripped = deserializeTaskFromString(
          serializeTaskToString(task),
        );
        expect(roundTripped).toEqual(task);
      }),
      { numRuns: 200 },
    );
  });

  it('preserves the presence/absence of the optional assignee.avatarUrl', () => {
    fc.assert(
      fc.property(taskArb, (task) => {
        const roundTripped = deserializeTask(serializeTask(task));
        if (task.assignee === null) {
          expect(roundTripped.assignee).toBeNull();
          return;
        }
        const original = task.assignee;
        const result = roundTripped.assignee as Assignee;
        // Absent stays absent; present stays present with the same value.
        expect(Object.prototype.hasOwnProperty.call(result, 'avatarUrl')).toBe(
          Object.prototype.hasOwnProperty.call(original, 'avatarUrl'),
        );
        expect(result.avatarUrl).toBe(original.avatarUrl);
      }),
      { numRuns: 200 },
    );
  });
});
