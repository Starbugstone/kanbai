import type { RoomSnapshot } from '@kanbai/poker-server/protocol';

export function interactionsNote(
  snapshot: Pick<RoomSnapshot, 'interactions' | 'interactionsBackAt'>,
): string | null {
  if (snapshot.interactions) return null;
  if (snapshot.interactionsBackAt === null) return 'The facilitator turned emotes and throws off.';
  return `Emotes and throws are paused until ${clockTime(snapshot.interactionsBackAt)}.`;
}

export function clockTime(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}
