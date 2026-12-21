import type { MiddlewareHandler } from 'hono';
import { errorBody } from './errors.js';

/** The only origins the server answers to: `http://127.0.0.1:<port>` and `http://localhost:<port>`. */
function allowedOrigins(port: number): string[] {
  return [`http://127.0.0.1:${String(port)}`, `http://localhost:${String(port)}`];
}

/**
 * Forbids framing every response (`X-Frame-Options: DENY` and
 * `Content-Security-Policy: frame-ancestors 'none'`). The `Host` and `Origin` checks do not stop
 * clickjacking: a page that frames the app loads it from its own origin, so its requests pass, and
 * a click tricked out of the user would act with their forge tokens.
 *
 * Mounted first, so the headers also go on the 403 of `localOnly`, the errors and the 404s.
 */
export function noFraming(): MiddlewareHandler {
  return async (c, next) => {
    await next();
    c.header('X-Frame-Options', 'DENY');
    c.header('Content-Security-Policy', "frame-ancestors 'none'");
  };
}

const SAFE_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD']);

/**
 * `Sec-Fetch-Site` values the API refuses: requests started by another site, or by another origin
 * of the same site (another port of `localhost` is the same site). `same-origin` is the web app,
 * `none` a URL the user typed or opened; a missing header is a client that is not a browser.
 */
const FOREIGN_SITES: ReadonlySet<string> = new Set(['cross-site', 'same-site']);

function isApiPath(pathname: string): boolean {
  return pathname === '/api' || pathname.startsWith('/api/');
}

/**
 * The server acts with the user's forge tokens, so it only answers its own origin:
 * - a request whose `Host` is not `127.0.0.1:<port>` or `localhost:<port>` is refused with 403,
 *   which defeats DNS rebinding (a page of `evil.example` resolved to 127.0.0.1 sends its own
 *   name as `Host`);
 * - a request other than GET and HEAD whose `Origin` is not one of those two origins, or that has
 *   no `Origin`, is refused with 403, which defeats cross-site requests (CSRF);
 * - an API request whose `Sec-Fetch-Site` is `cross-site` or `same-site` is refused with 403,
 *   whatever its method: some GET routes write to the forge (the readiness sync of the backlog and
 *   task reads) or run `gh` / `glab`, and a foreign page can send a GET without the user knowing
 *   (`<img src="…/api/backlog">`).
 *
 * `port` is read on every request, so `startServer` can give it once the port is known.
 */
export function localOnly(port: () => number): MiddlewareHandler {
  return async (c, next) => {
    const origins = allowedOrigins(port());
    const hosts = origins.map((origin) => new URL(origin).host);
    const host = (c.req.header('host') ?? new URL(c.req.url).host).trim().toLowerCase();
    if (!hosts.includes(host)) {
      return c.json(
        errorBody(
          'forbidden-host',
          `This server only answers requests sent to ${origins.join(' or ')}.`,
          { host },
        ),
        403,
      );
    }
    const site = c.req.header('sec-fetch-site')?.trim().toLowerCase();
    if (site !== undefined && FOREIGN_SITES.has(site) && isApiPath(c.req.path)) {
      return c.json(
        errorBody(
          'forbidden-site',
          `This server only answers API requests sent from ${origins.join(' or ')}.`,
          { site },
        ),
        403,
      );
    }
    if (!SAFE_METHODS.has(c.req.method)) {
      const origin = c.req.header('origin')?.trim().toLowerCase();
      if (origin === undefined || !origins.includes(origin)) {
        return c.json(
          errorBody(
            'forbidden-origin',
            `This server only accepts ${c.req.method} requests from ${origins.join(' or ')}.`,
            { origin: origin ?? null },
          ),
          403,
        );
      }
    }
    await next();
  };
}
