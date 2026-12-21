import type { Card } from '@kanbai/poker-server/protocol';

export function cardLabel(card: Card): string {
  if (card === 'coffee') return 'Coffee';
  if (card === '0.5') return '½';
  return card;
}

export function pointsLabel(points: number): string {
  return points === 0.5 ? '½' : String(points);
}
