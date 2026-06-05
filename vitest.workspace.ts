import { defineWorkspace } from 'vitest/config';

// Monorepo test workspace. The client project carries its own jsdom/test
// config inside `client/vite.config.ts`; domain and server run in Node.
export default defineWorkspace([
  './client/vite.config.ts',
  {
    test: {
      name: 'domain',
      root: './packages/domain',
      environment: 'node',
      include: ['src/**/*.test.ts'],
    },
  },
  {
    test: {
      name: 'server',
      root: './server',
      environment: 'node',
      include: ['src/**/*.test.ts'],
    },
  },
  {
    test: {
      name: 'stdio-bridge',
      root: './packages/stdio-bridge',
      environment: 'node',
      include: ['src/**/*.test.ts'],
    },
  },
]);
