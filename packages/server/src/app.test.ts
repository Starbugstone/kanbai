import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  ForgeAuthError,
  ForgeNotFoundError,
  ForgePermissionError,
  ForgeRateLimitError,
  type UserConfig,
  type UserConfigStore,
} from '@kanbai/core';
import { createForgeProvider, ForgeAuthError as TokenError } from '@kanbai/forges';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp, type CreateAppOptions } from './app.js';
import { INTERNAL_ERROR_MESSAGE, RefusalError, type ErrorBody } from './errors.js';
import { createServices, type Services } from '@kanbai/forges';

const BASE = 'http://127.0.0.1:4242';
const ORIGIN = 'http://127.0.0.1:4242';

function memoryConfig(repos: UserConfig['repos'] = []): UserConfigStore {
  let config: UserConfig = { version: 1, repos };
  return {
    read: () => Promise.resolve(config),
    write: (next) => {
      config = next;
      return Promise.resolve();
    },
  };
}

async function fakeServices(repos: UserConfig['repos'] = []): Promise<Services> {
  return createServices({ forge: 'fake', config: memoryConfig(repos), env: {} });
}

/** Services whose `refresh` throws `error`, to exercise the error handler through a route. */
async function throwingServices(error: unknown): Promise<Services> {
  const services = await fakeServices();
  return {
    ...services,
    refresh: () => {
      throw error;
    },
  };
}

function appWith(services: Services, options: Partial<CreateAppOptions> = {}) {
  const logs: string[] = [];
  const app = createApp({ services, log: (message) => logs.push(message), ...options });
  return { app, logs };
}

const post = (pathname: string, headers: Record<string, string> = { origin: ORIGIN }) => ({
  url: `${BASE}${pathname}`,
  init: { method: 'POST', headers },
});

async function errorOf(response: Response): Promise<ErrorBody['error']> {
  return ((await response.json()) as ErrorBody).error;
}

describe('GET /api/health', () => {
  it('answers ok, with the product name and the forge mode', async () => {
    const { app } = appWith(await fakeServices());
    const response = await app.request(`${BASE}/api/health`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      name: 'KanbAI',
      mode: 'fake',
      pokerUrl: null,
    });
  });

  it('keeps the facilitator secret out of health and issues distinct tickets only on local POST', async () => {
    const { app } = appWith(await fakeServices(), {
      pokerUrl: 'http://localhost:4343/#host=key',
      pokerKey: 'test',
    });
    const response = await app.request(`${BASE}/api/health`);
    expect(await response.json()).toMatchObject({ pokerUrl: 'http://localhost:4343' });
    const launch = post('/api/poker/launch');
    const first = await app.request(launch.url, launch.init);
    const second = await app.request(launch.url, launch.init);
    expect(first.status).toBe(303);
    expect(first.headers.get('location')).toMatch(/^http:\/\/localhost:4343\/#launch=/);
    expect(first.headers.get('location')).not.toBe(second.headers.get('location'));
    expect((await app.request(launch.url, { method: 'POST' })).status).toBe(403);
  });

  it('answers on localhost too', async () => {
    const { app } = appWith(await fakeServices());
    const response = await app.request('http://localhost:4242/api/health');
    expect(response.status).toBe(200);
  });
});

describe('Host check', () => {
  it.each([
    ['another host (DNS rebinding)', 'evil.example:4242'],
    ['another port', '127.0.0.1:5000'],
    ['no port', 'localhost'],
    ['the LAN address', '192.168.1.10:4242'],
  ])('refuses %s with 403', async (_, host) => {
    const { app } = appWith(await fakeServices());
    const response = await app.request(`${BASE}/api/health`, { headers: { host } });
    expect(response.status).toBe(403);
    expect(await errorOf(response)).toEqual({
      code: 'forbidden-host',
      message:
        'This server only answers requests sent to http://127.0.0.1:4242 or http://localhost:4242.',
      details: { host },
    });
  });

  it('checks the port the app was given', async () => {
    const { app } = appWith(await fakeServices(), { port: 5000 });
    expect((await app.request('http://127.0.0.1:5000/api/health')).status).toBe(200);
    expect((await app.request(`${BASE}/api/health`)).status).toBe(403);
  });

  it('protects static files too', async () => {
    const { app } = appWith(await fakeServices(), { staticDir: tmpdir() });
    const response = await app.request('http://evil.example:4242/');
    expect(response.status).toBe(403);
  });
});

