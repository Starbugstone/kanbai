/*
 * Development server, started by `pnpm --filter @kanbai/poker-server dev` next to the Vite dev
 * server of `@kanbai/poker-web`, which proxies `/api` here (`POKER_DEV_PORT`, 4343 when unset).
 *
 * Without `KANBAI_URL`, it starts its own KanbAI API in-process on the fake forge with the basic
 * seed, on a free port, so estimates land in memory and nothing reaches the network. The
 * facilitator key is `dev`.
 */
import { fileURLToPath } from 'node:url';
import { createFakeForge, loadFakeForgeSeed, type UserConfig } from '@kanbai/core';
import { createServices } from '@kanbai/forges';
import { startServer } from '@kanbai/server';
import { createKanbaiClient, portFromEnv, Room, startPokerServer } from '../src/index.js';

const BASIC_SEED = fileURLToPath(
  new URL('../../core/test/fixtures/basic-seed.json', import.meta.url),
);

const kanbaiUrl = process.env.KANBAI_URL?.trim() || (await startFakeKanbai());
const hostKey = process.env.POKER_HOST_KEY?.trim() || 'dev';
const server = await startPokerServer({
  room: new Room(),
  kanbai: createKanbaiClient({ baseUrl: kanbaiUrl }),
  hostKey,
  port: portFromEnv('POKER_DEV_PORT', 4343),
  bind: process.env.POKER_BIND?.trim() || '127.0.0.1',
});
console.log(`Poker dev API on http://127.0.0.1:${String(server.port)} (KanbAI: ${kanbaiUrl})`);
console.log(`Facilitator: open the Vite URL with #host=${hostKey}`);

async function startFakeKanbai(): Promise<string> {
  const seed = await loadFakeForgeSeed(BASIC_SEED);
  const { forge, host } = createFakeForge(seed);
  let config: UserConfig = {
    version: 1,
    repos: (seed.repos ?? []).map((repo) => ({ forge, host, path: repo.path })),
  };
  const services = await createServices({
    forge: 'fake',
    seedFile: BASIC_SEED,
    config: {
      read: () => Promise.resolve(config),
      write: (next) => {
        config = next;
        return Promise.resolve();
      },
    },
  });
  return (await startServer({ services, port: 0 })).url;
}
