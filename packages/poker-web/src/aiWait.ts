import type { PlayerView, RoomSnapshot } from '@kanbai/poker-server/protocol';

export const AI_WAIT_MS = 10_000;

export function aiHoldingTheRound(room: RoomSnapshot | null): PlayerView[] {
  if (room === null || !room.open || room.phase !== 'voting') return [];
  const voters = room.players.filter((player) => !player.spectator && player.online);
  const humans = voters.filter((player) => !player.ai);
  const silent = voters.filter((player) => player.ai && !player.voted);
  if (humans.length === 0 || humans.some((player) => !player.voted)) return [];
  return silent;
}
