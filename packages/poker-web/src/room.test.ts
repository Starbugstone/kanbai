import type { RoomSnapshot } from '@kanbai/poker-server/protocol';
import { flushPromises } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoom } from './room.js';
import { toasts } from './toasts.js';

const INVITE_KEY = 'kanbai-poker:invite';

class FakeEventSource extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  readyState = FakeEventSource.CONNECTING;

  constructor(readonly url: string) {
    super();
    sources.push(this);
  }

  close() {
    this.readyState = FakeEventSource.CLOSED;
  }

  open() {
    this.readyState = FakeEventSource.OPEN;
    this.dispatchEvent(new Event('open'));
  }

  emit(name: string, data: unknown) {
    this.emitRaw(name, JSON.stringify(data));
  }

  emitRaw(name: string, data: string) {
    this.dispatchEvent(new MessageEvent(name, { data }));
  }

  /** `closed` when the answer was not an event stream and the browser gave up. */
  fail(closed = false) {
    this.readyState = closed ? FakeEventSource.CLOSED : FakeEventSource.CONNECTING;
    this.dispatchEvent(new Event('error'));
  }
}

let sources: FakeEventSource[] = [];

function lastSource(): FakeEventSource {
  const source = sources.at(-1);
  if (source === undefined) throw new Error('No event stream opened.');
  return source;
}

interface Call {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
  readonly headers: Headers;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function refusal(status: number, code: string, message: string): Response {
  return json({ error: { code, message } }, status);
}

function fakeServer(routes: Record<string, (body: unknown) => Response> = {}): Call[] {
  const calls: Call[] = [];
  const answers: Record<string, (body: unknown) => Response> = {
    'GET /api/host/session': () => json({ host: false }),
    'POST /api/join': () => json({ playerId: 'p-bob' }),
    ...routes,
  };
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string, init: RequestInit = {}) => {
      const call: Call = {
        method: init.method ?? 'GET',
        path: new URL(input).pathname,
        body: typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
        headers: new Headers(init.headers),
      };
      calls.push(call);
      const answer = answers[`${call.method} ${call.path}`];
      return Promise.resolve(answer ? answer(call.body) : new Response(null, { status: 204 }));
    }),
  );
  return calls;
}

function routes(calls: readonly Call[]): string[] {
  return calls.map((call) => `${call.method} ${call.path}`);
}

function bodyOf(calls: readonly Call[], route: string): unknown {
  return calls.find((call) => `${call.method} ${call.path}` === route)?.body;
}

function storedValues(): string[] {
  return [localStorage, sessionStorage].flatMap((storage) =>
    Array.from({ length: storage.length }, (_, index) => {
      const key = storage.key(index) ?? '';
      return `${key}=${storage.getItem(key) ?? ''}`;
    }),
  );
}

function messages(): string[] {
  return toasts.value.map((item) => item.message);
}

const SEATED: RoomSnapshot = {
  open: true,
  name: 'Refinement',
  phase: 'voting',
  round: 1,
  autoReveal: false,
  task: null,
  players: [
    {
      id: 'p-bob',
      name: 'Bob',
      avatar: 'panda',
      online: true,
      spectator: false,
      voted: false,
      card: null,
      hits: 0,
      ai: false,
      reason: null,
    },
  ],
  decisions: [],
  decisionCount: 0,
  queueVersion: 0,
  timerEndsAt: null,
};

async function openRoom(hash = '', lobby = { open: true, name: 'Refinement', playerCount: 0 }) {
  history.replaceState(null, '', `/${hash}`);
  const room = createRoom();
  await room.start();
  lastSource().open();
  lastSource().emit('hello', { playerId: null });
  lastSource().emit('lobby', lobby);
  return room;
}

async function seatedRoom(hash = '#invite=inv-1') {
  const room = await openRoom(hash);
  await room.join('Bob', 'panda');
  lastSource().open();
  lastSource().emit('hello', { playerId: 'p-bob' });
  lastSource().emit('state', SEATED);
  return room;
}

beforeEach(() => {
  sources = [];
  toasts.value = [];
  localStorage.clear();
  sessionStorage.clear();
  vi.stubGlobal('EventSource', FakeEventSource);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  history.replaceState(null, '', '/');
});

