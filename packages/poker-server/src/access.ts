import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { getCookie, setCookie } from 'hono/cookie';
import type { Context, MiddlewareHandler } from 'hono';

const SESSION_SECONDS = 2 * 60 * 60;
const LAUNCH_MS = 60_000;
const seatCookie = 'poker-seat';
const hostCookie = 'poker-facilitator';
const secret = () => randomBytes(24).toString('base64url');

export function createAccess(key: string, publicUrl?: string | null) {
  const team = publicUrl ? new URL(publicUrl) : null;
  if (team && (!['http:', 'https:'].includes(team.protocol) || team.username || team.password))
    throw new Error('POKER_PUBLIC_URL must identify an HTTP or HTTPS origin without credentials.');
  let invite = secret();
  let facilitator: { token: string; expires: number } | null = null;
  const used = new Map<string, number>();

  function redeem(ticket: string): boolean {
    const [stamp, nonce, signature] = ticket.split('.');
    const now = Date.now();
    const issued = Number(stamp);
    if (
      !stamp ||
      !nonce ||
      !signature ||
      !Number.isSafeInteger(issued) ||
      issued > now ||
      now - issued >= LAUNCH_MS ||
      used.has(nonce)
    )
      return false;
    const expected = createHmac('sha256', key)
      .update(stamp + '.' + nonce)
      .digest('base64url');
    const given = Buffer.from(signature);
    if (given.length !== expected.length || !timingSafeEqual(given, Buffer.from(expected)))
      return false;
    for (const [id, expires] of used) if (expires <= now) used.delete(id);
    used.set(nonce, issued + LAUNCH_MS);
    return true;
  }

  function cookie(c: Context, name: string, value: string) {
    const url = new URL(c.req.url);
    setCookie(c, name, value, {
      httpOnly: true,
      sameSite: 'Strict',
      path: name === hostCookie ? '/api/host' : '/api',
      secure: url.protocol === 'https:' || (team?.protocol === 'https:' && url.host === team.host),
      ...(value === '' ? { maxAge: 0 } : name === hostCookie ? { maxAge: SESSION_SECONDS } : {}),
    });
  }

  const protect: MiddlewareHandler = async (c, next) => {
    c.header('X-Frame-Options', 'DENY');
    c.header(
      'Content-Security-Policy',
      "frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
    );
    c.header('Referrer-Policy', 'no-referrer');
    c.header('X-Content-Type-Options', 'nosniff');
    if (c.req.path.startsWith('/api/')) {
      c.header('Cache-Control', 'no-store');
      const origin = c.req.header('origin');
      const url = new URL(c.req.url);
      const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
      const expected = team && team.host === url.host ? team.origin : url.origin;
      if (
        (!local && team && team.host !== url.host) ||
        (origin !== undefined && origin !== expected) ||
        (c.req.method === 'POST' && c.req.header('x-poker-request') !== '1') ||
        ['same-site', 'cross-site'].includes(c.req.header('sec-fetch-site') ?? '')
      ) {
        return c.json(
          { error: { code: 'forbidden-origin', message: 'Open the room from its team link.' } },
          403,
        );
      }
    }
    await next();
  };

  function isHost(c: Context) {
    return (
      facilitator !== null &&
      facilitator.expires > Date.now() &&
      getCookie(c, hostCookie) === facilitator.token
    );
  }

  return {
    protect,
    isHost,
    launch(c: Context, ticket: string) {
      if (!redeem(ticket)) return false;
      facilitator = { token: secret(), expires: Date.now() + SESSION_SECONDS * 1000 };
      cookie(c, hostCookie, facilitator.token);
      return true;
    },
    logout(c: Context) {
      if (isHost(c)) facilitator = null;
      cookie(c, hostCookie, '');
    },
    teamLink(c: Context) {
      return (team?.origin ?? new URL(c.req.url).origin) + '/#invite=' + invite;
    },
    admitted(value?: string) {
      return value === invite;
    },
    rotate() {
      invite = secret();
    },
    seat(c: Context) {
      return getCookie(c, seatCookie) ?? '';
    },
    setSeat(c: Context, token: string) {
      cookie(c, seatCookie, token);
    },
  };
}
