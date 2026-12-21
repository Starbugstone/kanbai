import { createHmac } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  Room,
  createKanbaiClient,
  createPokerApp,
  type KanbaiClient,
  type TaskDetails,
  type TaskSummary,
} from '@kanbai/poker-server';
import type { UserConfig } from '@kanbai/core';
import { createServices } from '@kanbai/forges';
import { createApp } from '@kanbai/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  runCli,
  type CliErrorOutput,
  type PokerJoinOutput,
  type PokerLeaveOutput,
  type PokerStateOutput,
  type PokerTaskOutput,
  type PokerVoteOutput,
} from './index.js';

const POKER = 'http://192.168.1.20:4343';
const KANBAI = 'http://127.0.0.1:4242';
const HOST_KEY = 'host-key';
const REASON =
  '5 SP: the export reuses the existing report query. The Definition of Done only adds a PDF format.';

const TASK: TaskSummary = {
  ref: 'acme/api#1',
  host: 'github.com',
  path: 'acme/api',
  number: 1,
  title: 'Export the report',
  url: 'https://github.com/acme/api/issues/1',
  type: 'feature-development',
  priority: 'high',
  estimate: null,
  missingStoryPoints: true,
};

const DETAILS: TaskDetails = {
  ...TASK,
  status: 'todo',
  assignee: null,
  description: 'Users export the monthly report.',
  definitionOfDone: '- [ ] The report exports as PDF\n- [ ] A test covers the export',
  uploadsUrl: null,
  types: ['feature-development', 'bugfix'],
};

const kanbai: KanbaiClient = {
  ...createKanbaiClient({
    baseUrl: KANBAI,
    fetch: () => Promise.reject(new TypeError('The room reads only the task above.')),
  }),
  getTaskDetails: () => Promise.resolve(DETAILS),
};

let dir: string;

function urlOf(input: string | URL | Request): string {
  return input instanceof Request ? input.url : input.toString();
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'kanbai-poker-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function setup(
  clock: { now?: () => number; sleep?: (ms: number) => Promise<void> } = {},
  roomOptions: ConstructorParameters<typeof Room>[0] = {},
) {
  const room = new Room(roomOptions);
  room.open('Refinement');
  const app = createPokerApp({ room, kanbai, hostKey: HOST_KEY });
  let config: UserConfig = { version: 1, repos: [] };
  const kanbaiApp = createApp({
    services: await createServices({
      forge: 'fake',
      env: {},
      config: {
        read: () => Promise.resolve(config),
        write: (next) => {
          config = next;
          return Promise.resolve();
        },
      },
    }),
    poker: { url: POKER, key: HOST_KEY },
    log: () => undefined,
  });
  const fetchMock = vi.fn((input: string | URL | Request, init?: RequestInit) => {
    const url = urlOf(input);
    if (url.startsWith(KANBAI + '/')) return Promise.resolve(kanbaiApp.request(input, init));
    if (url.startsWith(POKER + '/')) return Promise.resolve(app.request(input, init));
    return Promise.reject(new TypeError('fetch failed'));
  });
  const data = String(Date.now()) + '.test';
  const ticket = data + '.' + createHmac('sha256', HOST_KEY).update(data).digest('base64url');
  const headers = { 'content-type': 'application/json', 'x-poker-request': '1' };
  const launch = await app.request(POKER + '/api/launch', {
    method: 'POST',
    headers,
    body: JSON.stringify({ ticket }),
  });
  const cookie = launch.headers.get('set-cookie')?.split(';')[0] ?? '';
  const info = await app.request(POKER + '/api/host/info', { headers: { cookie } });
  const { teamUrl } = (await info.json()) as { teamUrl: string };
  const env: Record<string, string> = {
    KANBAI_CONFIG: join(dir, 'config.json'),
    KANBAI_POKER_URL: teamUrl,
  };

  async function kanbaiCli(...args: string[]) {
    let stdout = '';
    let stderr = '';
    const code = await runCli(args, {
      stdout: (text) => (stdout += text),
      stderr: (text) => (stderr += text),
      env,
      cwd: dir,
      fetch: fetchMock,
      sleep: clock.sleep ?? (() => Promise.resolve()),
      ...(clock.now === undefined ? {} : { now: clock.now }),
    });
    return { code, stdout, stderr };
  }
  async function json<T>(...args: string[]): Promise<T> {
    const result = await kanbaiCli(...args, '--json');
    expect(result.stderr, result.stderr).toBe('');
    expect(result.code).toBe(0);
    return JSON.parse(result.stdout) as T;
  }
  async function failure(...args: string[]) {
    const result = await kanbaiCli(...args, '--json');
    return { code: result.code, error: (JSON.parse(result.stderr) as CliErrorOutput).error };
  }
  const host = (path: string, body: Record<string, unknown> = {}) =>
    app.request(`${POKER}/api/host/${path}`, {
      method: 'POST',
      headers: { ...headers, cookie },
      body: JSON.stringify({ round: room.snapshot().round, ...body }),
    });
  async function startTask() {
    await host('task', { task: TASK });
    await vi.waitFor(() => expect(room.currentDetails()?.loading).toBe(false));
  }
  async function sit(...args: string[]) {
    const joined = await json<PokerJoinOutput>('poker', 'join', ...args);
    env.KANBAI_POKER_TOKEN = joined.token;
    return joined;
  }
  return { room, app, env, teamUrl, fetchMock, kanbaiCli, json, failure, host, startTask, sit };
}

