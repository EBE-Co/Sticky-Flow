/// <reference types="vite/client" />

// Augment Vite's env typing with the client-specific variables used by the
// Kanban_Board. `VITE_API_BASE_URL` lets deployments point the REST API client
// at a non-same-origin backend (defaults to same-origin when unset).
interface ImportMetaEnv {
  /** Base URL of the backend REST API (no trailing slash). Empty = same origin. */
  readonly VITE_API_BASE_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
