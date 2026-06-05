import { describe, it, expect } from 'vitest';
import type { Task } from './types.js';
import {
  SUBTASK_STATUSES,
  serializeTask,
  serializeTaskToString,
  deserializeTask,
  deserializeTaskFromString,
} from './serializer.js';
import { AppError } from './errors.js';

// Minimal sanity coverage for the Task_Serializer. The exhaustive round-trip
// property test (4.2) and invalid-JSON unit tests (4.3) live in their own
// dedicated tasks; these checks only confirm the module wires up correctly.

const sampleTask: Task = {
  id: 'task-1',
  title: 'Viết serializer',
  description: 'mô tả',
  category: 'backend',
  assignee: { id: 'u1', displayName: 'Anh', avatarUrl: 'https://x/a.png' },
  creator: { id: 'u2', displayName: 'Bình', type: 'user' },
  status: 'col-todo',
  subtasks: [
    { id: 's1', title: 'phân tích', status: 'done' },
    { id: 's2', title: 'cài đặt', status: 'doing' },
  ],
  notes: [
    {
      id: 'n1',
      content: 'ghi chú',
      authorId: 'u2',
      authorName: 'Bình',
      createdAt: '2024-01-01T00:00:00Z',
    },
  ],
  tags: [{ id: 't1', name: 'urgent' }],
  archived: false,
  createdAt: '2024-01-01T00:00:00Z',
  updatedAt: '2024-01-02T00:00:00Z',
};

describe('@kanban/domain Task_Serializer', () => {
  it('serialize includes every Task field', () => {
    const json = serializeTask(sampleTask);
    expect(Object.keys(json).sort()).toEqual(
      [
        'id',
        'title',
        'description',
        'category',
        'assignee',
        'creator',
        'status',
        'subtasks',
        'notes',
        'tags',
        'archived',
        'createdAt',
        'updatedAt',
      ].sort(),
    );
  });

  it('deserialize(serialize(task)) reconstructs the task (sanity round-trip)', () => {
    expect(deserializeTask(serializeTask(sampleTask))).toEqual(sampleTask);
  });

  it('round-trips through the string helpers', () => {
    const text = serializeTaskToString(sampleTask);
    expect(deserializeTaskFromString(text)).toEqual(sampleTask);
  });

  it('preserves a null assignee', () => {
    const task: Task = { ...sampleTask, assignee: null };
    expect(deserializeTask(serializeTask(task)).assignee).toBeNull();
  });

  it('exposes the valid Subtask_Status set', () => {
    expect([...SUBTASK_STATUSES].sort()).toEqual(
      ['not done', 'doing', 'waiting for input', 'done', 'disabled'].sort(),
    );
  });

  it('rejects a missing required field with the offending field name', () => {
    const json = serializeTask(sampleTask) as Record<string, unknown>;
    delete json['title'];
    expect(() => deserializeTask(json)).toThrowError(AppError);
    try {
      deserializeTask(json);
    } catch (err) {
      expect((err as AppError).code).toBe('VALIDATION_ERROR');
      expect((err as AppError).field).toBe('title');
    }
  });

  it('enforces status membership when valid column ids are known', () => {
    const json = serializeTask(sampleTask);
    expect(() =>
      deserializeTask(json, { validColumnIds: ['other-col'] }),
    ).toThrowError(AppError);
    // The same status passes when the column id is present.
    expect(
      deserializeTask(json, { validColumnIds: ['col-todo'] }).status,
    ).toBe('col-todo');
  });
});
