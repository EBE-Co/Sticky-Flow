import { describe, it, expect } from 'vitest';
import type { Column, Task } from '@kanban/domain';
import {
  arrangeBoard,
  sortColumns,
  isDoneColumn,
  withTaskMoved,
  withTaskReplaced,
  nowIsoSeconds,
  arrangeLanes,
  lanesForMode,
  distinctCreators,
} from './boardModel.js';

const COLUMNS: Column[] = [
  { id: 'done', name: 'Done', position: 2, baseGroup: 'Done' },
  { id: 'todo', name: 'To Do', position: 0, baseGroup: 'To Do' },
  { id: 'doing', name: 'Doing', position: 1, baseGroup: 'Doing' },
];

/** Build a minimal Task for arrangement tests. */
function task(overrides: Partial<Task> & Pick<Task, 'id' | 'status' | 'updatedAt'>): Task {
  return {
    title: overrides.title ?? overrides.id,
    description: '',
    category: '',
    assignee: null,
    creator: { id: 'c1', displayName: 'Creator', type: 'user' },
    subtasks: [],
    notes: [],
    tags: [],
    archived: false,
    createdAt: overrides.updatedAt,
    ...overrides,
  };
}

describe('sortColumns', () => {
  it('orders columns by ascending position without mutating input', () => {
    const input = [...COLUMNS];
    const sorted = sortColumns(input);
    expect(sorted.map((c) => c.id)).toEqual(['todo', 'doing', 'done']);
    // Original array order is unchanged (pure).
    expect(input.map((c) => c.id)).toEqual(['done', 'todo', 'doing']);
  });
});

describe('arrangeBoard', () => {
  it('places non-archived tasks in their matching column, columns in position order', () => {
    const tasks: Task[] = [
      task({ id: 't1', status: 'todo', updatedAt: '2024-01-01T00:00:00Z' }),
      task({ id: 't2', status: 'doing', updatedAt: '2024-01-02T00:00:00Z' }),
    ];

    const lanes = arrangeBoard(COLUMNS, tasks);

    expect(lanes.map((l) => l.column.id)).toEqual(['todo', 'doing', 'done']);
    expect(lanes[0]!.tasks.map((t) => t.id)).toEqual(['t1']);
    expect(lanes[1]!.tasks.map((t) => t.id)).toEqual(['t2']);
    expect(lanes[2]!.tasks).toEqual([]);
  });

  it('sorts cards within a column by updatedAt descending (Req 1.2)', () => {
    const tasks: Task[] = [
      task({ id: 'old', status: 'todo', updatedAt: '2024-01-01T00:00:00Z' }),
      task({ id: 'new', status: 'todo', updatedAt: '2024-03-01T00:00:00Z' }),
      task({ id: 'mid', status: 'todo', updatedAt: '2024-02-01T00:00:00Z' }),
    ];

    const lanes = arrangeBoard(COLUMNS, tasks);

    expect(lanes[0]!.tasks.map((t) => t.id)).toEqual(['new', 'mid', 'old']);
  });

  it('excludes archived tasks from the board', () => {
    const tasks: Task[] = [
      task({ id: 'a', status: 'todo', updatedAt: '2024-01-01T00:00:00Z', archived: true }),
      task({ id: 'b', status: 'todo', updatedAt: '2024-01-02T00:00:00Z' }),
    ];

    const lanes = arrangeBoard(COLUMNS, tasks);

    expect(lanes[0]!.tasks.map((t) => t.id)).toEqual(['b']);
  });

  it('drops tasks whose status matches no known column', () => {
    const tasks: Task[] = [
      task({ id: 'ghost', status: 'nonexistent', updatedAt: '2024-01-01T00:00:00Z' }),
    ];

    const lanes = arrangeBoard(COLUMNS, tasks);

    expect(lanes.every((l) => l.tasks.length === 0)).toBe(true);
  });

  it('does not mutate the input arrays', () => {
    const tasks: Task[] = [task({ id: 't1', status: 'todo', updatedAt: '2024-01-01T00:00:00Z' })];
    const columnsCopy = [...COLUMNS];
    const tasksCopy = [...tasks];

    arrangeBoard(COLUMNS, tasks);

    expect(COLUMNS).toEqual(columnsCopy);
    expect(tasks).toEqual(tasksCopy);
  });
});

