import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Room, createKanbaiClient, createPokerApp } from '@kanbai/poker-server';
import { DEFAULT_PORT as SERVER_DEFAULT_PORT, type RunningServer } from '@kanbai/server';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  createServicesFromEnv,
  DEFAULT_PORT,
  readVersion,
  parsePort,
  runCli,
  type CliErrorOutput,
  type CliRuntime,
  type ServeOutput,
} from './index.js';
import { parseReleaseVersion } from './version.js';

const INDEX_HTML = '<!doctype html><title>KanbAI</title><div id="app"></div>';
const HOST_KEY = 'shared-room-key';
const POKER_ENV = {
  KANBAI_POKER_URL: ' http://localhost:4343/#invite=team ',
  POKER_HOST_KEY: HOST_KEY,
};

function redeem(key: string, ticket: string): Promise<Response> {
  const kanbai = createKanbaiClient({
    baseUrl: 'http://127.0.0.1:4242',
    fetch: () => Promise.reject(new TypeError('The launch reads nothing from KanbAI.')),
  });
  const room = createPokerApp({ room: new Room(), kanbai, hostKey: key });
  return Promise.resolve(
    room.request('http://localhost:4343/api/launch', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-poker-request': '1' },
      body: JSON.stringify({ ticket }),
    }),
  );
}

let dir: string;
let webDir: string;
let env: Record<string, string>;
let servers: RunningServer[];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'kanbai-serve-'));
  webDir = join(dir, 'web');
  await mkdir(webDir);
  await writeFile(join(webDir, 'index.html'), INDEX_HTML);
  await writeFile(join(dir, 'config.json'), JSON.stringify({ version: 1, repos: [] }));
  env = { KANBAI_FORGE: 'fake', KANBAI_CONFIG: join(dir, 'config.json') };
  servers = [];
});

afterEach(async () => {
  await Promise.all(servers.map((server) => server.close()));
  await rm(dir, { recursive: true, force: true });
});

