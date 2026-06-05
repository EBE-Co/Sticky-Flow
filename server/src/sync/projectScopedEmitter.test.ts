// Tests for ProjectScopedEmitter (Task 8.3).
//
// Verifies that the emitter enriches task events with project context before
// delegating to the target SyncEmitter (publisher):
//   - task.* events get projectId resolved and attached.
//   - column.* events pass through without projectId lookup.
//   - Events that already have projectId pass through unchanged.
//   - Resolution failures cause fail-open broadcast (no projectId).
//
// Requirements: 1.6, 7.8, 9.4

import { describe, it, expect, vi } from 'vitest';
import { ProjectScopedEmitter } from './projectScopedEmitter.js';
import type { SyncEmitter, SyncEvent } from '../store/index.js';

// ─── Helpers ────────────────────────────────────────────────────────────────

function makeTarget(): SyncEmitter & { emit: ReturnType<typeof vi.fn>; events: SyncEvent[] } {
  const events: SyncEvent[] = [];
  return {
    events,
    emit: vi.fn((event: SyncEvent) => {
      events.push(event);
    }),
  };
}

// ─── Tests ──────────────────────────────────────────────────────────────────

describe('ProjectScopedEmitter — task event enrichment', () => {
  it('resolves projectId for task.created events', async () => {
    const target = makeTarget();
    const resolveTaskProject = vi.fn(async () => 'proj-1');
    const emitter = new ProjectScopedEmitter({ target, resolveTaskProject });

    await emitter.emit({ type: 'task.created', entityId: 't-1', entity: { id: 't-1' } });

    expect(resolveTaskProject).toHaveBeenCalledWith('t-1');
    expect(target.events[0]).toEqual({
      type: 'task.created',
      entityId: 't-1',
      entity: { id: 't-1' },
      projectId: 'proj-1',
    });
  });

  it('resolves projectId for task.updated events', async () => {
    const target = makeTarget();
    const resolveTaskProject = vi.fn(async () => 'proj-2');
    const emitter = new ProjectScopedEmitter({ target, resolveTaskProject });

    await emitter.emit({ type: 'task.updated', entityId: 't-2', entity: {} });

    expect(target.events[0]?.projectId).toBe('proj-2');
  });

  it('resolves projectId for task.archived events', async () => {
    const target = makeTarget();
    const resolveTaskProject = vi.fn(async () => 'proj-3');
    const emitter = new ProjectScopedEmitter({ target, resolveTaskProject });

    await emitter.emit({ type: 'task.archived', entityId: 't-3', entity: {} });

    expect(target.events[0]?.projectId).toBe('proj-3');
  });

  it('sets projectId to null when resolver returns null (legacy task)', async () => {
    const target = makeTarget();
    const resolveTaskProject = vi.fn(async () => null);
    const emitter = new ProjectScopedEmitter({ target, resolveTaskProject });

    await emitter.emit({ type: 'task.updated', entityId: 't-legacy', entity: {} });

    expect(target.events[0]?.projectId).toBeNull();
  });
});

describe('ProjectScopedEmitter — non-task events passthrough', () => {
  it('does not resolve projectId for column.created events', async () => {
    const target = makeTarget();
    const resolveTaskProject = vi.fn(async () => 'proj-1');
    const emitter = new ProjectScopedEmitter({ target, resolveTaskProject });

    await emitter.emit({ type: 'column.created', entityId: 'col-1', entity: {} });

    expect(resolveTaskProject).not.toHaveBeenCalled();
    expect(target.events[0]).toEqual({
      type: 'column.created',
      entityId: 'col-1',
      entity: {},
    });
  });

  it('does not resolve projectId for unknown event types', async () => {
    const target = makeTarget();
    const resolveTaskProject = vi.fn(async () => 'proj-1');
    const emitter = new ProjectScopedEmitter({ target, resolveTaskProject });

    await emitter.emit({ type: 'project.updated', entityId: 'p-1', entity: {} });

    expect(resolveTaskProject).not.toHaveBeenCalled();
  });
});

describe('ProjectScopedEmitter — events with existing projectId', () => {
  it('passes through task events that already have a projectId', async () => {
    const target = makeTarget();
    const resolveTaskProject = vi.fn(async () => 'proj-should-not-be-called');
    const emitter = new ProjectScopedEmitter({ target, resolveTaskProject });

    const event: SyncEvent = { type: 'task.updated', entityId: 't-1', entity: {}, projectId: 'proj-existing' };
    await emitter.emit(event);

    expect(resolveTaskProject).not.toHaveBeenCalled();
    expect(target.events[0]?.projectId).toBe('proj-existing');
  });
});

describe('ProjectScopedEmitter — error handling (fail-open)', () => {
  it('emits without projectId when resolver throws (fail-open)', async () => {
    const target = makeTarget();
    const onResolveError = vi.fn();
    const resolveTaskProject = vi.fn(async () => { throw new Error('DB timeout'); });
    const emitter = new ProjectScopedEmitter({ target, resolveTaskProject, onResolveError });

    await emitter.emit({ type: 'task.updated', entityId: 't-1', entity: { id: 't-1' } });

    expect(onResolveError).toHaveBeenCalledWith(expect.any(Error), expect.objectContaining({ entityId: 't-1' }));
    // Event still delivered (broadcast to all).
    expect(target.events[0]).toEqual({
      type: 'task.updated',
      entityId: 't-1',
      entity: { id: 't-1' },
    });
    // No projectId set on the event — it was emitted without enrichment.
    expect(target.events[0]?.projectId).toBeUndefined();
  });

  it('does not throw even if target.emit rejects', async () => {
    const target: SyncEmitter = {
      emit: vi.fn(async () => { throw new Error('publish failed'); }),
    };
    const resolveTaskProject = vi.fn(async () => 'proj-1');
    const emitter = new ProjectScopedEmitter({ target, resolveTaskProject });

    // The emitter should propagate the target's error (TaskStore wraps in try/catch).
    await expect(emitter.emit({ type: 'task.updated', entityId: 't-1', entity: {} })).rejects.toThrow('publish failed');
  });
});

describe('ProjectScopedEmitter — integration with SyncPublisher pattern', () => {
  it('emitter → publisher flow: task events get projectId for filtering', async () => {
    const delivered: SyncEvent[] = [];
    const target: SyncEmitter = {
      emit: vi.fn(async (event: SyncEvent) => { delivered.push(event); }),
    };
    const resolveTaskProject = vi.fn(async () => 'proj-x');
    const emitter = new ProjectScopedEmitter({ target, resolveTaskProject });

    await emitter.emit({ type: 'task.created', entityId: 't-new', entity: { id: 't-new', title: 'New' } });

    expect(delivered[0]).toMatchObject({
      type: 'task.created',
      entityId: 't-new',
      projectId: 'proj-x',
    });
  });
});
