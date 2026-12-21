import { PRIORITIES as CORE_PRIORITIES } from '@kanbai/core';
import { describe, expect, it } from 'vitest';
import {
  AVATARS,
  EMOTES,
  NUDGE,
  PRIORITIES,
  THROWABLES,
  MAX_REASON_LENGTH,
  reasonProblem,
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
    ai: false,
    reason: null,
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

describe('PRIORITIES', () => {
  it('offers the priorities KanbAI knows, in its order', () => {
    expect(PRIORITIES).toEqual(CORE_PRIORITIES);
  });
});

describe('reasonProblem', () => {
  it('takes one or two sentences, decimals and versions included', () => {
    expect(reasonProblem('5 SP: the export reuses the 0.5 release of the v1.2 report.')).toBeNull();
    expect(
      reasonProblem('I chose 8. Two services change and the Definition of Done asks for tests'),
    ).toBeNull();
    expect(reasonProblem('Why 3? It is a one-line fix!')).toBeNull();
  });

  it('refuses an empty explanation, a third sentence and a long one, saying why', () => {
    expect(reasonProblem('  \n ')).toMatch(/Explain the card/);
    expect(reasonProblem('I chose 5. It is small. Tests exist.')).toMatch(
      /^Keep the explanation to 2 sentences at most: it has 3, ending at "I chose 5\.", "It is small\.", "Tests exist\."\./,
    );
    expect(reasonProblem('a'.repeat(MAX_REASON_LENGTH + 1))).toMatch(/400 characters at most/);
  });

  it('shows where an abbreviation cut a sentence, so the writer can fix it', () => {
    const problem = reasonProblem(
      '5 SP: two screens change, e.g. the export dialog. The CSV encoding is the main risk.',
    );

    expect(problem).toContain('it has 3, ending at "…two screens change, e.g."');
    expect(problem).toContain(
      'an abbreviation such as "e.g." ends one too: write it out or rephrase',
    );
    expect(
      reasonProblem(
        '5 SP: two screens change, for example the export dialog. The CSV encoding is the main risk.',
      ),
    ).toBeNull();
  });
});
