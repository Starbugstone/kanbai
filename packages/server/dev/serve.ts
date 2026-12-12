/*
 * Development server, started by `pnpm dev` at the root next to the Vite dev server of the web
 * app, which proxies `/api` here. Runs from the TypeScript sources (tsx, `@kanbai/source`).
 *
 * Defaults: `KANBAI_FORGE=fake` with the basic seed of `@kanbai/core`, and, unless
 * `KANBAI_CONFIG` is set, an in-memory configuration that follows every repository of the seed.
 * Nothing reaches the network and the user's own configuration file is left alone.
 * `KANBAI_DEV_API_PORT` moves it off port 4242; Vite reads the same variable for its proxy.
 */
import { fileURLToPath } from 'node:url';
import {
  createFakeForge,
  loadFakeForgeSeed,
  type UserConfig,
  type UserConfigStore,
} from '@kanbai/core';
import { createServices, type ForgeMode } from '@kanbai/forges';
import { startServer } from '../src/index.js';

/** Port the Vite dev server proxies `/api` to (`packages/web/vite.config.ts`). */
const DEV_PORT = devApiPort(process.env.KANBAI_DEV_API_PORT);
const BASIC_SEED = fileURLToPath(
  new URL('../../core/test/fixtures/basic-seed.json', import.meta.url),
);

const forge: ForgeMode = process.env.KANBAI_FORGE === 'real' ? 'real' : 'fake';
const seedFile = process.env.KANBAI_FAKE_SEED?.trim() || BASIC_SEED;
const configFile = process.env.KANBAI_CONFIG?.trim();

const services = await createServices({
  forge,
  seedFile,
  ...(configFile || forge === 'real' ? {} : { config: await seedConfig(seedFile) }),
});
const pokerUrl = process.env.KANBAI_POKER_URL?.trim();
const pokerKey = process.env.POKER_HOST_KEY?.trim();
const server = await startServer({
  services,
  port: DEV_PORT,
  ...(pokerUrl ? { pokerUrl } : {}),
  ...(pokerKey ? { pokerKey } : {}),
});
console.log(`KanbAI dev API on ${server.url} (forge: ${forge}, seed: ${seedFile})`);

/** An in-memory configuration following every repository of the seed. */
async function seedConfig(file: string): Promise<UserConfigStore> {
  const seed = await loadFakeForgeSeed(file);
  // The fake forge gives the seed's defaults (forge kind, host) when the seed leaves them out.
  const { forge: seedForge, host } = createFakeForge(seed);
  let config: UserConfig = {
    version: 1,
    repos: (seed.repos ?? []).map((repo) => ({ forge: seedForge, host, path: repo.path })),
  };
  return {
    read: () => Promise.resolve(config),
    write: (next) => {
      config = next;
      return Promise.resolve();
    },
  };
}

/** `KANBAI_DEV_API_PORT`, 4242 when unset. Same rule as `packages/web/vite.config.ts`. */
function devApiPort(value: string | undefined): number {
  const raw = value?.trim() || '4242';
  const port = Number(raw);
  if (!/^\d+$/.test(raw) || port < 1 || port > 65535) {
    throw new Error(`KANBAI_DEV_API_PORT must be a port from 1 to 65535, got "${raw}".`);
  }
  return port;
}
