import { describe, expect, it } from 'vitest';
import { EMOTES, THROWABLES, type RoomSnapshot, type TaskSummary } from './protocol.js';
import { Room, type RoomEvent } from './room.js';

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
  const tick = (ms: number) => {
    now += ms;
    for (const entry of scheduled) {
      if (!entry.cancelled && entry.at <= now) {
        entry.cancelled = true;
        entry.run();
      }
    }
  };
  return { room, events, join, last, tick };
}

describe('Room', () => {
  it('hides the cards until they are revealed', () => {
    const { room, join, last } = setup({ autoReveal: false });
    const ada = join('Ada');
    join('Bob');

    room.vote(ada, '5');

    expect(last().players.map((p) => [p.name, p.voted, p.card])).toEqual([
      ['Ada', true, null],
      ['Bob', false, null],
    ]);
    room.reveal();
    expect(last().players.map((p) => p.card)).toEqual(['5', null]);
  });

  it('reveals by itself once every online voter has played', () => {
    const { room, join, last } = setup();
    const ada = join('Ada');
    const bob = join('Bob');
    room.join('Offline Olga');

    room.vote(ada, '3');
    expect(last().phase).toBe('voting');
    room.vote(bob, 'coffee');

    expect(last().phase).toBe('revealed');
  });

  it('does not auto-reveal a lone voter, nor wait for spectators', () => {
    const { room, join, last } = setup();
    const ada = join('Ada');
    room.vote(ada, '3');
    expect(last().phase).toBe('voting');

    const sam = join('Sam');
    room.updateProfile(sam, { spectator: true });
    expect(last().phase).toBe('voting');
    expect(() => room.vote(sam, '1')).toThrow('Spectators do not vote.');
  });

  it('waits a moment for a voter who drops, and reveals only if they stay away', () => {
    const { room, join, last, tick } = setup();
    const ada = join('Ada');
    const bob = join('Bob');
    const cy = room.join('Cy').token;
    let disconnect = room.connect(cy);
    room.vote(ada, '3');
    room.vote(bob, '5');

    disconnect();
    tick(1_000);
    disconnect = room.connect(cy);
    tick(10_000);
    expect(last().phase).toBe('voting');
    room.vote(cy, '8');
    expect(last().phase).toBe('revealed');

    room.revote();
    room.vote(ada, '3');
    room.vote(bob, '5');
    disconnect();
    tick(4_999);
    expect(last().phase).toBe('voting');
    tick(1);
    expect(last().phase).toBe('revealed');
  });

  it('locks the votes once revealed, and clears them on a revote', () => {
    const { room, join, last } = setup({ autoReveal: false });
    const ada = join('Ada');
    room.vote(ada, '8');
    room.reveal();

    expect(() => room.vote(ada, '1')).toThrow('wait for the next round');
    const round = last().round;
    room.revote();
    expect(last()).toMatchObject({ phase: 'voting', round: round + 1 });
    expect(last().players[0]?.voted).toBe(false);
  });

  it('starts the first queued task, then the next one once decided', () => {
    const { room, last } = setup();
    room.enqueue([task(1), task(2), task(1)]);

    expect(last().task?.ref).toBe('acme/api#1');
    expect(last().queue.map((t) => t.ref)).toEqual(['acme/api#2']);

    room.recordDecision(task(1), 5);

    expect(last().task?.ref).toBe('acme/api#2');
    expect(last().queue).toEqual([]);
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
    expect(() => room.join('Ada')).toThrow('has not opened the room');

    room.open('  Sprint 12   refinement ');
    const { token } = room.join('Ada');
    room.enqueue([task(1)]);
    expect(room.snapshot()).toMatchObject({ open: true, name: 'Sprint 12 refinement' });

    room.close();
    expect(room.snapshot()).toMatchObject({ open: false, name: null, players: [], task: null });
    expect(room.playerIdOf(token)).toBeNull();
  });

  it('reveals when the timer runs out, and drops the timer on an early reveal', () => {
    const { room, join, last, tick } = setup({ autoReveal: false });
    join('Ada');

    room.startTimer(30);
    expect(last().timerEndsAt).toBe(new Date(30_000).toISOString());
    tick(29_000);
    expect(last().phase).toBe('voting');
    tick(1_000);
    expect(last()).toMatchObject({ phase: 'revealed', timerEndsAt: null });

    room.revote();
    room.startTimer(60);
    room.reveal();
    room.revote();
    tick(60_000);
    expect(last().phase).toBe('voting');
  });

  it('scores the players whose card became the final decision', () => {
    const { room, join, last } = setup();
    const ada = join('Ada');
    const bob = join('Bob');
    room.startTask(task(1));
    room.vote(ada, '5');
    room.vote(bob, '8');

    room.recordDecision(task(1), 5);

    expect(last().players.map((p) => [p.name, p.hits])).toEqual([
      ['Ada', 1],
      ['Bob', 0],
    ]);
  });

  it('scores nobody for an estimate that lands after the table moved to other cards', () => {
    const { room, join, last } = setup();
    const ada = join('Ada');
    const bob = join('Bob');
    room.startTask(task(1));
    room.startTask(task(2));
    room.vote(ada, '5');
    room.vote(bob, '3');

    room.recordDecision(task(1), 5);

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

  it('refuses a blank name, and trims long ones', () => {
    const { room, last } = setup();
    expect(() => room.join('   ')).toThrow('Pick a name.');
    room.join(`  ${'x'.repeat(40)}  `);
    expect(last().players[0]?.name).toHaveLength(24);
  });

  it('honors disconnect grace when a vote arrives during it', () => {
    const { room, join, last, tick } = setup();
    const ada = join('Ada'),
      bob = join('Bob');
    const drop = room.connect(room.join('Cy').token);
    room.vote(ada, '5');
    drop();
    room.vote(bob, '8');
    tick(4999);
    expect(last().phase).toBe('voting');
    tick(1);
    expect(last().phase).toBe('revealed');
  });
  it('keeps new votes when an older write completes during a revote', () => {
    const { room, join, last } = setup();
    const ada = join('Ada');
    room.startTask(task(1));
    const round = last().round;
    room.revote();
    room.vote(ada, '3');
    room.reveal();
    room.recordDecision(task(1), 3, round);
    expect(last()).toMatchObject({
      task: task(1),
      decisionCount: 1,
      players: [{ hits: 0, card: '3' }],
    });
  });
  it('counts all decisions beyond the history window', () => {
    const { room, join, last } = setup();
    const ada = join('Ada');
    for (let i = 1; i <= 51; i++) {
      room.startTask(task(i));
      room.vote(ada, '3');
      room.reveal();
      room.recordDecision(task(i), 3);
    }
    expect(last().decisions).toHaveLength(50);
    expect(last().decisionCount).toBe(51);
    expect(last().players[0]?.hits).toBe(51);
    room.close();
    expect(last().decisionCount).toBe(0);
  });
});
