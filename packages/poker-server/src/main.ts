import { fileURLToPath } from 'node:url';
import { httpOrigin } from './access.js';
import { createKanbaiClient } from './kanbai.js';
import { Room } from './room.js';
import { lanAddresses, portFromEnv, startPokerServer } from './server.js';

const kanbaiUrl = httpOrigin(
  'KANBAI_URL',
  process.env.KANBAI_URL?.trim() || 'http://127.0.0.1:4242',
).origin;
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
