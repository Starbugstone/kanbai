import { createHmac } from 'node:crypto';
import { createServices } from '@kanbai/forges';
import { describe, expect, it } from 'vitest';
import { BASE, ORIGIN, errorOf, memoryConfig } from '../../test/api-harness.js';
import { createApp, type CreateAppOptions } from '../app.js';

const KEY = 'room-key';

async function appWith(poker?: CreateAppOptions['poker']) {
  const services = await createServices({ forge: 'fake', config: memoryConfig(), env: {} });
  return createApp({ services, log: () => undefined, ...(poker === undefined ? {} : { poker }) });
}

type App = Awaited<ReturnType<typeof appWith>>;

const health = async (app: App) => app.request(`${BASE}/api/health`);
const local = (app: App, pathname: string) =>
  app.request(`${BASE}${pathname}`, { method: 'POST', headers: { origin: ORIGIN } });

function expectSigned(ticket: string, key: string, prefix: '' | 'invite.') {
  const [stamp, nonce, signature, ...rest] = ticket.split('.');
  expect(rest).toEqual([]);
  expect(Math.abs(Number(stamp) - Date.now())).toBeLessThan(5_000);
  expect(nonce).toMatch(/^[0-9a-f-]{36}$/);
  expect(signature).toBe(
    createHmac('sha256', key)
      .update(`${prefix}${stamp ?? ''}.${nonce ?? ''}`)
      .digest('base64url'),
  );
}

describe('a KanbAI with a scrum poker room', () => {
  it('links the room origin in health, and never the key', async () => {
    const app = await appWith({ url: ' http://localhost:4343/#invite=team ', key: ` ${KEY} ` });
    const response = await health(app);
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({
      ok: true,
      name: 'KanbAI',
      mode: 'fake',
      pokerUrl: 'http://localhost:4343',
    });
    expect(text).not.toContain(KEY);
  });

  it('redirects a local launch to the room with a facilitator ticket signed by the key', async () => {
    const app = await appWith({ url: 'http://localhost:4343', key: KEY });
    const first = await local(app, '/api/poker/launch');
    const second = await local(app, '/api/poker/launch');
    expect(first.status).toBe(303);
    expect(first.headers.get('cache-control')).toBe('no-store');
    const location = first.headers.get('location') ?? '';
    expect(location).toMatch(/^http:\/\/localhost:4343\/#launch=/);
    expectSigned(location.slice(location.indexOf('=') + 1), KEY, '');
    expect(second.headers.get('location')).not.toBe(location);
    expect((await app.request(`${BASE}/api/poker/launch`, { method: 'POST' })).status).toBe(403);
  });

  it('signs a single-use invitation ticket only on local POST', async () => {
    const app = await appWith({ url: 'http://localhost:4343', key: KEY });
    const first = await local(app, '/api/poker/invite');
    expect(first.status).toBe(200);
    expect(first.headers.get('cache-control')).toBe('no-store');
    const body = (await first.json()) as { pokerUrl: string; ticket: string };
    expect(body.pokerUrl).toBe('http://localhost:4343');
    expectSigned(body.ticket, KEY, 'invite.');
    const second = (await (await local(app, '/api/poker/invite')).json()) as { ticket: string };
    expect(second.ticket).not.toBe(body.ticket);
    expect((await app.request(`${BASE}/api/poker/invite`, { method: 'POST' })).status).toBe(403);
  });
});

describe('a KanbAI without a usable scrum poker room', () => {
  it.each([
    ['no room', undefined],
    ['a blank key', { url: 'http://localhost:4343', key: '  ' }],
    ['a URL that is not one', { url: 'not a url', key: KEY }],
    ['a URL that is not HTTP(S)', { url: 'ftp://localhost:4343', key: KEY }],
    ['a URL with credentials', { url: 'http://ada:secret@localhost:4343', key: KEY }],
  ])('with %s, links no room and answers 404 to both launches', async (_, poker) => {
    const app = await appWith(poker);
    expect(await (await health(app)).json()).toMatchObject({ pokerUrl: null });
    for (const pathname of ['/api/poker/launch', '/api/poker/invite']) {
      const response = await local(app, pathname);
      expect(response.status).toBe(404);
      expect(response.headers.get('location')).toBeNull();
      expect((await errorOf(response)).code).toBe('poker-not-configured');
    }
  });
});
