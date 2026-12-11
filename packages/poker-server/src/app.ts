import { timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { serveStatic } from '@hono/node-server/serve-static';
import { zValidator } from '@hono/zod-validator';
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { streamSSE } from 'hono/streaming';
import { z, ZodError, type ZodType } from 'zod';
import { KanbaiError, type KanbaiClient } from './kanbai.js';
import {
  AVATARS,
  DECK,
  EMOTES,
  MAX_QUEUED_AT_ONCE,
  MAX_REASON_LENGTH,
  MAX_REASON_SENTENCES,
  MAX_ROOM_NAME_LENGTH,
  PRIORITIES,
  THROWABLES,
  TIMER_SECONDS,
  type DetailsState,
  type ErrorBody,
  type JoinResponse,
  type SeatResponse,
  type TaskSummary,
} from './protocol.js';
import { RoomRefusal, type Room, type RoomEvent } from './room.js';

export interface PokerAppOptions {
  readonly room: Room;
  readonly kanbai: KanbaiClient;
  /** Secret of the facilitator link: only it picks tasks, reveals and writes estimates. */
  readonly hostKey: string;
  /** The link the team opens, shown to the facilitator to share. */
  readonly teamUrl?: string | null;
  readonly staticDir?: string;
}

const PLAYER_HEADER = 'x-poker-player';
const HOST_HEADER = 'x-poker-host';
const HEARTBEAT_MS = 20_000;

const taskSchema = z.object({
  ref: z.string().min(1).max(300),
  host: z.string().regex(/^[a-z0-9.-]+(:\d{1,5})?$/i),
  path: z.string().regex(/^[\w.-]+(\/[\w.-]+)+$/),
  number: z.number().int().positive(),
  title: z.string().max(1000),
  // Every player opens it: `javascript:` or `data:` would run in their page.
  url: z.url({ protocol: /^https?$/ }),
  type: z.string().nullable(),
  priority: z.string(),
  estimate: z.number().nullable(),
  missingStoryPoints: z.boolean(),
});

const nameSchema = z.string().min(1).max(60);
const editSchema = z.object({
  /** The task the edit was made on: refused when the table has moved on since. */
  ref: z.string(),
  title: z.string().max(1000).optional(),
  description: z.string().max(100_000).optional(),
  definitionOfDone: z.string().max(20_000).optional(),
  type: z.string().max(100).optional(),
  priority: z.enum(PRIORITIES).optional(),
  base: z.object({
    title: z.string(),
    description: z.string(),
    definitionOfDone: z.string().nullable(),
  }),
});

function summaryOf(task: TaskSummary): TaskSummary {
  const { ref, host, path, number, title, url, type, priority, estimate, missingStoryPoints } =
    task;
  return { ref, host, path, number, title, url, type, priority, estimate, missingStoryPoints };
}

function eventData(event: RoomEvent): unknown {
  switch (event.type) {
    case 'state':
      return event.snapshot;
    case 'reaction':
      return event.reaction;
    case 'emote':
      return event.emote;
    case 'details':
      return event.details;
  }
}
const avatarSchema = z.enum(AVATARS);

function json<T extends ZodType>(schema: T) {
  return zValidator('json', schema, (result, c) => {
    if (!result.success)
      return errorResponse(c, 400, 'invalid-request', 'The request does not match.');
  });
}

function errorResponse(
  c: Context,
  status: 400 | 401 | 403 | 404 | 409 | 422 | 429 | 500 | 502,
  code: string,
  message: string,
) {
  return c.json<ErrorBody>({ error: { code, message } }, status);
}

export function createPokerApp(options: PokerAppOptions) {
  const { room, kanbai } = options;
  const hostKey = Buffer.from(options.hostKey);
  let deciding = false;
  let detailsRef: string | null = null;

  async function loadDetails(): Promise<void> {
    const task = room.currentTask();
    if (task === null) {
      room.setDetails(null);
      return;
    }
    room.setDetails({ ref: task.ref, details: null, loading: true, error: null });
    try {
      const details = await kanbai.getTaskDetails(task);
      if (room.currentTask()?.ref !== task.ref) return;
      room.updateTask(summaryOf(details));
      room.setDetails({ ref: task.ref, details, loading: false, error: null });
    } catch (error) {
      if (room.currentTask()?.ref !== task.ref) return;
      const message = error instanceof KanbaiError ? error.message : 'The issue could not be read.';
      room.setDetails({ ref: task.ref, details: null, loading: false, error: message });
    }
  }

  room.subscribe((event) => {
    if (event.type !== 'state') return;
    const ref = event.snapshot.task?.ref ?? null;
    if (ref === detailsRef) return;
    detailsRef = ref;
    void loadDetails();
  });

  const playerToken = (c: Context) => c.req.header(PLAYER_HEADER) ?? '';

  const hostOnly: MiddlewareHandler = async (c, next) => {
    const given = Buffer.from(c.req.header(HOST_HEADER) ?? '');
    if (given.length !== hostKey.length || !timingSafeEqual(given, hostKey)) {
      return errorResponse(c, 403, 'not-host', 'Only the facilitator link can do that.');
    }
    await next();
  };

  const app = new Hono()
    .onError((error, c) => {
      if (error instanceof RoomRefusal) {
        const status =
          error.code === 'unknown-player' || error.code === 'seat-expired'
            ? 401
            : error.code === 'slow-down'
              ? 429
              : error.code === 'invalid-reason' || error.code === 'reason-not-allowed'
                ? 400
                : 409;
        return errorResponse(c, status, error.code, error.message);
      }
      if (error instanceof KanbaiError) {
        const status = error.status >= 400 && error.status < 500 ? 422 : 502;
        return errorResponse(c, status, error.code, error.message);
      }
      if (error instanceof ZodError) {
        return errorResponse(c, 502, 'kanbai-error', 'KanbAI answered something unexpected.');
      }
      console.error(error);
      return errorResponse(c, 500, 'internal-error', 'Something went wrong.');
    })
    .get('/api/health', (c) => c.json({ ok: true }))
    .get('/api/state', (c) => {
      room.seen(playerToken(c));
      return c.json(room.snapshot());
    })
    // Who a player token seats: the `kanbai poker` commands hold the token, not the seat.
    .get('/api/seat', (c) => c.json<SeatResponse>(room.seat(playerToken(c))))
    // The issue of the current task, as the `details` event streams it: for clients without a
    // stream, such as the `kanbai poker` commands.
    .get('/api/details', (c) => {
      room.seen(playerToken(c));
      return c.json<DetailsState | null>(room.currentDetails());
    })
    .post(
      '/api/join',
      json(
        z.object({ name: nameSchema, avatar: avatarSchema.optional(), ai: z.boolean().optional() }),
      ),
      (c) => {
        const { name, avatar, ai } = c.req.valid('json');
        return c.json<JoinResponse>(room.join(name, avatar, ai));
      },
    )
    .get('/api/events', (c) => {
      const token = c.req.query('token') ?? '';
      return streamSSE(c, async (stream) => {
        // Registered before anything is awaited: a client can go away while `hello` is written.
        const aborted = new Promise<void>((resolve) => {
          stream.onAbort(resolve);
          if (stream.aborted) resolve();
        });
        const send = (event: RoomEvent) =>
          void stream
            .writeSSE({ event: event.type, data: JSON.stringify(eventData(event)) })
            .catch(() => undefined);
        void stream.writeSSE({
          event: 'hello',
          data: JSON.stringify({ playerId: room.playerIdOf(token) }),
        });
        const unsubscribe = room.subscribe(send);
        const disconnect = room.connect(token);
        const heartbeat = setInterval(
          () => void stream.write(': ping\n\n').catch(() => undefined),
          HEARTBEAT_MS,
        );
        try {
          send({ type: 'state', snapshot: room.snapshot() });
          send({ type: 'details', details: room.currentDetails() });
          await aborted;
        } finally {
          clearInterval(heartbeat);
          unsubscribe();
          disconnect();
        }
      });
    })
    .post(
      '/api/profile',
      json(
        z.object({
          name: nameSchema.optional(),
          avatar: avatarSchema.optional(),
          spectator: z.boolean().optional(),
        }),
      ),
      (c) => {
        room.updateProfile(playerToken(c), c.req.valid('json'));
        return c.body(null, 204);
      },
    )
    .post(
      '/api/vote',
      zValidator(
        'json',
        z.object({
          card: z.enum(DECK).nullable(),
          // Checked by the room, which knows whether the player is an AI. The bound only keeps
          // huge bodies out.
          reason: z
            .string()
            .max(MAX_REASON_LENGTH * 10)
            .optional(),
          /** The round the card was chosen in: refused once the table has moved on. */
          round: z.number().int().positive().optional(),
        }),
        (result, c) => {
          if (result.success) return;
          if (result.error.issues.some((issue) => issue.path[0] === 'reason')) {
            return errorResponse(
              c,
              400,
              'invalid-reason',
              `Keep the explanation to ${String(MAX_REASON_LENGTH)} characters and ${String(MAX_REASON_SENTENCES)} sentences at most.`,
            );
          }
          return errorResponse(c, 400, 'invalid-request', 'The request does not match.');
        },
      ),
      (c) => {
        const { card, reason, round } = c.req.valid('json');
        room.vote(playerToken(c), card, reason, round);
        return c.body(null, 204);
      },
    )
    .post(
      '/api/react',
      json(z.object({ to: z.string().max(20), emoji: z.enum(THROWABLES) })),
      (c) => {
        const { to, emoji } = c.req.valid('json');
        room.react(playerToken(c), to, emoji);
        return c.body(null, 204);
      },
    )
    .post('/api/emote', json(z.object({ emoji: z.enum(EMOTES) })), (c) => {
      room.emote(playerToken(c), c.req.valid('json').emoji);
      return c.body(null, 204);
    })
    .post('/api/leave', (c) => {
      room.leave(playerToken(c));
      return c.body(null, 204);
    })
    .use('/api/host/*', hostOnly)
    .get('/api/host/check', (c) => c.body(null, 204))
    .get('/api/host/info', (c) => c.json({ teamUrl: options.teamUrl ?? null }))
    .get('/api/host/tasks', async (c) => c.json({ tasks: await kanbai.listTasks() }))
    .post(
      '/api/host/open',
      json(
        z.object({
          name: z
            .string()
            .min(1)
            .max(MAX_ROOM_NAME_LENGTH * 2),
        }),
      ),
      (c) => {
        room.open(c.req.valid('json').name);
        return c.body(null, 204);
      },
    )
    .post('/api/host/close', (c) => {
      room.close();
      return c.body(null, 204);
    })
    .post(
      '/api/host/timer',
      json(z.object({ seconds: z.union(TIMER_SECONDS.map((seconds) => z.literal(seconds))) })),
      (c) => {
        room.startTimer(c.req.valid('json').seconds);
        return c.body(null, 204);
      },
    )
    .post('/api/host/details', json(editSchema), async (c) => {
      const task = room.currentTask();
      if (task === null) {
        return errorResponse(c, 409, 'no-task', 'Pick a task first.');
      }
      const edit = c.req.valid('json');
      if (edit.ref !== task.ref) {
        return errorResponse(c, 409, 'task-changed', 'The table has moved on to another task.');
      }
      const definitionOfDone = edit.definitionOfDone
        ?.split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line !== '');
      try {
        // Labels first: they take no base, so when the content write fails after them, the
        // same save can be sent again. Content written first would make its retry stale.
        if (edit.type !== undefined) await kanbai.setType(task, edit.type);
        if (edit.priority !== undefined) await kanbai.setPriority(task, edit.priority);
        if (
          edit.title !== undefined ||
          edit.description !== undefined ||
          definitionOfDone !== undefined
        ) {
          await kanbai.editContent(task, {
            title: edit.title,
            description: edit.description,
            definitionOfDone,
            base: edit.base,
          });
        }
      } finally {
        await loadDetails();
      }
      return c.body(null, 204);
    })
    .post('/api/host/task', json(z.object({ task: taskSchema.nullable() })), (c) => {
      room.startTask(c.req.valid('json').task);
      return c.body(null, 204);
    })
    .post(
      '/api/host/queue',
      json(z.object({ tasks: z.array(taskSchema).max(MAX_QUEUED_AT_ONCE) })),
      (c) => {
        room.enqueue(c.req.valid('json').tasks);
        return c.body(null, 204);
      },
    )
    .post('/api/host/queue/remove', json(z.object({ ref: z.string() })), (c) => {
      room.dequeue(c.req.valid('json').ref);
      return c.body(null, 204);
    })
    .post('/api/host/reveal', (c) => {
      room.reveal();
      return c.body(null, 204);
    })
    .post('/api/host/revote', (c) => {
      room.revote();
      return c.body(null, 204);
    })
    .post('/api/host/next', (c) => {
      room.next();
      return c.body(null, 204);
    })
    .post('/api/host/settings', json(z.object({ autoReveal: z.boolean() })), (c) => {
      room.setAutoReveal(c.req.valid('json').autoReveal);
      return c.body(null, 204);
    })
    .post('/api/host/kick', json(z.object({ playerId: z.string() })), (c) => {
      room.kick(c.req.valid('json').playerId);
      return c.body(null, 204);
    })
    .post(
      '/api/host/decide',
      json(z.object({ ref: z.string(), points: z.number().min(0).max(1000) })),
      async (c) => {
        const task = room.currentTask();
        if (task === null) {
          return errorResponse(c, 409, 'no-task', 'Pick a task before deciding.');
        }
        const { ref, points } = c.req.valid('json');
        if (ref !== task.ref) {
          return errorResponse(c, 409, 'task-changed', 'The table has moved on to another task.');
        }
        if (deciding) {
          return errorResponse(c, 409, 'deciding', 'The estimate is being written.');
        }
        deciding = true;
        const session = room.session();
        try {
          const written = await kanbai.setStoryPoints(task, points);
          // A session closed during the write keeps the estimate on the issue, not in its history.
          if (room.session() === session) room.recordDecision(written, points);
          return c.json({ task: written });
        } finally {
          deciding = false;
        }
      },
    );

  app.all('/api/*', (c) => errorResponse(c, 404, 'not-found', 'No such route.'));

  if (options.staticDir !== undefined) {
    const root = path.resolve(options.staticDir);
    app.use('*', serveStatic({ root }));
    app.get('*', async (c) => {
      if (c.req.path.startsWith('/assets/')) return c.notFound();
      return c.html(await readFile(path.join(root, 'index.html'), 'utf8'));
    });
  }

  return app;
}

export type PokerAppType = ReturnType<typeof createPokerApp>;
