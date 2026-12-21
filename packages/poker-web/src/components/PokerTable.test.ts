import type { PlayerView, RoomSnapshot } from '@kanbai/poker-server/protocol';
import { flushPromises, mount } from '@vue/test-utils';
import { computed, ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeHost, jsonResponse } from '../fakeHost.js';
import { provideRoom } from '../room.js';
import { testPlayer, testRoom, testSnapshot, testTask } from '../testRoom.js';
import { toasts } from '../toasts.js';
import PokerTable from './PokerTable.vue';

const player = (id: string, name: string): PlayerView => testPlayer({ id, name });

const TASK = testTask(12);

const ROOM = testSnapshot({ players: [player('p-ada', 'Ada'), player('p-bob', 'Bob')] });

function mountTable(options: {
  isHost: boolean;
  playerId: string | null;
  snapshot?: RoomSnapshot;
}) {
  const { host, requests } = fakeHost((request) =>
    request.path === '/api/host/decide' ? jsonResponse({ task: TASK }) : undefined,
  );
  const react = vi.fn(() => Promise.resolve());
  const snapshot = ref(options.snapshot ?? ROOM);
  const room = testRoom({
    snapshot,
    playerId: ref(options.playerId),
    isHost: computed(() => options.isHost),
    host,
    react,
  });
  const table = mount(PokerTable, {
    attachTo: document.body,
    global: { plugins: [{ install: (app) => provideRoom(app, room) }] },
  });
  return { table, host, requests, react, snapshot, room };
}

