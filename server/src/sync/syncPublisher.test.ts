// Tests for SyncPublisher (Task 8.3).
//
// Verifies project-scoped update delivery with authorization rechecking:
//   - Events without projectId are broadcast to all authenticated clients.
//   - Events with projectId are delivered only to clients with access.
//   - Authorization is rechecked before every delivery (not just on connect).
//   - Clients that lose access mid-connection stop receiving events.
//   - Access check failures are fail-closed (event not delivered).
//   - Send failures for one client don't affect others.
//
// Requirements: 1.6, 7.8, 9.4

import { describe, it, expect, vi } from 'vitest';
import { SyncPublisher } from './syncPublisher.js';
import { WS_OPEN } from './syncChannel.js';
import type { SyncClient } from './syncChannel.js';
import type { SyncEvent } from '../store/index.js';

// ─── Helpers ────────────────────────────────────────────────────────────────

function makeClient(readyState = WS_OPEN): SyncClient & { send: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> } {
  return {
    readyState,
    send: vi.fn(),
    close: vi.fn(),
    on: vi.fn(),
  };
}

function makeEvent(overrides: Partial<SyncEvent> = {}): SyncEvent {
  return {
    type: 'task.updated',
    entityId: 't-1',
    entity: { id: 't-1', title: 'Test' },
    ...overrides,
  };
}

// ─── Tests ──────────────────────────────────────────────────────────────────

describe('SyncPublisher — broadcast without projectId', () => {
  it('delivers events without projectId to all open clients (backward-compat)', async () => {
    const checkProjectAccess = vi.fn();
    const publisher = new SyncPublisher({ checkProjectAccess });
    const a = makeClient();
    const b = makeClient();
    publisher.addClient(a, 'user-1');
    publisher.addClient(b, 'user-2');

    const event = makeEvent({ projectId: undefined });
    await publisher.emit(event);

    expect(a.send).toHaveBeenCalledTimes(1);
    expect(b.send).toHaveBeenCalledTimes(1);
    // Access checker should NOT be called for non-project events.
    expect(checkProjectAccess).not.toHaveBeenCalled();
  });

  it('delivers events with projectId=null to all open clients', async () => {
    const checkProjectAccess = vi.fn();
    const publisher = new SyncPublisher({ checkProjectAccess });
    const client = makeClient();
    publisher.addClient(client, 'user-1');

    await publisher.emit(makeEvent({ projectId: null }));

    expect(client.send).toHaveBeenCalledTimes(1);
    expect(checkProjectAccess).not.toHaveBeenCalled();
  });

  it('skips clients that are not open', async () => {
    const checkProjectAccess = vi.fn();
    const publisher = new SyncPublisher({ checkProjectAccess });
    const open = makeClient(WS_OPEN);
    const connecting = makeClient(0);
    publisher.addClient(open, 'user-1');
    publisher.addClient(connecting, 'user-2');

    await publisher.emit(makeEvent());

    expect(open.send).toHaveBeenCalledTimes(1);
    expect(connecting.send).not.toHaveBeenCalled();
  });
});

describe('SyncPublisher — project-scoped delivery (Req 1.6, 7.8, 9.4)', () => {
  it('delivers project-scoped events only to clients with access', async () => {
    const checkProjectAccess = vi.fn(async (userId: string) => userId === 'user-1');
    const publisher = new SyncPublisher({ checkProjectAccess });
    const allowed = makeClient();
    const denied = makeClient();
    publisher.addClient(allowed, 'user-1');
    publisher.addClient(denied, 'user-2');

    await publisher.emit(makeEvent({ projectId: 'proj-a' }));

    expect(allowed.send).toHaveBeenCalledTimes(1);
    expect(denied.send).not.toHaveBeenCalled();
  });

  it('rechecks authorization for each event delivery (Req 7.8)', async () => {
    let user1HasAccess = true;
    const checkProjectAccess = vi.fn(async (userId: string) => {
      if (userId === 'user-1') return user1HasAccess;
      return true;
    });
    const publisher = new SyncPublisher({ checkProjectAccess });
    const client = makeClient();
    publisher.addClient(client, 'user-1');

    // First event: user has access.
    await publisher.emit(makeEvent({ projectId: 'proj-a' }));
    expect(client.send).toHaveBeenCalledTimes(1);

    // Remove access (simulates role/permission change — Req 7.8).
    user1HasAccess = false;
    await publisher.emit(makeEvent({ projectId: 'proj-a' }));
    // Should NOT receive the second event.
    expect(client.send).toHaveBeenCalledTimes(1);
  });

  it('denies delivery when user is removed from project (Req 9.4)', async () => {
    const projectMembers = new Set(['user-1', 'user-2']);
    const checkProjectAccess = vi.fn(async (userId: string) => projectMembers.has(userId));
    const publisher = new SyncPublisher({ checkProjectAccess });
    const client1 = makeClient();
    const client2 = makeClient();
    publisher.addClient(client1, 'user-1');
    publisher.addClient(client2, 'user-2');

    await publisher.emit(makeEvent({ projectId: 'proj-a' }));
    expect(client1.send).toHaveBeenCalledTimes(1);
    expect(client2.send).toHaveBeenCalledTimes(1);

    // Admin removes user-2 from project.
    projectMembers.delete('user-2');
    await publisher.emit(makeEvent({ projectId: 'proj-a', entityId: 't-2' }));
    expect(client1.send).toHaveBeenCalledTimes(2);
    expect(client2.send).toHaveBeenCalledTimes(1); // No new delivery.
  });

  it('calls checkProjectAccess with correct userId and projectId', async () => {
    const checkProjectAccess = vi.fn(async () => true);
    const publisher = new SyncPublisher({ checkProjectAccess });
    const client = makeClient();
    publisher.addClient(client, 'user-42');

    await publisher.emit(makeEvent({ projectId: 'proj-xyz' }));

    expect(checkProjectAccess).toHaveBeenCalledWith('user-42', 'proj-xyz');
  });
});