describe('isDoneColumn', () => {
  it('is true only for a Done base group', () => {
    expect(isDoneColumn(COLUMNS[0]!)).toBe(true); // done
    expect(isDoneColumn(COLUMNS[1]!)).toBe(false); // todo
  });
});

describe('withTaskMoved', () => {
  it('sets the moved task status + updatedAt without mutating input (Req 3.5)', () => {
    const tasks: Task[] = [
      task({ id: 't1', status: 'todo', updatedAt: '2024-01-01T00:00:00Z' }),
      task({ id: 't2', status: 'doing', updatedAt: '2024-01-02T00:00:00Z' }),
    ];

    const moved = withTaskMoved(tasks, 't1', 'done', '2024-05-05T00:00:00Z');

    expect(moved.find((t) => t.id === 't1')).toMatchObject({
      status: 'done',
      updatedAt: '2024-05-05T00:00:00Z',
    });
    // Other tasks are untouched (same reference).
    expect(moved.find((t) => t.id === 't2')).toBe(tasks[1]);
    // Input is not mutated.
    expect(tasks[0]!.status).toBe('todo');
  });

  it('returns equivalent contents when the task id is absent', () => {
    const tasks: Task[] = [task({ id: 't1', status: 'todo', updatedAt: '2024-01-01T00:00:00Z' })];
    const moved = withTaskMoved(tasks, 'missing', 'done', '2024-05-05T00:00:00Z');
    expect(moved.map((t) => t.id)).toEqual(['t1']);
    expect(moved[0]!.status).toBe('todo');
  });
});

describe('withTaskReplaced', () => {
  it('replaces only the task with the matching id (rollback/reconcile)', () => {
    const tasks: Task[] = [
      task({ id: 't1', status: 'done', updatedAt: '2024-05-05T00:00:00Z' }),
      task({ id: 't2', status: 'doing', updatedAt: '2024-01-02T00:00:00Z' }),
    ];
    const original = task({ id: 't1', status: 'todo', updatedAt: '2024-01-01T00:00:00Z' });

    const reverted = withTaskReplaced(tasks, original);

    expect(reverted.find((t) => t.id === 't1')).toBe(original);
    expect(reverted.find((t) => t.id === 't2')).toBe(tasks[1]);
  });
});

describe('nowIsoSeconds', () => {
  it('returns a second-precision ISO-8601 timestamp', () => {
    expect(nowIsoSeconds()).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  });
});

describe('lanesForMode', () => {
  it('returns the three base-group lanes for Humanize (Req 18.2)', () => {
    expect(lanesForMode('Humanize')).toEqual(['To Do', 'Doing', 'Done']);
  });

  it('expands Doing into the four Spec_Stage lanes for Dev/Agent (Req 18.3)', () => {
    expect(lanesForMode('Dev/Agent')).toEqual([
      'To Do',
      'creating spec',
      'code design',
      'task list',
      'execute',
      'Done',
    ]);
  });
});