describe('Origin check', () => {
  it('accepts a POST from the server origin, on 127.0.0.1 or localhost', async () => {
    const { app } = appWith(await fakeServices());
    for (const origin of ['http://127.0.0.1:4242', 'http://localhost:4242']) {
      const { url, init } = post('/api/refresh', { origin });
      const response = await app.request(url, init);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true });
    }
  });

  it.each([
    ['a foreign origin', { origin: 'https://evil.example' }],
    ['the right host on another port', { origin: 'http://127.0.0.1:5000' }],
    ['the https scheme', { origin: 'https://127.0.0.1:4242' }],
    ['an opaque origin', { origin: 'null' }],
    ['no origin', {}],
  ])('refuses a POST with %s with 403', async (_, headers: Record<string, string>) => {
    let refreshed = false;
    const services = await fakeServices();
    const { app } = appWith({ ...services, refresh: () => (refreshed = true) });
    const { url, init } = post('/api/refresh', headers);
    const response = await app.request(url, init);
    expect(response.status).toBe(403);
    expect((await errorOf(response)).code).toBe('forbidden-origin');
    expect(refreshed).toBe(false);
  });

  it('does not require an origin on GET', async () => {
    const { app } = appWith(await fakeServices());
    const response = await app.request(`${BASE}/api/health`, {
      headers: { origin: 'https://evil.example' },
    });
    expect(response.status).toBe(200);
  });
});

