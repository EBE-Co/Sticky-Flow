import { describe, it, expect } from 'vitest';
import { applyTaskFilter } from './filter.js';
import type { Creator, Task, TaskFilter } from './types.js';

const userCreator: Creator = { id: 'u1', displayName: 'Ann', type: 'user' };
const agentCreator: Creator = { id: 'a1', displayName: 'Agent', type: 'agent' };

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: overrides.id ?? 't1',
    title: overrides.title ?? 'Untitled',
    description: '',
    category: '',
    assignee: null,
    creator: overrides.creator ?? userCreator,
    status: 'c1',
    subtasks: [],
    notes: [],
    tags: [],
    archived: overrides.archived ?? false,
    createdAt: '2024-01-01T00:00:00Z',
    updatedAt: '2024-01-01T00:00:00Z',
    ...overrides,
  };
}

const EMPTY_FILTER: TaskFilter = { titleQuery: '', creatorId: null };

describe('applyTaskFilter', () => {
  it('returns all non-archived tasks when filter is empty', () => {
    const tasks = [makeTask({ id: 't1' }), makeTask({ id: 't2' })];
    expect(applyTaskFilter(tasks, EMPTY_FILTER)).toEqual(tasks);
  });

  it('always excludes archived tasks (Req 20.8)', () => {
    const tasks = [makeTask({ id: 't1' }), makeTask({ id: 't2', archived: true })];
    const result = applyTaskFilter(tasks, EMPTY_FILTER);
    expect(result.map((t) => t.id)).toEqual(['t1']);
  });

  it('filters by title case-insensitively (Req 20.2)', () => {
    const tasks = [
      makeTask({ id: 't1', title: 'Fix LOGIN bug' }),
      makeTask({ id: 't2', title: 'Add feature' }),
    ];
    expect(applyTaskFilter(tasks, { titleQuery: 'login', creatorId: null }).map((t) => t.id)).toEqual(
      ['t1'],
    );
  });

  it('treats a whitespace-only title query as no title filter (Req 20.5)', () => {
    const tasks = [makeTask({ id: 't1', title: 'A' }), makeTask({ id: 't2', title: 'B' })];
    expect(applyTaskFilter(tasks, { titleQuery: '   ', creatorId: null })).toEqual(tasks);
  });

  it('trims the title query before matching', () => {
    const tasks = [makeTask({ id: 't1', title: 'alpha' }), makeTask({ id: 't2', title: 'beta' })];
    expect(
      applyTaskFilter(tasks, { titleQuery: '  alpha  ', creatorId: null }).map((t) => t.id),
    ).toEqual(['t1']);
  });

  it('filters by creator id (Req 20.3)', () => {
    const tasks = [
      makeTask({ id: 't1', creator: userCreator }),
      makeTask({ id: 't2', creator: agentCreator }),
    ];
    expect(applyTaskFilter(tasks, { titleQuery: '', creatorId: 'a1' }).map((t) => t.id)).toEqual([
      't2',
    ]);
  });

  it('intersects title AND creator filters (Req 20.4)', () => {
    const tasks = [
      makeTask({ id: 't1', title: 'login flow', creator: userCreator }),
      makeTask({ id: 't2', title: 'login flow', creator: agentCreator }),
      makeTask({ id: 't3', title: 'other', creator: userCreator }),
    ];
    expect(
      applyTaskFilter(tasks, { titleQuery: 'login', creatorId: 'u1' }).map((t) => t.id),
    ).toEqual(['t1']);
  });

  it('returns empty when a non-existent creator is selected (Req 20.9)', () => {
    const tasks = [makeTask({ id: 't1', creator: userCreator })];
    expect(applyTaskFilter(tasks, { titleQuery: '', creatorId: 'ghost' })).toEqual([]);
  });

  it('does not mutate the input array or any task (Req 20.7)', () => {
    const tasks = [makeTask({ id: 't1', archived: true }), makeTask({ id: 't2' })];
    const snapshot = JSON.stringify(tasks);
    const lengthBefore = tasks.length;
    applyTaskFilter(tasks, { titleQuery: 'x', creatorId: 'u1' });
    expect(tasks.length).toBe(lengthBefore);
    expect(JSON.stringify(tasks)).toBe(snapshot);
  });
});
