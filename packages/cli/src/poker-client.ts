import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { resolveUserConfigPath } from '@kanbai/core';
import {
  DECK,
  type DetailsState,
  type RoomSnapshot,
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

const joinSchema = z.object({ token: z.string().min(1), playerId: z.string().min(1) });
const errorSchema = z.object({ error: z.object({ code: z.string(), message: z.string() }) });

/** A seat this user holds in a room: what `kanbai poker join` saved. */
export interface PokerSeat {
  readonly url: string;
  readonly token: string;
  readonly playerId: string;
  readonly name: string;
  readonly ai: boolean;
}

const seatsFileSchema = z.object({
  version: z.literal(1),
  seats: z.array(
    z.object({
      url: z.string(),
      token: z.string(),
      playerId: z.string(),
      name: z.string(),
      ai: z.boolean(),
    }),
  ),
});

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

/** The file of the seats the user holds: `poker-seats.json`, next to the configuration file. */
export function seatsFilePath(env: Readonly<Record<string, string | undefined>>): string {
  return path.join(path.dirname(resolveUserConfigPath({ env })), 'poker-seats.json');
}

async function readSeats(file: string): Promise<PokerSeat[]> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }
  const seats = seatsFileSchema.safeParse(parsed);
  if (!seats.success) {
    throw new UsageError(
      'invalid-poker-seats',
      `${file} is not a valid poker seats file: delete it and join again.`,
      { file },
    );
  }
  return seats.data.seats;
}

async function writeSeats(file: string, seats: readonly PokerSeat[]): Promise<void> {
  if (seats.length === 0) {
    await rm(file, { force: true });
    return;
  }
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  // The token is the seat: readable by its owner only.
  await writeFile(temporary, `${JSON.stringify({ version: 1, seats }, null, 2)}\n`, {
    mode: 0o600,
  });
  await rename(temporary, file);
}

export interface SeatStore {
  readonly file: string;
  get(url: string): Promise<PokerSeat | null>;
  save(seat: PokerSeat): Promise<void>;
  forget(url: string): Promise<void>;
}

export function createSeatStore(file: string): SeatStore {
  return {
    file,
    get: async (url) => (await readSeats(file)).find((seat) => seat.url === url) ?? null,
    save: async (seat) =>
      writeSeats(file, [...(await readSeats(file)).filter((s) => s.url !== seat.url), seat]),
    forget: async (url) => {
      const seats = await readSeats(file);
      const kept = seats.filter((seat) => seat.url !== url);
      if (kept.length !== seats.length) await writeSeats(file, kept);
    },
  };
}

/** The HTTP calls of one room. */
export interface PokerClient {
  readonly url: string;
  state(token?: string): Promise<RoomSnapshot>;
  details(token?: string): Promise<DetailsState | null>;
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
    join: async (body) => parse(joinSchema, await call('/api/join', { method: 'POST', body })),
    vote: async (token, body) => {
      await call('/api/vote', { method: 'POST', token, body });
    },
    leave: async (token) => {
      await call('/api/leave', { method: 'POST', token });
    },
  };
}
