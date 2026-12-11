import type { PlayerView, RoomSnapshot } from '@kanbai/poker-server/protocol';
import { flushPromises, mount } from '@vue/test-utils';
import { computed, ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { provideRoom, type RoomStore } from '../room.js';
import { toasts } from '../toasts.js';
import PokerTable from './PokerTable.vue';

const player = (id: string, name: string): PlayerView => ({
  id,
  name,
  avatar: 'fox',
  online: true,
  spectator: false,
  voted: false,
  card: null,
  hits: 0,
  ai: false,
  reason: null,
});

const ROOM: RoomSnapshot = {
  open: true,
  name: 'Refinement',
  phase: 'voting',
  round: 1,
  autoReveal: false,
  task: null,
  queue: [],
  players: [player('p-ada', 'Ada'), player('p-bob', 'Bob')],
  decisions: [],
  timerEndsAt: null,
};

function mountTable(options: {
  isHost: boolean;
  playerId: string | null;
  snapshot?: RoomSnapshot;
}) {
  const host = vi.fn(() => Promise.resolve());
  const react = vi.fn(() => Promise.resolve());
  const snapshot = ref(options.snapshot ?? ROOM);
  const room = {
    snapshot,
    playerId: ref(options.playerId),
    isHost: computed(() => options.isHost),
    onReaction: () => () => undefined,
    onEmote: () => () => undefined,
    host,
    react,
  } as unknown as RoomStore;
  const table = mount(PokerTable, {
    attachTo: document.body,
    global: { plugins: [{ install: (app) => provideRoom(app, room) }] },
  });
  return { table, host, react, snapshot };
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
    const { table, host } = mountTable({ isHost: true, playerId: 'p-ada' });

    expect(table.find('[data-seat="p-ada"]').attributes('title')).toBe('You');
    await table.get('[data-seat="p-bob"]').trigger('click');
    expect(table.findAll('[data-throw]').length).toBeGreaterThan(0);
    await table.get('[data-remove-player]').trigger('click');
    await flushPromises();

    expect(confirm).toHaveBeenCalledWith('Remove Bob from the table? They can sit down again.');
    expect(host).toHaveBeenCalledWith('POST', 'kick', { playerId: 'p-bob' });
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
    const { table, host } = mountTable({ isHost: true, playerId: null });

    await table.get('[data-seat="p-bob"]').trigger('click');
    expect(table.findAll('[data-throw]')).toHaveLength(0);
    await table.get('[data-remove-player]').trigger('click');
    await flushPromises();

    expect(host).toHaveBeenCalledWith('POST', 'kick', { playerId: 'p-bob' });
  });

  it('gives other players throws and no removal', async () => {
    const { table, react } = mountTable({ isHost: false, playerId: 'p-bob' });

    await table.get('[data-seat="p-ada"]').trigger('click');
    expect(table.find('[data-remove-player]').exists()).toBe(false);
    await table.get('[data-throw="tomato"]').trigger('click');
    await flushPromises();

    expect(react).toHaveBeenCalledWith('p-ada', 'tomato');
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

  it('shows no countdown without a timer', () => {
    const { table } = mountTable({ isHost: false, playerId: 'p-bob' });

    expect(table.find('[role="timer"]').exists()).toBe(false);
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
    const { host } = mountTable({ isHost: true, playerId: 'p-ada', snapshot: waiting });

    vi.advanceTimersByTime(9_000);
    expect(toasts.value).toEqual([]);
    vi.advanceTimersByTime(1_000);
    expect(toasts.value).toMatchObject([
      { message: 'Everyone voted but Claude (AI).', action: { label: 'Remove Claude' } },
    ]);

    toasts.value[0]?.action?.run();
    await flushPromises();

    expect(host).toHaveBeenCalledWith('POST', 'kick', { playerId: 'p-ai' });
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