describe('createRoom, opened from KanbAI', () => {
  it('exchanges the launch ticket once, clears the fragment and stores no credential', async () => {
    history.replaceState(null, '', '/#launch=ticket-1');
    const calls = fakeServer({ 'GET /api/host/session': () => json({ host: true }) });

    const room = createRoom();
    expect(location.hash).toBe('');
    await room.start();
    await room.start();

    expect(routes(calls)).toEqual([
      'POST /api/launch',
      'GET /api/host/session',
      'GET /api/host/session',
    ]);
    expect(calls[0]?.body).toEqual({ ticket: 'ticket-1' });
    expect(calls[0]?.headers.get('x-poker-request')).toBe('1');
    expect(room.isHost.value).toBe(true);
    expect(room.facilitated.value).toBe(true);
    expect(lastSource().url).toBe('/api/events');
    expect(storedValues().join(' ')).not.toContain('ticket-1');
  });

  it('shows a refused ticket as an error and still opens the lobby', async () => {
    history.replaceState(null, '', '/#launch=old');
    fakeServer({
      'POST /api/launch': () =>
        refusal(403, 'invalid-launch', 'Open Scrum poker from KanbAI again.'),
    });

    const room = createRoom();
    await room.start();

    expect(room.isHost.value).toBe(false);
    expect(toasts.value).toMatchObject([
      { kind: 'error', message: 'Open Scrum poker from KanbAI again.' },
    ]);
    expect(sources).toHaveLength(1);
  });

  it('clears the seat token and facilitator key earlier builds stored, keeping the name', () => {
    localStorage.setItem('kanbai-poker:token', 'seat-secret');
    localStorage.setItem('kanbai-poker:host', 'host-secret');
    localStorage.setItem('kanbai-poker:name', 'Ada');
    localStorage.setItem('kanbai-poker:avatar', 'fox');

    const room = createRoom();

    expect(localStorage.getItem('kanbai-poker:token')).toBeNull();
    expect(localStorage.getItem('kanbai-poker:host')).toBeNull();
    expect(room.savedName).toBe('Ada');
    expect(room.savedAvatar).toBe('fox');
  });
});

describe('createRoom invitation', () => {
  it("forwards the team link's invitation, then keeps it only in memory once seated", async () => {
    const calls = fakeServer();

    const room = await openRoom('#invite=inv-1');
    expect(location.hash).toBe('');
    expect(sessionStorage.getItem(INVITE_KEY)).toBe('inv-1');
    await room.join('Bob', 'panda');

    expect(bodyOf(calls, 'POST /api/join')).toEqual({
      name: 'Bob',
      avatar: 'panda',
      invite: 'inv-1',
    });
    expect(room.playerId.value).toBe('p-bob');
    expect(sources).toHaveLength(2);
    expect(sources[0]?.readyState).toBe(FakeEventSource.CLOSED);
    expect(sessionStorage.getItem(INVITE_KEY)).toBeNull();
    expect(room.hasInvite.value).toBe(true);
  });

  it('keeps the invitation across a reload before sitting down; a new link wins', async () => {
    const calls = fakeServer();
    (await openRoom('#invite=inv-1')).stop();

    const reloaded = await openRoom('');
    expect(reloaded.hasInvite.value).toBe(true);
    reloaded.stop();

    const relinked = await openRoom('#invite=inv-2');
    expect(sessionStorage.getItem(INVITE_KEY)).toBe('inv-2');
    await relinked.join('Bob', 'panda');

    expect(bodyOf(calls, 'POST /api/join')).toMatchObject({ invite: 'inv-2' });
  });

  it('asks for the team link without an invitation', async () => {
    fakeServer();

    const room = await openRoom('');

    expect(room.hasInvite.value).toBe(false);
  });

  it('forgets an invitation the room refuses', async () => {
    fakeServer({
      'POST /api/join': () =>
        refusal(403, 'invite-required', 'Ask the facilitator for the current team link.'),
    });
    const room = await openRoom('#invite=stale');

    await expect(room.join('Bob', 'panda')).rejects.toMatchObject({
      status: 403,
      code: 'invite-required',
      message: 'Ask the facilitator for the current team link.',
    });
    expect(room.hasInvite.value).toBe(false);
    expect(sessionStorage.getItem(INVITE_KEY)).toBeNull();
  });

  it('keeps the invitation in memory when the browser refuses storage', async () => {
    vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => {
      throw new DOMException('Storage is disabled.', 'SecurityError');
    });
    const calls = fakeServer();

    const room = await openRoom('#invite=inv-1');
    await room.join('Bob', 'panda');

    expect(bodyOf(calls, 'POST /api/join')).toMatchObject({ invite: 'inv-1' });
  });

  it('forgets the invitation when the facilitator ends the session', async () => {
    fakeServer();
    const room = await seatedRoom();

    lastSource().emit('lobby', { open: false, name: null, playerCount: 0 });

    expect(messages()).toEqual(['The facilitator ended the session.']);
    expect(room.snapshot.value).toBeNull();
    expect(room.hasInvite.value).toBe(false);
  });
});