describe('SyncPublisher — error handling', () => {
  it('does not deliver when access check throws (fail-closed)', async () => {
    const onAccessCheckError = vi.fn();
    const checkProjectAccess = vi.fn(async () => { throw new Error('DB down'); });
    const publisher = new SyncPublisher({ checkProjectAccess, onAccessCheckError });
    const client = makeClient();
    publisher.addClient(client, 'user-1');

    await publisher.emit(makeEvent({ projectId: 'proj-a' }));

    expect(client.send).not.toHaveBeenCalled();
    expect(onAccessCheckError).toHaveBeenCalledWith(expect.any(Error), 'user-1', 'proj-a');
  });

  it('send failure for one client does not affect others', async () => {
    const onSendError = vi.fn();
    const checkProjectAccess = vi.fn(async () => true);
    const publisher = new SyncPublisher({ checkProjectAccess, onSendError });
    const failing = makeClient();
    failing.send.mockImplementation(() => { throw new Error('socket broken'); });
    const healthy = makeClient();
    publisher.addClient(failing, 'user-1');
    publisher.addClient(healthy, 'user-2');

    await publisher.emit(makeEvent({ projectId: 'proj-a' }));

    expect(healthy.send).toHaveBeenCalledTimes(1);
    expect(onSendError).toHaveBeenCalled();
  });

  it('does not throw when emit is called with no clients', async () => {
    const checkProjectAccess = vi.fn(async () => true);
    const publisher = new SyncPublisher({ checkProjectAccess });

    await expect(publisher.emit(makeEvent({ projectId: 'proj-a' }))).resolves.toBeUndefined();
  });
});

describe('SyncPublisher — client management', () => {
  it('tracks clientCount correctly', () => {
    const publisher = new SyncPublisher({ checkProjectAccess: async () => true });
    const client = makeClient();
    publisher.addClient(client, 'user-1');
    expect(publisher.clientCount).toBe(1);

    publisher.removeClient(client);
    expect(publisher.clientCount).toBe(0);
  });

  it('removes client when socket closes (via on-close handler)', () => {
    const publisher = new SyncPublisher({ checkProjectAccess: async () => true });
    const client = makeClient();
    publisher.addClient(client, 'user-1');

    // Simulate the 'close' event via the on() handler.
    const onCall = client.on.mock.calls.find(([event]) => event === 'close');
    expect(onCall).toBeDefined();
    const closeHandler = onCall![1] as () => void;
    closeHandler();

    expect(publisher.clientCount).toBe(0);
  });

  it('serializes event payload as JSON with type, entityId, entity', async () => {
    const checkProjectAccess = vi.fn(async () => true);
    const publisher = new SyncPublisher({ checkProjectAccess });
    const client = makeClient();
    publisher.addClient(client, 'user-1');

    const event = makeEvent({ projectId: 'proj-a' });
    await publisher.emit(event);

    const payload = JSON.parse(client.send.mock.calls[0][0] as string);
    expect(payload).toEqual({
      type: 'task.updated',
      entityId: 't-1',
      entity: { id: 't-1', title: 'Test' },
    });
    // projectId should NOT be included in the wire payload (kept server-side).
    expect(payload.projectId).toBeUndefined();
  });
});
