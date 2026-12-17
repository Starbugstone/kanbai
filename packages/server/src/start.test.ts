import { request } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { createServices } from '@kanbai/forges';
import { startServer, type RunningServer } from './start.js';

/** A raw HTTP GET on 127.0.0.1, with any `Host` header (fetch would not let a test set it). */
function get(port: number, path: string, host: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, headers: { host } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => (body += chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('startServer', () => {
  let server: RunningServer | undefined;
  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  const services = () =>
    createServices({
      forge: 'fake',
      env: {},
      config: {
        read: () => Promise.resolve({ version: 1, repos: [] }),
        write: () => Promise.resolve(),
      },
    });

  it('listens on 127.0.0.1 and checks the Host against the port it got', async () => {
    server = await startServer({ services: await services(), port: 0 });
    expect(server.port).toBeGreaterThan(0);
    expect(server.url).toBe(`http://127.0.0.1:${String(server.port)}`);

    const ok = await get(server.port, '/api/health', `localhost:${String(server.port)}`);
    expect(ok.status).toBe(200);
    expect(JSON.parse(ok.body)).toEqual({ ok: true, name: 'KanbAI', mode: 'fake', pokerUrl: null });

    const rebound = await get(server.port, '/api/health', `evil.example:${String(server.port)}`);
    expect(rebound.status).toBe(403);
  });

  it('rejects when the port is in use', async () => {
    server = await startServer({ services: await services(), port: 0 });
    await expect(startServer({ services: await services(), port: server.port })).rejects.toThrow(
      /EADDRINUSE/,
    );
  });
});
