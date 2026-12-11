import {
  DECK,
  type DetailsState,
  type RoomSnapshot,
  type SeatResponse,
  type TaskDetails,
  type TaskSummary,
} from '@kanbai/poker-server/protocol';
import { z } from 'zod';
import { CliError, EXIT_CODES, UsageError, refuse } from './errors.js';

/*
 * The `kanbai poker` commands reach a running poker room over HTTP, as its web app does. The
 * room is the authority: its answers are validated here, never trusted as they come.
 */

const REQUEST_TIMEOUT_MS = 10_000;

const taskSummarySchema = z.object({
  ref: z.string(),
  host: z.string(),
  path: z.string(),
  number: z.number(),
  title: z.string(),
  url: z.string(),
  type: z.string().nullable(),
  priority: z.string(),
  estimate: z.number().nullable(),
  missingStoryPoints: z.boolean(),
}) satisfies z.ZodType<TaskSummary>;

const cardSchema = z.enum(DECK);

const playerSchema = z.object({
  id: z.string(),
  name: z.string(),
  avatar: z.string(),
  online: z.boolean(),
  spectator: z.boolean(),
  voted: z.boolean(),
  card: cardSchema.nullable(),
  hits: z.number(),
  // Rooms older than AI players send neither.
  ai: z.boolean().default(false),
  reason: z.string().nullable().default(null),
});

const snapshotSchema = z.object({
  open: z.boolean(),
  name: z.string().nullable(),
  phase: z.enum(['voting', 'revealed']),
  round: z.number(),
  autoReveal: z.boolean(),
  task: taskSummarySchema.nullable(),
  queue: z.array(taskSummarySchema),
  players: z.array(playerSchema),
  decisions: z.array(z.object({ task: taskSummarySchema, points: z.number(), at: z.string() })),
  timerEndsAt: z.string().nullable(),
}) satisfies z.ZodType<RoomSnapshot>;

const taskDetailsSchema = taskSummarySchema.extend({
  status: z.string(),
  assignee: z.object({ login: z.string(), name: z.string().nullable() }).nullable(),
  description: z.string(),
  definitionOfDone: z.string().nullable(),
  uploadsUrl: z.string().nullable(),
  types: z.array(z.string()),
}) satisfies z.ZodType<TaskDetails>;

const detailsStateSchema = z
  .object({
    ref: z.string(),
    details: taskDetailsSchema.nullable(),
    loading: z.boolean(),
    error: z.string().nullable(),
  })
  .nullable() satisfies z.ZodType<DetailsState | null>;

const joinSchema = z.object({
  token: z.string().min(1),
  playerId: z.string().min(1),
  expiresAt: z.string().nullable(),
});
const seatSchema = z.object({
  playerId: z.string(),
  name: z.string(),
  ai: z.boolean(),
  expiresAt: z.string().nullable(),
}) satisfies z.ZodType<SeatResponse>;
const errorSchema = z.object({ error: z.object({ code: z.string(), message: z.string() }) });

/**
 * The room's address from `--url`, else `KANBAI_POKER_URL`: its origin and path, without the
 * query or the fragment (a facilitator link's `#host=` key is never sent).
 */
export function resolvePokerUrl(
  option: string | undefined,
  env: Readonly<Record<string, string | undefined>>,
): string {
  const raw = option?.trim() || env.KANBAI_POKER_URL?.trim() || '';
  if (raw === '') {
    throw new UsageError(
      'poker-url-missing',
      'Give the poker room with --url <url>, or set KANBAI_POKER_URL.',
    );
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UsageError('invalid-poker-url', `"${raw}" is not a URL.`, { url: raw });
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new UsageError('invalid-poker-url', 'The poker room URL must be http or https.', {
      url: raw,
    });
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

/**
 * The seat's token from `--token`, else `KANBAI_POKER_TOKEN`, or null. KanbAI stores no token:
 * `kanbai poker join` prints it, and the caller hands it to the next commands.
 */
export function resolvePokerToken(
  option: string | undefined,
  env: Readonly<Record<string, string | undefined>>,
): string | null {
  return option?.trim() || env.KANBAI_POKER_TOKEN?.trim() || null;
}

/** The HTTP calls of one room. */
export interface PokerClient {
  readonly url: string;
  state(token?: string): Promise<RoomSnapshot>;
  details(token?: string): Promise<DetailsState | null>;
  /** Who `token` seats: refused with `unknown-player` or `seat-expired`. */
  seat(token: string): Promise<SeatResponse>;
  join(body: { name: string; avatar?: string; ai: boolean }): Promise<z.infer<typeof joinSchema>>;
  vote(token: string, body: { card: string; reason?: string; round?: number }): Promise<void>;
  leave(token: string): Promise<void>;
}

export function createPokerClient(url: string, fetchFn: typeof fetch): PokerClient {
  async function call(
    route: string,
    init: { method?: string; token?: string | undefined; body?: unknown } = {},
  ): Promise<unknown> {
    let response: Response;
    try {
      response = await fetchFn(`${url}${route}`, {
        method: init.method ?? 'GET',
        headers: {
          accept: 'application/json',
          ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
          ...(init.token === undefined ? {} : { 'x-poker-player': init.token }),
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new CliError(
        EXIT_CODES.forge,
        'poker-unreachable',
        `The poker room does not answer on ${url} (${reason}). Check the URL and that the room runs.`,
        { url },
      );
    }
    if (response.status === 204) return null;
    const body: unknown = await response.json().catch(() => undefined);
    if (response.ok) return body;
    const error = errorSchema.safeParse(body);
    if (!error.success || response.status >= 500) {
      throw new CliError(
        EXIT_CODES.forge,
        'poker-error',
        `The poker room answered ${String(response.status)}${error.success ? `: ${error.data.error.message}` : '.'}`,
        { url, status: response.status },
      );
    }
    const { code, message } = error.data.error;
    // A malformed request is the command line's fault; anything else the room refused.
    if (response.status === 400) throw new UsageError(code, message);
    refuse({ ok: false, code, message, details: { url } });
  }

  function parse<T>(schema: z.ZodType<T>, body: unknown): T {
    const result = schema.safeParse(body);
    if (!result.success) {
      throw new CliError(
        EXIT_CODES.forge,
        'poker-error',
        `${url} answered something that is not a KanbAI poker room.`,
        { url },
      );
    }
    return result.data;
  }

  return {
    url,
    state: async (token) => parse(snapshotSchema, await call('/api/state', { token })),
    details: async (token) => parse(detailsStateSchema, await call('/api/details', { token })),
    seat: async (token) => parse(seatSchema, await call('/api/seat', { token })),
    join: async (body) => parse(joinSchema, await call('/api/join', { method: 'POST', body })),
    vote: async (token, body) => {
      await call('/api/vote', { method: 'POST', token, body });
    },
    leave: async (token) => {
      await call('/api/leave', { method: 'POST', token });
    },
  };
}
