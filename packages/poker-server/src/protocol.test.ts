import { describe, expect, it } from 'vitest';
import {
  AVATARS,
  EMOTES,
  NUDGE,
  THROWABLES,
  voteStats,
  type Card,
  type PlayerView,
} from './protocol.js';

function played(...cards: (Card | null)[]): PlayerView[] {
  return cards.map((card, index) => ({
    id: `p${String(index + 1)}`,
    name: `Player ${String(index + 1)}`,
    avatar: 'fox',
    online: true,
    spectator: false,
    voted: card !== null,
    card,
    hits: 0,
  }));
}

describe('voteStats', () => {
  it('suggests the most played estimate and names the outliers', () => {
    const stats = voteStats(played('3', '5', '5', '13', '?'));

    expect(stats).toMatchObject({ average: 6.5, median: 5, consensus: false, suggestion: 5 });
    expect(stats.lowest.map((p) => p.id)).toEqual(['p1']);
    expect(stats.highest.map((p) => p.id)).toEqual(['p4']);
    expect(stats.tally.map(({ card, players }) => [card, players.length])).toEqual([
      ['5', 2],
      ['3', 1],
      ['13', 1],
      ['?', 1],
    ]);
  });

  it('takes the higher estimate on a tie', () => {
    expect(voteStats(played('2', '8', '0.5')).suggestion).toBe(8);
    expect(voteStats(played('3', '3', '5', '5')).median).toBe(4);
  });

  it('calls a consensus when at least two estimates agree, ignoring coffee', () => {
    const stats = voteStats(played('8', '8', 'coffee', null));

    expect(stats).toMatchObject({ consensus: true, suggestion: 8, lowest: [], highest: [] });
    expect(voteStats(played('8')).consensus).toBe(false);
  });

  it('has no numbers without an estimate', () => {
    expect(voteStats(played('?', 'coffee', null))).toMatchObject({
      average: null,
      median: null,
      suggestion: null,
      consensus: false,
    });
  });

  it('reads the mood of the round', () => {
    expect(voteStats(played('5', '5')).mood).toBe('consensus');
    expect(voteStats(played('2', '13')).mood).toBe('spicy');
    expect(voteStats(played('2', '5')).mood).toBe('normal');
    expect(voteStats(played('coffee', 'coffee', '3')).mood).toBe('coffee');
    expect(voteStats(played('?', '?', '3')).mood).toBe('clueless');
  });
});

describe('ids', () => {
  it('names every avatar, throwable and emote with a unique lower-case id', () => {
    for (const ids of [AVATARS, THROWABLES, EMOTES]) {
      expect(new Set(ids).size).toBe(ids.length);
      for (const id of ids) expect(id).toMatch(/^[a-z]+$/);
    }
    expect(AVATARS).toHaveLength(32);
    expect(THROWABLES).toContain(NUDGE);
  });
});
