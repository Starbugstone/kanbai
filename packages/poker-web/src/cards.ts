import type { Card } from '@kanbai/poker-server/protocol';

/** The card as text. `CardFace` draws the coffee card instead of writing it. */
export function cardLabel(card: Card): string {
  if (card === 'coffee') return 'Coffee';
  if (card === '0.5') return '½';
  return card;
}

export function pointsLabel(points: number): string {
  return points === 0.5 ? '½' : String(points);
}
