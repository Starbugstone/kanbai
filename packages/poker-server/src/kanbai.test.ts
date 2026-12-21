import { createHmac, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createPokerApp } from './app.js';
import { createKanbaiClient, KanbaiError } from './kanbai.js';
import type { ErrorBody } from './protocol.js';
import { Room } from './room.js';

const KANBAI = 'http://127.0.0.1:4999';
const POKER = 'http://127.0.0.1:4343';
const HOST_KEY = 'secret-host-key';

const unreachable: typeof fetch = () => Promise.reject(new TypeError('fetch failed'));
const unavailable: typeof fetch = () =>
  Promise.resolve(
    new Response('<html><body>Service Unavailable</body></html>', {
      status: 503,
      headers: { 'content-type': 'text/html' },
    }),
  );

async function listingError(fetchFn: typeof fetch): Promise<KanbaiError> {
  const kanbai = createKanbaiClient({ baseUrl: `${KANBAI}/`, fetch: fetchFn });
  const error: unknown = await kanbai.listTasks().catch((thrown: unknown) => thrown);
  if (!(error instanceof KanbaiError)) throw new Error('Expected a KanbaiError.');
  return error;
}

async function backlogThroughRoom(fetchFn: typeof fetch) {
  const app = createPokerApp({
    room: new Room(),
    kanbai: createKanbaiClient({ baseUrl: KANBAI, fetch: fetchFn }),
    hostKey: HOST_KEY,
  });
  const data = `${String(Date.now())}.${randomUUID()}`;
  const ticket = `${data}.${createHmac('sha256', HOST_KEY).update(data).digest('base64url')}`;
  const launch = await app.request(`${POKER}/api/launch`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-poker-request': '1', origin: POKER },
    body: JSON.stringify({ ticket }),
  });
  const cookie = launch.headers.get('set-cookie')?.split(';')[0] ?? '';
  const response = await app.request(`${POKER}/api/host/tasks`, { headers: { cookie } });
  return { status: response.status, error: ((await response.json()) as ErrorBody).error };
}

describe('KanbAI client', () => {
  it('says KanbAI does not answer, naming where it was asked, when the request fails', async () => {
    expect(await listingError(unreachable)).toMatchObject({
      status: 502,
      code: 'kanbai-unreachable',
      message: `KanbAI does not answer on ${KANBAI}.`,
    });
    expect(await backlogThroughRoom(unreachable)).toEqual({
      status: 502,
      error: { code: 'kanbai-unreachable', message: `KanbAI does not answer on ${KANBAI}.` },
    });
  });

  it('gives up on an estimate KanbAI does not finish writing, so the room can decide again', async () => {
    const hanging: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('The operation timed out.', 'TimeoutError'));
        });
      });
    const kanbai = createKanbaiClient({ baseUrl: KANBAI, fetch: hanging, estimateTimeoutMs: 20 });
    const task = {
      ref: 'acme/api#1',
      host: 'github.com',
      path: 'acme/api',
      number: 1,
      title: 'Task',
      url: 'https://github.com/acme/api/issues/1',
      type: null,
      priority: 'normal',
      estimate: null,
      missingStoryPoints: false,
    };

    await expect(kanbai.setStoryPoints(task, 3)).rejects.toMatchObject({
      status: 502,
      code: 'kanbai-unreachable',
    });
  });

  it('names the status of an error KanbAI answers without a JSON body', async () => {
    expect(await listingError(unavailable)).toMatchObject({
      status: 503,
      code: 'kanbai-error',
      message: 'KanbAI answered 503.',
    });
    expect(await backlogThroughRoom(unavailable)).toEqual({
      status: 502,
      error: { code: 'kanbai-error', message: 'KanbAI answered 503.' },
    });
  });
});