describe('Sec-Fetch-Site check', () => {
  it.each(['cross-site', 'same-site'])(
    'refuses a GET sent from a %s page with 403, before the route runs',
    async (site) => {
      let listed = false;
      const services = await fakeServices();
      const { app } = appWith({
        ...services,
        taskReads: {
          ...services.taskReads,
          listBacklog: (...args) => {
            listed = true;
            return services.taskReads.listBacklog(...args);
          },
        },
      });
      const response = await app.request(`${BASE}/api/backlog`, {
        headers: { 'sec-fetch-site': site },
      });
      expect(response.status).toBe(403);
      expect(await errorOf(response)).toEqual({
        code: 'forbidden-site',
        message:
          'This server only answers API requests sent from http://127.0.0.1:4242 or http://localhost:4242.',
        details: { site },
      });
      expect(listed).toBe(false);
    },
  );

  it('refuses a cross-site POST even with the server origin', async () => {
    const { url, init } = post('/api/refresh', { origin: ORIGIN, 'sec-fetch-site': 'cross-site' });
    const { app } = appWith(await fakeServices());
    const response = await app.request(url, init);
    expect(response.status).toBe(403);
    expect((await errorOf(response)).code).toBe('forbidden-site');
  });

  it.each([
    ['same-origin', { 'sec-fetch-site': 'same-origin' }],
    ['none (a URL the user opened)', { 'sec-fetch-site': 'none' }],
    ['no header (not a browser)', {}],
  ])('accepts a GET with %s', async (_, headers: Record<string, string>) => {
    const { app } = appWith(await fakeServices());
    const response = await app.request(`${BASE}/api/backlog`, { headers });
    expect(response.status).toBe(200);
  });

  it('lets a link from another site open the web app', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'kanbai-static-'));
    try {
      await writeFile(path.join(dir, 'index.html'), '<!doctype html><title>KanbAI</title>');
      const { app } = appWith(await fakeServices(), { staticDir: dir });
      const response = await app.request(`${BASE}/backlog`, {
        headers: { 'sec-fetch-site': 'cross-site' },
      });
      expect(response.status).toBe(200);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('framing', () => {
  function expectNoFraming(response: Response) {
    expect(response.headers.get('x-frame-options')).toBe('DENY');
    expect(response.headers.get('content-security-policy')).toBe("frame-ancestors 'none'");
  }

  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'kanbai-web-'));
    await mkdir(path.join(dir, 'assets'));
    await writeFile(path.join(dir, 'index.html'), '<!doctype html><div id="app"></div>');
    await writeFile(path.join(dir, 'assets', 'app.js'), 'console.log("app");');
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('forbids framing the web app, its client-side routes and its files', async () => {
    const { app } = appWith(await fakeServices(), { staticDir: dir });
    for (const route of ['/', '/sprints/close', '/assets/app.js']) {
      const response = await app.request(`${BASE}${route}`);
      expect(response.status).toBe(200);
      expectNoFraming(response);
    }
  });

  it('forbids framing API answers, successful or not', async () => {
    const { app } = appWith(await fakeServices(), { staticDir: dir });
    const ok = await app.request(`${BASE}/api/health`);
    expect(ok.status).toBe(200);
    expectNoFraming(ok);
    const refresh = post('/api/refresh');
    const posted = await app.request(refresh.url, refresh.init);
    expect(posted.status).toBe(200);
    expectNoFraming(posted);
    const missing = await app.request(`${BASE}/api/nothing`);
    expect(missing.status).toBe(404);
    expectNoFraming(missing);
  });

  it('forbids framing refusals and errors too', async () => {
    const { app } = appWith(await fakeServices(), { staticDir: dir });
    const host = await app.request('http://evil.example:4242/sprints/close');
    expect(host.status).toBe(403);
    expectNoFraming(host);
    const origin = post('/api/refresh', { origin: 'http://evil.example' });
    const refused = await app.request(origin.url, origin.init);
    expect(refused.status).toBe(403);
    expectNoFraming(refused);
    const { app: failing } = appWith(await throwingServices(new Error('boom')));
    const refresh = post('/api/refresh');
    const failed = await failing.request(refresh.url, refresh.init);
    expect(failed.status).toBe(500);
    expectNoFraming(failed);
  });
});

describe('POST /api/refresh', () => {
  it('clears the caches of the services', async () => {
    const services = await fakeServices();
    let refreshes = 0;
    const { app } = appWith({ ...services, refresh: () => (refreshes += 1) });
    const { url, init } = post('/api/refresh');
    await app.request(url, init);
    expect(refreshes).toBe(1);
  });
});

