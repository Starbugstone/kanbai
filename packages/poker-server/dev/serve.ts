import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createFakeForge, loadFakeForgeSeed, type UserConfig } from '@kanbai/core';
import { createServices } from '@kanbai/forges';
import { startServer } from '@kanbai/server';
import { httpOrigin } from '../src/access.js';
import { createKanbaiClient, portFromEnv, Room, startPokerServer } from '../src/index.js';

const BASIC_SEED = fileURLToPath(
  new URL('../../core/test/fixtures/basic-seed.json', import.meta.url),
);
const WEB_DIST = fileURLToPath(new URL('../../web/dist', import.meta.url));
const pokerUrl = httpOrigin(
  'KANBAI_POKER_URL',
  process.env.KANBAI_POKER_URL?.trim() || 'http://localhost:5173',
).origin;

const remote = process.env.KANBAI_URL?.trim();
if (remote && !process.env.POKER_HOST_KEY?.trim())
  throw new Error('Configure POKER_HOST_KEY on both servers.');
const hostKey = process.env.POKER_HOST_KEY?.trim() || randomBytes(32).toString('base64url');
const kanbaiUrl = remote ? httpOrigin('KANBAI_URL', remote).origin : await startFakeKanbai();
const server = await startPokerServer({
  room: new Room(),
  kanbai: createKanbaiClient({ baseUrl: kanbaiUrl }),
  hostKey,
  port: portFromEnv('POKER_DEV_PORT', 4343),
  bind: process.env.POKER_BIND?.trim() || '127.0.0.1',
});
console.log(`Poker dev API on http://127.0.0.1:${String(server.port)} (KanbAI: ${kanbaiUrl})`);
if (remote) {
  console.log(
    `Launch from that KanbAI, started with KANBAI_POKER_URL=${pokerUrl} (the poker web dev server) and this POKER_HOST_KEY.`,
  );
} else if (existsSync(`${WEB_DIST}/index.html`)) {
  console.log(
    `Open ${kanbaiUrl} (fake forge, basic seed) and click Scrum poker in its sidebar: it opens the room at ${pokerUrl}.`,
  );
} else {
  console.log(
    `${kanbaiUrl} has no web app: run \`pnpm --filter @kanbai/web build\`, then open it and click Scrum poker in its sidebar.`,
  );
}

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
  return (
    await startServer({
      services,
      port: 0,
      staticDir: WEB_DIST,
      poker: { url: pokerUrl, key: hostKey },
    })
  ).url;
}
