import type { PlayerView, RoomSnapshot } from '@kanbai/poker-server/protocol';
import { flushPromises, mount } from '@vue/test-utils';
import { computed, ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { provideRoom, type RoomStore } from '../room.js';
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
  queueVersion: 0,
  decisionCount: 0,
  timerEndsAt: null,
};

function mountTable(options: {
  isHost: boolean;
  playerId: string | null;
  snapshot?: RoomSnapshot;
}) {
  const host = vi.fn(() => Promise.resolve());
  const react = vi.fn(() => Promise.resolve());
  const room = {
    snapshot: ref(options.snapshot ?? ROOM),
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
  return { table, host, react, room };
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

    expect(confirm).toHaveBeenCalledWith(
      'Remove Bob from the table? This replaces the team link for future joins.',
    );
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
