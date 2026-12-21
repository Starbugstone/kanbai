import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPokerClient, send } from './api.js';

function answering(response: () => Promise<Response>) {
  const fetch = vi.fn<typeof globalThis.fetch>(response);
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('send', () => {
  it('gives the success response, and marks every request as the room page', async () => {
    const fetch = answering(() => Promise.resolve(new Response(null, { status: 204 })));
    const client = createPokerClient('http://room.test');

    const response = await send(client.api.vote.$post({ json: { card: '5', round: 3 } }));

    expect(response.status).toBe(204);
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe('http://room.test/api/vote');
    expect(new Headers(init?.headers).get('x-poker-request')).toBe('1');
    expect(init?.body).toBe('{"card":"5","round":3}');
  });

  it("turns the room's error body into an ApiError", async () => {
    answering(() =>
      Promise.resolve(
        Response.json(
          { error: { code: 'round-changed', message: 'The round moved on.' } },
          { status: 409 },
        ),
      ),
    );

    await expect(
      send(createPokerClient('http://room.test').api.host.reveal.$post({ json: { round: 2 } })),
    ).rejects.toMatchObject({ status: 409, code: 'round-changed', message: 'The round moved on.' });
  });

  it('reports an answer without the error body by its status', async () => {
    answering(() => Promise.resolve(new Response('<h1>Bad gateway</h1>', { status: 502 })));
    const unexpected = Response.json({ error: 'nope' }, { status: 500 });

    await expect(
      send(createPokerClient('http://room.test').api.leave.$post()),
    ).rejects.toMatchObject({ status: 502, code: 'error', message: 'The server answered 502.' });
    answering(() => Promise.resolve(unexpected));
    await expect(
      send(createPokerClient('http://room.test').api.leave.$post()),
    ).rejects.toMatchObject({ status: 500, code: 'error' });
  });

  it('reports a room that does not answer as offline', async () => {
    answering(() => Promise.reject(new TypeError('Failed to fetch')));

    await expect(
      send(createPokerClient('http://room.test').api.leave.$post()),
    ).rejects.toMatchObject({
      status: 0,
      code: 'offline',
      message: 'The poker server does not answer.',
    });
  });
});
