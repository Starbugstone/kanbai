import type { PlayerView, RoomSnapshot } from '@kanbai/poker-server/protocol';
import { mount } from '@vue/test-utils';
import { ref } from 'vue';
import { describe, expect, it } from 'vitest';
import { provideRoom } from '../room.js';
import { testRoom } from '../testRoom.js';
import AiReasons from './AiReasons.vue';

const REASON = '5 SP: the export reuses the report query. The Definition of Done adds one format.';

const player = (overrides: Partial<PlayerView> & Pick<PlayerView, 'id' | 'name'>): PlayerView => ({
  avatar: 'owl',
  online: true,
  spectator: false,
  voted: false,
  card: null,
  hits: 0,
  ai: false,
  reason: null,
  ...overrides,
});

const ROOM: RoomSnapshot = {
  open: true,
  name: 'Refinement',
  phase: 'voting',
  round: 1,
  autoReveal: true,
  task: null,
  queueVersion: 0,
  decisionCount: 0,
  players: [],
  decisions: [],
  timerEndsAt: null,
};

function mountReasons(snapshot: RoomSnapshot) {
  const room = testRoom({ snapshot: ref(snapshot) });
  return mount(AiReasons, {
    global: { plugins: [{ install: (app) => provideRoom(app, room) }] },
  });
}

describe('AiReasons', () => {
  it('shows each AI card with its explanation once the cards are revealed', () => {
    const panel = mountReasons({
      ...ROOM,
      phase: 'revealed',
      players: [
        player({ id: 'p1', name: 'Claude', ai: true, voted: true, card: '5', reason: REASON }),
        player({ id: 'p2', name: 'Ada', voted: true, card: '3' }),
      ],
    });

    expect(panel.get('h2').text()).toContain('AI reasoning');
    const entries = panel.findAll('[data-reason]');
    expect(entries).toHaveLength(1);
    expect(entries[0]?.text()).toContain('Claude');
    expect(entries[0]?.get('[aria-label="played 5"]').text()).toBe('5');
    expect(entries[0]?.get('blockquote').text()).toBe(REASON);
    expect(panel.text()).not.toContain('Ada');
  });

  it('says who is thinking before the reveal, with no card and no reason', () => {
    const panel = mountReasons({
      ...ROOM,
      players: [
        player({ id: 'p1', name: 'Claude', ai: true }),
        player({ id: 'p2', name: 'Robo', ai: true, voted: true }),
      ],
    });

    expect(panel.find('[data-reason]').exists()).toBe(false);
    expect(panel.text()).toContain('Thinking: Claude.');
    expect(panel.text()).toContain('AI cards and their reasons show at the reveal');
  });

  it('stays out of the way of a table without AI', () => {
    const panel = mountReasons({ ...ROOM, players: [player({ id: 'p2', name: 'Ada' })] });

    expect(panel.find('[data-ai-reasons]').exists()).toBe(false);
  });
});
