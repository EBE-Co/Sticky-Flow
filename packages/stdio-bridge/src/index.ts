// StickyFlow — Local Stdio Bridge Public API (Task 5.3)
//
// Exports the bridge components for programmatic use and testing.
// The CLI entry point (cli.ts) is the typical launch path for end users.
//
// Requirements: 3.1, 3.2, 3.3, 3.4, 3.5

export { loadBridgeConfig, BridgeConfigError } from './config.js';
export type { BridgeConfig } from './config.js';

export { forwardJsonRpcRequest, BridgeConnectionError } from './httpClient.js';
export type { ForwardResult } from './httpClient.js';

export { LocalStdioBridge } from './stdioBridge.js';
export type { StdioBridgeOptions } from './stdioBridge.js';
