import { flushPromises, mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { defineComponent } from 'vue';
import { ApiError, NETWORK_ERROR, UNEXPECTED_RESPONSE, createApiClient } from '../api.js';
import { fakeApi, type FakeRoutes } from '../testing/fake-api.js';
import { API_CLIENT, createClientCache, useApi } from './useApi.js';

/** Runs `useApi()` inside a component, as screens do. */
function withApi(routes: FakeRoutes) {
  const api = fakeApi(routes);
  let state!: ReturnType<typeof useApi>;
  mount(
    defineComponent(() => {
      state = useApi();
      return () => null;
    }),
    { global: { provide: api.provide } },
  );
  return state;
}

describe('useApi', () => {
  it('gives the typed body of a success, with loading while it runs', async () => {
    const { call, loading, error } = withApi({
      'GET /api/health': () => Response.json({ ok: true, name: 'KanbAI', mode: 'real' }),
    });

    const pending = call((api) => api.api.health.$get());
    expect(loading.value).toBe(true);
    const health = await pending;

    expect(health?.mode).toBe('real');
    expect(loading.value).toBe(false);
    expect(error.value).toBeNull();
  });

  it('unwraps an { error } body into a typed ApiError', async () => {
    const { call, error } = withApi({
      'GET /api/me': () =>
        Response.json(
          {
            error: {
              code: 'forge-auth',
              message: 'Not logged in to github.com.',
              details: { login: 'gh auth login --hostname github.com' },
            },
          },
          { status: 401 },
        ),
    });

    expect(await call((api) => api.api.me.$get())).toBeUndefined();

    expect(error.value).toBeInstanceOf(ApiError);
    expect(error.value?.status).toBe(401);
    expect(error.value?.code).toBe('forge-auth');
    expect(error.value?.message).toBe('Not logged in to github.com.');
    expect(error.value?.loginCommand).toBe('gh auth login --hostname github.com');
  });

  it('clears the previous error on the next call', async () => {
    let fail = true;
    const { call, error } = withApi({
      'POST /api/refresh': () =>
        fail
          ? Response.json({ error: { code: 'internal-error', message: 'Boom.' } }, { status: 500 })
          : Response.json({ ok: true }),
    });

    await call((api) => api.api.refresh.$post());
    expect(error.value?.code).toBe('internal-error');
    fail = false;
    await call((api) => api.api.refresh.$post());

    expect(error.value).toBeNull();
  });

  it('send throws the ApiError, for callers that must stop on failure', async () => {
    const { send, error } = withApi({});

    await expect(send((api) => api.api.refresh.$post())).rejects.toMatchObject({
      status: 404,
      code: 'not-found',
    });
    expect(error.value?.code).toBe('not-found');
  });

  it('reports a failed response without a KanbAI error body as unexpected', async () => {
    const { call, error } = withApi({
      'GET /api/health': () => new Response('<h1>Bad gateway</h1>', { status: 502 }),
    });

    await call((api) => api.api.health.$get());

    expect(error.value?.status).toBe(502);
    expect(error.value?.code).toBe(UNEXPECTED_RESPONSE);
  });

  it('reports a server that cannot be reached', async () => {
    const client = createApiClient('http://127.0.0.1:4242', {
      fetch: () => Promise.reject(new TypeError('fetch failed')),
    });
    let state!: ReturnType<typeof useApi>;
    mount(
      defineComponent(() => {
        state = useApi();
        return () => null;
      }),
      { global: { provide: { [API_CLIENT as symbol]: client } } },
    );

    await state.call((api) => api.api.health.$get());

    expect(state.error.value?.status).toBe(0);
    expect(state.error.value?.code).toBe(NETWORK_ERROR);
  });
});

describe('createClientCache', () => {
  it('retries on the next caller after a failed load and caches once loaded', async () => {
    let calls = 0;
    const api = fakeApi({
      'GET /api/team': () => {
        calls += 1;
        if (calls === 1) {
          return Response.json(
            { error: { code: 'internal-error', message: 'Temporary failure.' } },
            { status: 500 },
          );
        }
        return Response.json({ team: 'api' });
      },
    });
    const useCachedTeam = createClientCache<
      string | null | undefined,
      { readonly team: string | null }
    >(
      () => undefined,
      (client) => client.api.team.$get(),
      (body) => body.team,
    );
    const read = () => {
      let value!: ReturnType<typeof useCachedTeam>;
      mount(
        defineComponent(() => {
          value = useCachedTeam();
          return () => null;
        }),
        { global: { provide: api.provide } },
      );
      return value;
    };

    const first = read();
    await flushPromises();
    expect(first.value).toBeUndefined();
    expect(calls).toBe(1);

    const second = read();
    await flushPromises();
    expect(second.value).toBe('api');
    expect(calls).toBe(2);

    const third = read();
    await flushPromises();
    expect(third.value).toBe('api');
    expect(calls).toBe(2);
  });
});
