import { AVATARS, type Lobby, type RoomSnapshot } from '@kanbai/poker-server/protocol';
import { flushPromises, mount } from '@vue/test-utils';
import { computed, ref } from 'vue';
import { describe, expect, it, vi } from 'vitest';
import { provideRoom } from '../room.js';
import { testRoom } from '../testRoom.js';
import JoinScreen from './JoinScreen.vue';

const OPEN_ROOM: RoomSnapshot = {
  open: true,
  name: 'Refinement',
  phase: 'voting',
  round: 1,
  autoReveal: false,
  task: null,
  players: [],
  decisions: [],
  queueVersion: 0,
  decisionCount: 0,
  timerEndsAt: null,
};

function mountJoin(
  savedAvatar: string | null,
  options: {
    lobby?: Lobby | null;
    connection?: 'connecting' | 'live' | 'lost';
    hasInvite?: boolean;
    facilitated?: boolean;
  } = {},
) {
  const join = vi.fn(() => Promise.resolve());
  const room = testRoom({
    lobby: ref(options.lobby === undefined ? { ...OPEN_ROOM, playerCount: 0 } : options.lobby),
    connection: ref(options.connection ?? 'live'),
    isHost: computed(() => false),
    hasInvite: computed(() => options.hasInvite ?? true),
    facilitated: ref(options.facilitated ?? false),
    savedName: 'Ada',
    savedAvatar,
    join,
  });
  const screen = mount(JoinScreen, {
    global: { plugins: [{ install: (app) => provideRoom(app, room) }] },
  });
  return { screen, join, room };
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

  it('asks for the team link instead of saving a seat without an invitation', async () => {
    const { screen, join } = mountJoin('fox', {
      lobby: { open: false, name: null, playerCount: 0 },
      hasInvite: false,
    });

    expect(screen.get('h1').text()).toBe('The table is not open yet');
    expect(screen.get('[data-no-invite]').text()).toBe(
      'To take a seat, open the team link the facilitator shares.',
    );
    expect(screen.find('#name').exists()).toBe(false);
    expect(screen.find('button[type="submit"]').exists()).toBe(false);
    await screen.get('form').trigger('submit');
    expect(join).not.toHaveBeenCalled();
  });

  it('sends a former facilitator back to KanbAI', () => {
    const { screen } = mountJoin('fox', { hasInvite: false, facilitated: true });

    expect(screen.get('[data-no-invite]').text()).toBe(
      "To facilitate again, open Scrum poker from KanbAI's sidebar.",
    );
  });

  it('tells a room that does not answer apart from a table not open yet', async () => {
    const { screen, room } = mountJoin('fox', {
      lobby: { open: false, name: null, playerCount: 0 },
      connection: 'lost',
    });

    expect(screen.get('h1').text()).toBe('The room does not answer');
    expect(screen.get('[role="status"]').text()).toBe('The room does not answer. Reconnecting…');

    room.connection.value = 'live';
    await flushPromises();
    expect(screen.get('h1').text()).toBe('The table is not open yet');
    expect(screen.get('[role="status"]').text()).toBe('');
  });

  it('says it is connecting before the room answered', () => {
    const { screen } = mountJoin('fox', { lobby: null, connection: 'connecting' });

    expect(screen.get('h1').text()).toBe('Connecting to the room');
    expect(screen.get('[role="status"]').text()).toBe('Connecting…');
  });
});
