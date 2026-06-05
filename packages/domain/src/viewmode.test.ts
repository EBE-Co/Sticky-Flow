import { describe, it, expect } from 'vitest';
import { resolveLane, rollupLane, isSpecStage, SPEC_STAGES } from './viewmode.js';
import type { Column, Creator, Task } from './types.js';

const creator: Creator = { id: 'u1', displayName: 'Ann', type: 'user' };

const columns: Column[] = [
  { id: 'todo', name: 'Backlog', position: 0, baseGroup: 'To Do' },
  { id: 'doing', name: 'In Progress', position: 1, baseGroup: 'Doing' },
  { id: 'done', name: 'Completed', position: 2, baseGroup: 'Done' },
  { id: 'stage-design', name: 'Code Design', position: 3, baseGroup: 'Doing' },
];

function taskInColumn(columnId: string): Task {
  return {
    id: 't1',
    title: 'T',
    description: '',
    category: '',
    assignee: null,
    creator,
    status: columnId,
    subtasks: [],
    notes: [],
    tags: [],
    archived: false,
    createdAt: '2024-01-01T00:00:00Z',
    updatedAt: '2024-01-01T00:00:00Z',
  };
}

describe('rollupLane', () => {
  it('rolls every Spec_Stage up to "Doing" (Req 18.5)', () => {
    for (const stage of SPEC_STAGES) {
      expect(rollupLane(stage)).toBe('Doing');
    }
  });

  it('keeps base groups unchanged', () => {
    expect(rollupLane('To Do')).toBe('To Do');
    expect(rollupLane('Doing')).toBe('Doing');
    expect(rollupLane('Done')).toBe('Done');
  });
});

describe('isSpecStage', () => {
  it('recognizes Spec_Stages and rejects base groups', () => {
    expect(isSpecStage('creating spec')).toBe(true);
    expect(isSpecStage('execute')).toBe(true);
    expect(isSpecStage('To Do')).toBe(false);
    expect(isSpecStage('Doing')).toBe(false);
  });
});

describe('resolveLane', () => {
  it('Humanize maps to the current Column base group (Req 18.2)', () => {
    expect(resolveLane(taskInColumn('todo'), columns, 'Humanize')).toBe('To Do');
    expect(resolveLane(taskInColumn('doing'), columns, 'Humanize')).toBe('Doing');
    expect(resolveLane(taskInColumn('done'), columns, 'Humanize')).toBe('Done');
    expect(resolveLane(taskInColumn('stage-design'), columns, 'Humanize')).toBe('Doing');
  });

  it('Dev/Agent keeps To Do and Done unchanged (Req 18.3)', () => {
    expect(resolveLane(taskInColumn('todo'), columns, 'Dev/Agent')).toBe('To Do');
    expect(resolveLane(taskInColumn('done'), columns, 'Dev/Agent')).toBe('Done');
  });

  it('Dev/Agent maps a Doing column whose name matches a Spec_Stage (Req 18.4)', () => {
    expect(resolveLane(taskInColumn('stage-design'), columns, 'Dev/Agent')).toBe('code design');
  });

  it('Dev/Agent defaults a non-matching Doing column to the first Spec_Stage', () => {
    expect(resolveLane(taskInColumn('doing'), columns, 'Dev/Agent')).toBe('creating spec');
  });

  it('preserves the cross-mode invariant: rollup(devAgent) === humanize === baseGroup', () => {
    for (const column of columns) {
      const task = taskInColumn(column.id);
      const humanize = resolveLane(task, columns, 'Humanize');
      const devAgent = resolveLane(task, columns, 'Dev/Agent');
      expect(rollupLane(devAgent)).toBe(humanize);
      expect(humanize).toBe(column.baseGroup);
    }
  });

  it('throws COLUMN_NOT_FOUND when the task status matches no column', () => {
    expect(() => resolveLane(taskInColumn('ghost'), columns, 'Humanize')).toThrowError(
      /COLUMN_NOT_FOUND|Column đích không tồn tại/,
    );
  });
});
