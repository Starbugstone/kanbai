import type { PlayerView, RoomSnapshot } from '@kanbai/poker-server/protocol';
import { describe, expect, it } from 'vitest';
import { aiHoldingTheRound } from './aiWait.js';

const seat = (name: string, extra: Partial<PlayerView> = {}): PlayerView => ({
  id: name.toLowerCase(),
  name,
  avatar: 'fox',
  online: true,
  spectator: false,
  voted: false,
  card: null,
  hits: 0,
  ai: false,
  reason: null,
  ...extra,
});

const room = (players: PlayerView[], extra: Partial<RoomSnapshot> = {}): RoomSnapshot => ({
  open: true,
  name: 'Refinement',
  phase: 'voting',
  round: 1,
  autoReveal: true,
  task: null,
  queueVersion: 0,
  decisionCount: 0,
  players,
  decisions: [],
  timerEndsAt: null,
  ...extra,
});

const names = (players: PlayerView[]) => players.map((player) => player.name);

describe('aiHoldingTheRound', () => {
  it('names the AI seats still to vote once every present human voted', () => {
    const players = [
      seat('Ada', { voted: true }),
      seat('Bob', { voted: true }),
      seat('Claude', { ai: true }),
      seat('Gemini', { ai: true, voted: true }),
      seat('Zoé', { online: false }),
      seat('Eve', { spectator: true }),
    ];

    expect(names(aiHoldingTheRound(room(players)))).toEqual(['Claude']);
  });

  it('names nobody while a human still thinks, without humans, or outside voting', () => {
    const claude = seat('Claude', { ai: true });

    expect(aiHoldingTheRound(room([seat('Ada', { voted: true }), seat('Bob'), claude]))).toEqual(
      [],
    );
    expect(aiHoldingTheRound(room([claude, seat('Gemini', { ai: true, voted: true })]))).toEqual(
      [],
    );
    const voted = [seat('Ada', { voted: true }), claude];
    expect(aiHoldingTheRound(room(voted, { phase: 'revealed' }))).toEqual([]);
    expect(aiHoldingTheRound(room(voted, { open: false }))).toEqual([]);
    expect(aiHoldingTheRound(null)).toEqual([]);
  });
});
