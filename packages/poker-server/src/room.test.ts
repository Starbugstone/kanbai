import { describe, expect, it } from 'vitest';
import {
  EMOTES,
  MAX_QUEUE_LENGTH,
  THROWABLES,
  type RoomSnapshot,
  type TaskSummary,
} from './protocol.js';
import { Room, RoomRefusal, type RoomEvent } from './room.js';

function task(number: number): TaskSummary {
  return {
    ref: `acme/api#${String(number)}`,
    host: 'github.com',
    path: 'acme/api',
    number,
    title: `Task ${String(number)}`,
    url: `https://github.com/acme/api/issues/${String(number)}`,
    type: 'feature-development',
    priority: 'normal',
    estimate: null,
    missingStoryPoints: true,
  };
}

function refusalOf(command: () => unknown): string | null {
  try {
    command();
  } catch (error) {
    if (error instanceof RoomRefusal) return error.code;
    throw error;
  }
  return null;
}

function setup(options: { autoReveal?: boolean } = {}) {
  let now = 0;
  let tokens = 0;
  const scheduled: { run: () => void; at: number; cancelled: boolean }[] = [];
  const room = new Room({
    now: () => now,
    randomToken: () => `t${String(++tokens)}`,
    schedule: (run, ms) => {
      const entry = { run, at: now + ms, cancelled: false };
      scheduled.push(entry);
      return () => (entry.cancelled = true);
    },
  });
  room.open('Refinement');
  if (options.autoReveal === false) room.setAutoReveal(false);
  const events: RoomEvent[] = [];
  room.subscribe((event) => events.push(event));
  const join = (name: string) => {
    const { token } = room.join(name);
    room.connect(token);
    return token;
  };
  const last = (): RoomSnapshot => room.snapshot();
  const round = () => room.snapshot().round;
  const tick = (ms: number) => {
    now += ms;
    for (const entry of scheduled) {
      if (!entry.cancelled && entry.at <= now) {
        entry.cancelled = true;
        entry.run();
      }
    }
  };
  return { room, events, join, last, round, tick };
}