describe('arrangeLanes', () => {
  // A board whose "Doing" group has both the base column and a Spec_Stage column.
  const DEV_COLUMNS: Column[] = [
    { id: 'todo', name: 'To Do', position: 0, baseGroup: 'To Do' },
    { id: 'doing', name: 'Doing', position: 1, baseGroup: 'Doing' },
    { id: 'design', name: 'code design', position: 2, baseGroup: 'Doing' },
    { id: 'done', name: 'Done', position: 3, baseGroup: 'Done' },
  ];

  it('groups tasks under base-group lanes in Humanize mode (Req 18.2)', () => {
    const tasks: Task[] = [
      task({ id: 'a', status: 'todo', updatedAt: '2024-01-01T00:00:00Z' }),
      task({ id: 'b', status: 'doing', updatedAt: '2024-01-02T00:00:00Z' }),
      task({ id: 'c', status: 'design', updatedAt: '2024-01-03T00:00:00Z' }),
    ];

    const lanes = arrangeLanes(DEV_COLUMNS, tasks, 'Humanize');

    expect(lanes.map((l) => l.column.id)).toEqual(['To Do', 'Doing', 'Done']);
    // Both Doing-group tasks roll up into the single "Doing" lane (Req 18.5).
    expect(lanes[1]!.tasks.map((t) => t.id)).toEqual(['c', 'b']); // updatedAt desc
  });

  it('splits the Doing group into Spec_Stage lanes in Dev/Agent mode (Req 18.3, 18.4)', () => {
    const tasks: Task[] = [
      task({ id: 'a', status: 'todo', updatedAt: '2024-01-01T00:00:00Z' }),
      task({ id: 'b', status: 'doing', updatedAt: '2024-01-02T00:00:00Z' }),
      task({ id: 'c', status: 'design', updatedAt: '2024-01-03T00:00:00Z' }),
    ];

    const lanes = arrangeLanes(DEV_COLUMNS, tasks, 'Dev/Agent');

    expect(lanes.map((l) => l.column.id)).toEqual([
      'To Do',
      'creating spec',
      'code design',
      'task list',
      'execute',
      'Done',
    ]);
    // The plain "Doing" column defaults to the first Spec_Stage.
    expect(lanes.find((l) => l.column.id === 'creating spec')!.tasks.map((t) => t.id)).toEqual([
      'b',
    ]);
    // The "code design" column maps to its matching Spec_Stage (Req 18.4).
    expect(lanes.find((l) => l.column.id === 'code design')!.tasks.map((t) => t.id)).toEqual(['c']);
  });

  it('every Dev/Agent lane rolls up to the baseGroup it shows under Humanize (Req 18.5)', () => {
    expect(arrangeLanes(DEV_COLUMNS, [], 'Dev/Agent').map((l) => l.column.baseGroup)).toEqual([
      'To Do',
      'Doing',
      'Doing',
      'Doing',
      'Doing',
      'Done',
    ]);
  });

  it('records a real drop-target Column for each populated lane', () => {
    const lanes = arrangeLanes(DEV_COLUMNS, [], 'Dev/Agent');
    expect(lanes.find((l) => l.column.id === 'To Do')!.dropColumnId).toBe('todo');
    expect(lanes.find((l) => l.column.id === 'creating spec')!.dropColumnId).toBe('doing');
    expect(lanes.find((l) => l.column.id === 'code design')!.dropColumnId).toBe('design');
    // No Column maps to "task list" → not a drop target.
    expect(lanes.find((l) => l.column.id === 'task list')!.dropColumnId).toBeNull();
  });

  it('excludes archived tasks and tasks with an unknown status', () => {
    const tasks: Task[] = [
      task({ id: 'arch', status: 'todo', updatedAt: '2024-01-01T00:00:00Z', archived: true }),
      task({ id: 'ghost', status: 'nope', updatedAt: '2024-01-02T00:00:00Z' }),
      task({ id: 'ok', status: 'todo', updatedAt: '2024-01-03T00:00:00Z' }),
    ];

    const lanes = arrangeLanes(DEV_COLUMNS, tasks, 'Humanize');

    expect(lanes[0]!.tasks.map((t) => t.id)).toEqual(['ok']);
    expect(lanes.reduce((n, l) => n + l.tasks.length, 0)).toBe(1);
  });

  it('does not mutate the input arrays', () => {
    const tasks: Task[] = [task({ id: 't1', status: 'doing', updatedAt: '2024-01-01T00:00:00Z' })];
    const columnsCopy = [...DEV_COLUMNS];
    const tasksCopy = [...tasks];

    arrangeLanes(DEV_COLUMNS, tasks, 'Dev/Agent');

    expect(DEV_COLUMNS).toEqual(columnsCopy);
    expect(tasks).toEqual(tasksCopy);
    expect(tasks[0]!.status).toBe('doing');
  });
});

describe('distinctCreators', () => {
  it('de-duplicates by id and sorts by display name (Req 20.1)', () => {
    const tasks: Task[] = [
      task({
        id: 't1',
        status: 'todo',
        updatedAt: '2024-01-01T00:00:00Z',
        creator: { id: 'u2', displayName: 'Bob', type: 'user' },
      }),
      task({
        id: 't2',
        status: 'todo',
        updatedAt: '2024-01-02T00:00:00Z',
        creator: { id: 'u1', displayName: 'Alice', type: 'user' },
      }),
      task({
        id: 't3',
        status: 'todo',
        updatedAt: '2024-01-03T00:00:00Z',
        creator: { id: 'u2', displayName: 'Bob', type: 'user' },
      }),
    ];

    expect(distinctCreators(tasks)).toEqual([
      { id: 'u1', displayName: 'Alice' },
      { id: 'u2', displayName: 'Bob' },
    ]);
  });

  it('returns an empty list when there are no tasks', () => {
    expect(distinctCreators([])).toEqual([]);
  });
});
