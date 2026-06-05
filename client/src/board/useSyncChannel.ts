// useSyncChannel — live Sync_Channel client (WebSocket) for the board.
//
// Opens a WebSocket to the server's Sync_Channel and keeps the board in sync
// with changes made elsewhere (e.g. by an AI_Agent over MCP). Incoming
// `{ type, entityId, entity }` events update the local Task / Column state via
// the setters from `useBoardData`:
//   • task.updated  → update the card's fields, keep a non-archived card shown (Req 8.3),
//   • task.created  → add the new card in its Column (Req 8.4),
//   • task.archived → hide the card from every Column (Req 8.5),
//   • column.created → add the new Column at its position (Req 8.6).
//
// Connection state is surfaced as 'connected' | 'disconnected' so the
// `<SyncIndicator>` can show a discreet stable / unstable badge (Req 8.7, 8.8).
// While disconnected the hook auto-reconnects on a fixed interval that never
// exceeds 5 seconds (Req 8.9); after a successful reconnect it reloads the board
// data to resync with the Task_Store (Req 8.10).
//
// The WebSocket is injectable (a `socketFactory`) so tests can drive a mock
// socket and fake timers without a real server.

import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';
import type { Column, Task } from '@kanban/domain';
import { applyColumnEvent, applyTaskEvent, parseSyncMessage } from './syncEvents.js';

/** Sync_Channel connection state shown by the indicator (Req 8.7, 8.8). */
export type SyncStatus = 'connected' | 'disconnected';

/**
 * Minimal structural view of a WebSocket the hook needs. The browser's native
 * `WebSocket` satisfies this; tests pass a plain object whose `onopen` /
 * `onmessage` / `onclose` handlers they invoke to simulate the socket.
 */
export interface SyncSocket {
  onopen: ((event?: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event?: unknown) => void) | null;
  onerror?: ((event?: unknown) => void) | null;
  close(): void;
}

/** Factory that opens a socket for `url`. Defaults to the native `WebSocket`. */
export type SocketFactory = (url: string) => SyncSocket;

/** Reconnect interval cap (Req 8.9): never wait longer than 5 seconds. */
export const MAX_RECONNECT_DELAY_MS = 5000;

/** Arguments for {@link useSyncChannel}. */
export interface UseSyncChannelArgs {
  /** Update the board's Task list (from `useBoardData`). */
  setTasks: Dispatch<SetStateAction<Task[]>>;
  /** Update the board's Column list (from `useBoardData`). */
  setColumns: Dispatch<SetStateAction<Column[]>>;
  /** Reload all board data — called after a successful reconnect (Req 8.10). */
  reload: () => void;
  /** WebSocket factory (tests inject a mock); defaults to native `WebSocket`. */
  socketFactory?: SocketFactory;
  /**
   * Reconnect interval in ms (Req 8.9). Clamped to {@link MAX_RECONNECT_DELAY_MS}.
   * Defaults to 3000 ms.
   */
  reconnectDelayMs?: number;
  /**
   * Whether the channel should be open. The board only connects once the user
   * is authenticated and the board is mounted; defaults to true.
   */
  enabled?: boolean;
  /** Override the derived Sync_Channel URL (mainly for tests/deployments). */
  url?: string;
}

/** State returned by {@link useSyncChannel}. */
export interface SyncChannelState {
  /** Current connection state (Req 8.7, 8.8). */
  status: SyncStatus;
}

/**
 * Default WebSocket URL for the Sync_Channel, derived from the REST API base
 * (`VITE_API_BASE_URL`) or the current page origin. `http(s)` is mapped to
 * `ws(s)` and the `/ws` path appended; the session cookie rides along with the
 * upgrade request automatically.
 */
export function deriveSyncUrl(): string {
  const base = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/$/, '');
  if (base.length > 0) {
    return `${base.replace(/^http/, 'ws')}/ws`;
  }
  if (typeof window !== 'undefined' && window.location !== undefined) {
    const { protocol, host } = window.location;
    const wsProtocol = protocol === 'https:' ? 'wss:' : 'ws:';
    return `${wsProtocol}//${host}/ws`;
  }
  return 'ws://localhost/ws';
}