beforeEach(() => {
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({
      matches: true,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    })),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('PokerTable seat menu', () => {
  it('lets the facilitator remove another player after confirming', async () => {
    const confirm = vi.fn(() => true);
    vi.stubGlobal('confirm', confirm);
    const { table, requests } = mountTable({ isHost: true, playerId: 'p-ada' });

    expect(table.find('[data-seat="p-ada"]').attributes('title')).toBe('You');
    await table.get('[data-seat="p-bob"]').trigger('click');
    expect(table.findAll('[data-throw]').length).toBeGreaterThan(0);
    await table.get('[data-remove-player]').trigger('click');
    await flushPromises();

    expect(confirm).toHaveBeenCalledWith(
      'Remove Bob from the table? This replaces the team link for future joins.',
    );
    expect(requests).toEqual([
      { method: 'POST', path: '/api/host/kick', body: { playerId: 'p-bob' } },
    ]);
  });

  it('keeps the player seated when the facilitator cancels', async () => {
    vi.stubGlobal('confirm', () => false);
    const { table, host } = mountTable({ isHost: true, playerId: 'p-ada' });

    await table.get('[data-seat="p-bob"]').trigger('click');
    await table.get('[data-remove-player]').trigger('click');
    await flushPromises();

    expect(host).not.toHaveBeenCalled();
  });

  it('offers a facilitator who is not seated only the removal', async () => {
    vi.stubGlobal('confirm', () => true);
    const { table, requests } = mountTable({ isHost: true, playerId: null });

    await table.get('[data-seat="p-bob"]').trigger('click');
    expect(table.findAll('[data-throw]')).toHaveLength(0);
    await table.get('[data-remove-player]').trigger('click');
    await flushPromises();

    expect(requests).toEqual([
      { method: 'POST', path: '/api/host/kick', body: { playerId: 'p-bob' } },
    ]);
  });

  it('gives other players throws and no removal', async () => {
    const { table, react } = mountTable({ isHost: false, playerId: 'p-bob' });

    await table.get('[data-seat="p-ada"]').trigger('click');
    expect(table.find('[data-remove-player]').exists()).toBe(false);
    await table.get('[data-throw="tomato"]').trigger('click');
    await flushPromises();

    expect(react).toHaveBeenCalledWith('p-ada', 'tomato');
  });

  it('opens no seat menu while the facilitator has throws off, except for a removal', async () => {
    const off = { ...ROOM, interactions: false };
    const player = mountTable({ isHost: false, playerId: 'p-bob', snapshot: off });
    await player.table.get('[data-seat="p-ada"]').trigger('click');

    expect(player.table.find('[data-seat-menu]').exists()).toBe(false);
    expect(player.table.get('[data-seat="p-ada"]').attributes('title')).toBe('Ada');
    player.table.unmount();

    const facilitator = mountTable({ isHost: true, playerId: 'p-ada', snapshot: off });
    await facilitator.table.get('[data-seat="p-bob"]').trigger('click');
    expect(facilitator.table.findAll('[data-throw]')).toHaveLength(0);
    expect(facilitator.table.find('[data-remove-player]').exists()).toBe(true);
  });
});

describe('PokerTable timer', () => {
  it('shows a running timer to everyone as a named countdown', () => {
    const endsAt = new Date(Date.now() + 30_000).toISOString();
    const { table } = mountTable({
      isHost: false,
      playerId: 'p-bob',
      snapshot: { ...ROOM, timerEndsAt: endsAt },
    });

    expect(table.get('[role="timer"]').attributes('aria-label')).toBe(
      'Cards turn over in 30 seconds',
    );
  });

  it('draws the ring of a 60 s timer full for a player who arrives during it', () => {
    const endsAt = new Date(Date.now() + 60_000).toISOString();
    const { table } = mountTable({
      isHost: false,
      playerId: 'p-bob',
      snapshot: { ...ROOM, timerEndsAt: endsAt },
    });

    const offset = Number(table.get('[stroke-dashoffset]').attributes('stroke-dashoffset'));
    expect(offset).toBeGreaterThanOrEqual(0);
    expect(offset).toBeLessThan(2);
  });

  it('sends the round with the Reveal and timer commands', async () => {
    const { table, requests } = mountTable({
      isHost: true,
      playerId: 'p-ada',
      snapshot: { ...ROOM, round: 7, players: [{ ...player('p-ada', 'Ada'), voted: true }] },
    });

    await table.get('button[title="Reveal in 30 seconds"]').trigger('click');
    const reveal = table.findAll('button').find((button) => button.text().includes('Reveal'));
    await reveal?.trigger('click');

    expect(requests).toEqual([
      { method: 'POST', path: '/api/host/timer', body: { round: 7, seconds: 30 } },
      { method: 'POST', path: '/api/host/reveal', body: { round: 7 } },
    ]);
  });

  it('shows no countdown without a timer', () => {
    const { table } = mountTable({ isHost: false, playerId: 'p-bob' });

    expect(table.find('[role="timer"]').exists()).toBe(false);
  });
});

describe('PokerTable final decision', () => {
  it('writes the ½ card as 0.5 SP on the task and round on the table', async () => {
    const { table, requests } = mountTable({
      isHost: true,
      playerId: 'p-ada',
      snapshot: {
        ...ROOM,
        phase: 'revealed',
        round: 3,
        task: TASK,
        players: [
          { ...player('p-ada', 'Ada'), voted: true, card: '0.5' },
          { ...player('p-bob', 'Bob'), voted: true, card: '1' },
        ],
      },
    });

    expect(table.get('a[target="_blank"]').text()).toContain('(new tab)');
    await table.get('button[title="Write ½ SP to acme/api#12"]').trigger('click');
    await flushPromises();

    expect(requests).toEqual([
      {
        method: 'POST',
        path: '/api/host/decide',
        body: { points: 0.5, ref: 'acme/api#12', round: 3 },
      },
    ]);
    expect(toasts.value.map((item) => item.message)).toContain('½ SP written to acme/api#12');
  });
});

describe('PokerTable AI seats', () => {
  it('marks an AI player on its seat', () => {
    const { table } = mountTable({
      isHost: false,
      playerId: 'p-bob',
      snapshot: { ...ROOM, players: [{ ...player('p-ai', 'Claude'), ai: true }, ROOM.players[1]!] },
    });

    expect(table.get('[data-seat="p-ai"] .ai-badge').text()).toBe('AI');
    expect(table.find('[data-seat="p-bob"] .ai-badge').exists()).toBe(false);
  });
});

describe('PokerTable AI wait', () => {
  beforeEach(() => {
    toasts.value = [];
  });

  afterEach(() => {
    vi.useRealTimers();
    toasts.value = [];
  });

  const waiting: RoomSnapshot = {
    ...ROOM,
    players: [
      { ...player('p-ada', 'Ada'), voted: true },
      { ...player('p-ai', 'Claude'), ai: true },
    ],
  };

  it('offers the facilitator to remove an AI the round has waited on for 10 seconds', async () => {
    vi.useFakeTimers();
    const { requests } = mountTable({ isHost: true, playerId: 'p-ada', snapshot: waiting });

    vi.advanceTimersByTime(9_000);
    expect(toasts.value).toEqual([]);
    vi.advanceTimersByTime(1_000);
    expect(toasts.value).toMatchObject([
      { message: 'Everyone voted but Claude (AI).', action: { label: 'Remove Claude' } },
    ]);

    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    toasts.value[0]?.action?.run();
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('replaces the team link'));
    confirm.mockRestore();
    await flushPromises();

    expect(requests).toEqual([
      { method: 'POST', path: '/api/host/kick', body: { playerId: 'p-ai' } },
    ]);
    expect(toasts.value.map((item) => item.message)).toEqual(['Claude left the table.']);
  });

  it('withdraws the offer once the AI votes, and never makes it to a player', async () => {
    vi.useFakeTimers();
    const { table, snapshot } = mountTable({ isHost: true, playerId: 'p-ada', snapshot: waiting });
    vi.advanceTimersByTime(10_000);
    expect(toasts.value).toHaveLength(1);

    snapshot.value = {
      ...waiting,
      players: waiting.players.map((seat) => ({ ...seat, voted: true })),
    };
    await flushPromises();
    expect(toasts.value).toEqual([]);
    table.unmount();

    mountTable({ isHost: false, playerId: 'p-bob', snapshot: waiting });
    vi.advanceTimersByTime(10_000);
    expect(toasts.value).toEqual([]);
  });
});

it('finishes revealing after another player changes their name during countdown', async () => {
  vi.useFakeTimers();
  const { table, room } = mountTable({ isHost: true, playerId: 'p-ada' });
  try {
    room.snapshot.value = { ...ROOM, phase: 'revealed' };
    await vi.advanceTimersByTimeAsync(100);
    expect(table.find('.count').exists()).toBe(true);
    room.snapshot.value = {
      ...ROOM,
      phase: 'revealed',
      players: [player('p-ada', 'Ada'), player('p-bob', 'Robert')],
    };
    await vi.advanceTimersByTimeAsync(800);
    expect(table.text()).toContain('Revote');
    expect(table.find('.count').exists()).toBe(false);
  } finally {
    table.unmount();
    vi.useRealTimers();
  }
});