describe('createRoom connection', () => {
  it('says the connection came back, not that the session ended, after the stream dropped', async () => {
    const calls = fakeServer();
    const room = await seatedRoom();

    lastSource().fail();
    expect(room.connection.value).toBe('lost');
    lastSource().open();
    await flushPromises();
    lastSource().emit('hello', { playerId: null });
    lastSource().emit('lobby', { open: false, name: null, playerCount: 0 });

    expect(room.connection.value).toBe('live');
    expect(messages()).toEqual(['The connection came back: the table is closed.']);
    expect(routes(calls).filter((route) => route === 'GET /api/host/session')).toHaveLength(2);
    expect(room.hasInvite.value).toBe(true);
  });

  it('keeps the seat through a short drop', async () => {
    fakeServer();
    const room = await seatedRoom();

    lastSource().fail();
    lastSource().open();
    lastSource().emit('hello', { playerId: 'p-bob' });
    lastSource().emit('state', { ...SEATED, round: 2 });

    expect(room.me.value?.name).toBe('Bob');
    expect(room.snapshot.value?.round).toBe(2);
    expect(messages()).toEqual([]);
  });

  it('opens the stream again when the browser gave up on it, until stopped', async () => {
    vi.useFakeTimers();
    fakeServer();
    const room = await openRoom('#invite=inv-1');

    lastSource().fail(true);
    expect(sources).toHaveLength(1);
    vi.advanceTimersByTime(3_000);
    expect(sources).toHaveLength(2);

    lastSource().fail(true);
    room.stop();
    vi.advanceTimersByTime(10_000);
    expect(sources).toHaveLength(2);
    expect(lastSource().readyState).toBe(FakeEventSource.CLOSED);
  });

  it('drops an event that is not what the room sends', async () => {
    fakeServer();
    const room = await seatedRoom();

    lastSource().emit('state', { ...SEATED, round: 'two' });
    lastSource().emitRaw('state', '{"open":');
    lastSource().emit('player', { id: 'p-bob' });

    expect(room.snapshot.value).toEqual(SEATED);
  });
});

describe('createRoom facilitation', () => {
  it('reads the private queue only when its version changes and drops it on role loss', async () => {
    const queued = { ref: 'acme/api#2' };
    const calls = fakeServer({
      'GET /api/host/session': () => json({ host: true }),
      'GET /api/host/queue': () => json({ queue: [queued] }),
      'GET /api/host/info': () => refusal(403, 'not-host', 'Launch again.'),
    });
    const room = await openRoom();
    const reads = () => routes(calls).filter((route) => route === 'GET /api/host/queue');
    lastSource().emit('hello', { playerId: 'p-bob' });
    lastSource().emit('state', SEATED);
    await flushPromises();
    expect(room.queue.value).toEqual([queued]);

    lastSource().emit('player', { ...SEATED.players[0], voted: true });
    await flushPromises();
    expect(room.me.value?.voted).toBe(true);
    lastSource().emit('state', { ...SEATED, round: 2 });
    await flushPromises();
    expect(reads()).toHaveLength(1);

    lastSource().emit('state', { ...SEATED, queueVersion: 1 });
    await flushPromises();
    expect(reads()).toHaveLength(2);
    await room.host((api) => api.info.$get());
    await flushPromises();
    expect(room.isHost.value).toBe(false);
    expect(room.queue.value).toEqual([]);
  });

  it('asks before a facilitator leaves, and points back to KanbAI', async () => {
    const calls = fakeServer({ 'GET /api/host/session': () => json({ host: true }) });
    const room = await openRoom();
    const confirm = vi.fn(() => false);
    vi.stubGlobal('confirm', confirm);

    await room.leave();
    expect(confirm).toHaveBeenCalledWith(
      "Leave the table? You stop facilitating. To facilitate again, open Scrum poker from KanbAI's sidebar.",
    );
    expect(routes(calls)).not.toContain('POST /api/host/logout');

    confirm.mockReturnValue(true);
    await room.leave();

    expect(routes(calls)).toEqual(
      expect.arrayContaining(['POST /api/host/logout', 'POST /api/leave']),
    );
    expect(room.isHost.value).toBe(false);
    expect(room.facilitated.value).toBe(true);
  });

  it('tells the facilitator who ended the session that they did', async () => {
    fakeServer({
      'GET /api/host/session': () => json({ host: true }),
      'GET /api/host/info': () => json({ teamUrl: 'http://room.test/#invite=team' }),
    });
    const room = await openRoom();
    await room.join('Ada', 'fox');
    lastSource().emit('state', SEATED);

    lastSource().emit('lobby', { open: false, name: null, playerCount: 0 });

    expect(messages()).toEqual(['You ended the session.']);
    expect(room.isHost.value).toBe(false);
    expect(room.facilitated.value).toBe(true);
  });

  it('turns a not-host refusal into a player, with the reason shown until dismissed', async () => {
    fakeServer({
      'GET /api/host/session': () => json({ host: true }),
      'GET /api/host/info': () =>
        refusal(403, 'not-host', 'Open Scrum poker from KanbAI to facilitate.'),
    });
    const room = await openRoom();

    expect(await room.host((api) => api.info.$get())).toBeNull();
    expect(await room.host((api) => api.info.$get())).toBeNull();

    expect(room.isHost.value).toBe(false);
    expect(toasts.value).toMatchObject([
      { kind: 'error', message: 'Open Scrum poker from KanbAI to facilitate.' },
    ]);
  });
});
