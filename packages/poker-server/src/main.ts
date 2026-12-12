/*
 * Starts the poker room for the LAN, next to a running `kanbai serve`.
 *
 * POKER_PORT (4343), POKER_BIND (0.0.0.0), KANBAI_URL (http://127.0.0.1:4242), POKER_HOST_KEY
 * (shared with the local KanbAI launcher), POKER_PUBLIC_URL (the origin the team reaches),
 * POKER_WEB_DIR (the built web app, `packages/poker-web/dist` by default).
 */
import { fileURLToPath } from 'node:url';
import { createKanbaiClient } from './kanbai.js';
import { Room } from './room.js';
import { lanAddresses, portFromEnv, startPokerServer } from './server.js';

const kanbaiUrl = process.env.KANBAI_URL?.trim() || 'http://127.0.0.1:4242';
const hostKey = process.env.POKER_HOST_KEY?.trim();
if (!hostKey) throw new Error('Set POKER_HOST_KEY and configure the facilitator launch in KanbAI.');

const port = portFromEnv('POKER_PORT', 4343);
const publicUrl = process.env.POKER_PUBLIC_URL?.trim();
const lan = lanAddresses()[0];
const teamUrl = publicUrl || (lan ? `http://${lan}:${String(port)}` : null);

const server = await startPokerServer({
  room: new Room(),
  kanbai: createKanbaiClient({ baseUrl: kanbaiUrl }),
  hostKey,
  teamUrl,
  staticDir:
    process.env.POKER_WEB_DIR?.trim() ||
    fileURLToPath(new URL('../../poker-web/dist', import.meta.url)),
  port,
  bind: process.env.POKER_BIND?.trim() || '0.0.0.0',
});

console.log(
  `Scrum poker on port ${String(server.port)}, estimates written through KanbAI at ${kanbaiUrl}`,
);
console.log('Open Scrum poker from the KanbAI sidebar to facilitate.');
