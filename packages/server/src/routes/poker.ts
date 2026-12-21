import { createHmac, randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { errorBody } from '../errors.js';

/** The scrum poker room KanbAI launches: where it is, and the key it shares with KanbAI. */
export interface PokerRoomOptions {
  readonly url: string;
  readonly key: string;
}

/**
 * The room with its URL reduced to the origin and its key trimmed, or null when the URL is not an
 * HTTP(S) URL without credentials, or the key is blank: KanbAI then neither links nor launches it.
 */
export function pokerRoom(options: PokerRoomOptions | undefined): PokerRoomOptions | null {
  if (options === undefined) return null;
  const url = URL.parse(options.url.trim());
  const key = options.key.trim();
  if (url === null || !['http:', 'https:'].includes(url.protocol)) return null;
  if (url.username !== '' || url.password !== '' || key === '') return null;
  return { url: url.origin, key };
}

function signedTicket(key: string, prefix: '' | 'invite.'): string {
  const data = `${String(Date.now())}.${randomUUID()}`;
  const signature = createHmac('sha256', key)
    .update(prefix + data)
    .digest('base64url');
  return `${data}.${signature}`;
}

export function pokerRoutes(room: PokerRoomOptions | null) {
  const notConfigured = errorBody(
    'poker-not-configured',
    'This KanbAI has no scrum poker room: start it with KANBAI_POKER_URL and POKER_HOST_KEY.',
  );
  return new Hono()
    .use(async (c, next) => {
      c.header('Cache-Control', 'no-store');
      await next();
    })
    .post('/launch', (c) => {
      if (room === null) return c.json(notConfigured, 404);
      return c.redirect(`${room.url}/#launch=${signedTicket(room.key, '')}`, 303);
    })
    .post('/invite', (c) => {
      if (room === null) return c.json(notConfigured, 404);
      return c.json({ pokerUrl: room.url, ticket: signedTicket(room.key, 'invite.') });
    });
}
