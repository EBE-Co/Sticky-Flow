// Public surface of the Sync_Channel module (task 11.1).
//
// The WebSocket real-time channel that broadcasts Task_Store change events to
// connected Kanban_Board clients. `WebSocketSyncChannel` implements the
// `SyncEmitter` interface Task_Store depends on; `attachSyncChannel` binds the
// channel to an HTTP server with session-cookie authentication on connect.
//
// `SyncPublisher` (task 8.3) adds project-scoped delivery with authorization
// rechecking before delivering events to individual clients.

export {
  WebSocketSyncChannel,
  attachSyncChannel,
  createSyncChannel,
  handleSyncConnection,
  readSessionCookie,
  WS_OPEN,
  WS_POLICY_VIOLATION,
  DEFAULT_SYNC_PATH,
} from './syncChannel.js';
export type {
  SyncClient,
  SyncSessionResult,
  AuthenticateSession,
  WebSocketSyncChannelOptions,
  HandleSyncConnectionParams,
  AttachSyncChannelOptions,
  AttachedSyncChannel,
} from './syncChannel.js';

export {
  SyncPublisher,
  createSyncPublisher,
} from './syncPublisher.js';
export type {
  SyncClientContext,
  ProjectAccessChecker,
  SyncPublisherOptions,
} from './syncPublisher.js';

export {
  ProjectScopedEmitter,
  createProjectScopedEmitter,
} from './projectScopedEmitter.js';
export type {
  TaskProjectResolver as SyncTaskProjectResolver,
  ProjectScopedEmitterOptions,
} from './projectScopedEmitter.js';
