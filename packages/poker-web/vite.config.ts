import tailwindcss from '@tailwindcss/vite';
import vue from '@vitejs/plugin-vue';
import { defaultClientConditions } from 'vite';
import { defineConfig } from 'vitest/config';

/** The poker dev server (`packages/poker-server/dev/serve.ts`), on `POKER_DEV_PORT` (4343 when unset). */
const API_DEV_ORIGIN = `http://127.0.0.1:${process.env.POKER_DEV_PORT?.trim() || '4343'}`;

export default defineConfig({
  plugins: [vue(), tailwindcss()],
  resolve: { conditions: ['@kanbai/source', ...defaultClientConditions] },
  // The illustrations (`src/art`) stay separate files: a seat loads its own portrait, not all 32.
  build: { license: { fileName: 'THIRD-PARTY-LICENSES.md' }, assetsInlineLimit: 0 },
  server: {
    host: process.env.POKER_DEV_HOST?.trim() || 'localhost',
    proxy: { '/api': { target: API_DEV_ORIGIN } },
  },
  test: {
    environment: 'jsdom',
  },
});