/** The native browser `WebSocket` as a {@link SocketFactory}. */
const defaultSocketFactory: SocketFactory = (url) =>
  new WebSocket(url) as unknown as SyncSocket;

export function useSyncChannel({
  setTasks,
  setColumns,
  reload,
  socketFactory = defaultSocketFactory,
  reconnectDelayMs = 3000,
  enabled = true,
  url,
}: UseSyncChannelArgs): SyncChannelState {
  const [status, setStatus] = useState<SyncStatus>('disconnected');

  // Keep the latest callbacks in refs so the connect effect can stay mounted
  // for the channel's lifetime without reconnecting whenever a prop identity
  // changes (which would tear down and rebuild the socket).
  const setTasksRef = useRef(setTasks);
  const setColumnsRef = useRef(setColumns);
  const reloadRef = useRef(reload);
  const socketFactoryRef = useRef(socketFactory);
  setTasksRef.current = setTasks;
  setColumnsRef.current = setColumns;
  reloadRef.current = reload;
  socketFactoryRef.current = socketFactory;

  // The reconnect interval is capped at 5 seconds (Req 8.9).
  const delay = Math.min(reconnectDelayMs, MAX_RECONNECT_DELAY_MS);
  const targetUrl = url ?? deriveSyncUrl();

  useEffect(() => {
    if (!enabled) {
      return;
    }

    let disposed = false;
    let socket: SyncSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    // True once a connection has dropped, so the *next* successful open is a
    // reconnect and must reload to resync (Req 8.10); the first open does not.
    let reconnecting = false;

    const clearTimer = (): void => {
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    };

    const scheduleReconnect = (): void => {
      if (disposed || reconnectTimer !== null) {
        return;
      }
      reconnecting = true;
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        connect();
      }, delay);
    };

    function connect(): void {
      if (disposed) {
        return;
      }
      let nextSocket: SyncSocket;
      try {
        nextSocket = socketFactoryRef.current(targetUrl);
      } catch {
        // Could not even open a socket; treat as disconnected and retry (Req 8.9).
        setStatus('disconnected');
        scheduleReconnect();
        return;
      }
      socket = nextSocket;

      nextSocket.onopen = (): void => {
        if (disposed) {
          return;
        }
        setStatus('connected');
        // A reconnect (not the initial connect) resyncs board data (Req 8.10).
        if (reconnecting) {
          reconnecting = false;
          reloadRef.current();
        }
      };

      nextSocket.onmessage = (messageEvent): void => {
        if (disposed) {
          return;
        }
        const event = parseSyncMessage(messageEvent.data);
        if (event === null) {
          return;
        }
        if (event.type.startsWith('task.')) {
          setTasksRef.current((prev) => applyTaskEvent(prev, event));
        } else if (event.type.startsWith('column.')) {
          setColumnsRef.current((prev) => applyColumnEvent(prev, event));
        }
      };

      nextSocket.onclose = (): void => {
        if (disposed) {
          return;
        }
        setStatus('disconnected');
        socket = null;
        scheduleReconnect();
      };

      if (nextSocket.onerror !== undefined) {
        nextSocket.onerror = (): void => {
          // Errors precede a close in the browser; the close handler drives the
          // reconnect, so nothing extra is needed here.
        };
      }
    }

    connect();

    return () => {
      disposed = true;
      clearTimer();
      if (socket !== null) {
        // Detach handlers so the teardown close does not trigger a reconnect.
        socket.onopen = null;
        socket.onmessage = null;
        socket.onclose = null;
        if (socket.onerror !== undefined) {
          socket.onerror = null;
        }
        try {
          socket.close();
        } catch {
          /* ignore close failures during teardown */
        }
        socket = null;
      }
    };
    // `delay`, `targetUrl` and `enabled` define the connection; the callbacks
    // are read from refs so they intentionally do not retrigger the effect.
  }, [enabled, delay, targetUrl]);

  return { status };
}
