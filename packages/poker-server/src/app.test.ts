import { createHmac, randomUUID } from 'node:crypto';
import { formatIssueBody, type FakeForgeSeed, type UserConfig } from '@kanbai/core';
import { createServices } from '@kanbai/forges';
import { createApp } from '@kanbai/server';
import { describe, expect, it, vi } from 'vitest';
import { createPokerApp } from './app.js';
import { createKanbaiClient } from './kanbai.js';
import {
  AVATARS,
  EMOTES,
  MAX_NAME_INPUT_LENGTH,
  MAX_NAME_LENGTH,
  MAX_QUEUE_LENGTH,
  MAX_ROOM_NAME_INPUT_LENGTH,
  MAX_ROOM_NAME_LENGTH,
  THROWABLES,
  type ErrorBody,
  type QueueResponse,
  type RoomSnapshot,
  type TaskSummary,
} from './protocol.js';
import { Room } from './room.js';

const KANBAI = 'http://127.0.0.1:4242';
const POKER = 'http://192.168.1.20:4343';
const HOST_KEY = 'secret-host-key';

const SEED: FakeForgeSeed = {
  forge: 'github',
  host: 'github.com',
  currentUser: { login: 'me', name: 'Me', avatarUrl: 'https://example.com/me.png' },
  repos: [
    {
      path: 'acme/api',
      files: {
        '.kanbai.yaml':
          'version: 1\ntypes:\n  feature-development: { storyPoints: required }\n  bug: { storyPoints: optional }\n  chore: { storyPoints: optional }\n',
      },
      issues: [
        {
          number: 1,
          title: 'Export the report',
          body: formatIssueBody({ description: 'Context.', definitionOfDone: ['It exports'] }),
          labels: ['type:feature-development'],
          createdAt: '2026-11-01T09:00:00Z',
        },
      ],
    },
  ],
};

async function setup(
  options: {
    beforeWrite?: (room: Room) => void;
    disconnectGraceMs?: number;
    now?: () => number;
  } = {},
) {
  let config: UserConfig = {
    version: 1,
    repos: [{ forge: 'github', host: 'github.com', path: 'acme/api' }],
  };
  const services = await createServices({
    forge: 'fake',
    seed: SEED,
    env: {},
    config: {
      read: () => Promise.resolve(config),
      write: (next) => {
        config = next;
        return Promise.resolve();
      },
    },
  });
  const kanbaiApp = createApp({
    services,
    poker: { url: POKER, key: HOST_KEY },
    log: () => undefined,
  });
  const requests: string[] = [];
  const kanbai = createKanbaiClient({
    baseUrl: KANBAI,
    fetch: (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      requests.push(`${init?.method ?? 'GET'} ${new URL(url).pathname}`);
      const write =
        init?.method !== undefined && init.method !== 'GET' && !url.endsWith('/refresh');
      if (write) options.beforeWrite?.(room);
      return Promise.resolve(kanbaiApp.request(input, init));
    },
  });
  const room = new Room({
    ...(options.disconnectGraceMs === undefined
      ? {}
      : { disconnectGraceMs: options.disconnectGraceMs }),
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  room.open('Refinement');
  const app = createPokerApp({ room, kanbai, hostKey: HOST_KEY });

  const launch = await kanbaiApp.request(KANBAI + '/api/poker/launch', {
    method: 'POST',
    headers: { origin: KANBAI },
  });
  const ticket = new URL(launch.headers.get('location') ?? '').hash.slice('#launch='.length);
  const kanbaiTicket = async (kind: 'invite' | 'launch' = 'invite') => {
    const response = await kanbaiApp.request(KANBAI + '/api/poker/' + kind, {
      method: 'POST',
      headers: { origin: KANBAI },
    });
    return kind === 'invite'
      ? ((await response.json()) as { ticket: string }).ticket
      : new URL(response.headers.get('location') ?? '').hash.slice('#launch='.length);
  };
  let invite = '';
  const send = (
    path: string,
    body: Record<string, unknown>,
    headers: Record<string, string> = {},
  ) =>
    Promise.resolve(
      app.request(POKER + path, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-poker-request': '1',
          origin: POKER,
          ...headers,
        },
        body: JSON.stringify({
          ...(path === '/api/join' ? { invite } : {}),
          ...(ROUND_PATHS.has(path) ? { round: room.snapshot().round } : {}),
          ...body,
        }),
      }),
    );
  const exchange = await send('/api/launch', { ticket });
  const hostCookie = exchange.headers.get('set-cookie')?.split(';')[0] ?? '';
  const host = (path: string, body: Record<string, unknown> = {}) =>
    send(path, body, { cookie: hostCookie });
  const info = await app.request(POKER + '/api/host/info', { headers: { cookie: hostCookie } });
  invite = new URL(((await info.json()) as { teamUrl: string }).teamUrl).hash.slice(
    '#invite='.length,
  );
  const join = async (name: string) =>
    (await send('/api/join', { name })).headers.get('set-cookie')?.split(';')[0] ?? '';
  const kanbaiTask = async () => {
    const response = await kanbaiApp.request(`${KANBAI}/api/tasks/github.com/acme/api/1`);
    return (
      (await response.json()) as {
        task: {
          title: string;
          description: string;
          type: string | null;
          estimate: number | null;
          priority: string;
          definitionOfDone: { text: string | null };
        };
      }
    ).task;
  };
  const forge = services.fakeForges?.('github', 'github.com');
  if (forge === undefined) throw new Error('The fake services have no fake forge.');
  return {
    app,
    room,
    send,
    host,
    join,
    kanbaiTask,
    hostCookie,
    invite,
    ticket,
    forge,
    kanbaiTicket,
    requests,
  };
}

function launchTicket(key: string, issuedAt: number): string {
  const data = `${String(issuedAt)}.${randomUUID()}`;
  return `${data}.${createHmac('sha256', key).update(data).digest('base64url')}`;
}

async function nextFrame(reader: ReadableStreamDefaultReader<Uint8Array>, event: string) {
  const decoder = new TextDecoder();
  let text = '';
  for (;;) {
    const start = text.indexOf(`event: ${event}\ndata: `);
    const end = start === -1 ? -1 : text.indexOf('\n\n', start);
    if (end !== -1)
      return JSON.parse(text.slice(text.indexOf('data: ', start) + 6, end)) as unknown;
    const chunk = await reader.read();
    if (chunk.done) throw new Error(`The stream ended before a ${event} frame.`);
    text += decoder.decode(chunk.value);
  }
}

