import { defaultClientConditions, defaultServerConditions } from 'vite';
import { defineConfig } from 'vitest/config';

// Resolve workspace packages to their TypeScript sources, so tests never need a build first.
// The `@kanbai/source` condition is added to Vite's defaults, which `conditions` would otherwise replace.
export default defineConfig({
  resolve: { conditions: ['@kanbai/source', ...defaultClientConditions] },
  ssr: { resolve: { conditions: ['@kanbai/source', ...defaultServerConditions] } },
});
