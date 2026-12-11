import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_PORT as SERVER_DEFAULT_PORT, type RunningServer } from '@kanbai/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_PORT,
  parsePort,
  runCli,
  type CliErrorOutput,
  type CliRuntime,
  type ServeOutput,
} from './index.js';

const INDEX_HTML = '<!doctype html><title>KanbAI</title><div id="app"></div>';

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
  extraEnv: Record<string, string> = {},
): Promise<Run & { server: RunningServer | undefined }> {
  let stdout = '';
  let stderr = '';
  let server: RunningServer | undefined;
  const code = await runCli(['serve', ...argv], {
    stdout: (text) => (stdout += text),
    stderr: (text) => (stderr += text),
    env: { ...env, ...extraEnv },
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
  });
  return { code, stdout, stderr, server };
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
  });

  it('gives the web app the scrum poker link of KANBAI_POKER_URL', async () => {
    const result = await run(
      ['--port', '0', '--no-open'],
      {},
      {
        KANBAI_POKER_URL: ' http://localhost:4343/#host=key ',
      },
    );
    const health = await fetch(`${String(result.server?.url)}/api/health`);
    expect(await health.json()).toMatchObject({ pokerUrl: 'http://localhost:4343/#host=key' });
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

      const json = await run(['--port', String(blocker.port), '--no-open', '--json']);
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
