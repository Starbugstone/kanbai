import type { PlayerView, RoomSnapshot } from '@kanbai/poker-server/protocol';

/** How long the round may wait on AI players alone before the facilitator is offered to remove them. */
export const AI_WAIT_MS = 10_000;

/**
 * The AI players holding up the round: every present human voter has played, at least one has,
 * and these AI seats have not. Empty otherwise, outside voting included.
 */
export function aiHoldingTheRound(room: RoomSnapshot | null): PlayerView[] {
  if (room === null || !room.open || room.phase !== 'voting') return [];
  const voters = room.players.filter((player) => !player.spectator && player.online);
  const humans = voters.filter((player) => !player.ai);
  const silent = voters.filter((player) => player.ai && !player.voted);
  if (humans.length === 0 || humans.some((player) => !player.voted)) return [];
  return silent;
}