describe('kanbai poker', () => {
  it('shows only the lobby until invited and keeps the queue private after joining', async () => {
    const { json, failure, host, room, env, sit } = await setup();
    room.enqueue([TASK, { ...TASK, ref: 'private#2' }]);
    expect(await json<PokerStateOutput>('poker', 'state')).toEqual({
      url: POKER,
      room: { open: true, name: 'Refinement', playerCount: 0 },
      you: null,
    });
    expect(await failure('poker', 'task')).toMatchObject({
      code: 1,
      error: { code: 'not-seated' },
    });
    expect(await failure('poker', 'join', '--name', 'Ada', '--url', POKER)).toMatchObject({
      code: 1,
      error: { code: 'invite-required' },
    });
    const { token } = await sit('--name', 'Ada', '--ai');
    await host('rotate');
    expect((await json<PokerStateOutput>('poker', 'state')).room).toEqual({
      ...room.snapshot(),
      queue: [],
    });
    const result = await json<PokerTaskOutput>(
      'poker',
      'task',
      '--url',
      env.KANBAI_POKER_URL ?? '',
      '--token',
      token,
    );
    expect(JSON.stringify(result)).not.toContain('#invite=');
    expect(JSON.stringify(result)).not.toContain(token);
    delete env.KANBAI_POKER_TOKEN;
    expect(await failure('poker', 'join', '--name', 'Bob', '--ai')).toMatchObject({
      code: 1,
      error: { code: 'invite-required' },
    });
  });

  it('seats an AI that reads the task, votes with its reason, and keeps it hidden until the reveal', async () => {
    const { room, app, json, host, startTask, sit } = await setup();
    const ada = room.join('Ada').token;

    const joined = await sit('--name', 'Claude', '--ai');
    expect(joined).toMatchObject({
      url: POKER,
      alreadySeated: false,
      you: { name: 'Claude', ai: true, seated: true, voted: false },
    });
    const hours = (Date.parse(joined.expiresAt ?? '') - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(3.9);
    expect(hours).toBeLessThanOrEqual(4);
    expect(joined.you.expiresAt).toBe(joined.expiresAt);

    await startTask();
    const task = await json<PokerTaskOutput>('poker', 'task');
    expect(task).toMatchObject({
      phase: 'voting',
      task: { ref: 'acme/api#1', title: 'Export the report' },
      details: {
        description: 'Users export the monthly report.',
        definitionOfDone: '- [ ] The report exports as PDF\n- [ ] A test covers the export',
      },
      detailsError: null,
      reasonRules: { maxSentences: 2, maxLength: 400 },
      you: { ai: true, voted: false },
    });
    expect(task.cards).toContain('5');
    expect(task.next).toBe(
      `kanbai poker vote <card> --round ${String(task.round)} --reason "<the story points you chose and why, in at most 2 sentences>"`,
    );

    const vote = await json<PokerVoteOutput>(
      'poker',
      'vote',
      '5',
      '--round',
      String(task.round),
      '--reason',
      REASON,
    );
    expect(vote).toMatchObject({ card: '5', reason: REASON, task: { ref: 'acme/api#1' } });

    const hidden = await json<PokerStateOutput>('poker', 'state');
    if (!('players' in hidden.room)) throw new Error('Expected the seated view');
    expect(hidden.room.players.find((p) => p.name === 'Claude')).toMatchObject({
      ai: true,
      voted: true,
      card: null,
      reason: null,
    });
    const page = await (await app.request(`${POKER}/api/state`)).text();
    expect(page).not.toContain('existing report query');

    room.vote(ada, room.snapshot().round, '3');
    await host('reveal');
    const revealed = await json<PokerStateOutput>('poker', 'state');
    if (!('players' in revealed.room)) throw new Error('Expected the seated view');
    expect(revealed.room.players.map((p) => [p.name, p.card, p.reason])).toEqual([
      ['Ada', '3', null],
      ['Claude', '5', REASON],
    ]);
  });

  it('refuses an AI card without a reason of at most 2 sentences, without sending it', async () => {
    const { failure, fetchMock, startTask, sit } = await setup();
    await sit('--name', 'Claude', '--ai');
    await startTask();
    fetchMock.mockClear();

    expect(await failure('poker', 'vote', '5')).toEqual({
      code: 2,
      error: {
        code: 'invalid-reason',
        message: 'Explain the card: which story points and why, in at most 2 sentences.',
        details: null,
      },
    });
    const three = await failure('poker', 'vote', '5', '--reason', 'I chose 5. It is small. Done.');
    expect(three.code).toBe(2);
    expect(three.error.message).toMatch(
      /^Keep the explanation to 2 sentences at most: it has 3, ending at "I chose 5\.", "It is small\.", "Done\."\./,
    );
    expect(await failure('poker', 'vote', '4', '--reason', REASON)).toMatchObject({
      code: 2,
      error: { code: 'invalid-card' },
    });
    expect(fetchMock.mock.calls.filter(([input]) => urlOf(input).endsWith('/api/vote'))).toEqual(
      [],
    );
  });

  it('lets a human vote without a reason, and refuses one', async () => {
    const { json, failure, startTask, sit } = await setup();
    await sit('--name', 'Ada', '--avatar', 'fox');
    await startTask();

    expect(await failure('poker', 'vote', '3', '--reason', REASON)).toMatchObject({
      code: 2,
      error: { code: 'reason-not-allowed' },
    });
    expect(await json<PokerVoteOutput>('poker', 'vote', '3')).toMatchObject({
      card: '3',
      reason: null,
    });
  });

  it('refuses with exit 1 a card chosen in a round the table has left', async () => {
    const { json, failure, startTask, host, sit } = await setup();
    await sit('--name', 'Claude', '--ai');
    await startTask();
    const { round } = await json<PokerTaskOutput>('poker', 'task');
    await host('revote');

    expect(
      await failure('poker', 'vote', '5', '--round', String(round), '--reason', REASON),
    ).toMatchObject({ code: 1, error: { code: 'round-changed' } });
  });

  it('reuses the seat of the token, stores nothing, and says when the room lost the seat', async () => {
    const { room, json, failure, sit } = await setup();
    const first = await sit('--name', 'Claude', '--ai');
    const again = await json<PokerJoinOutput>('poker', 'join', '--name', 'Claude', '--ai');
    expect(again).toMatchObject({
      alreadySeated: true,
      token: first.token,
      you: { playerId: first.you.playerId },
    });
    expect(room.snapshot().players).toHaveLength(1);
    expect(await readdir(dir)).toEqual([]);

    room.kick(first.you.playerId);
    expect(await failure('poker', 'vote', '5', '--reason', REASON)).toMatchObject({
      code: 1,
      error: { code: 'not-seated', details: { reason: 'unknown-player' } },
    });
  });

  it('refuses a token past its 4 hours, and a command that needs a seat without one', async () => {
    let clock = Date.parse('2026-12-11T09:00:00Z');
    const { env, failure, sit } = await setup({}, { now: () => clock });
    const joined = await sit('--name', 'Claude', '--ai');
    expect(joined.expiresAt).toBe('2026-12-11T13:00:00.000Z');

    clock = Date.parse('2026-12-11T13:00:01Z');
    const expired = await failure('poker', 'vote', '5', '--reason', REASON);
    expect(expired).toMatchObject({
      code: 1,
      error: { code: 'not-seated', details: { reason: 'seat-expired' } },
    });
    expect(expired.error.message).toContain('expired 4 hours after it joined');

    delete env.KANBAI_POKER_TOKEN;
    const none = await failure('poker', 'wait');
    expect(none).toMatchObject({ code: 1, error: { code: 'not-seated' } });
    expect(none.error.message).toContain('--token <token> or KANBAI_POKER_TOKEN');
  });

  it('takes the seat from --token too, without repeating it in the next command line', async () => {
    const { env, json, startTask } = await setup();
    const joined = await json<PokerJoinOutput>('poker', 'join', '--name', 'Claude', '--ai');
    expect(env.KANBAI_POKER_TOKEN).toBeUndefined();
    await startTask();

    const task = await json<PokerTaskOutput>('poker', 'task', '--token', joined.token);

    expect(task.you).toMatchObject({ playerId: joined.you.playerId, ai: true });
    expect(task.next).not.toContain(joined.token);
    expect(task.next).not.toContain('#invite=');
  });

  it('waits until a task needs the card, then prints it like poker task', async () => {
    const { json, room, app, fetchMock, sit } = await setup();
    await sit('--name', 'Claude', '--ai');
    let asks = 0;
    fetchMock.mockImplementation((input, init) => {
      if (urlOf(input).endsWith('/api/state') && ++asks === 3) room.startTask(TASK);
      return Promise.resolve(app.request(input, init));
    });

    const output = await json<PokerTaskOutput>('poker', 'wait');

    expect(asks).toBeGreaterThanOrEqual(3);
    expect(output).toMatchObject({
      task: { ref: 'acme/api#1' },
      details: { types: DETAILS.types },
    });
  });

  it('gives up waiting after --timeout with exit 1', async () => {
    let clock = 0;
    const { failure, sit } = await setup({
      now: () => clock,
      sleep: (ms) => Promise.resolve(void (clock += ms)),
    });
    await sit('--name', 'Claude', '--ai');

    expect(await failure('poker', 'wait', '--timeout', '5')).toMatchObject({
      code: 1,
      error: { code: 'wait-timeout' },
    });
    expect(clock).toBe(5_000);
  });

  it('leaves the room, after which the token seats nobody', async () => {
    const { room, json, sit } = await setup();
    await sit('--name', 'Claude', '--ai');

    expect(await json<PokerLeaveOutput>('poker', 'leave')).toEqual({ url: POKER, left: true });
    expect(room.snapshot().players).toEqual([]);
    expect(await json<PokerLeaveOutput>('poker', 'leave')).toEqual({ url: POKER, left: false });
  });

  it('invites itself with --local through the KanbAI on this machine, without a team link', async () => {
    const { json, failure, env, teamUrl, fetchMock, room } = await setup();
    delete env.KANBAI_POKER_URL;
    const joined = await json<PokerJoinOutput>(
      'poker',
      'join',
      '--local',
      '--name',
      'Codex',
      '--ai',
    );
    expect(joined).toMatchObject({
      url: POKER,
      alreadySeated: false,
      you: { name: 'Codex', ai: true, seated: true },
    });
    const invite = new URL(teamUrl).hash.slice('#invite='.length);
    expect(JSON.stringify(joined)).not.toContain(invite);
    expect(urlOf(fetchMock.mock.calls[0]?.[0] ?? '')).toBe(KANBAI + '/api/poker/invite');
    expect(room.snapshot().players.map((player) => player.name)).toEqual(['Codex']);
    env.KANBAI_POKER_URL = joined.url;
    env.KANBAI_POKER_TOKEN = joined.token;
    expect((await json<PokerStateOutput>('poker', 'state')).you).toMatchObject({ seated: true });
    expect(
      await json<PokerJoinOutput>(
        'poker',
        'join',
        '--local',
        '--kanbai-url',
        KANBAI,
        '--name',
        'Codex',
        '--ai',
      ),
    ).toMatchObject({ alreadySeated: true, token: joined.token });

    expect(await failure('poker', 'join', '--local', '--url', POKER, '--name', 'X')).toMatchObject({
      code: 2,
      error: { code: 'invalid-option' },
    });
    expect(await failure('poker', 'join', '--kanbai-url', KANBAI, '--name', 'X')).toMatchObject({
      code: 2,
      error: { code: 'invalid-option' },
    });
    expect(
      await failure(
        'poker',
        'join',
        '--local',
        '--kanbai-url',
        'http://127.0.0.1:9',
        '--name',
        'X',
      ),
    ).toMatchObject({ code: 3, error: { code: 'kanbai-unreachable' } });
  });

  it('blames the room, not KanbAI, when the room KanbAI names does not answer', async () => {
    const kanbaiUrl = 'http://127.0.0.1:4242';
    const roomUrl = 'http://127.0.0.1:42420';
    let stderr = '';
    const code = await runCli(
      ['poker', 'join', '--local', '--kanbai-url', kanbaiUrl, '--name', 'X', '--json'],
      {
        stdout: () => undefined,
        stderr: (text) => (stderr += text),
        env: { KANBAI_CONFIG: join(dir, 'config.json') },
        cwd: dir,
        fetch: (input) =>
          (input instanceof Request ? input.url : input.toString()) ===
          `${kanbaiUrl}/api/poker/invite`
            ? Promise.resolve(Response.json({ pokerUrl: roomUrl, ticket: 'ticket' }))
            : Promise.reject(new TypeError('fetch failed')),
      },
    );

    expect(code).toBe(3);
    expect((JSON.parse(stderr) as CliErrorOutput).error).toMatchObject({
      code: 'poker-unreachable',
      details: { url: roomUrl },
    });
  });

  it('says room-closed, not not-seated, once the facilitator ended the session', async () => {
    const { failure, host, sit, env } = await setup();
    await sit('--name', 'Claude', '--ai');
    expect((await host('close')).status).toBe(204);
    expect(await failure('poker', 'wait', '--timeout', '5')).toMatchObject({
      code: 1,
      error: { code: 'room-closed' },
    });
    expect(await failure('poker', 'vote', '3', '--reason', REASON)).toMatchObject({
      code: 1,
      error: { code: 'room-closed' },
    });
    delete env.KANBAI_POKER_URL;
    const closed = await failure('poker', 'join', '--local', '--name', 'Claude', '--ai');
    expect(closed).toMatchObject({ code: 1, error: { code: 'room-closed' } });
    expect(closed.error.message).toContain('ended the session');
  });

  it('reports a room that does not answer with exit 3, and a missing URL with exit 2', async () => {
    const run = async (env: Record<string, string>, fetchFn: typeof fetch) => {
      let stderr = '';
      const code = await runCli(['poker', 'state', '--json'], {
        stdout: () => undefined,
        stderr: (text) => (stderr += text),
        env: { KANBAI_CONFIG: join(dir, 'config.json'), ...env },
        cwd: dir,
        fetch: fetchFn,
      });
      return { code, error: (JSON.parse(stderr) as CliErrorOutput).error };
    };
    const down = () => Promise.reject(new TypeError('fetch failed'));
    expect(await run({ KANBAI_POKER_URL: POKER }, down)).toMatchObject({
      code: 3,
      error: { code: 'poker-unreachable' },
    });
    const notPoker = () => Promise.resolve(Response.json({ hello: 'world' }));
    expect(await run({ KANBAI_POKER_URL: POKER }, notPoker)).toMatchObject({
      code: 3,
      error: { code: 'poker-error' },
    });
    expect(await run({}, down)).toMatchObject({ code: 2, error: { code: 'poker-url-missing' } });
  });

  it('prints the task for a human reader', async () => {
    const { kanbaiCli, startTask, sit } = await setup();
    await sit('--name', 'Claude', '--ai');
    await startTask();

    const { code, stdout } = await kanbaiCli('poker', 'task');

    expect(code).toBe(0);
    expect(stdout).toContain('acme/api#1 Export the report');
    expect(stdout).toContain('- [ ] The report exports as PDF');
    expect(stdout).toContain('Next: kanbai poker vote <card> --round');
  });
});
