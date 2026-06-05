import { describe, it, expect, vi } from 'vitest';
import { SESSION_COOKIE_NAME } from '../auth/index.js';
import type { SyncEvent } from '../store/index.js';
import {
  WebSocketSyncChannel,
  handleSyncConnection,
  readSessionCookie,
  WS_OPEN,
  WS_POLICY_VIOLATION,
  type SyncClient,
} from './syncChannel.js';

// ---------------------------------------------------------------------------
// Mock client. A minimal SyncClient whose send/close are vi.fn()s and whose
// readyState we can flip. `on` records listeners so we can simulate a socket
// 'close' event and assert auto-removal.
// ---------------------------------------------------------------------------

interface MockClient extends SyncClient {
  send: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  on: ReturnType<typeof vi.fn>;
  readyState: number;
  emitClose(): void;
}

function makeClient(readyState: number = WS_OPEN): MockClient {
  const listeners: Record<string, ((...args: unknown[]) => void)[]> = {};
  return {
    readyState,
    send: vi.fn(),
    close: vi.fn(),
    on: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
      (listeners[event] ??= []).push(listener);
    }),
    emitClose(): void {
      for (const listener of listeners.close ?? []) listener();
    },
  };
}

const SAMPLE_EVENT: SyncEvent = {
  type: 'task.created',
  entityId: 't-1',
  entity: { id: 't-1', title: 'Sample', archived: false },
};

const EXPECTED_PAYLOAD = JSON.stringify({
  type: SAMPLE_EVENT.type,
  entityId: SAMPLE_EVENT.entityId,
  entity: SAMPLE_EVENT.entity,
});

describe('readSessionCookie', () => {
  it('extracts the session cookie value from a Cookie header', () => {
    const header = `theme=dark; ${SESSION_COOKIE_NAME}=abc123; other=1`;
    expect(readSessionCookie(header)).toBe('abc123');
  });

  it('returns undefined when the header is missing or the cookie is absent', () => {
    expect(readSessionCookie(undefined)).toBeUndefined();
    expect(readSessionCookie('')).toBeUndefined();
    expect(readSessionCookie('theme=dark; other=1')).toBeUndefined();
  });

  it('URL-decodes the cookie value', () => {
    expect(readSessionCookie(`${SESSION_COOKIE_NAME}=a%20b`)).toBe('a b');
  });
});

describe('WebSocketSyncChannel.emit', () => {
  it('broadcasts the serialized event to all open clients', () => {
    const channel = new WebSocketSyncChannel();
    const a = makeClient();
    const b = makeClient();
    channel.addClient(a);
    channel.addClient(b);

    channel.emit(SAMPLE_EVENT);

    expect(a.send).toHaveBeenCalledTimes(1);
    expect(a.send).toHaveBeenCalledWith(EXPECTED_PAYLOAD);
    expect(b.send).toHaveBeenCalledTimes(1);
    expect(b.send).toHaveBeenCalledWith(EXPECTED_PAYLOAD);
  });

  it('skips clients that are not open', () => {
    const channel = new WebSocketSyncChannel();
    const open = makeClient(WS_OPEN);
    const connecting = makeClient(0);
    const closed = makeClient(3);
    channel.addClient(open);
    channel.addClient(connecting);
    channel.addClient(closed);

    channel.emit(SAMPLE_EVENT);

    expect(open.send).toHaveBeenCalledTimes(1);
    expect(connecting.send).not.toHaveBeenCalled();
    expect(closed.send).not.toHaveBeenCalled();
  });

  it('does not throw and still reaches other clients when one send throws (Req 8.2)', () => {
    const onSendError = vi.fn();
    const channel = new WebSocketSyncChannel({ onSendError });
    const failing = makeClient();
    failing.send.mockImplementation(() => {
      throw new Error('socket broken');
    });
    const healthy = makeClient();
    channel.addClient(failing);
    channel.addClient(healthy);

    expect(() => channel.emit(SAMPLE_EVENT)).not.toThrow();
    expect(healthy.send).toHaveBeenCalledWith(EXPECTED_PAYLOAD);
    expect(onSendError).toHaveBeenCalledTimes(1);
    expect(onSendError.mock.calls[0]?.[1]).toEqual(SAMPLE_EVENT);
  });

  it('emits nothing and does not throw when there are no clients', () => {
    const channel = new WebSocketSyncChannel();
    expect(() => channel.emit(SAMPLE_EVENT)).not.toThrow();
    expect(channel.clientCount).toBe(0);
  });
});

describe('WebSocketSyncChannel client management', () => {
  it('removes a client when its socket closes', () => {
    const channel = new WebSocketSyncChannel();
    const client = makeClient();
    channel.addClient(client);
    expect(channel.clientCount).toBe(1);

    client.emitClose();

    expect(channel.clientCount).toBe(0);
  });

  it('removeClient stops a client from receiving further events', () => {
    const channel = new WebSocketSyncChannel();
    const client = makeClient();
    channel.addClient(client);
    channel.removeClient(client);

    channel.emit(SAMPLE_EVENT);

    expect(client.send).not.toHaveBeenCalled();
  });
});

