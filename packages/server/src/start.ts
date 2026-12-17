import { createAdaptorServer } from '@hono/node-server';
import { createApp, DEFAULT_PORT, type CreateAppOptions } from './app.js';

export interface StartServerOptions extends Omit<CreateAppOptions, 'port'> {
  /** Default `DEFAULT_PORT`. 0 picks a free port. */
  readonly port?: number;
  /** Only `127.0.0.1`: the server acts with the user's forge tokens and never listens elsewhere. */
  readonly host?: '127.0.0.1';
}

export interface RunningServer {
  /** The port the server listens on. */
  readonly port: number;
  /** `http://127.0.0.1:<port>`. */
  readonly url: string;
  /** Stops accepting connections and resolves once open ones are closed. */
  close(): Promise<void>;
}

/** Starts the HTTP server on `127.0.0.1`. Rejects when the port cannot be bound (in use). */
export function startServer(options: StartServerOptions): Promise<RunningServer> {
  const host = options.host ?? '127.0.0.1';
  let port = options.port ?? DEFAULT_PORT;
  const app = createApp({ ...options, port: () => port });
  const server = createAdaptorServer({ fetch: app.fetch, hostname: host });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      const address = server.address();
      if (address === null || typeof address === 'string') {
        reject(new Error('The server listens on no TCP port.'));
        return;
      }
      port = address.port;
      resolve({
        port,
        url: `http://${host}:${String(port)}`,
        close: () =>
          new Promise<void>((done, fail) => {
            server.close((error) => (error ? fail(error) : done()));
            if ('closeAllConnections' in server) server.closeAllConnections();
          }),
      });
    });
  });
}
