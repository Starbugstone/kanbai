import {
  POKER_REQUEST_HEADER,
  detailsStateSchema,
  lobbySchema,
  roomSnapshotSchema,
  type DetailsState,
  type Lobby,
  type RoomSnapshot,
  type SeatResponse,
} from '@kanbai/poker-server/protocol';
import { z } from 'zod';
import { refuse } from '@kanbai/core';
import { CliError, UsageError } from './errors.js';
import { DEFAULT_PORT } from './serve.js';

const REQUEST_TIMEOUT_MS = 10_000;

const joinSchema = z.object({
  playerId: z.string().min(1),
});
const seatSchema = z.object({
  playerId: z.string(),
  name: z.string(),
  ai: z.boolean(),
  expiresAt: z.string().nullable(),
}) satisfies z.ZodType<SeatResponse>;
const errorSchema = z.object({ error: z.object({ code: z.string(), message: z.string() }) });

export function resolvePokerUrl(
  option: string | undefined,
  env: Readonly<Record<string, string | undefined>>,
): { url: string; invite: string | null } {
  const raw = option?.trim() || env.KANBAI_POKER_URL?.trim() || '';
  if (raw === '') {
    throw new UsageError(
      'poker-url-missing',
      'Give the poker room with --url <url>, or set KANBAI_POKER_URL.',
    );
  }
  const url = URL.parse(raw);
  if (url === null) throw new UsageError('invalid-poker-url', 'Give a valid poker team link.');
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new UsageError('invalid-poker-url', 'The poker room URL must be http or https.');
  }
  return {
    url: `${url.origin}${url.pathname.replace(/\/+$/, '')}`,
    invite: new URLSearchParams(url.hash.slice(1)).get('invite'),
  };
}

export function resolvePokerToken(
  option: string | undefined,
  env: Readonly<Record<string, string | undefined>>,
): string | null {
  return option?.trim() || env.KANBAI_POKER_TOKEN?.trim() || null;
}

const DEFAULT_KANBAI_URL = `http://127.0.0.1:${String(DEFAULT_PORT)}`;

const inviteTicketSchema = z.object({ pokerUrl: z.string().url(), ticket: z.string().min(1) });
const inviteSchema = z.object({ invite: z.string().min(1) });