describe('error mapping', () => {
  it.each([
    ['invalid-rules', 422],
    ['missing-rules', 422],
    ['forge-required', 422],
    ['forge-mismatch', 422],
    ['repo-not-found', 422],
    ['not-followed', 409],
  ] as const)(
    'answers the refusal %s with %i and its code, message and details',
    async (code, status) => {
      const refusal = { ok: false as const, code, message: `Refused: ${code}.`, details: { a: 1 } };
      const { app } = appWith(await throwingServices(new RefusalError(refusal)));
      const { url, init } = post('/api/refresh');
      const response = await app.request(url, init);
      expect(response.status).toBe(status);
      expect(await response.json()).toEqual({
        error: { code, message: `Refused: ${code}.`, details: { a: 1 } },
      });
    },
  );

  it('answers a refused token with 401, the gh auth login hint and the login command', async () => {
    // The real GitHub adapter, answered 401 by a mocked fetch.
    const forgeProvider = createForgeProvider({
      tokenProvider: { getToken: () => Promise.resolve('expired'), clearCache: () => undefined },
      fetch: () => Promise.resolve(Response.json({ message: 'Bad credentials' }, { status: 401 })),
    });
    const refused = await forgeProvider('github', 'github.com')
      .getCurrentUser()
      .catch((error: unknown) => error);
    const { app } = appWith(await throwingServices(refused));
    const { url, init } = post('/api/refresh');
    const response = await app.request(url, init);
    expect(response.status).toBe(401);
    const error = await errorOf(response);
    expect(error.code).toBe('forge-auth');
    expect(error.message).toContain('gh auth login --hostname github.com');
    expect(error.details).toEqual({
      forge: 'github',
      host: 'github.com',
      login: 'gh auth login --hostname github.com',
    });
  });

  it('answers a missing token with 401, the message of the token provider and the login command', async () => {
    const message =
      'The GitHub CLI (gh) has no token for github.com. Run: gh auth login --hostname github.com';
    const error = new TokenError('not-logged-in', message, { forge: 'github', host: 'github.com' });
    const { app } = appWith(await throwingServices(error));
    const { url, init } = post('/api/refresh');
    const response = await app.request(url, init);
    expect(response.status).toBe(401);
    expect(await errorOf(response)).toEqual({
      code: 'forge-auth',
      message,
      details: {
        forge: 'github',
        host: 'github.com',
        login: 'gh auth login --hostname github.com',
        reason: 'not-logged-in',
      },
    });
  });

  it.each([
    ['cli-missing', 'The GitHub CLI (gh) is not installed or not on the PATH.'],
    ['timeout', 'The GitHub CLI (gh) did not answer within 10 s.'],
  ] as const)(
    'gives no login command when the token is missing for %s',
    async (reason, message) => {
      const error = new TokenError(reason, message, { forge: 'github', host: 'github.com' });
      const { app } = appWith(await throwingServices(error));
      const { url, init } = post('/api/refresh');
      const response = await app.request(url, init);
      expect(response.status).toBe(401);
      expect(await errorOf(response)).toEqual({
        code: 'forge-auth',
        message,
        details: { forge: 'github', host: 'github.com', reason },
      });
    },
  );

  it('answers a GitLab auth error with the glab login command', async () => {
    const error = new ForgeAuthError('GitLab refused the token.', {
      forge: 'gitlab',
      host: 'gitlab.example.com',
      status: 401,
    });
    const { app } = appWith(await throwingServices(error));
    const { url, init } = post('/api/refresh');
    const response = await app.request(url, init);
    expect(response.status).toBe(401);
    expect((await errorOf(response)).details).toMatchObject({
      login: 'glab auth login --hostname gitlab.example.com',
    });
  });

  it('answers a permission denied with 403 forge-forbidden, without a login command', async () => {
    const error = new ForgePermissionError('GitLab refused the action: permission denied.', {
      forge: 'gitlab',
      host: 'gitlab.example.com',
      status: 403,
    });
    const { app } = appWith(await throwingServices(error));
    const { url, init } = post('/api/refresh');
    const response = await app.request(url, init);
    expect(response.status).toBe(403);
    expect(await errorOf(response)).toEqual({
      code: 'forge-forbidden',
      message: 'GitLab refused the action: permission denied.',
      details: { forge: 'gitlab', host: 'gitlab.example.com' },
    });
  });

  it('answers a reached rate limit with 429 and Retry-After', async () => {
    const resetAt = new Date(Date.now() + 60_000).toISOString();
    const error = new ForgeRateLimitError('GitHub rate limit reached.', {
      forge: 'github',
      host: 'github.com',
      status: 403,
      resetAt,
    });
    const { app } = appWith(await throwingServices(error));
    const { url, init } = post('/api/refresh');
    const response = await app.request(url, init);
    expect(response.status).toBe(429);
    expect(Number(response.headers.get('retry-after'))).toBeGreaterThan(50);
    expect(await errorOf(response)).toEqual({
      code: 'forge-rate-limit',
      message: 'GitHub rate limit reached.',
      details: { forge: 'github', host: 'github.com', resetAt },
    });
  });

  it('answers a forge "not found" with 404', async () => {
    const error = new ForgeNotFoundError('Issue acme/api#9 not found on github.com.', {
      forge: 'github',
      host: 'github.com',
      status: 404,
    });
    const { app } = appWith(await throwingServices(error));
    const { url, init } = post('/api/refresh');
    const response = await app.request(url, init);
    expect(response.status).toBe(404);
    expect(await errorOf(response)).toEqual({
      code: 'forge-not-found',
      message: 'Issue acme/api#9 not found on github.com.',
      details: { forge: 'github', host: 'github.com' },
    });
  });

  it('answers an unexpected error with 500 and a generic message, and logs it without tokens', async () => {
    const token = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789';
    const { app, logs } = appWith(
      await throwingServices(new Error(`request failed with Authorization: Bearer ${token}`)),
    );
    const { url, init } = post('/api/refresh');
    const response = await app.request(url, init);
    expect(response.status).toBe(500);
    expect(await errorOf(response)).toEqual({
      code: 'internal-error',
      message: INTERNAL_ERROR_MESSAGE,
      details: null,
    });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('request failed with Authorization: Bearer [redacted]');
    expect(logs[0]).not.toContain(token);
  });

  it('answers an unknown API route with a JSON 404', async () => {
    const { app } = appWith(await fakeServices());
    const response = await app.request(`${BASE}/api/nothing`);
    expect(response.status).toBe(404);
    expect(await errorOf(response)).toEqual({
      code: 'not-found',
      message: 'No API route GET /api/nothing.',
      details: null,
    });
  });
});

