import { DECK, type Card } from '@kanbai/poker-server/protocol';

export const CARD_INPUT_WAIT_MS = 350;

export function readCardInput(
  typed: string,
): { state: 'card'; card: Card } | { state: 'wait' } | { state: 'none' } {
  if (typed === 'c') return { state: 'card', card: 'coffee' };
  const value = deckSpelling(typed);
  const exact = DECK.find((card) => card === value);
  const longer = DECK.some((card) => card !== value && card.startsWith(value));
  if (exact !== undefined && !longer) return { state: 'card', card: exact };
  if (longer) return { state: 'wait' };
  return { state: 'none' };
}

export function settleCardInput(typed: string): Card | null {
  const value = deckSpelling(typed);
  return DECK.find((card) => card === value) ?? null;
}

function deckSpelling(typed: string): string {
  return typed.startsWith('.') ? `0${typed}` : typed;
}