export async function inviteThroughKanbai(
  option: string | undefined,
  env: Readonly<Record<string, string | undefined>>,
  fetchFn: typeof fetch,
): Promise<{ url: string; invite: string }> {
  const raw = option?.trim() || env.KANBAI_URL?.trim() || DEFAULT_KANBAI_URL;
  const kanbai = URL.parse(raw);
  if (kanbai === null) {
    throw new UsageError(
      'invalid-kanbai-url',
      'Give the running KanbAI as http://127.0.0.1:<port>.',
    );
  }
  if (kanbai.protocol !== 'http:' && kanbai.protocol !== 'https:') {
    throw new UsageError('invalid-kanbai-url', 'The KanbAI URL must be http or https.');
  }
  const origin = kanbai.origin;

  async function post(base: string, path: string, headers: Record<string, string>, body?: unknown) {
    let response: Response;
    try {
      response = await fetchFn(`${base}${path}`, {
        method: 'POST',
        redirect: 'error',
        headers: {
          accept: 'application/json',
          ...headers,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw base === origin
        ? new CliError(
            'kanbai-unreachable',
            `KanbAI does not answer on ${origin} (${reason}). Start kanbai serve, or give its address with --kanbai-url or KANBAI_URL.`,
            { url: origin },
          )
        : new CliError(
            'poker-unreachable',
            `The poker room does not answer on ${base} (${reason}). Check that the room runs.`,
            { url: base },
          );
    }
    const answer: unknown = await response.json().catch(() => undefined);
    return { response, body: answer };
  }

  function refused(body: unknown, fallback: string, status: number, url: string): never {
    const error = errorSchema.safeParse(body);
    if (!error.success || status >= 500) {
      throw new CliError(
        'poker-error',
        `${url} answered ${String(status)}${error.success ? `: ${error.data.error.message}` : '.'}`,
        { url, status },
      );
    }
    refuse({
      ok: false,
      code: error.data.error.code || fallback,
      message: error.data.error.message,
      details: { url },
    });
  }

  const ticketCall = await post(origin, '/api/poker/invite', { origin });
  if (!ticketCall.response.ok)
    refused(ticketCall.body, 'poker-not-configured', ticketCall.response.status, origin);
  const ticket = inviteTicketSchema.safeParse(ticketCall.body);
  if (!ticket.success) {
    throw new CliError(
      'poker-error',
      `${origin} answered something that is not a KanbAI poker invitation.`,
      { url: origin },
    );
  }
  const room = new URL(ticket.data.pokerUrl);
  const url = `${room.origin}${room.pathname.replace(/\/+$/, '')}`;
  const inviteCall = await post(
    url,
    '/api/invite',
    { [POKER_REQUEST_HEADER]: '1' },
    { ticket: ticket.data.ticket },
  );
  if (!inviteCall.response.ok)
    refused(inviteCall.body, 'invalid-invite-ticket', inviteCall.response.status, url);
  const invite = inviteSchema.safeParse(inviteCall.body);
  if (!invite.success) {
    throw new CliError(
      'poker-error',
      `${url} answered something that is not a KanbAI poker room.`,
      { url },
    );
  }
  return { url, invite: invite.data.invite };
}

export interface PokerClient {
  readonly url: string;
  lobby(): Promise<Lobby>;
  state(token: string): Promise<RoomSnapshot>;
  details(token: string): Promise<DetailsState | null>;
  seat(token: string): Promise<SeatResponse>;
  join(body: { name: string; avatar?: string; ai: boolean }): Promise<string>;
  vote(token: string, body: { card: string; reason?: string; round: number }): Promise<void>;
  leave(token: string): Promise<void>;
}

export function createPokerClient(
  url: string,
  invite: string | null,
  fetchFn: typeof fetch,
): PokerClient {
  async function call(
    route: string,
    init: { method?: string; token?: string | undefined; body?: unknown } = {},
  ): Promise<{ body: unknown; headers: Headers }> {
    let response: Response;
    try {
      response = await fetchFn(`${url}${route}`, {
        method: init.method ?? 'GET',
        redirect: 'error',
        headers: {
          accept: 'application/json',
          [POKER_REQUEST_HEADER]: '1',
          ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
          ...(init.token === undefined
            ? {}
            : { cookie: 'poker-seat=' + encodeURIComponent(init.token) }),
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new CliError(
        'poker-unreachable',
        `The poker room does not answer on ${url} (${reason}). Check the URL and that the room runs.`,
        { url },
      );
    }
    const body: unknown = await response.json().catch(() => undefined);
    if (response.ok) return { body, headers: response.headers };
    const error = errorSchema.safeParse(body);
    if (!error.success || response.status >= 500) {
      throw new CliError(
        'poker-error',
        `The poker room answered ${String(response.status)}${error.success ? `: ${error.data.error.message}` : '.'}`,
        { url, status: response.status },
      );
    }
    const { code, message } = error.data.error;
    if (response.status === 400) throw new UsageError(code, message);
    refuse({ ok: false, code, message, details: { url } });
  }

  function parse<T>(schema: z.ZodType<T>, body: unknown): T {
    const result = schema.safeParse(body);
    if (!result.success) {
      throw new CliError(
        'poker-error',
        `${url} answered something that is not a KanbAI poker room.`,
        { url },
      );
    }
    return result.data;
  }

  return {
    url,
    lobby: async () => parse(lobbySchema, (await call('/api/state')).body),
    state: async (token) => {
      const { body } = await call('/api/state', { token });
      if (lobbySchema.safeParse(body).success)
        refuse({
          ok: false,
          code: 'not-seated',
          message: 'Join the room again.',
          details: { url },
        });
      return parse(roomSnapshotSchema, body);
    },
    details: async (token) =>
      parse(detailsStateSchema.nullable(), (await call('/api/details', { token })).body),
    seat: async (token) => parse(seatSchema, (await call('/api/seat', { token })).body),
    join: async (body) => {
      if (!invite)
        refuse({
          ok: false,
          code: 'invite-required',
          message: 'Use the full team link from the facilitator, including #invite=.',
          details: { url },
        });
      const response = await call('/api/join', { method: 'POST', body: { ...body, invite } });
      parse(joinSchema, response.body);
      const cookie = response.headers
        .getSetCookie()
        .find((value) => value.startsWith('poker-seat='));
      return parse(
        z.string().regex(/^[A-Za-z0-9_-]+$/),
        cookie?.split(';')[0]?.slice('poker-seat='.length),
      );
    },
    vote: async (token, body) => {
      await call('/api/vote', { method: 'POST', token, body });
    },
    leave: async (token) => {
      await call('/api/leave', { method: 'POST', token });
    },
  };
}