describe('GET /api/me', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'kanbai-server-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('gives the current user of every followed host, once per host', async () => {
    const seedFile = path.join(dir, 'seed.json');
    await writeFile(
      seedFile,
      JSON.stringify({
        forge: 'github',
        host: 'github.com',
        currentUser: { login: 'alice', name: 'Alice', avatarUrl: 'https://avatars.example/a' },
      }),
    );
    const services = await createServices({
      forge: 'fake',
      env: { KANBAI_FAKE_SEED: seedFile },
      config: memoryConfig([
        { forge: 'github', host: 'github.com', path: 'acme/api' },
        { forge: 'github', host: 'GitHub.com', path: 'acme/web' },
        { forge: 'gitlab', host: 'gitlab.example.com', path: 'group/web' },
      ]),
    });
    const { app } = appWith(services);
    const response = await app.request(`${BASE}/api/me`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      hosts: [
        {
          ok: true,
          forge: 'github',
          host: 'github.com',
          user: { login: 'alice', name: 'Alice', avatarUrl: 'https://avatars.example/a' },
        },
        {
          ok: true,
          forge: 'gitlab',
          host: 'gitlab.example.com',
          user: { login: 'me', name: 'Me', avatarUrl: 'https://gitlab.example.com/avatars/me' },
        },
      ],
    });
  });

  it('reports a host whose user cannot be read, without failing the others', async () => {
    const services = await fakeServices([
      { forge: 'github', host: 'github.com', path: 'acme/api' },
      { forge: 'github', host: 'ghe.example.com', path: 'acme/api' },
    ]);
    const forgeProvider: Services['forgeProvider'] = (forge, host) => {
      const client = services.forgeProvider(forge, host);
      if (host !== 'ghe.example.com') return client;
      return {
        ...client,
        getCurrentUser: () =>
          Promise.reject(
            new ForgeAuthError(
              'ghe.example.com refused the token. Run: gh auth login --hostname ghe.example.com',
              { forge, host, status: 401 },
            ),
          ),
      };
    };
    const { app } = appWith({ ...services, forgeProvider });
    const body = (await (await app.request(`${BASE}/api/me`)).json()) as { hosts: unknown[] };
    expect(body.hosts).toEqual([
      expect.objectContaining({ ok: true, host: 'github.com' }),
      {
        ok: false,
        forge: 'github',
        host: 'ghe.example.com',
        error: {
          code: 'forge-auth',
          message:
            'ghe.example.com refused the token. Run: gh auth login --hostname ghe.example.com',
          details: {
            forge: 'github',
            host: 'ghe.example.com',
            login: 'gh auth login --hostname ghe.example.com',
          },
        },
      },
    ]);
  });

  it('gives no host when no repository is followed', async () => {
    const { app } = appWith(await fakeServices());
    expect(await (await app.request(`${BASE}/api/me`)).json()).toEqual({ hosts: [] });
  });
});

