import { AVATARS, type RoomSnapshot } from '@kanbai/poker-server/protocol';
import { flushPromises, mount } from '@vue/test-utils';
import { computed, ref } from 'vue';
import { describe, expect, it, vi } from 'vitest';
import { provideRoom, type RoomStore } from '../room.js';
import JoinScreen from './JoinScreen.vue';

const OPEN_ROOM: RoomSnapshot = {
  open: true,
  name: 'Refinement',
  phase: 'voting',
  round: 1,
  autoReveal: false,
  task: null,
  queue: [],
  players: [],
  decisions: [],
  queueVersion: 0,
  decisionCount: 0,
  timerEndsAt: null,
};

function mountJoin(savedAvatar: string | null) {
  const join = vi.fn(() => Promise.resolve());
  const room = {
    lobby: ref({ ...OPEN_ROOM, playerCount: 0 }),
    isHost: computed(() => false),
    savedName: 'Ada',
    savedAvatar,
    join,
  } as unknown as RoomStore;
  const screen = mount(JoinScreen, {
    global: { plugins: [{ install: (app) => provideRoom(app, room) }] },
  });
  return { screen, join };
}

describe('JoinScreen', () => {
  it('offers every avatar as a named portrait and joins with the picked id', async () => {
    const { screen, join } = mountJoin('fox');

    expect(screen.findAll('button[data-avatar]')).toHaveLength(8);
    await screen.get('button[aria-expanded="false"]').trigger('click');
    expect(screen.findAll('button[data-avatar]')).toHaveLength(AVATARS.length);
    expect(screen.get('button[aria-pressed="true"]').attributes('aria-label')).toBe('Fox');
    expect(screen.get('button[data-avatar="owl"] img').attributes('src')).toMatch(/owl/);

    await screen.get('button[data-avatar="owl"]').trigger('click');
    expect(screen.get('button[aria-pressed="true"]').attributes('aria-label')).toBe('Owl');
    await screen.get('form').trigger('submit');
    await flushPromises();

    expect(join).toHaveBeenCalledWith('Ada', 'owl');
  });

  it('keeps the selected portrait in the compact picker and updates the preview', async () => {
    const { screen } = mountJoin('snail');

    expect(screen.findAll('button[data-avatar]')).toHaveLength(8);
    expect(screen.get('button[aria-pressed="true"]').attributes('aria-label')).toBe('Snail');
    expect(screen.findAll('img[data-art="avatars/snail"]')).toHaveLength(2);

    await screen.get('button[data-avatar="panda"]').trigger('click');
    expect(screen.findAll('img[data-art="avatars/panda"]')).toHaveLength(2);
    expect(screen.find('img[data-art="avatars/snail"]').exists()).toBe(false);
  });

  it('picks a real avatar when an older version saved an emoji', async () => {
    const { screen, join } = mountJoin('🦊');

    const picked = screen.get('button[aria-pressed="true"]').attributes('data-avatar');
    expect(AVATARS).toContain(picked);
    await screen.get('form').trigger('submit');
    await flushPromises();

    expect(join).toHaveBeenCalledWith('Ada', picked);
  });
});
