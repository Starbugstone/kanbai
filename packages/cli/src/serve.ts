import { spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Services } from '@kanbai/forges';
import type { PokerRoomOptions, RunningServer } from '@kanbai/server';
import { UsageError } from './errors.js';

/** Port of `kanbai serve` without `--port`: the `DEFAULT_PORT` of `@kanbai/server`. */
export const DEFAULT_PORT = 4242;

/** What `kanbai serve` uses besides the services. Tests pass their own. */
export interface ServeRuntime {
  /** Default: `defaultWebDir()`, the web app built into the package. */
  readonly webDir?: string;
  /** Default: `openBrowser`, the system browser. */
  readonly openBrowser?: (url: string) => Promise<void>;
  /** Called once the server listens. Tests close it from here. */
  readonly started?: (server: RunningServer) => void;
  /** Asks GitHub for the latest release (the update notice). Default: the global `fetch`. */
  readonly fetch?: typeof fetch;
}

export interface ServeOptions {
  readonly port: number;
  readonly open: boolean;
  /** The scrum poker room the web app links and launches. */
  readonly poker?: PokerRoomOptions;
}

export async function pokerFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): Promise<{ readonly poker?: PokerRoomOptions; readonly warning?: string }> {
  const url = env['KANBAI_POKER_URL']?.trim() ?? '';
  const key = env['POKER_HOST_KEY']?.trim() ?? '';
  if (url === '' && key === '') return {};
  const disabled = 'the Scrum poker link stays off.';
  if (key === '') return { warning: `KANBAI_POKER_URL is set without POKER_HOST_KEY: ${disabled}` };
  if (url === '') return { warning: `POKER_HOST_KEY is set without KANBAI_POKER_URL: ${disabled}` };
  const { pokerRoom } = await import('@kanbai/server');
  const poker = pokerRoom({ url, key });
  if (poker === null) {
    return {
      warning: `KANBAI_POKER_URL is not an HTTP or HTTPS URL without credentials: ${disabled}`,
    };
  }
  return { poker };
}

/**
 * The built web app: `dist/web`, next to the bundled CLI. `pnpm build` copies it there from
 * `packages/web/dist`. Run from the sources, there is none (`src/web`).
 */
export function defaultWebDir(): string {
  return fileURLToPath(new URL('./web/', import.meta.url));
}

/**
 * Starts the server on `127.0.0.1` with the web app, then opens the browser unless `open` is
 * false. The server keeps running after this resolves: it stops with the process.
 */
export async function serve(
  services: Services,
  options: ServeOptions,
  runtime: ServeRuntime,
): Promise<RunningServer> {
  const webDir = runtime.webDir ?? defaultWebDir();
  try {
    await access(join(webDir, 'index.html'));
  } catch {
    throw new UsageError(
      'web-app-missing',
      `The web app is not built: ${join(webDir, 'index.html')} is missing. Run pnpm build.`,
      { webDir },
    );
  }

  let server: RunningServer;
  try {
    // Loaded here only: the other commands call the services without the server code.
    const { startServer } = await import('@kanbai/server');
    server = await startServer({
      services,
      port: options.port,
      staticDir: webDir,
      ...(options.poker === undefined ? {} : { poker: options.poker }),
    });
  } catch (error) {
    throw portError(error, options.port) ?? error;
  }
  runtime.started?.(server);
  if (options.open) {
    try {
      await (runtime.openBrowser ?? openBrowser)(server.url);
    } catch {
      // The URL is printed: the user opens it.
    }
  }
  return server;
}

/** The port given to `--port`: an integer from 0 (any free port) to 65535. */
export function parsePort(text: string): number {
  const port = Number(text);
  if (!/^\d+$/.test(text.trim()) || port > 65535) {
    throw new UsageError('usage', `--port must be a port number (0 to 65535), not "${text}".`);
  }
  return port;
}

function portError(error: unknown, port: number): UsageError | null {
  const code = error instanceof Error && 'code' in error ? error.code : undefined;
  if (code === 'EADDRINUSE') {
    return new UsageError(
      'port-in-use',
      `Port ${String(port)} is already in use. Choose another one with --port <port>.`,
      { port },
    );
  }
  if (code === 'EACCES') {
    return new UsageError(
      'port-unavailable',
      `Port ${String(port)} cannot be used without more privileges. Choose another one with --port <port>.`,
      { port },
    );
  }
  return null;
}

/** Opens `url` in the system browser. Rejects when the opener cannot be started. */
export function openBrowser(url: string): Promise<void> {
  const [command, args] = browserCommand(url);
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      // `start` takes its arguments as written: an empty title, then the URL.
      windowsVerbatimArguments: process.platform === 'win32',
    });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

function browserCommand(url: string): [string, string[]] {
  switch (process.platform) {
    case 'win32':
      return ['cmd', ['/d', '/s', '/c', `start "" "${url}"`]];
    case 'darwin':
      return ['open', [url]];
    default:
      return ['xdg-open', [url]];
  }
}