describe('static web app', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'kanbai-web-'));
    await mkdir(path.join(dir, 'assets'));
    await writeFile(path.join(dir, 'index.html'), '<!doctype html><div id="app"></div>');
    await writeFile(path.join(dir, 'assets', 'app.js'), 'console.log("app");');
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('serves the files of the static directory', async () => {
    const { app } = appWith(await fakeServices(), { staticDir: dir });
    const response = await app.request(`${BASE}/assets/app.js`);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toMatch(/javascript/);
    expect(await response.text()).toBe('console.log("app");');
  });

  it('serves index.html at the root', async () => {
    const { app } = appWith(await fakeServices(), { staticDir: dir });
    const response = await app.request(`${BASE}/`);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('<!doctype html><div id="app"></div>');
  });

  it('falls back to index.html for client-side routes', async () => {
    const { app } = appWith(await fakeServices(), { staticDir: dir });
    for (const route of ['/backlog', '/tasks/acme/api/12', '/reports/3/report']) {
      const response = await app.request(`${BASE}${route}`);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toMatch(/text\/html/);
      expect(await response.text()).toBe('<!doctype html><div id="app"></div>');
    }
  });

  it('falls back to index.html for a page navigation to a path with a dot', async () => {
    const { app } = appWith(await fakeServices(), { staticDir: dir });
    const response = await app.request(`${BASE}/tasks/acme/my.repo`, {
      headers: { accept: 'text/html,application/xhtml+xml,*/*;q=0.8' },
    });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('<!doctype html><div id="app"></div>');
  });

  it('answers 404 for a missing asset, even for a page navigation', async () => {
    const { app } = appWith(await fakeServices(), { staticDir: dir });
    for (const accept of ['*/*', 'text/html']) {
      const response = await app.request(`${BASE}/assets/index-0ldh4sh.js`, {
        headers: { accept },
      });
      expect(response.status).toBe(404);
      expect(await response.text()).not.toContain('<div id="app">');
    }
  });

  it('answers 404 for a missing file outside the page navigations', async () => {
    const { app } = appWith(await fakeServices(), { staticDir: dir });
    const response = await app.request(`${BASE}/favicon.ico`, { headers: { accept: 'image/*' } });
    expect(response.status).toBe(404);
    expect((await errorOf(response)).code).toBe('not-found');
  });

  it('never falls back to index.html under /api', async () => {
    const { app } = appWith(await fakeServices(), { staticDir: dir });
    const response = await app.request(`${BASE}/api/tasks`);
    expect(response.status).toBe(404);
    expect((await errorOf(response)).code).toBe('not-found');
  });

  it('does not serve files outside the static directory', async () => {
    await writeFile(path.join(path.dirname(dir), 'kanbai-secret.txt'), 'outside-content');
    try {
      const { app } = appWith(await fakeServices(), { staticDir: dir });
      const response = await app.request(`${BASE}/..%2Fkanbai-secret.txt`);
      expect(await response.text()).not.toContain('outside-content');
    } finally {
      await rm(path.join(path.dirname(dir), 'kanbai-secret.txt'), { force: true });
    }
  });

  it('serves only the API without a static directory', async () => {
    const { app } = appWith(await fakeServices());
    const response = await app.request(`${BASE}/backlog`);
    expect(response.status).toBe(404);
  });
});