function writesIn(requests: readonly string[]): string[] {
  return requests.filter((request) => !request.startsWith('GET ') && !request.endsWith('/refresh'));
}

const ROUND_PATHS = new Set([
  '/api/vote',
  '/api/host/decide',
  '/api/host/reveal',
  '/api/host/revote',
  '/api/host/next',
  '/api/host/timer',
]);

const BASE = {
  title: 'Export the report',
  description: 'Context.',
  definitionOfDone: '- [ ] It exports',
  type: 'feature-development',
  priority: 'normal',
};

const TASK = {
  ref: 'acme/api#1',
  host: 'github.com',
  path: 'acme/api',
  number: 1,
  title: 'Export the report',
  url: 'https://github.com/acme/api/issues/1',
  type: 'feature-development',
  priority: 'normal',
  estimate: null,
  missingStoryPoints: true,
};

async function errorOf(response: Response): Promise<ErrorBody['error']> {
  return ((await response.json()) as ErrorBody).error;
}

describe('poker app', () => {
  it('lets a player join and vote, and keeps the card hidden', async () => {
    const { app, send, join } = await setup();
    const token = await join('Ada');

    expect((await send('/api/vote', { card: '5' }, { cookie: token })).status).toBe(204);

    const snapshot = (await (
      await app.request(`${POKER}/api/state`, { headers: { cookie: token } })
    ).json()) as RoomSnapshot;
    expect(snapshot.players).toMatchObject([{ name: 'Ada', voted: true, card: null }]);
  });

  it('takes art ids for avatars, throws and emotes, and refuses the emoji older pages sent', async () => {
    const { app, room, send, join } = await setup();

    const joined = await send('/api/join', { name: 'Ada', avatar: AVATARS[2] });
    expect(joined.status).toBe(200);
    expect((await send('/api/join', { name: 'Old', avatar: '🐐' })).status).toBe(400);
    expect((await send('/api/join', { name: 'Odd', avatar: 'dragon' })).status).toBe(400);
    expect(room.snapshot().players.map((p) => [p.name, p.avatar])).toEqual([['Ada', AVATARS[2]]]);

    const ada = joined.headers.get('set-cookie')?.split(';')[0] ?? '';
    const bob = await join('Bob');
    const bobId = room.snapshot().players.find((p) => p.name === 'Bob')?.id ?? '';
    const as = (token: string) => ({ cookie: token });
    const stream = await app.request(`${POKER}/api/events`, { headers: as(bob) });
    const reader = (stream.body as ReadableStream<Uint8Array>).getReader();
    try {
      for (const item of THROWABLES) {
        expect((await send('/api/react', { to: bobId, item }, as(ada))).status).toBe(204);
      }
      expect(await nextFrame(reader, 'reaction')).toMatchObject({
        from: 'p1',
        to: bobId,
        item: THROWABLES[0],
      });
      for (const emote of EMOTES) {
        expect((await send('/api/emote', { emote }, as(bob))).status).toBe(204);
      }
      expect(await nextFrame(reader, 'emote')).toMatchObject({ from: bobId, emote: EMOTES[0] });
    } finally {
      await reader.cancel();
    }

    for (const body of [
      { to: bobId, item: EMOTES[0] },
      { to: bobId, item: '🍅' },
      { to: bobId, item: 'banana' },
      { to: bobId, emoji: THROWABLES[0] },
    ]) {
      expect((await send('/api/react', body, as(ada))).status).toBe(400);
    }
    for (const body of [{ emote: THROWABLES[0] }, { emote: '👏' }, { emoji: EMOTES[0] }]) {
      expect((await send('/api/emote', body, as(bob))).status).toBe(400);
    }
    expect((await send('/api/profile', { avatar: '🦊' }, as(bob))).status).toBe(400);
  });

  it('refuses a vote from a token the room does not know, and a card off the deck', async () => {
    const { send, join } = await setup();
    const token = await join('Ada');

    const unknown = await send('/api/vote', { card: '5' }, { cookie: 'nope' });
    expect(unknown.status).toBe(401);
    expect((await errorOf(unknown)).code).toBe('unknown-player');
    const offDeck = await send('/api/vote', { card: '4' }, { cookie: token });
    expect(offDeck.status).toBe(400);
  });

  it('keeps the facilitator actions behind the facilitator session', async () => {
    const { app, room, send } = await setup();

    const refused = await send('/api/host/reveal', {}, { cookie: 'poker-facilitator=guess' });
    expect(refused.status).toBe(403);
    expect((await errorOf(refused)).code).toBe('not-host');
    expect(room.snapshot().phase).toBe('voting');
    expect((await app.request(`${POKER}/api/host/tasks`)).status).toBe(403);
  });

  it('lets only the facilitator remove a player, whose seat and token then stop counting', async () => {
    const { room, send, host, join } = await setup();
    await join('Ada');
    const bobToken = await join('Bob');
    const bob = room.snapshot().players.find((player) => player.name === 'Bob');
    if (bob === undefined) throw new Error('Bob is not seated');

    const refused = await send('/api/host/kick', { playerId: bob.id }, { cookie: bobToken });
    expect(refused.status).toBe(403);
    expect(room.snapshot().players.map((player) => player.name)).toEqual(['Ada', 'Bob']);

    expect((await host('/api/host/kick', { playerId: bob.id })).status).toBe(204);
    expect(room.snapshot().players.map((player) => player.name)).toEqual(['Ada']);
    expect((await send('/api/join', { name: 'Bob' })).status).toBe(403);
    const vote = await send('/api/vote', { card: '5' }, { cookie: bobToken });
    expect((await errorOf(vote)).code).toBe('unknown-player');
  });

  it('writes the decided estimate to the issue through KanbAI, then moves on', async () => {
    const { app, room, host, kanbaiTask, hostCookie } = await setup();
    const listed = await app.request(`${POKER}/api/host/tasks`, {
      headers: { cookie: hostCookie },
    });
    const { tasks } = (await listed.json()) as { tasks: TaskSummary[] };
    expect(tasks.map((t) => [t.ref, t.estimate, t.missingStoryPoints])).toEqual([
      ['acme/api#1', null, true],
    ]);

    expect((await host('/api/host/queue', { tasks })).status).toBe(204);
    expect(room.snapshot().task?.ref).toBe('acme/api#1');
    const decided = await host('/api/host/decide', { ref: 'acme/api#1', points: 5 });

    expect(decided.status).toBe(200);
    expect((await kanbaiTask()).estimate).toBe(5);
    expect(room.snapshot()).toMatchObject({
      task: null,
      decisions: [{ points: 5, task: { ref: 'acme/api#1', estimate: 5 } }],
    });
  });

  it('passes on what KanbAI refuses, and needs a task to decide', async () => {
    const { host, room, kanbaiTask } = await setup();

    const noTask = await host('/api/host/decide', { ref: 'acme/api#1', points: 3 });
    expect(noTask.status).toBe(409);
    expect((await errorOf(noTask)).code).toBe('no-task');

    room.startTask({
      ref: 'acme/web#1',
      host: 'github.com',
      path: 'acme/web',
      number: 1,
      title: 'Not followed',
      url: 'https://github.com/acme/web/issues/1',
      type: 'feature-development',
      priority: 'normal',
      estimate: null,
      missingStoryPoints: true,
    });
    const refused = await host('/api/host/decide', { ref: 'acme/web#1', points: 3 });
    expect(refused.status).toBe(422);
    expect((await errorOf(refused)).code).toBe('not-followed');
    expect((await kanbaiTask()).estimate).toBeNull();
    expect(room.snapshot()).toMatchObject({ task: { ref: 'acme/web#1' }, decisions: [] });
  });

  it('refuses a decision or an edit made for a task the table has left', async () => {
    const { room, host, kanbaiTask } = await setup();
    room.startTask({
      ...TASK,
      ref: 'acme/api#2',
      number: 2,
      url: 'https://github.com/acme/api/issues/2',
    });

    const decided = await host('/api/host/decide', { ref: 'acme/api#1', points: 13 });
    expect(decided.status).toBe(409);
    expect((await errorOf(decided)).code).toBe('task-changed');
    const edited = await host('/api/host/details', {
      ref: 'acme/api#1',
      priority: 'critical',
      base: BASE,
    });
    expect(edited.status).toBe(409);
    expect((await errorOf(edited)).code).toBe('task-changed');
    expect(await kanbaiTask()).toMatchObject({ estimate: null, priority: 'normal' });
    expect(room.snapshot().decisions).toEqual([]);
  });

  it('keeps a session closed during the write out of the next one', async () => {
    const { room, host, kanbaiTask } = await setup({
      beforeWrite: (writing) => {
        writing.close();
        writing.open('Next sprint');
      },
    });
    await host('/api/host/task', { task: TASK });

    const decided = await host('/api/host/decide', { ref: 'acme/api#1', points: 8 });

    expect(decided.status).toBe(200);
    expect((await kanbaiTask()).estimate).toBe(8);
    expect(room.snapshot().decisions).toEqual([]);
  });

  it('reveals when the last player still to vote goes offline', async () => {
    const { app, room, send, join } = await setup({ disconnectGraceMs: 0 });
    const tokens = [await join('Ada'), await join('Bob'), await join('Cy')];
    const streams = await Promise.all(
      tokens.map(async (token) => {
        const controller = new AbortController();
        const response = await app.request(`${POKER}/api/events`, {
          headers: { cookie: token },
          signal: controller.signal,
        });
        const reader = (response.body as ReadableStream<Uint8Array>).getReader();
        await reader.read();
        return { controller, reader };
      }),
    );
    await vi.waitFor(() => expect(room.snapshot().players.every((p) => p.online)).toBe(true));

    await send('/api/vote', { card: '3' }, { cookie: tokens[0] ?? '' });
    await send('/api/vote', { card: '5' }, { cookie: tokens[1] ?? '' });
    expect(room.snapshot().phase).toBe('voting');
    await streams[2]?.reader.cancel();

    await vi.waitFor(() => expect(room.snapshot().phase).toBe('revealed'));
    for (const stream of streams) stream.controller.abort();
  });

  it('forgets a stream the client dropped before it started', async () => {
    const { app, room, send, join } = await setup();
    const token = await join('Ada');

    for (let i = 0; i < 5; i++) {
      const response = await app.request(`${POKER}/api/events`, { headers: { cookie: token } });
      await response.body?.cancel();
    }

    await vi.waitFor(() => expect(room.snapshot().players[0]?.online).toBe(false));
    const response = await app.request(`${POKER}/api/events`, { headers: { cookie: token } });
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    try {
      await nextFrame(reader, 'details');
      expect(room.snapshot().players[0]?.online).toBe(true);
      await send('/api/vote', { card: '5' }, { cookie: token });
      expect(await nextFrame(reader, 'player')).toMatchObject({ name: 'Ada', voted: true });
    } finally {
      await reader.cancel();
    }
    await vi.waitFor(() => expect(room.snapshot().players[0]?.online).toBe(false));
  });

  it('streams the room: who you are, then its state', async () => {
    const { app, join } = await setup();
    const token = await join('Ada');
    const controller = new AbortController();

    const response = await app.request(`${POKER}/api/events`, {
      headers: { cookie: token },
      signal: controller.signal,
    });
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    let text = '';
    while (!text.includes('event: state')) {
      const chunk = await reader.read();
      if (chunk.done) break;
      text += decoder.decode(chunk.value);
    }
    controller.abort();

    expect(response.headers.get('content-type')).toContain('text/event-stream');
    expect(text).toContain('event: hello\ndata: {"playerId":"p1"}');
    expect(text).toMatch(/event: state\ndata: .*"name":"Ada","avatar":"[^"]+","online":true/);
  });

  it('lets players in only once the facilitator opened the room', async () => {
    const { room, send, host } = await setup();
    room.close();

    const closed = await send('/api/join', { name: 'Ada' });
    expect(closed.status).toBe(409);
    expect((await errorOf(closed)).code).toBe('room-closed');
    expect((await send('/api/host/open', { name: 'Sprint 12' })).status).toBe(403);

    expect((await host('/api/host/open', { name: 'Sprint 12' })).status).toBe(204);
    expect((await send('/api/join', { name: 'Ada' })).status).toBe(200);
    expect(room.snapshot()).toMatchObject({ open: true, name: 'Sprint 12' });
  });

  it('refuses a task whose link is not a web page, since every player opens it', async () => {
    const { room, host } = await setup();

    const refused = await host('/api/host/task', {
      task: { ...TASK, url: 'javascript:alert(document.cookie)' },
    });
    expect(refused.status).toBe(400);
    const queued = await host('/api/host/queue', {
      tasks: [{ ...TASK, url: 'data:text/html,<script>alert(1)</script>' }],
    });
    expect(queued.status).toBe(400);
    expect(room.currentTask()).toBeNull();
    expect(room.queued()).toEqual([]);
  });

  it('reads the issue of the current task for everyone, with the types the host can pick', async () => {
    const { room, host } = await setup();

    await host('/api/host/task', { task: TASK });

    await vi.waitFor(() => expect(room.currentDetails()?.loading).toBe(false));
    expect(room.currentDetails()).toMatchObject({
      ref: 'acme/api#1',
      error: null,
      details: {
        title: 'Export the report',
        description: 'Context.',
        definitionOfDone: '- [ ] It exports',
        types: ['feature-development', 'bug', 'chore'],
      },
    });
  });

  it('lets the host edit the issue, and shows everyone the result', async () => {
    const { room, host, kanbaiTask } = await setup();
    await host('/api/host/task', { task: TASK });
    await vi.waitFor(() => expect(room.currentDetails()?.loading).toBe(false));

    const edited = await host('/api/host/details', {
      ref: 'acme/api#1',
      title: 'Export the report as PDF',
      definitionOfDone: '- [ ] It exports\n\nA PDF opens',
      priority: 'high',
      base: BASE,
    });

    expect(edited.status).toBe(204);
    expect(await kanbaiTask()).toMatchObject({
      title: 'Export the report as PDF',
      priority: 'high',
      definitionOfDone: { text: '- [ ] It exports\n- [ ] A PDF opens' },
    });
    expect(room.currentDetails()?.details).toMatchObject({ title: 'Export the report as PDF' });
    expect(room.snapshot().task).toMatchObject({
      title: 'Export the report as PDF',
      priority: 'high',
    });
  });

  it('refuses an edit over a change made on the forge since', async () => {
    const { room, host, kanbaiTask } = await setup();
    await host('/api/host/task', { task: TASK });
    await vi.waitFor(() => expect(room.currentDetails()?.loading).toBe(false));

    const refused = await host('/api/host/details', {
      ref: 'acme/api#1',
      title: 'Mine',
      base: { ...BASE, title: 'An older title' },
    });

    expect(refused.status).toBe(422);
    expect((await errorOf(refused)).code).toBe('content-changed');
    expect((await kanbaiTask()).title).toBe('Export the report');
  });

  describe('AI players', () => {
    const REASON =
      '5 SP: the export reuses the existing report query. The Definition of Done only adds one format.';
    const joinAi = async (send: Awaited<ReturnType<typeof setup>>['send']) => {
      const response = await send('/api/join', { name: 'Claude', ai: true });
      expect(await response.json()).toEqual({ playerId: 'p1' });
      return response.headers.get('set-cookie')?.split(';')[0] ?? '';
    };

    it('gives an AI seat a token that works for 4 hours, and tells who it seats', async () => {
      let clock = Date.parse('2026-12-11T09:00:00Z');
      const { app, send, room, join } = await setup({ now: () => clock });
      const ai = await joinAi(send);
      const human = await join('Ada');
      const seat = (cookie: string) =>
        Promise.resolve(app.request(`${POKER}/api/seat`, { headers: { cookie } }));
      expect(await (await seat(human)).json()).toMatchObject({ expiresAt: null, ai: false });
      expect(await (await seat(ai)).json()).toEqual({
        playerId: 'p1',
        name: 'Claude',
        ai: true,
        expiresAt: '2026-12-11T13:00:00.000Z',
      });

      clock = Date.parse('2026-12-11T13:00:00Z');
      const expired = await seat(ai);
      expect(expired.status).toBe(401);
      expect((await errorOf(expired)).code).toBe('seat-expired');
      expect(room.snapshot().players.map((player) => player.name)).toEqual(['Ada']);
      expect((await errorOf(await seat(ai))).code).toBe('unknown-player');
    });

    it('removes an expired AI seat at the next sweep, so the round stops waiting for it', async () => {
      let clock = Date.parse('2026-12-11T09:00:00Z');
      const { send, room, join } = await setup({ now: () => clock });
      await joinAi(send);
      const ada = await join('Ada');
      const bob = await join('Bob');
      room.connect(ada.slice('poker-seat='.length));
      room.connect(bob.slice('poker-seat='.length));
      await send('/api/vote', { card: '3' }, { cookie: ada });
      await send('/api/vote', { card: '5' }, { cookie: bob });
      expect(room.snapshot()).toMatchObject({ phase: 'voting', players: { length: 3 } });

      clock += 4 * 3_600_000;
      room.prune(3 * 60_000);

      expect(room.snapshot().players.map((player) => player.name)).toEqual(['Ada', 'Bob']);
      expect(room.snapshot().phase).toBe('revealed');
    });

    it('keeps the card and its explanation hidden until the reveal, then shows both', async () => {
      const { app, send, host, join } = await setup();
      const ai = await joinAi(send);
      const ada = await join('Ada');
      await host('/api/host/task', { task: TASK });

      const voted = await send('/api/vote', { card: '5', reason: REASON }, { cookie: ai });
      expect(voted.status).toBe(204);
      const state = async () =>
        (await (
          await app.request(`${POKER}/api/state`, { headers: { cookie: ada } })
        ).json()) as RoomSnapshot;
      const hidden = await state();
      expect(hidden.players.find((p) => p.name === 'Claude')).toMatchObject({
        ai: true,
        online: true,
        voted: true,
        card: null,
        reason: null,
      });
      expect(JSON.stringify(hidden)).not.toContain('existing report query');

      await send('/api/vote', { card: '3' }, { cookie: ada });
      await host('/api/host/reveal');
      const revealed = await state();
      expect(revealed.players.map((p) => [p.name, p.ai, p.card, p.reason])).toEqual([
        ['Claude', true, '5', REASON],
        ['Ada', false, '3', null],
      ]);

      await host('/api/host/revote');
      expect((await state()).players[0]).toMatchObject({ voted: false, reason: null });
    });

    it('refuses an AI card without an explanation of at most 2 sentences, saying why', async () => {
      const { room, send } = await setup();
      const ai = await joinAi(send);
      const vote = (body: Record<string, unknown>) => send('/api/vote', body, { cookie: ai });

      const missing = await vote({ card: '5' });
      expect(missing.status).toBe(400);
      expect(await errorOf(missing)).toEqual({
        code: 'invalid-reason',
        message: 'Explain the card: which story points and why, in at most 2 sentences.',
      });
      const three = await vote({ card: '5', reason: 'I chose 5. It is small. Tests exist.' });
      const threeError = await errorOf(three);
      expect(threeError.code).toBe('invalid-reason');
      expect(threeError.message).toMatch(/^Keep the explanation to 2 sentences at most: it has 3,/);
      const long = await vote({ card: '5', reason: 'a'.repeat(5000) });
      expect(long.status).toBe(400);
      expect((await errorOf(long)).code).toBe('invalid-reason');
      expect(room.snapshot().players[0]?.voted).toBe(false);

      expect((await vote({ card: null })).status).toBe(204);
    });

    it('leaves human votes as they were: no explanation, none taken', async () => {
      const { send, join } = await setup();
      const ada = await join('Ada');

      const explained = await send('/api/vote', { card: '5', reason: REASON }, { cookie: ada });
      expect(explained.status).toBe(400);
      expect((await errorOf(explained)).code).toBe('reason-not-allowed');
      expect((await send('/api/vote', { card: '5' }, { cookie: ada })).status).toBe(204);
    });

    it('waits for a seated AI before the auto-reveal, though it keeps no stream open', async () => {
      const { app, room, send, join } = await setup();
      const ai = await joinAi(send);
      const ada = await join('Ada');
      const controller = new AbortController();
      const stream = await app.request(`${POKER}/api/events`, {
        headers: { cookie: ada },
        signal: controller.signal,
      });
      await (stream.body as ReadableStream<Uint8Array>).getReader().read();

      await send('/api/vote', { card: '3' }, { cookie: ada });
      expect(room.snapshot().phase).toBe('voting');
      await send('/api/vote', { card: '5', reason: REASON }, { cookie: ai });

      expect(room.snapshot().phase).toBe('revealed');
      controller.abort();
    });

    it('refuses a card chosen in a round the table has left', async () => {
      const { room, send, host } = await setup();
      const ai = await joinAi(send);
      const round = room.snapshot().round;
      await host('/api/host/task', { task: TASK });

      const late = await send('/api/vote', { card: '5', reason: REASON, round }, { cookie: ai });
      expect(late.status).toBe(409);
      expect((await errorOf(late)).code).toBe('round-changed');
      const current = await send(
        '/api/vote',
        { card: '5', reason: REASON, round: room.snapshot().round },
        { cookie: ai },
      );
      expect(current.status).toBe(204);
    });

    it('serves the details of the current task to a client without a stream', async () => {
      const { app, room, host, send } = await setup();
      const cookie = await joinAi(send);
      const read = () => app.request(`${POKER}/api/details`, { headers: { cookie } });
      expect(await (await read()).json()).toBeNull();
      await host('/api/host/task', { task: TASK });
      await vi.waitFor(() => expect(room.currentDetails()?.loading).toBe(false));

      expect((await app.request(`${POKER}/api/details`)).status).toBe(401);
      const details = await (await read()).json();
      expect(details).toMatchObject({
        ref: 'acme/api#1',
        details: { description: 'Context.', definitionOfDone: '- [ ] It exports' },
      });
      room.kick('p1');
      expect((await read()).status).toBe(401);
    });
  });

  it('writes no label when the content of the edit is refused', async () => {
    const { room, host, kanbaiTask } = await setup();
    await host('/api/host/task', { task: TASK });
    await vi.waitFor(() => expect(room.currentDetails()?.loading).toBe(false));

    const refused = await host('/api/host/details', {
      ref: 'acme/api#1',
      title: 'Mine',
      priority: 'critical',
      base: { ...BASE, title: 'An older title' },
    });

    expect(refused.status).toBe(422);
    expect(await kanbaiTask()).toMatchObject({ title: 'Export the report', priority: 'normal' });
  });

  it('refuses a priority edit over a priority changed on the forge since', async () => {
    const { room, host, kanbaiTask, forge } = await setup();
    await host('/api/host/task', { task: TASK });
    await vi.waitFor(() => expect(room.currentDetails()?.loading).toBe(false));
    await forge.addLabels('acme/api', 1, ['priority:critical']);

    const refused = await host('/api/host/details', {
      ref: 'acme/api#1',
      priority: 'low',
      base: BASE,
    });

    expect(refused.status).toBe(422);
    expect(await errorOf(refused)).toMatchObject({
      code: 'content-changed',
      message: expect.stringContaining('priority') as unknown,
    });
    expect((await kanbaiTask()).priority).toBe('critical');
  });

  it('shows the issue as the forge has it after a refusal, past KanbAI cache', async () => {
    const { room, host, forge } = await setup();
    await host('/api/host/task', { task: TASK });
    await vi.waitFor(() => expect(room.currentDetails()?.loading).toBe(false));
    await forge.updateIssue('acme/api', 1, { title: 'Renamed on the forge' });

    const refused = await host('/api/host/details', {
      ref: 'acme/api#1',
      title: 'Mine',
      base: BASE,
    });

    expect(refused.status).toBe(422);
    expect(room.currentDetails()?.details).toMatchObject({ title: 'Renamed on the forge' });
    const retried = await host('/api/host/details', {
      ref: 'acme/api#1',
      title: 'Mine',
      base: { ...BASE, title: 'Renamed on the forge' },
    });
    expect(retried.status).toBe(204);
  });

  it('refuses a host command sent for a round the table has left', async () => {
    const { room, host } = await setup();
    room.enqueue([
      TASK,
      { ...TASK, ref: 'acme/api#2', number: 2, url: 'https://github.com/acme/api/issues/2' },
      { ...TASK, ref: 'acme/api#3', number: 3, url: 'https://github.com/acme/api/issues/3' },
    ]);
    const late = room.snapshot().round;
    room.next(late);

    for (const path of ['/api/host/next', '/api/host/reveal', '/api/host/revote']) {
      const refused = await host(path, { round: late });
      expect(refused.status).toBe(409);
      expect((await errorOf(refused)).code).toBe('round-changed');
    }
    const timer = await host('/api/host/timer', { round: late, seconds: 30 });
    expect(timer.status).toBe(409);
    expect(room.snapshot()).toMatchObject({
      phase: 'voting',
      task: { ref: 'acme/api#2' },
      timerEndsAt: null,
    });
    expect(room.queued().map((task) => task.ref)).toEqual(['acme/api#3']);
    for (const path of ['/api/host/next', '/api/host/reveal', '/api/host/timer']) {
      expect((await host(path, { round: undefined, seconds: 30 })).status).toBe(400);
    }
  });

  it('answers a request too large or not JSON as the client error it is', async () => {
    const { app, join } = await setup();
    const cookie = await join('Ada');
    const post = (body: string) =>
      Promise.resolve(
        app.request(POKER + '/api/profile', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-poker-request': '1',
            origin: POKER,
            cookie,
          },
          body,
        }),
      );
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const large = await post(JSON.stringify({ name: 'x'.repeat(1024 * 1024 + 1) }));
    const broken = await post('{not json');

    expect(large.status).toBe(413);
    expect((await errorOf(large)).code).toBe('too-large');
    expect(broken.status).toBe(400);
    expect((await errorOf(broken)).code).toBe('invalid-request');
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  it('lets a facilitator whose session was replaced sign out', async () => {
    const { app, hostCookie } = await setup();
    const logout = (cookie: string) =>
      Promise.resolve(
        app.request(POKER + '/api/host/logout', {
          method: 'POST',
          headers: { 'x-poker-request': '1', origin: POKER, cookie },
        }),
      );

    expect((await logout('poker-facilitator=replaced')).status).toBe(204);
    const check = await app.request(POKER + '/api/host/check', { headers: { cookie: hostCookie } });
    expect(check.status).toBe(204);
    expect((await logout(hostCookie)).status).toBe(204);
    const after = await app.request(POKER + '/api/host/check', { headers: { cookie: hostCookie } });
    expect(after.status).toBe(403);
  });

  it('queues a task of a bracketed IPv6 host, and refuses dot segments', async () => {
    const { room, host } = await setup();
    const ipv6 = { ...TASK, ref: '[::1]:8443/acme/api#1', host: '[::1]:8443' };

    expect((await host('/api/host/queue', { tasks: [ipv6] })).status).toBe(204);
    expect(room.currentTask()?.host).toBe('[::1]:8443');
    for (const bad of [
      { host: '..', path: 'acme/api' },
      { host: 'github.com', path: '../health' },
      { host: 'github.com', path: 'acme/..' },
    ]) {
      expect((await host('/api/host/task', { task: { ...TASK, ...bad } })).status).toBe(400);
    }
  });

  it('streams a vote as one hidden player update regardless of queue size', async () => {
    const { app, room, send, join } = await setup();
    const cookie = await join('Ada');
    room.setAutoReveal(false);
    room.enqueue(Array.from({ length: 200 }, (_, i) => ({ ...TASK, ref: 'private#' + String(i) })));
    const response = await app.request(POKER + '/api/events', { headers: { cookie } });
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const read = async () => new TextDecoder().decode((await reader.read()).value);
    try {
      expect(await read()).toContain('event: hello');
      expect(await read()).not.toContain('private#199');
      expect(await read()).toContain('event: details');
      await send('/api/vote', { card: '5' }, { cookie });
      let update = await read();
      while (!update.startsWith('event: player')) update = await read();
      expect(update).toContain('"voted":true,"card":null');
      expect(update).not.toContain('private#');
      expect(update.length).toBeLessThan(300);
    } finally {
      await reader.cancel();
    }
  });

  it('rejects foreign writes and expires facilitator access', async () => {
    const { send, host } = await setup();
    expect(
      (await send('/api/join', { name: 'Bob' }, { origin: 'https://example.com' })).status,
    ).toBe(403);
    expect((await send('/api/join', { name: 'Bob' }, { 'x-poker-request': '' })).status).toBe(403);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 2 * 60 * 60 * 1000);
    try {
      expect((await host('/api/host/rotate')).status).toBe(403);
    } finally {
      clock.mockRestore();
    }
  });

  it('requires an invitation, rotates it and never accepts a launch twice', async () => {
    const { app, send, host, ticket, hostCookie } = await setup();
    expect((await send('/api/launch', { ticket })).status).toBe(403);
    expect((await send('/api/join', { name: 'Guest', invite: '' })).status).toBe(403);
    expect((await host('/api/host/rotate')).status).toBe(200);
    expect((await send('/api/join', { name: 'Guest' })).status).toBe(403);
    expect((await host('/api/host/close')).status).toBe(204);
    expect(
      (await app.request(POKER + '/api/host/check', { headers: { cookie: hostCookie } })).status,
    ).toBe(403);
  });

  it('trades a KanbAI invitation ticket once for the team invitation, never for the facilitator', async () => {
    const { app, send, ticket: hostTicket, kanbaiTicket } = await setup();
    const signed = await kanbaiTicket();
    expect((await send('/api/launch', { ticket: signed })).status).toBe(403);
    const exchange = await send('/api/invite', { ticket: signed });
    expect(exchange.status).toBe(200);
    const { invite } = (await exchange.json()) as { invite: string };
    expect(exchange.headers.get('set-cookie')).toBeNull();
    const joined = await send('/api/join', { name: 'Codex', ai: true, invite });
    expect(joined.status).toBe(200);
    const replay = await send('/api/invite', { ticket: signed });
    expect(replay.status).toBe(403);
    expect(((await replay.json()) as ErrorBody).error.code).toBe('invalid-invite-ticket');
    expect((await send('/api/invite', { ticket: await kanbaiTicket('launch') })).status).toBe(403);
    expect((await send('/api/invite', { ticket: hostTicket })).status).toBe(403);
    const session = await app.request(POKER + '/api/host/session', {
      headers: { cookie: joined.headers.get('set-cookie')?.split(';')[0] ?? '' },
    });
    expect(await session.json()).toEqual({ host: false });
  });

  it('never sends private state to a lobby, including a removed seat', async () => {
    const { app, room, join, host, hostCookie } = await setup();
    const cookie = await join('Bob');
    room.enqueue([TASK, { ...TASK, ref: 'secret queue item' }]);
    const lobby = await app.request(POKER + '/api/state');
    expect(lobby.headers.get('x-frame-options')).toBe('DENY');
    expect(await lobby.json()).toEqual({ open: true, name: 'Refinement', playerCount: 1 });
    const seated = await app.request(POKER + '/api/state', { headers: { cookie } });
    const table = (await seated.json()) as RoomSnapshot;
    expect(table).toMatchObject({ task: TASK, queueVersion: room.snapshot().queueVersion });
    expect(table).not.toHaveProperty('queue');
    const queue = await app.request(POKER + '/api/host/queue', { headers: { cookie: hostCookie } });
    expect(((await queue.json()) as QueueResponse).queue.map((task) => task.ref)).toEqual([
      'secret queue item',
    ]);
    expect((await app.request(POKER + '/api/host/queue', { headers: { cookie } })).status).toBe(
      403,
    );
    const response = await app.request(POKER + '/api/events', { headers: { cookie } });
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const read = async () => new TextDecoder().decode((await reader.read()).value);
    try {
      expect(await read()).toContain('event: hello');
      expect(await read()).not.toContain('secret queue item');
      expect(await read()).toContain('event: details');
      await host('/api/host/kick', { playerId: 'p1' });
      let text = await read();
      while (!text.includes('event: lobby')) text = await read();
      room.startTask({ ...TASK, ref: 'private next task' });
      room.open('Renamed');
      expect(await read()).toBe(
        'event: lobby\ndata: {"open":true,"name":"Renamed","playerCount":0}\n\n',
      );
    } finally {
      await reader.cancel();
    }
  });

  it('refuses late votes and decisions even for a revote of the same task, writing nothing', async () => {
    const { room, send, host, join, kanbaiTask, requests } = await setup();
    const cookie = await join('Ada');
    room.startTask(TASK);
    const round = room.snapshot().round;
    room.revote(round);
    expect((await send('/api/vote', { card: '3', round }, { cookie })).status).toBe(409);
    const decided = await host('/api/host/decide', { ref: TASK.ref, round, points: 3 });
    expect(decided.status).toBe(409);
    expect((await errorOf(decided)).code).toBe('round-changed');
    expect(room.snapshot().players[0]?.voted).toBe(false);
    expect(writesIn(requests)).toEqual([]);
    expect((await kanbaiTask()).estimate).toBeNull();
    expect(room.snapshot().decisions).toEqual([]);
  });

  it('rejects an invalid team URL without repeating credentials or an invitation', () => {
    const room = new Room();
    const kanbai = createKanbaiClient({ baseUrl: KANBAI });
    for (const teamUrl of ['https://ada:secret@room.example.com', 'invalid#invite=private']) {
      expect(() => createPokerApp({ room, kanbai, hostKey: HOST_KEY, teamUrl })).toThrow(
        new Error('POKER_PUBLIC_URL must identify an HTTP or HTTPS origin without credentials.'),
      );
    }
  });

  it('rejects a malformed launch without consuming the ticket or replacing the facilitator', async () => {
    const { send, host, kanbaiTicket } = await setup();
    const ticket = await kanbaiTicket('launch');
    const invalid = await send('/api/launch', { ticket: ticket + '.extra' });
    expect(invalid.status).toBe(403);
    expect((await errorOf(invalid)).code).toBe('invalid-launch');
    expect(invalid.headers.get('set-cookie')).toBeNull();
    expect((await host('/api/host/settings', { autoReveal: true })).status).toBe(204);
    expect((await send('/api/launch', { ticket })).status).toBe(204);
    expect((await host('/api/host/settings', { autoReveal: false })).status).toBe(403);
  });

  it('scopes both cookies to their API paths and secures them behind an HTTPS proxy', async () => {
    const room = new Room();
    const teamUrl = 'https://room.example.com';
    const app = createPokerApp({
      room,
      kanbai: createKanbaiClient({ baseUrl: KANBAI }),
      hostKey: HOST_KEY,
      teamUrl,
    });
    const post = (path: string, body: object) =>
      app.request('http://room.example.com/api/' + path, {
        method: 'POST',
        headers: { origin: teamUrl, 'content-type': 'application/json', 'x-poker-request': '1' },
        body: JSON.stringify(body),
      });
    const launch = await post('launch', { ticket: launchTicket(HOST_KEY, Date.now()) });
    const host = launch.headers.get('set-cookie') ?? '';
    expect(host.split('; ')).toEqual(
      expect.arrayContaining([
        'Path=/api/host',
        'Max-Age=7200',
        'HttpOnly',
        'SameSite=Strict',
        'Secure',
      ]),
    );
    const info = await app.request('http://room.example.com/api/host/info', {
      headers: { cookie: host.split(';')[0] ?? '' },
    });
    const link = (await info.json()) as { teamUrl: string };
    room.open('Refinement');
    const joined = await post('join', {
      name: 'Ada',
      invite: new URL(link.teamUrl).hash.slice('#invite='.length),
    });
    const seat = joined.headers.get('set-cookie') ?? '';
    expect(seat.split('; ')).toEqual(
      expect.arrayContaining(['Path=/api', 'HttpOnly', 'SameSite=Strict', 'Secure']),
    );
  });

  it('refuses a launch ticket signed with another key, or presented 60 s after it was issued', async () => {
    const { send } = await setup();
    const issuedAt = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(issuedAt + 59_999);
    const launch = (ticket: string) => send('/api/launch', { ticket });
    try {
      const forged = await launch(launchTicket('another-key', issuedAt));
      expect(forged.status).toBe(403);
      expect((await errorOf(forged)).code).toBe('invalid-launch');
      expect(forged.headers.get('set-cookie')).toBeNull();

      const inTime = await launch(launchTicket(HOST_KEY, issuedAt));
      expect(inTime.status).toBe(204);
      expect(inTime.headers.get('set-cookie')).toMatch(/^poker-facilitator=[^;]+;/);

      clock.mockReturnValue(issuedAt + 60_000);
      const late = await launch(launchTicket(HOST_KEY, issuedAt));
      expect(late.status).toBe(403);
      expect((await errorOf(late)).code).toBe('invalid-launch');
      expect(late.headers.get('set-cookie')).toBeNull();
    } finally {
      clock.mockRestore();
    }
  });

  it('replaces the team link when the session ends, even when it was never rotated', async () => {
    const { app, send, host, invite, kanbaiTicket } = await setup();
    expect((await send('/api/join', { name: 'Ada', invite })).status).toBe(200);

    expect((await host('/api/host/close')).status).toBe(204);
    const relaunch = await send('/api/launch', { ticket: await kanbaiTicket('launch') });
    const cookie = relaunch.headers.get('set-cookie')?.split(';')[0] ?? '';
    expect((await send('/api/host/open', { name: 'Sprint 13' }, { cookie })).status).toBe(204);

    const old = await send('/api/join', { name: 'Bob', invite });
    expect(old.status).toBe(403);
    expect((await errorOf(old)).code).toBe('invite-required');
    const info = await app.request(POKER + '/api/host/info', { headers: { cookie } });
    const { teamUrl } = (await info.json()) as { teamUrl: string };
    const current = new URL(teamUrl).hash.slice('#invite='.length);
    expect(current).not.toBe(invite);
    expect((await send('/api/join', { name: 'Bob', invite: current })).status).toBe(200);
  });

  it('edits the type and the description from the room, and KanbAI reads them back', async () => {
    const { room, host, kanbaiTask } = await setup();
    await host('/api/host/task', { task: TASK });
    await vi.waitFor(() => expect(room.currentDetails()?.loading).toBe(false));

    const edited = await host('/api/host/details', {
      ref: TASK.ref,
      type: 'bug',
      description: 'The export times out past 10,000 rows.',
      base: BASE,
    });

    expect(edited.status).toBe(204);
    expect(await kanbaiTask()).toMatchObject({
      type: 'bug',
      description: 'The export times out past 10,000 rows.',
      title: BASE.title,
    });
    expect(room.currentDetails()?.details).toMatchObject({
      type: 'bug',
      description: 'The export times out past 10,000 rows.',
    });
    expect(room.snapshot().task).toMatchObject({ type: 'bug' });
  });

  it('refuses a type edit over a type changed on the forge since, and shows the new one', async () => {
    const { room, host, kanbaiTask, forge } = await setup();
    await host('/api/host/task', { task: TASK });
    await vi.waitFor(() => expect(room.currentDetails()?.loading).toBe(false));
    await forge.removeLabels('acme/api', 1, ['type:feature-development']);
    await forge.addLabels('acme/api', 1, ['type:chore']);

    const refused = await host('/api/host/details', {
      ref: TASK.ref,
      title: 'Mine',
      type: 'bug',
      base: BASE,
    });

    expect(refused.status).toBe(422);
    expect(await errorOf(refused)).toMatchObject({
      code: 'content-changed',
      message: expect.stringContaining('type') as unknown,
    });
    expect(await kanbaiTask()).toMatchObject({ title: BASE.title, type: 'chore' });
    expect(room.currentDetails()?.details).toMatchObject({ type: 'chore' });

    const alreadySetOnTheForge = await host('/api/host/details', {
      ref: TASK.ref,
      type: 'chore',
      base: BASE,
    });
    expect(alreadySetOnTheForge.status).toBe(204);
  });

  it('reads a saved issue from KanbAI once, and past its cache only after a refusal', async () => {
    const { room, host, requests } = await setup();
    await host('/api/host/task', { task: TASK });
    await vi.waitFor(() => expect(room.currentDetails()?.loading).toBe(false));
    const issue = '/api/tasks/github.com/acme/api/1';

    requests.length = 0;
    const saved = await host('/api/host/details', { ref: TASK.ref, title: 'Mine', base: BASE });
    expect(saved.status).toBe(204);
    expect(requests).toEqual([`PATCH ${issue}`, `GET ${issue}`]);
    expect(room.currentDetails()?.details).toMatchObject({ title: 'Mine' });

    requests.length = 0;
    const refused = await host('/api/host/details', { ref: TASK.ref, title: 'Yours', base: BASE });
    expect(refused.status).toBe(422);
    expect(requests).toEqual([`PATCH ${issue}`, `POST ${issue}/refresh`, `GET ${issue}`]);
  });

  it('refuses a priority KanbAI does not know before asking it anything', async () => {
    const { room, host, requests } = await setup();
    await host('/api/host/task', { task: TASK });
    await vi.waitFor(() => expect(room.currentDetails()?.loading).toBe(false));
    requests.length = 0;

    const refused = await host('/api/host/details', {
      ref: TASK.ref,
      priority: 'urgent',
      base: BASE,
    });

    expect(refused.status).toBe(400);
    expect((await errorOf(refused)).code).toBe('invalid-request');
    expect(requests).toEqual([]);
  });

  it('takes names up to their request bounds, and keeps them to the room lengths', async () => {
    const { room, send, host, join } = await setup();
    const long = (length: number) => 'x'.repeat(length);

    expect((await send('/api/join', { name: long(MAX_NAME_INPUT_LENGTH + 1) })).status).toBe(400);
    expect((await send('/api/join', { name: '' })).status).toBe(400);
    const blank = await send('/api/join', { name: '   ' });
    expect((await errorOf(blank)).code).toBe('invalid-name');
    const cookie = await join(long(MAX_NAME_INPUT_LENGTH));
    expect(room.snapshot().players[0]?.name).toBe(long(MAX_NAME_LENGTH));

    const profile = (name: string) => send('/api/profile', { name }, { cookie });
    expect((await profile(long(MAX_NAME_INPUT_LENGTH + 1))).status).toBe(400);
    expect((await profile(`  Ada   ${long(MAX_NAME_INPUT_LENGTH - 8)}`)).status).toBe(204);
    expect(room.snapshot().players[0]?.name).toBe(`Ada ${long(MAX_NAME_LENGTH - 4)}`);

    const open = (name: string) => host('/api/host/open', { name });
    expect((await open(long(MAX_ROOM_NAME_INPUT_LENGTH + 1))).status).toBe(400);
    expect((await open(long(MAX_ROOM_NAME_INPUT_LENGTH))).status).toBe(204);
    expect(room.snapshot().name).toBe(long(MAX_ROOM_NAME_LENGTH));
  });

  it(`queues up to ${String(MAX_QUEUE_LENGTH)} tasks, and says so past it`, async () => {
    const { room, host } = await setup();
    const task = (number: number) => ({
      ...TASK,
      ref: `acme/api#${String(number)}`,
      number,
      url: `https://github.com/acme/api/issues/${String(number)}`,
    });
    const tasks = (from: number, count: number) =>
      Array.from({ length: count }, (_, i) => task(from + i));
    expect((await host('/api/host/queue', { tasks: tasks(1, 101) })).status).toBe(204);
    expect((await host('/api/host/queue', { tasks: tasks(102, 100) })).status).toBe(204);
    expect(room.snapshot().task?.ref).toBe('acme/api#1');
    expect(room.queued()).toHaveLength(MAX_QUEUE_LENGTH);

    const full = await host('/api/host/queue', { tasks: [task(1), task(500)] });
    expect(full.status).toBe(409);
    expect(await errorOf(full)).toEqual({
      code: 'queue-full',
      message: `The queue holds ${String(MAX_QUEUE_LENGTH)} tasks at most. Remove some tasks first.`,
    });
    expect(room.queued()).toHaveLength(MAX_QUEUE_LENGTH);
    expect(
      (await host('/api/host/queue', { tasks: tasks(1000, MAX_QUEUE_LENGTH + 1) })).status,
    ).toBe(400);
  });
});
