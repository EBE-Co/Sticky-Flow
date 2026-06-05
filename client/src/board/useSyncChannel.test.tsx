import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { Column, Task } from '@kanban/domain';
import {
  MAX_RECONNECT_DELAY_MS,
  type SyncSocket,
  useSyncChannel,
} from './useSyncChannel.js';

function makeTask(id: string, status = 'todo', archived = false): Task {
  return {
    id,
    title: `Task ${id}`,
    description: '',
    category: '',
    assignee: null,
    creator: { id: 'u1', displayName: 'User', type: 'user' },
    status,
    subtasks: [],
    notes: [],
    tags: [],
    archived,
    createdAt: '2024-01-01T00:00:00Z',
    updatedAt: '2024-01-01T00:00:00Z',
  };
}

const TODO: Column = { id: 'todo', name: 'To Do', position: 0, baseGroup: 'To Do' };
const EXTRA: Column = { id: 'extra', name: 'Extra', position: 3, baseGroup: 'Doing' };

type MockSocket = SyncSocket & { id: number };

function makeSocket(id: number): MockSocket {
  return { id, onopen: null, onmessage: null, onclose: null, onerror: null, close: vi.fn() };
}

describe('useSyncChannel', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('connects, reports status, reconnects within five seconds and reloads after reconnect', () => {
    const sockets: MockSocket[] = [];
    const socketFactory = vi.fn(() => {
      const socket = makeSocket(sockets.length);
      sockets.push(socket);
      return socket;
    });
    const reload = vi.fn();

    const { result, unmount } = renderHook(() =>
      useSyncChannel({
        setTasks: vi.fn(),
        setColumns: vi.fn(),
        reload,
        socketFactory,
        reconnectDelayMs: 99999,
      }),
    );

    expect(socketFactory).toHaveBeenCalledTimes(1);
    expect(result.current.status).toBe('disconnected');

    act(() => sockets[0]!.onopen?.());
    expect(result.current.status).toBe('connected');
    expect(reload).not.toHaveBeenCalled();

    act(() => sockets[0]!.onclose?.());
    expect(result.current.status).toBe('disconnected');

    act(() => vi.advanceTimersByTime(MAX_RECONNECT_DELAY_MS - 1));
    expect(socketFactory).toHaveBeenCalledTimes(1);

    act(() => vi.advanceTimersByTime(1));
    expect(socketFactory).toHaveBeenCalledTimes(2);

    act(() => sockets[1]!.onopen?.());
    expect(result.current.status).toBe('connected');
    expect(reload).toHaveBeenCalledTimes(1);

    unmount();
    expect(sockets[1]!.close).toHaveBeenCalledTimes(1);
  });

  it('applies task and column events from WebSocket messages', () => {
    let tasks = [makeTask('t1')];
    let columns = [TODO];
    const setTasks = vi.fn((updater) => {
      tasks = typeof updater === 'function' ? updater(tasks) : updater;
    });
    const setColumns = vi.fn((updater) => {
      columns = typeof updater === 'function' ? updater(columns) : updater;
    });
    const socket = makeSocket(0);

    renderHook(() =>
      useSyncChannel({
        setTasks,
        setColumns,
        reload: vi.fn(),
        socketFactory: vi.fn(() => socket),
      }),
    );

    const updated = makeTask('t1', 'done');
    const created = makeTask('t2', 'todo');

    act(() => {
      socket.onmessage?.({ data: JSON.stringify({ type: 'task.updated', entityId: 't1', entity: updated }) });
      socket.onmessage?.({ data: JSON.stringify({ type: 'task.created', entityId: 't2', entity: created }) });
      socket.onmessage?.({ data: JSON.stringify({ type: 'task.archived', entityId: 't1', entity: { ...updated, archived: true } }) });
      socket.onmessage?.({ data: JSON.stringify({ type: 'column.created', entityId: 'extra', entity: EXTRA }) });
    });

    expect(tasks.map((task) => [task.id, task.status, task.archived])).toEqual([
      ['t1', 'done', true],
      ['t2', 'todo', false],
    ]);
    expect(columns.map((column) => column.id)).toEqual(['todo', 'extra']);
  });
});
