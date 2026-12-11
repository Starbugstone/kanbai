/*
 * Starts the poker room for the LAN, next to a running `kanbai serve`.
 *
 * POKER_PORT (4343), POKER_BIND (0.0.0.0), KANBAI_URL (http://127.0.0.1:4242), POKER_HOST_KEY
 * (random when unset: the facilitator link changes on each start), POKER_PUBLIC_URL (the team link
 * to print, when this machine's own addresses are not the ones the team reaches, as in Docker),
 * POKER_WEB_DIR (the built web app, `packages/poker-web/dist` by default).
 */
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createKanbaiClient } from './kanbai.js';
import { Room } from './room.js';
import { lanAddresses, portFromEnv, startPokerServer } from './server.js';

const kanbaiUrl = process.env.KANBAI_URL?.trim() || 'http://127.0.0.1:4242';
const hostKey = process.env.POKER_HOST_KEY?.trim() || randomBytes(18).toString('base64url');

const port = portFromEnv('POKER_PORT', 4343);
const publicUrl = process.env.POKER_PUBLIC_URL?.trim();
const teamLinks = publicUrl
  ? [publicUrl]
  : lanAddresses().map((address) => `http://${address}:${String(port)}`);

const server = await startPokerServer({
  room: new Room(),
  kanbai: createKanbaiClient({ baseUrl: kanbaiUrl }),
  hostKey,
  teamUrl: teamLinks[0] ?? null,
  staticDir:
    process.env.POKER_WEB_DIR?.trim() ||
    fileURLToPath(new URL('../../poker-web/dist', import.meta.url)),
  port,
  bind: process.env.POKER_BIND?.trim() || '0.0.0.0',
});

console.log(
  `Scrum poker on port ${String(server.port)}, estimates written through KanbAI at ${kanbaiUrl}`,
);
console.log(
  `Team link:        ${teamLinks.join('  ') || `http://<this machine>:${String(server.port)}`}`,
);
console.log(
  `Facilitator link: http://localhost:${String(server.port)}/#host=${hostKey}  (keep it to yourself)`,
);
