import { defaultClientConditions, defaultServerConditions } from 'vite';
import { defineConfig } from 'vitest/config';

// The `@kanbai/source` condition is added to Vite's defaults, which `conditions` would otherwise replace.
export default defineConfig({
  resolve: { conditions: ['@kanbai/source', ...defaultClientConditions] },
  ssr: { resolve: { conditions: ['@kanbai/source', ...defaultServerConditions] } },
});