describe('Room', () => {
  it('keeps a revealed card on the table when its player starts watching', () => {
    const { room, join, last, round } = setup({ autoReveal: false });
    const ada = join('Ada');
    const bob = join('Bob');
    room.vote(ada, round(), '5');
    room.vote(bob, round(), '8');
    room.reveal(round());

    room.updateProfile(bob, { spectator: true });

    expect(last().players.map((p) => [p.name, p.spectator, p.card])).toEqual([
      ['Ada', false, '5'],
      ['Bob', true, '8'],
    ]);
    room.revote(round());
    expect(last().players.map((p) => p.card)).toEqual([null, null]);
  });

  it('hides the cards until they are revealed', () => {
    const { room, join, last, round } = setup({ autoReveal: false });
    const ada = join('Ada');
    join('Bob');

    room.vote(ada, round(), '5');

    expect(last().players.map((p) => [p.name, p.voted, p.card])).toEqual([
      ['Ada', true, null],
      ['Bob', false, null],
    ]);
    room.reveal(round());
    expect(last().players.map((p) => p.card)).toEqual(['5', null]);
  });

  it('reveals by itself once every online voter has played', () => {
    const { room, join, last, round } = setup();
    const ada = join('Ada');
    const bob = join('Bob');
    room.join('Offline Olga');

    room.vote(ada, round(), '3');
    expect(last().phase).toBe('voting');
    room.vote(bob, round(), 'coffee');

    expect(last().phase).toBe('revealed');
  });

  it('does not auto-reveal a lone voter, nor wait for spectators', () => {
    const { room, join, last, round } = setup();
    const ada = join('Ada');
    room.vote(ada, round(), '3');
    expect(last().phase).toBe('voting');

    const sam = join('Sam');
    room.updateProfile(sam, { spectator: true });
    expect(last().phase).toBe('voting');
    expect(() => room.vote(sam, round(), '1')).toThrow('Spectators do not vote.');
  });

  it('waits a moment for a voter who drops, and reveals only if they stay away', () => {
    const { room, join, last, tick, round } = setup();
    const ada = join('Ada');
    const bob = join('Bob');
    const cy = room.join('Cy').token;
    let disconnect = room.connect(cy);
    room.vote(ada, round(), '3');
    room.vote(bob, round(), '5');

    disconnect();
    tick(1_000);
    disconnect = room.connect(cy);
    tick(10_000);
    expect(last().phase).toBe('voting');
    room.vote(cy, round(), '8');
    expect(last().phase).toBe('revealed');

    room.revote(round());
    room.vote(ada, round(), '3');
    room.vote(bob, round(), '5');
    disconnect();
    tick(4_999);
    expect(last().phase).toBe('voting');
    tick(1);
    expect(last().phase).toBe('revealed');
  });

  it('locks the votes once revealed, and clears them on a revote', () => {
    const { room, join, last, round } = setup({ autoReveal: false });
    const ada = join('Ada');
    room.vote(ada, round(), '8');
    room.reveal(round());

    expect(() => room.vote(ada, round(), '1')).toThrow('wait for the next round');
    const revealed = round();
    room.revote(revealed);
    expect(last()).toMatchObject({ phase: 'voting', round: revealed + 1 });
    expect(last().players[0]?.voted).toBe(false);
  });

  it('starts the first queued task, then the next one once decided', () => {
    const { room, last, round } = setup();
    room.enqueue([task(1), task(2), task(1)]);

    expect(last().task?.ref).toBe('acme/api#1');
    expect(room.queued().map((t) => t.ref)).toEqual(['acme/api#2']);

    room.recordDecision(task(1), 5, round());

    expect(last().task?.ref).toBe('acme/api#2');
    expect(room.queued()).toEqual([]);
    expect(last().decisions[0]).toMatchObject({
      points: 5,
      task: { ref: 'acme/api#1', estimate: 5 },
    });
  });

  it('throws reactions to players, within a rate limit', () => {
    const { room, events, join, last, tick } = setup();
    const ada = join('Ada');
    join('Bob');
    const bobId = last().players[1]?.id ?? '';

    for (let i = 0; i < 6; i++) room.react(ada, bobId, THROWABLES[0]);
    expect(() => room.react(ada, bobId, THROWABLES[0])).toThrow('Easy there');
    tick(2_000);
    room.react(ada, bobId, THROWABLES[1]);

    expect(events.filter((event) => event.type === 'reaction')).toHaveLength(7);
    expect(() => room.react(ada, 'nobody', THROWABLES[0])).toThrow('left the room');
  });

  it('prunes players offline for too long, and keeps the connected ones', () => {
    const { room, join, last, tick } = setup();
    join('Ada');
    const { token } = room.join('Ghost');
    const disconnect = room.connect(token);
    disconnect();

    tick(61_000);
    room.prune(60_000);

    expect(last().players.map((p) => p.name)).toEqual(['Ada']);
  });

  it('lets nobody in before the facilitator opens it, and sends everyone away on close', () => {
    const room = new Room();
    expect(() => room.join('Ada')).toThrow(
      'the facilitator has not opened it yet, or ended the session',
    );

    room.open('  Sprint 12   refinement ');
    const { token } = room.join('Ada');
    room.enqueue([task(1)]);
    expect(room.snapshot()).toMatchObject({ open: true, name: 'Sprint 12 refinement' });

    room.close();
    expect(room.snapshot()).toMatchObject({ open: false, name: null, players: [], task: null });
    expect(room.playerIdOf(token)).toBeNull();
  });

  it('reveals when the timer runs out, and drops the timer on an early reveal', () => {
    const { room, join, last, tick, round } = setup({ autoReveal: false });
    join('Ada');

    room.startTimer(round(), 30);
    expect(last().timerEndsAt).toBe(new Date(30_000).toISOString());
    tick(29_000);
    expect(last().phase).toBe('voting');
    tick(1_000);
    expect(last()).toMatchObject({ phase: 'revealed', timerEndsAt: null });

    room.revote(round());
    room.startTimer(round(), 60);
    room.reveal(round());
    room.revote(round());
    tick(60_000);
    expect(last().phase).toBe('voting');
  });

  it('scores the players whose card became the final decision', () => {
    const { room, join, last, round } = setup();
    const ada = join('Ada');
    const bob = join('Bob');
    room.startTask(task(1));
    room.vote(ada, round(), '5');
    room.vote(bob, round(), '8');

    room.recordDecision(task(1), 5, round());

    expect(last().players.map((p) => [p.name, p.hits])).toEqual([
      ['Ada', 1],
      ['Bob', 0],
    ]);
  });

  it('scores nobody for an estimate that lands after the table moved to other cards', () => {
    const { room, join, last, round } = setup();
    const ada = join('Ada');
    const bob = join('Bob');
    room.startTask(task(1));
    room.startTask(task(2));
    room.vote(ada, round(), '5');
    room.vote(bob, round(), '3');

    room.recordDecision(task(1), 5, round());

    expect(last().players.map((p) => p.hits)).toEqual([0, 0]);
    expect(last()).toMatchObject({ phase: 'revealed', task: { ref: task(2).ref } });
  });

  it('shares emotes with the same rate limit as reactions', () => {
    const { room, events, join } = setup();
    const ada = join('Ada');

    for (let i = 0; i < 6; i++) room.emote(ada, EMOTES[0]);
    expect(() => room.emote(ada, EMOTES[1])).toThrow('Easy there');
    expect(events.filter((event) => event.type === 'emote')).toHaveLength(6);
  });

  it('refuses throws and emotes while the facilitator has them off, and takes them again once on', () => {
    const { room, events, join, last } = setup();
    const ada = join('Ada');
    join('Bob');
    const bobId = last().players[1]?.id ?? '';
    room.react(ada, bobId, THROWABLES[0]);
    room.emote(ada, EMOTES[0]);

    room.setInteractions(false);

    expect(last()).toMatchObject({ interactions: false, interactionsBackAt: null });
    expect(refusalOf(() => room.react(ada, bobId, THROWABLES[0]))).toBe('interactions-off');
    expect(refusalOf(() => room.emote(ada, EMOTES[0]))).toBe('interactions-off');
    room.setInteractions(true);
    room.emote(ada, EMOTES[1]);
    expect(
      events.filter((event) => event.type === 'emote' || event.type === 'reaction'),
    ).toHaveLength(3);
  });

  it('brings throws and emotes back by themselves when a pause ends', () => {
    const { room, join, last, tick } = setup();
    const ada = join('Ada');

    room.setInteractions(false, 5);
    expect(last()).toMatchObject({
      interactions: false,
      interactionsBackAt: new Date(300_000).toISOString(),
    });
    tick(299_000);
    expect(refusalOf(() => room.emote(ada, EMOTES[0]))).toBe('interactions-off');
    tick(1_000);

    expect(last()).toMatchObject({ interactions: true, interactionsBackAt: null });
    expect(refusalOf(() => room.emote(ada, EMOTES[0]))).toBeNull();
  });

  it('keeps throws and emotes off when the facilitator turns them off during a pause', () => {
    const { room, last, tick } = setup();

    room.setInteractions(false, 5);
    room.setInteractions(false);
    tick(300_000);

    expect(last()).toMatchObject({ interactions: false, interactionsBackAt: null });
  });

  it('turns throws and emotes back on for the next session', () => {
    const { room } = setup();
    room.setInteractions(false, 15);

    room.close();

    expect(room.snapshot()).toMatchObject({ interactions: true, interactionsBackAt: null });
  });

  it('orders the queue by priority, critical first, keeping the backlog order within one', () => {
    const { room } = setup();
    const withPriority = (number: number, priority: string) => ({ ...task(number), priority });
    room.startTask(task(9));
    room.enqueue([
      withPriority(1, 'low'),
      withPriority(2, 'high'),
      withPriority(3, 'urgent'),
      withPriority(4, 'critical'),
      withPriority(5, 'normal'),
      withPriority(6, 'high'),
    ]);
    const version = room.snapshot().queueVersion;

    room.sortQueue();

    expect(room.queued().map((queued) => queued.number)).toEqual([4, 2, 6, 5, 1, 3]);
    expect(room.snapshot()).toMatchObject({ queueVersion: version + 1, task: { number: 9 } });
  });

  it('refuses a blank name, and trims long ones', () => {
    const { room, last } = setup();
    expect(() => room.join('   ')).toThrow('Pick a name.');
    room.join(`  ${'x'.repeat(40)}  `);
    expect(last().players[0]?.name).toHaveLength(24);
  });

  it('honors disconnect grace when a vote arrives during it', () => {
    const { room, join, last, tick, round } = setup();
    const ada = join('Ada'),
      bob = join('Bob');
    const drop = room.connect(room.join('Cy').token);
    room.vote(ada, round(), '5');
    drop();
    room.vote(bob, round(), '8');
    tick(4999);
    expect(last().phase).toBe('voting');
    tick(1);
    expect(last().phase).toBe('revealed');
  });

  it('reveals without a voter who dropped, even when the timer fires before the clock says so', () => {
    const due: (() => void)[] = [];
    const room = new Room({
      now: () => 0,
      schedule: (run) => {
        due.push(run);
        return () => undefined;
      },
    });
    room.open('Refinement');
    const [ada, bob, cy] = [room.join('Ada'), room.join('Bob'), room.join('Cy')];
    room.connect(ada.token);
    room.connect(bob.token);
    const drop = room.connect(cy.token);
    const { round } = room.snapshot();
    room.vote(ada.token, round, '3');
    room.vote(bob.token, round, '5');

    drop();
    expect(room.snapshot().phase).toBe('voting');
    for (const run of due) run();

    expect(room.snapshot().phase).toBe('revealed');
  });

  it('gives a voter who drops twice the whole wait again', () => {
    const { room, join, last, tick, round } = setup();
    const ada = join('Ada');
    const bob = join('Bob');
    const cy = room.join('Cy').token;
    const drop = room.connect(cy);
    room.vote(ada, round(), '3');
    room.vote(bob, round(), '5');

    drop();
    tick(1_000);
    const dropAgain = room.connect(cy);
    tick(1_000);
    dropAgain();
    tick(4_999);
    expect(last().phase).toBe('voting');
    tick(1);
    expect(last().phase).toBe('revealed');
  });

  it('keeps new votes when an older write completes during a revote', () => {
    const { room, join, last, round } = setup();
    const ada = join('Ada');
    room.startTask(task(1));
    const decided = round();
    room.revote(decided);
    room.vote(ada, round(), '3');
    room.reveal(round());
    room.recordDecision(task(1), 3, decided);
    expect(last()).toMatchObject({
      task: task(1),
      decisionCount: 1,
      players: [{ hits: 0, card: '3' }],
    });
  });
  it('counts all decisions beyond the history window', () => {
    const { room, join, last, round } = setup();
    const ada = join('Ada');
    for (let i = 1; i <= 51; i++) {
      room.startTask(task(i));
      room.vote(ada, round(), '3');
      room.reveal(round());
      room.recordDecision(task(i), 3, round());
    }
    expect(last().decisions).toHaveLength(50);
    expect(last().decisionCount).toBe(51);
    expect(last().players[0]?.hits).toBe(51);
    room.close();
    expect(last().decisionCount).toBe(0);
  });

  it('refuses every round command sent for a round the table has left', () => {
    const { room, join, last, round } = setup({ autoReveal: false });
    const ada = join('Ada');
    room.enqueue([task(1), task(2)]);
    const late = round();
    room.vote(ada, late, '5');
    room.revote(late);
    const before = last();

    for (const command of [
      () => room.vote(ada, late, '8'),
      () => room.startTimer(late, 30),
      () => room.reveal(late),
      () => room.revote(late),
      () => room.next(late),
      () => room.decisionTask(task(1).ref, late),
    ]) {
      expect(refusalOf(command)).toBe('round-changed');
    }
    expect(last()).toEqual(before);
    expect(room.queued().map((t) => t.ref)).toEqual(['acme/api#2']);
  });

  it('tells which task a decision may be written to, before anything is written', () => {
    const { room, round } = setup();
    expect(refusalOf(() => room.decisionTask(task(1).ref, round()))).toBe('no-task');

    room.startTask(task(1));

    expect(room.decisionTask(task(1).ref, round())).toEqual(task(1));
    expect(refusalOf(() => room.decisionTask(task(2).ref, round()))).toBe('task-changed');
    expect(refusalOf(() => room.decisionTask(task(1).ref, round() - 1))).toBe('round-changed');
  });

  it('keeps revealing on its own when the timer ends or everyone voted', () => {
    const { room, join, last, round, tick } = setup();
    const ada = join('Ada');
    const bob = join('Bob');
    room.startTimer(round(), 30);
    tick(30_000);
    expect(last().phase).toBe('revealed');

    room.revote(round());
    room.vote(ada, round(), '3');
    room.vote(bob, round(), '5');
    expect(last().phase).toBe('revealed');
  });

  it(`holds ${String(MAX_QUEUE_LENGTH)} queued tasks, and refuses one more without queuing any`, () => {
    const { room, last } = setup();
    room.startTask(task(0));
    room.enqueue(Array.from({ length: 150 }, (_, i) => task(i + 1)));
    room.enqueue(Array.from({ length: MAX_QUEUE_LENGTH - 150 }, (_, i) => task(i + 151)));
    expect(room.queued()).toHaveLength(MAX_QUEUE_LENGTH);

    room.enqueue([task(0), task(1), task(MAX_QUEUE_LENGTH)]);
    expect(room.queued()).toHaveLength(MAX_QUEUE_LENGTH);
    const version = last().queueVersion;

    expect(() => room.enqueue([task(MAX_QUEUE_LENGTH + 1)])).toThrow(
      `The queue holds ${String(MAX_QUEUE_LENGTH)} tasks at most.`,
    );
    expect(room.queued()).toHaveLength(MAX_QUEUE_LENGTH);
    expect(room.queued().at(-1)?.ref).toBe(task(MAX_QUEUE_LENGTH).ref);
    expect(last().queueVersion).toBe(version);
  });

  it('keeps the queue out of the snapshot every player receives', () => {
    const { room, events, last } = setup();
    room.startTask(task(1));
    room.enqueue([task(2)]);

    expect(last()).not.toHaveProperty('queue');
    expect(JSON.stringify(events)).not.toContain(task(2).ref);
    expect(room.queued()).toEqual([task(2)]);
  });

  it('cuts a room name to 60 characters once its spaces are collapsed', () => {
    const { room, last } = setup();
    room.open(`  Sprint   ${'x'.repeat(100)}  `);
    expect(last().name).toBe(`Sprint ${'x'.repeat(53)}`);
    expect(() => room.open('  \n ')).toThrow('Name the room.');
  });
});
