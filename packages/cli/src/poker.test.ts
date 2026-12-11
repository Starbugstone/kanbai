import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  Room,
  createPokerApp,
  type KanbaiClient,
  type TaskDetails,
  type TaskSummary,
} from '@kanbai/poker-server';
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

/** KanbAI as the poker room reaches it: only the issue read is used here. */
const kanbai: KanbaiClient = {
  listTasks: () => Promise.resolve([TASK]),
  getTaskDetails: () => Promise.resolve(DETAILS),
  setStoryPoints: (task) => Promise.resolve(task),
  editContent: () => Promise.resolve(),
  setType: () => Promise.resolve(),
  setPriority: () => Promise.resolve(),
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

/** A poker room the CLI reaches through `fetch`, in memory: no network. */
function setup(
  clock: { now?: () => number; sleep?: (ms: number) => Promise<void> } = {},
  roomOptions: ConstructorParameters<typeof Room>[0] = {},
) {
  const room = new Room(roomOptions);
  room.open('Refinement');
  const app = createPokerApp({ room, kanbai, hostKey: HOST_KEY });
  const fetchMock = vi.fn((input: string | URL | Request, init?: RequestInit) =>
    Promise.resolve(app.request(input, init)),
  );
  const env: Record<string, string> = {
    KANBAI_CONFIG: join(dir, 'config.json'),
    KANBAI_POKER_URL: `${POKER}/`,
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
  const host = (path: string, body: unknown = {}) =>
    app.request(`${POKER}/api/host/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-poker-host': HOST_KEY },
      body: JSON.stringify(body),
    });
  /** Puts the task on the table and waits until the room has read its issue. */
  async function startTask() {
    await host('task', { task: TASK });
    await vi.waitFor(() => expect(room.currentDetails()?.loading).toBe(false));
  }
  /** `kanbai poker join`, then hands its token to the next commands as an agent would. */
  async function sit(...args: string[]) {
    const joined = await json<PokerJoinOutput>('poker', 'join', ...args);
    env.KANBAI_POKER_TOKEN = joined.token;
    return joined;
  }
  return { room, app, env, fetchMock, kanbaiCli, json, failure, host, startTask, sit };
}

describe('kanbai poker', () => {
  it('seats an AI that reads the task, votes with its reason, and keeps it hidden until the reveal', async () => {
    const { room, app, json, host, startTask, sit } = setup();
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
    expect(hidden.room.players.find((p) => p.name === 'Claude')).toMatchObject({
      ai: true,
      voted: true,
      card: null,
      reason: null,
    });
    const page = await (await app.request(`${POKER}/api/state`)).text();
    expect(page).not.toContain('existing report query');

    room.vote(ada, '3');
    await host('reveal');
    const revealed = await json<PokerStateOutput>('poker', 'state');
    expect(revealed.room.players.map((p) => [p.name, p.card, p.reason])).toEqual([
      ['Ada', '3', null],
      ['Claude', '5', REASON],
    ]);
  });

  it('refuses an AI card without a reason of at most 2 sentences, without sending it', async () => {
    const { failure, fetchMock, startTask, sit } = setup();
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
    const { json, failure, startTask, sit } = setup();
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
    const { json, failure, startTask, host, sit } = setup();
    await sit('--name', 'Claude', '--ai');
    await startTask();
    const { round } = await json<PokerTaskOutput>('poker', 'task');
    await host('revote');

    expect(
      await failure('poker', 'vote', '5', '--round', String(round), '--reason', REASON),
    ).toMatchObject({ code: 1, error: { code: 'round-changed' } });
  });

  it('reuses the seat of the token, stores nothing, and says when the room lost the seat', async () => {
    const { room, json, failure, sit } = setup();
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
    const { env, failure, sit } = setup({}, { now: () => clock });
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

  it('takes the seat from --token too, and repeats it in the next command line', async () => {
    const { env, json, startTask } = setup();
    const joined = await json<PokerJoinOutput>('poker', 'join', '--name', 'Claude', '--ai');
    expect(env.KANBAI_POKER_TOKEN).toBeUndefined();
    await startTask();

    const task = await json<PokerTaskOutput>('poker', 'task', '--token', joined.token);

    expect(task.you).toMatchObject({ playerId: joined.you.playerId, ai: true });
    expect(task.next).toContain(`--token ${joined.token}`);
  });

  it('waits until a task needs the card, then prints it like poker task', async () => {
    const { json, room, fetchMock, sit } = setup();
    await sit('--name', 'Claude', '--ai');
    let asks = 0;
    const app = createPokerApp({ room, kanbai, hostKey: HOST_KEY });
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
    const { failure, sit } = setup({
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
    const { room, json, sit } = setup();
    await sit('--name', 'Claude', '--ai');

    expect(await json<PokerLeaveOutput>('poker', 'leave')).toEqual({ url: POKER, left: true });
    expect(room.snapshot().players).toEqual([]);
    expect(await json<PokerLeaveOutput>('poker', 'leave')).toEqual({ url: POKER, left: false });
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
    const { kanbaiCli, startTask, sit } = setup();
    await sit('--name', 'Claude', '--ai');
    await startTask();

    const { code, stdout } = await kanbaiCli('poker', 'task');

    expect(code).toBe(0);
    expect(stdout).toContain('acme/api#1 Export the report');
    expect(stdout).toContain('- [ ] The report exports as PDF');
    expect(stdout).toContain('Next: kanbai poker vote <card> --round');
  });
});
