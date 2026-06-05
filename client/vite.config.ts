/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Vite config for the Kanban_Board client.
// Static assets are served from `client/public/` (default `publicDir`), exposed
// at the site root. Repo-local avatars (`assets/avatars/*.png`) are synced into
// `public/assets/avatars/` via the `sync:avatars` script (run on `prebuild`) and
// self-hosted fonts live in `public/assets/fonts/`. This keeps production free of
// ephemeral Google-hosted URLs (avatars/fonts), per the design's asset strategy.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
  },
});
