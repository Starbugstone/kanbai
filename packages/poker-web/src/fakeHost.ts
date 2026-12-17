import type { PokerAppType } from '@kanbai/poker-server';
import { hc } from 'hono/client';
import { vi } from 'vitest';
import { send, type Answer, type HostApi } from './api.js';

export interface SentRequest {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

export function fakeHost(answer: (request: SentRequest) => Response | undefined = () => undefined) {
  const requests: SentRequest[] = [];
  const client = hc<PokerAppType>('http://room.test', {
    fetch: (input: RequestInfo | URL, init?: RequestInit) => {
      const request: SentRequest = {
        method: init?.method ?? 'GET',
        path: new URL(input instanceof Request ? input.url : input).pathname,
        body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
      };
      requests.push(request);
      return Promise.resolve(answer(request) ?? new Response(null, { status: 204 }));
    },
  });
  function facilitate<R extends Answer>(request: (api: HostApi) => Promise<R>) {
    return send(request(client.api.host));
  }
  async function host<R extends Answer>(request: (api: HostApi) => Promise<R>) {
    try {
      return await facilitate(request);
    } catch {
      return null;
    }
  }
  const store = { host, facilitate };
  vi.spyOn(store, 'host');
  vi.spyOn(store, 'facilitate');
  return { requests, ...store };
}