interface Run {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

async function run(
  argv: string[],
  serveRuntime: CliRuntime['serve'] = {},
  cliRuntime: Partial<Pick<CliRuntime, 'env' | 'serverServices' | 'stderr'>> = {},
  version?: string,
): Promise<Run & { server: RunningServer | undefined }> {
  const running = start(argv, serveRuntime, cliRuntime, version);
  const code = await running.code;
  return { code, stdout: running.stdout(), stderr: running.stderr(), server: running.server() };
}

/** `run`, without waiting for the command to return: its output so far, and its server. */
function start(
  argv: string[],
  serveRuntime: CliRuntime['serve'] = {},
  cliRuntime: Partial<Pick<CliRuntime, 'env' | 'serverServices' | 'stderr'>> = {},
  version?: string,
) {
  let stdout = '';
  let stderr = '';
  /** Every write, in order: `out:` or `err:`, then the text. */
  const writes: string[] = [];
  let server: RunningServer | undefined;
  const code = runCli(
    ['serve', ...argv],
    {
      ...cliRuntime,
      stdout: (text) => {
        stdout += text;
        writes.push(`out:${text}`);
      },
      stderr:
        cliRuntime.stderr ??
        ((text) => {
          stderr += text;
          writes.push(`err:${text}`);
        }),
      env: { ...env, ...cliRuntime.env },
      cwd: dir,
      serve: {
        webDir,
        openBrowser: () => Promise.resolve(),
        ...serveRuntime,
        started: (running) => {
          server = running;
          servers.push(running);
        },
      },
    },
    version,
  );
  return {
    code,
    stdout: () => stdout,
    stderr: () => stderr,
    writes: () => writes,
    server: () => server,
  };
}

/** Listens on a free port of 127.0.0.1, so `kanbai serve` finds it in use. */
async function occupyPort(): Promise<{ port: number; close: () => Promise<void> }> {
  const blocker: Server = createServer();
  await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', resolve));
  const address = blocker.address();
  if (address === null || typeof address === 'string') throw new Error('no port');
  return {
    port: address.port,
    close: () => new Promise((resolve) => blocker.close(() => resolve())),
  };
}

describe('kanbai serve', () => {
  it('serves the web app and the API on 127.0.0.1, and prints the URL', async () => {
    const result = await run(['--port', '0', '--no-open']);
    expect(result.code).toBe(0);
    expect(result.stderr).toBe('');
    const url = result.server?.url;
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(result.stdout).toBe(
      `KanbAI is running on ${String(url)} (fake forge)\nPress Ctrl+C to stop.\n`,
    );

    const page = await fetch(`${String(url)}/`);
    expect(page.status).toBe(200);
    expect(await page.text()).toBe(INDEX_HTML);
    // Client-side routes get the app too.
    expect(await (await fetch(`${String(url)}/reports/3`)).text()).toBe(INDEX_HTML);

    const health = await fetch(`${String(url)}/api/health`);
    expect(await health.json()).toEqual({ ok: true, name: 'KanbAI', mode: 'fake', pokerUrl: null });
    const launch = await fetch(`${String(url)}/api/poker/launch`, {
      method: 'POST',
      headers: { origin: String(url) },
      redirect: 'manual',
    });
    expect(launch.status).toBe(404);
  });

  it('launches the scrum poker room of KANBAI_POKER_URL with a ticket of POKER_HOST_KEY', async () => {
    const result = await run(['--port', '0', '--no-open'], {}, { env: POKER_ENV });
    expect(result.code).toBe(0);
    expect(result.stderr).toBe('');
    const url = String(result.server?.url);
    const health = await (await fetch(`${url}/api/health`)).text();
    expect(JSON.parse(health)).toMatchObject({ pokerUrl: 'http://localhost:4343' });
    expect(health).not.toContain(HOST_KEY);

    const launch = await fetch(`${url}/api/poker/launch`, {
      method: 'POST',
      headers: { origin: url },
      redirect: 'manual',
    });
    expect(launch.status).toBe(303);
    const location = launch.headers.get('location') ?? '';
    expect(location).toMatch(/^http:\/\/localhost:4343\/#launch=[^.]+\.[^.]+\.[^.]+$/);
    const ticket = location.slice(location.indexOf('=') + 1);

    expect((await redeem(HOST_KEY, ticket)).status).toBe(204);
    expect((await redeem('another-key', ticket)).status).toBe(403);
  });

  it.each([
    [
      'only KANBAI_POKER_URL',
      { KANBAI_POKER_URL: POKER_ENV.KANBAI_POKER_URL },
      'KANBAI_POKER_URL is set without POKER_HOST_KEY',
    ],
    [
      'a blank POKER_HOST_KEY',
      { ...POKER_ENV, POKER_HOST_KEY: '  ' },
      'KANBAI_POKER_URL is set without POKER_HOST_KEY',
    ],
    [
      'only POKER_HOST_KEY',
      { POKER_HOST_KEY: HOST_KEY },
      'POKER_HOST_KEY is set without KANBAI_POKER_URL',
    ],
    [
      'a KANBAI_POKER_URL that is not HTTP(S)',
      { ...POKER_ENV, KANBAI_POKER_URL: 'ftp://localhost:4343' },
      'KANBAI_POKER_URL is not an HTTP or HTTPS URL without credentials',
    ],
  ])('with %s, warns, links no room and refuses the launch', async (_, extraEnv, warning) => {
    const result = await run(['--port', '0', '--no-open'], {}, { env: extraEnv });
    expect(result.code).toBe(0);
    expect(result.stderr).toBe(`warning: ${warning}: the Scrum poker link stays off.\n`);
    const json = await run(['--port', '0', '--no-open', '--json'], {}, { env: extraEnv });
    expect(json.code).toBe(0);
    expect(json.stderr).toBe('');
    expect(JSON.parse(json.stdout)).toEqual({
      url: json.server?.url,
      port: json.server?.port,
      forge: 'fake',
      warnings: [`${warning}: the Scrum poker link stays off.`],
    });
    const url = String(result.server?.url);
    expect(await (await fetch(`${url}/api/health`)).json()).toMatchObject({ pokerUrl: null });
    const launch = await fetch(`${url}/api/poker/launch`, {
      method: 'POST',
      headers: { origin: url },
      redirect: 'manual',
    });
    expect(launch.status).toBe(404);
  });

  it('prints the URL, port and forge mode as JSON with --json', async () => {
    const result = await run(['--port', '0', '--no-open', '--json']);
    expect(result.code).toBe(0);
    const output = JSON.parse(result.stdout) as ServeOutput;
    expect(output).toEqual({
      url: result.server?.url,
      port: result.server?.port,
      forge: 'fake',
    });
  });

  it('opens the browser on the URL unless --no-open', async () => {
    const openBrowser = vi.fn(() => Promise.resolve());
    const opened = await run(['--port', '0'], { openBrowser });
    expect(openBrowser).toHaveBeenCalledExactlyOnceWith(opened.server?.url);

    openBrowser.mockClear();
    await run(['--port', '0', '--no-open'], { openBrowser });
    expect(openBrowser).not.toHaveBeenCalled();
  });

  it('keeps serving when no browser can be opened', async () => {
    const result = await run(['--port', '0'], {
      openBrowser: () => Promise.reject(new Error('xdg-open: not found')),
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(String(result.server?.url));
  });

  it('exits 2 when the port is in use, suggesting --port', async () => {
    const blocker = await occupyPort();
    try {
      const text = await run(['--port', String(blocker.port), '--no-open']);
      expect(text.code).toBe(2);
      expect(text.stderr).toBe(
        `error: Port ${String(blocker.port)} is already in use. Choose another one with --port <port>.\n`,
      );

      const json = await run(
        ['--port', String(blocker.port), '--no-open', '--json'],
        {},
        { env: { KANBAI_POKER_URL: POKER_ENV.KANBAI_POKER_URL } },
      );
      expect(json.code).toBe(2);
      expect((JSON.parse(json.stderr) as CliErrorOutput).error).toEqual({
        code: 'port-in-use',
        message: `Port ${String(blocker.port)} is already in use. Choose another one with --port <port>.`,
        details: { port: blocker.port },
      });
    } finally {
      await blocker.close();
    }
  });

  it('exits 2 on a port that is not one', async () => {
    for (const port of ['abc', '-1', '65536', '1.5', '']) {
      const result = await run(['--port', port, '--no-open', '--json']);
      expect(result.code).toBe(2);
      expect((JSON.parse(result.stderr) as CliErrorOutput).error.code).toBe('usage');
    }
  });

  it('exits 2 when the web app is not built', async () => {
    await rm(join(webDir, 'index.html'));
    const result = await run(['--port', '0', '--no-open', '--json']);
    expect(result.code).toBe(2);
    expect((JSON.parse(result.stderr) as CliErrorOutput).error.code).toBe('web-app-missing');
    expect(result.server).toBeUndefined();
  });
});

describe('kanbai serve update check', () => {
  const INSTALL =
    'npm install --global https://github.com/Rezouce/kanbai/releases/download/v0.2.0/kanbai.tgz';
  const RELEASE = { tag_name: 'v0.2.0', assets: [{ name: 'kanbai.tgz', state: 'uploaded' }] };
  const latest = () => vi.fn<typeof fetch>(() => Promise.resolve(Response.json(RELEASE)));
  const fakeServicesInRealMode = async () => ({
    ...(await createServicesFromEnv(env)),
    mode: 'real' as const,
  });
  /** Long enough for an answered check to have printed its notice. */
  const settled = () => new Promise((resolve) => setTimeout(resolve, 50));

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('prints the newer release and its install command on stderr, after the URL', async () => {
    const fetchMock = latest();
    const opened = vi.fn(() => Promise.resolve());
    const result = start(
      ['--port', '0'],
      { fetch: fetchMock, openBrowser: opened },
      { serverServices: fakeServicesInRealMode },
      '0.1.0',
    );
    expect(await result.code).toBe(0);
    expect(opened).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(result.writes()).toHaveLength(2));
    const [url, update] = result.writes();
    expect(url).toBe(
      `out:KanbAI is running on ${String(result.server()?.url)}\nPress Ctrl+C to stop.\n`,
    );
    expect(update).toMatch(
      /^err:A new version of KanbAI is available: 0\.2\.0 \(you have 0\.1\.0\)\./,
    );
    expect(update).toContain(INSTALL);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('compares with the package version when the caller gives none', async () => {
    const fetchMock = vi.fn<typeof fetch>(() =>
      Promise.resolve(Response.json({ ...RELEASE, tag_name: `v${readVersion()}` })),
    );
    // start, not run: stderr is read after GitHub answered, not when the command returns.
    const result = start(
      ['--port', '0', '--no-open'],
      { fetch: fetchMock },
      { serverServices: fakeServicesInRealMode },
    );
    expect(await result.code).toBe(0);
    await settled();
    // A pre-release in package.json (a local build) is not compared: GitHub is not asked.
    const stable = parseReleaseVersion(readVersion()) !== null;
    expect(fetchMock).toHaveBeenCalledTimes(stable ? 1 : 0);
    expect(result.stderr()).toBe('');
  });

  it('drops the notice when stderr fails by the time GitHub answers', async () => {
    const stderr = vi.fn(() => {
      throw new Error('write after end');
    });
    const result = await run(
      ['--port', '0', '--no-open'],
      { fetch: latest() },
      { serverServices: fakeServicesInRealMode, stderr },
      '0.1.0',
    );
    expect(result.code).toBe(0);
    await vi.waitFor(() => expect(stderr).toHaveBeenCalledOnce());
    await settled();
  });

  it('drops the notice when an asynchronous stderr rejects it', async () => {
    const escaped: unknown[] = [];
    const record = (reason: unknown) => escaped.push(reason);
    process.on('unhandledRejection', record);
    onTestFinished(() => {
      process.off('unhandledRejection', record);
    });
    // Not a vi.fn: it would handle the promise it returns, to record how it settled.
    let calls = 0;
    const stderr = (() => {
      calls += 1;
      return Promise.reject(new Error('EPIPE'));
    }) as () => void;
    const result = await run(
      ['--port', '0', '--no-open'],
      { fetch: latest() },
      { serverServices: fakeServicesInRealMode, stderr },
      '0.1.0',
    );
    expect(result.code).toBe(0);
    await vi.waitFor(() => expect(calls).toBe(1));
    await settled();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(escaped).toEqual([]);
  });

  it('asks with the global fetch when none is given', async () => {
    const fetchMock = latest();
    vi.stubGlobal('fetch', fetchMock);
    const result = start(
      ['--port', '0', '--no-open'],
      {},
      { serverServices: fakeServicesInRealMode },
      '0.1.0',
    );
    expect(await result.code).toBe(0);
    await vi.waitFor(() => expect(result.stderr()).toContain(INSTALL));
  });

  it('keeps serving when the runtime has no fetch at all', async () => {
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', undefined);
    const result = start(
      ['--port', '0', '--no-open'],
      {},
      { serverServices: fakeServicesInRealMode },
      '0.1.0',
    );
    expect(await result.code).toBe(0);
    await settled();
    vi.unstubAllGlobals();
    expect(globalThis.fetch).toBe(realFetch);
    expect((await fetch(`${String(result.server()?.url)}/api/health`)).status).toBe(200);
    expect(result.stderr()).toBe('');
  });

  it('returns and serves before GitHub answers', async () => {
    let answer: (response: Response) => void = () => undefined;
    const pending = vi.fn<typeof fetch>(
      () => new Promise<Response>((resolve) => (answer = resolve)),
    );
    const result = start(
      ['--port', '0', '--no-open'],
      { fetch: pending },
      { serverServices: fakeServicesInRealMode },
      '0.1.0',
    );
    expect(await result.code).toBe(0);
    expect(pending).toHaveBeenCalledOnce();
    expect(result.stdout()).toContain('KanbAI is running on');
    const url = String(result.server()?.url);
    expect((await fetch(`${url}/api/health`)).status).toBe(200);
    expect(result.stderr()).toBe('');

    answer(Response.json(RELEASE));
    await vi.waitFor(() => expect(result.stderr()).toContain(INSTALL));
  });

  it('aborts the request and prints nothing when the server closes before GitHub answers', async () => {
    let signal: AbortSignal | undefined;
    const pending = vi.fn<typeof fetch>(
      (_url, init) =>
        new Promise<Response>((resolve, reject) => {
          signal = init?.signal ?? undefined;
          signal?.addEventListener('abort', () => reject(signal?.reason as Error));
          setTimeout(() => resolve(Response.json(RELEASE)), 200);
        }),
    );
    const result = start(
      ['--port', '0', '--no-open'],
      { fetch: pending },
      { serverServices: fakeServicesInRealMode },
      '0.1.0',
    );
    expect(await result.code).toBe(0);
    const server = result.server();
    servers = servers.filter((open) => open !== server);
    await server?.close();
    expect(signal?.aborted).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(result.stderr()).toBe('');
  });

  it('prints nothing when GitHub answers after the server started to close', async () => {
    let answer: (response: Response) => void = () => undefined;
    // Ignores the abort: the answer arrives anyway, once close() has begun.
    const late = vi.fn<typeof fetch>(
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    );
    const result = start(
      ['--port', '0', '--no-open'],
      { fetch: late },
      { serverServices: fakeServicesInRealMode },
      '0.1.0',
    );
    expect(await result.code).toBe(0);
    await vi.waitFor(() => expect(late).toHaveBeenCalledOnce());
    const server = result.server();
    servers = servers.filter((open) => open !== server);
    const closed = server?.close();
    answer(Response.json(RELEASE));
    await closed;
    await settled();
    expect(result.stderr()).toBe('');
  });

  it('prints nothing more when the running version is the latest one', async () => {
    const fetchMock = latest();
    const result = start(
      ['--port', '0', '--no-open'],
      { fetch: fetchMock },
      { serverServices: fakeServicesInRealMode },
      '0.2.0',
    );
    expect(await result.code).toBe(0);
    await settled();
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(result.stderr()).toBe('');
  });

  it('serves as usual when GitHub cannot be reached', async () => {
    const offline = vi.fn<typeof fetch>(() => Promise.reject(new TypeError('fetch failed')));
    const result = start(
      ['--port', '0', '--no-open'],
      { fetch: offline },
      { serverServices: fakeServicesInRealMode },
      '0.1.0',
    );
    expect(await result.code).toBe(0);
    await settled();
    expect(offline).toHaveBeenCalledOnce();
    expect(result.stderr()).toBe('');
    expect(result.stdout()).toContain(String(result.server()?.url));
  });

  it('does not ask GitHub when the port is taken', async () => {
    const blocker = await occupyPort();
    try {
      const fetchMock = latest();
      const result = await run(
        ['--port', String(blocker.port), '--no-open'],
        { fetch: fetchMock },
        { serverServices: fakeServicesInRealMode },
        '0.1.0',
      );
      expect(result.code).toBe(2);
      await settled();
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      await blocker.close();
    }
  });

  it('does not ask GitHub on the fake forge', async () => {
    const fetchMock = latest();
    const result = await run(['--port', '0', '--no-open'], { fetch: fetchMock }, {}, '0.1.0');
    expect(result.code).toBe(0);
    await settled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('prints only ServeOutput with --json on the real forge, without asking GitHub', async () => {
    const fetchMock = latest();
    const result = start(
      ['--port', '0', '--no-open', '--json'],
      { fetch: fetchMock },
      { serverServices: fakeServicesInRealMode },
      '0.1.0',
    );
    expect(await result.code).toBe(0);
    await settled();
    expect(JSON.parse(result.stdout()) as ServeOutput).toEqual({
      url: result.server()?.url,
      port: result.server()?.port,
      forge: 'real',
    });
    expect(result.stderr()).toBe('');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('parsePort', () => {
  it('accepts 0 to 65535', () => {
    expect(parsePort('0')).toBe(0);
    expect(parsePort('4242')).toBe(4242);
    expect(parsePort('65535')).toBe(65535);
  });
});

describe('DEFAULT_PORT', () => {
  it('is the default port of the server, which the CLI does not load before kanbai serve', () => {
    expect(DEFAULT_PORT).toBe(SERVER_DEFAULT_PORT);
  });
});
