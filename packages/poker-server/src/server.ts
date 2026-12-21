import { networkInterfaces } from 'node:os';
import { createAdaptorServer } from '@hono/node-server';
import { createPokerApp, type PokerAppOptions } from './app.js';

export interface StartPokerServerOptions extends PokerAppOptions {
  readonly port: number;
  readonly bind: string;
}

export interface RunningPokerServer {
  readonly port: number;
  close(): Promise<void>;
}

const PRUNE_EVERY_MS = 30_000;
const OFFLINE_FOR_MS = 3 * 60_000;

export function startPokerServer(options: StartPokerServerOptions): Promise<RunningPokerServer> {
  const server = createAdaptorServer({ fetch: createPokerApp(options).fetch });
  const prune = setInterval(() => options.room.prune(OFFLINE_FOR_MS), PRUNE_EVERY_MS);
  prune.unref();

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, options.bind, () => {
      server.off('error', reject);
      const address = server.address();
      if (address === null || typeof address === 'string') {
        reject(new Error('The poker server listens on no TCP port.'));
        return;
      }
      resolve({
        port: address.port,
        close: () =>
          new Promise<void>((done, fail) => {
            clearInterval(prune);
            server.close((error) => (error ? fail(error) : done()));
            if ('closeAllConnections' in server) server.closeAllConnections();
          }),
      });
    });
  });
}

export function lanAddresses(): string[] {
  return Object.values(networkInterfaces())
    .flatMap((addresses) => addresses ?? [])
    .filter((address) => address.family === 'IPv4' && !address.internal)
    .map((address) => address.address);
}

export function portFromEnv(name: string, fallback: number): number {
  const raw = process.env[name]?.trim() || String(fallback);
  const port = Number(raw);
  if (!/^\d+$/.test(raw) || port < 1 || port > 65535) {
    throw new Error(`${name} must be a port from 1 to 65535, got "${raw}".`);
  }
  return port;
}