describe('handleSyncConnection', () => {
  it('accepts a connection with a valid session cookie and adds it to the channel', async () => {
    const channel = new WebSocketSyncChannel();
    const client = makeClient();
    const authenticate = vi.fn().mockResolvedValue({ actor: { id: 'u-1' } });

    const accepted = await handleSyncConnection({
      client,
      cookieHeader: `${SESSION_COOKIE_NAME}=valid-session`,
      channel,
      authenticate,
    });

    expect(accepted).toBe(true);
    expect(authenticate).toHaveBeenCalledWith('valid-session');
    expect(channel.clientCount).toBe(1);
    expect(client.close).not.toHaveBeenCalled();
  });

  it('rejects and closes a connection with a missing cookie without calling authenticate', async () => {
    const channel = new WebSocketSyncChannel();
    const client = makeClient();
    const authenticate = vi.fn();

    const accepted = await handleSyncConnection({
      client,
      cookieHeader: undefined,
      channel,
      authenticate,
    });

    expect(accepted).toBe(false);
    expect(authenticate).not.toHaveBeenCalled();
    expect(channel.clientCount).toBe(0);
    expect(client.close).toHaveBeenCalledWith(
      WS_POLICY_VIOLATION,
      expect.any(String),
    );
  });

  it('rejects and closes a connection whose session cookie fails authentication', async () => {
    const channel = new WebSocketSyncChannel();
    const client = makeClient();
    const onAuthError = vi.fn();
    const authError = new Error('invalid session');
    const authenticate = vi.fn().mockRejectedValue(authError);

    const accepted = await handleSyncConnection({
      client,
      cookieHeader: `${SESSION_COOKIE_NAME}=expired-session`,
      channel,
      authenticate,
      onAuthError,
    });

    expect(accepted).toBe(false);
    expect(authenticate).toHaveBeenCalledWith('expired-session');
    expect(channel.clientCount).toBe(0);
    expect(client.close).toHaveBeenCalledWith(
      WS_POLICY_VIOLATION,
      expect.any(String),
    );
    expect(onAuthError).toHaveBeenCalledWith(authError);
  });

  it('rejects a connection whose Cookie header lacks the session cookie', async () => {
    const channel = new WebSocketSyncChannel();
    const client = makeClient();
    const authenticate = vi.fn();

    const accepted = await handleSyncConnection({
      client,
      cookieHeader: 'theme=dark; other=1',
      channel,
      authenticate,
    });

    expect(accepted).toBe(false);
    expect(authenticate).not.toHaveBeenCalled();
    expect(channel.clientCount).toBe(0);
    expect(client.close).toHaveBeenCalled();
  });
});

describe('handleSyncConnection — publisher integration (Task 8.3)', () => {
  it('registers client with the publisher using the authenticated userId', async () => {
    const channel = new WebSocketSyncChannel();
    const client = makeClient();
    const authenticate = vi.fn().mockResolvedValue({ actor: { id: 'u-42', displayName: 'Alice', type: 'user' } });
    const publisher = {
      addClient: vi.fn(),
      removeClient: vi.fn(),
    };

    const accepted = await handleSyncConnection({
      client,
      cookieHeader: `${SESSION_COOKIE_NAME}=valid-session`,
      channel,
      authenticate,
      publisher: publisher as any,
    });

    expect(accepted).toBe(true);
    expect(publisher.addClient).toHaveBeenCalledWith(client, 'u-42');
  });

  it('does not register with publisher when authentication fails', async () => {
    const channel = new WebSocketSyncChannel();
    const client = makeClient();
    const authenticate = vi.fn().mockRejectedValue(new Error('invalid'));
    const publisher = {
      addClient: vi.fn(),
      removeClient: vi.fn(),
    };

    const accepted = await handleSyncConnection({
      client,
      cookieHeader: `${SESSION_COOKIE_NAME}=bad-session`,
      channel,
      authenticate,
      publisher: publisher as any,
    });

    expect(accepted).toBe(false);
    expect(publisher.addClient).not.toHaveBeenCalled();
  });

  it('still adds to channel even without publisher (backward compat)', async () => {
    const channel = new WebSocketSyncChannel();
    const client = makeClient();
    const authenticate = vi.fn().mockResolvedValue({ actor: { id: 'u-1' } });

    const accepted = await handleSyncConnection({
      client,
      cookieHeader: `${SESSION_COOKIE_NAME}=session-1`,
      channel,
      authenticate,
      // No publisher passed.
    });

    expect(accepted).toBe(true);
    expect(channel.clientCount).toBe(1);
  });
});
