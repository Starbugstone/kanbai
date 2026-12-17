import { MAX_NAME_LENGTH, type RoomSnapshot } from '@kanbai/poker-server/protocol';
import { flushPromises, mount } from '@vue/test-utils';
import { computed, ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App.vue';
import { provideRoom } from './room.js';
import { testRoom } from './testRoom.js';
import { toast, toastError, toasts } from './toasts.js';

const ROOM: RoomSnapshot = {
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
      spectator: true,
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

function mountApp() {
  const snapshot = ref(ROOM);
  const updateProfile = vi.fn(() => Promise.resolve());
  const room = testRoom({
    snapshot,
    me: computed(() => snapshot.value.players[0] ?? null),
    playerId: ref('p-bob'),
    connection: ref('live'),
    myCard: ref(null),
    start: () => Promise.resolve(),
    stop: () => undefined,
    updateProfile,
  });
  const app = mount(App, {
    attachTo: document.body,
    global: {
      plugins: [{ install: (vue) => provideRoom(vue, room) }],
      stubs: { PokerTable: true, SidePanel: true, AiReasons: true, CardHand: true },
    },
  });
  return { app, updateProfile };
}

beforeEach(() => {
  toasts.value = [];
});

afterEach(() => {
  document.body.innerHTML = '';
});

describe('App rename', () => {
  it('opens a labelled, focused field; Enter renames once and gives focus back', async () => {
    const { app, updateProfile } = mountApp();

    await app.get('button[title="Rename yourself"]').trigger('click');
    await flushPromises();
    const field = app.get<HTMLInputElement>('input[aria-label="Your name"]');
    expect(document.activeElement).toBe(field.element);
    expect(field.attributes('maxlength')).toBe(String(MAX_NAME_LENGTH));

    await field.setValue('Robert');
    await field.trigger('keydown', { key: 'Enter' });
    await field.trigger('blur');
    await flushPromises();

    expect(updateProfile).toHaveBeenCalledTimes(1);
    expect(updateProfile).toHaveBeenCalledWith({ name: 'Robert' });
    expect(app.find('input[aria-label="Your name"]').exists()).toBe(false);
    expect(document.activeElement).toBe(app.get('button[title="Rename yourself"]').element);
  });

  it('drops the new name on Escape', async () => {
    const { app, updateProfile } = mountApp();

    await app.get('button[title="Rename yourself"]').trigger('click');
    await flushPromises();
    const field = app.get<HTMLInputElement>('input[aria-label="Your name"]');
    await field.setValue('Robert');
    await field.trigger('keydown', { key: 'Escape' });
    await flushPromises();

    expect(updateProfile).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(app.get('button[title="Rename yourself"]').element);
  });
});

describe('App messages', () => {
  it('announces messages politely and errors as alerts, which stay until dismissed', async () => {
    const { app } = mountApp();

    toast('Team link copied.', 'success');
    toastError(new Error('The poker server does not answer.'));
    await flushPromises();

    expect(app.get('[role="status"]').text()).toBe('Team link copied.');
    const alert = app.get('[role="alert"]');
    expect(alert.text()).toBe('The poker server does not answer.');
    await alert.get('button[aria-label="Dismiss"]').trigger('click');
    expect(app.find('[role="alert"]').exists()).toBe(false);
  });
});
