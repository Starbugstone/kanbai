import { createHmac, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { serveStatic } from '@hono/node-server/serve-static';
import { PRODUCT_NAME, type ForgeKind, type ForgeUser } from '@kanbai/core';
import { normalizeHost } from '@kanbai/forges';
import { Hono } from 'hono';
import { PatternRouter } from 'hono/router/pattern-router';
import { errorBody, errorResponse, type ErrorBody } from './errors.js';
import { backlogRoutes } from './routes/backlog.js';
import { fakeRoutes } from './routes/fake.js';
import { repoRoutes } from './routes/repos.js';
import { reviewRoutes } from './routes/reviews.js';
import { capacityRoutes, sprintRoutes } from './routes/sprints.js';
import { taskRoutes } from './routes/tasks.js';
import { teamRoutes } from './routes/team.js';
import { localOnly, noFraming } from './security.js';
import type { Services } from '@kanbai/forges';

/** Default port of `kanbai serve`. */
export const DEFAULT_PORT = 4242;

export interface CreateAppOptions {
  readonly services: Services;
  /** Directory of the built web app. Left out: only `/api` is served. */
  readonly staticDir?: string;
  /**
   * Port the server listens on, for the `Host` and `Origin` checks. A function is read on every
   * request (`startServer` knows the port only once it listens). Default `DEFAULT_PORT`.
   */
  readonly port?: number | (() => number);
  /** Receives the detail of unexpected errors. Default: stderr. */
  readonly log?: (message: string) => void;
  /** Link to the scrum poker room, shown in the navigation. Left out: no link. */
  readonly pokerUrl?: string;
  readonly pokerKey?: string;
}

/** The current user on one followed host, or why it could not be read. */
export type HostUser =
  | {
      readonly ok: true;
      readonly forge: ForgeKind;
      readonly host: string;
      readonly user: ForgeUser;
    }
  | {
      readonly ok: false;
      readonly forge: ForgeKind;
      readonly host: string;
      readonly error: ErrorBody['error'];
    };

/**
 * The HTTP app: the JSON API under `/api`, and the web app from `staticDir` for every other path,
 * with `index.html` for client-side routes (see `isClientRoute`).
 */
export function createApp(options: CreateAppOptions) {
  const { services } = options;
  const port = options.port ?? DEFAULT_PORT;
  const log = options.log ?? ((message: string) => console.error(message));

  const poker =
    options.pokerUrl && URL.canParse(options.pokerUrl) ? new URL(options.pokerUrl) : null;
  const pokerUrl =
    poker && ['http:', 'https:'].includes(poker.protocol) && !poker.username && !poker.password
      ? poker.origin
      : null;
  const api = new Hono()
    .post('/poker/launch', (c) => {
      if (!pokerUrl || !poker) return c.notFound();
      c.header('Cache-Control', 'no-store');
      const key = options.pokerKey;
      if (!key) return c.redirect(pokerUrl, 303);
      const data = String(Date.now()) + '.' + randomUUID();
      const signature = createHmac('sha256', key).update(data).digest('base64url');
      return c.redirect(pokerUrl + '/#launch=' + data + '.' + signature, 303);
    })
    .get('/health', (c) =>
      c.json({
        ok: true as const,
        name: PRODUCT_NAME,
        mode: services.mode,
        pokerUrl,
      }),
    )
    .get('/me', async (c) => {
      const { repos } = await services.config.read();
      const hosts = new Map<string, { forge: ForgeKind; host: string }>();
      for (const repo of repos) {
        const host = normalizeHost(repo.host);
        hosts.set(`${repo.forge} ${host}`, { forge: repo.forge, host });
      }
      const users = await Promise.all(
        [...hosts.values()].map(async ({ forge, host }): Promise<HostUser> => {
          try {
            const user = await services.forgeProvider(forge, host).getCurrentUser();
            return { ok: true, forge, host, user };
          } catch (error) {
            return { ok: false, forge, host, error: errorResponse(error, log).body.error };
          }
        }),
      );
      return c.json({ hosts: users });
    })
    .post('/refresh', (c) => {
      services.refresh();
      return c.json({ ok: true as const });
    })
    .route('/repos', repoRoutes(services))
    .route('/backlog', backlogRoutes(services))
    .route('/tasks', taskRoutes(services))
    .route('/sprints', sprintRoutes(services))
    .route('/capacity', capacityRoutes(services))
    .route('/team', teamRoutes(services))
    .route('/reviews', reviewRoutes(services));

  // The default router cannot hold the task URLs (`:path{.+}` followed by more segments) next to
  // `/sprints/active/…` and `/sprints/:number/…`: its regular expression refuses the set, and its
  // fallback, the trie router, then misses the task routes. The pattern router matches routes one
  // by one, in order, which is fast enough for a local server.
  const app = new Hono({ router: new PatternRouter() })
    .use(noFraming())
    .use(localOnly(typeof port === 'number' ? () => port : port))
    .route('/api', api);

  // Test-only routes, never in the typed client: fake mode only.
  if (services.mode === 'fake' && services.fakeForges !== undefined) {
    app.route('/api/fake', fakeRoutes(services, services.fakeForges));
  }

  app.all('/api/*', (c) =>
    c.json(errorBody('not-found', `No API route ${c.req.method} ${c.req.path}.`), 404),
  );

  if (options.staticDir !== undefined) {
    const root = path.resolve(options.staticDir);
    const indexFile = path.join(root, 'index.html');
    app.use('*', serveStatic({ root }));
    // Client-side routes (`/backlog`, `/tasks/…`) get the web app. A missing file answers 404.
    app.get('*', async (c) => {
      if (!isClientRoute(c.req.path, c.req.header('accept'))) return c.notFound();
      try {
        return c.html(await readFile(indexFile, 'utf8'));
      } catch {
        return c.notFound();
      }
    });
  }

  app.notFound((c) => c.json(errorBody('not-found', `Nothing at ${c.req.path}.`), 404));
  app.onError((error, c) => {
    const response = errorResponse(error, log);
    return c.json(response.body, response.status, response.headers);
  });

  return app;
}

/**
 * A GET that missed every static file is a client-side route when it is not under `/assets/` (the
 * build output, whose missing files are stale hashes after an upgrade) and it is either a page
 * navigation (`Accept: text/html`) or a path whose last segment has no file extension. Anything
 * else is a missing file: answering it with `index.html` would hand HTML to a `<script>` or a
 * stylesheet, which fails with a MIME error instead of a 404.
 */
function isClientRoute(requestPath: string, accept: string | undefined): boolean {
  if (requestPath === '/assets' || requestPath.startsWith('/assets/')) return false;
  if (accept?.toLowerCase().includes('text/html') === true) return true;
  const lastSegment = requestPath.slice(requestPath.lastIndexOf('/') + 1);
  return !lastSegment.includes('.');
}

/** Type of the app, for the typed client of the web app: `hc<AppType>(…)`. */
export type AppType = ReturnType<typeof createApp>;
