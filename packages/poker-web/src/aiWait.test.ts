import type { PlayerView, RoomSnapshot } from '@kanbai/poker-server/protocol';
import { describe, expect, it } from 'vitest';
import { aiHoldingTheRound } from './aiWait.js';
import { testPlayer, testSnapshot } from './testRoom.js';

const seat = (name: string, extra: Partial<PlayerView> = {}): PlayerView =>
  testPlayer({ id: name.toLowerCase(), name, ...extra });

const room = (players: PlayerView[], extra: Partial<RoomSnapshot> = {}): RoomSnapshot =>
  testSnapshot({ autoReveal: true, players, ...extra });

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
