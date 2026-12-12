import { DECK, type Card } from '@kanbai/poker-server/protocol';

export const CARD_INPUT_WAIT_MS = 350;

/**
 * What the keys typed so far mean: `card` when they name one and no longer card starts with
 * them (`5`, `13`), `wait` when a longer card may follow (`1` could be `13` or `100`), `none`
 * when no card starts with them. `c` is the coffee card.
 */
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

/** The card the keys name once typing stops, if any. */
export function settleCardInput(typed: string): Card | null {
  const value = deckSpelling(typed);
  return DECK.find((card) => card === value) ?? null;
}

/** `.5` and the `.` typed before its `5` are spelled `0.5` and `0.` in the deck. */
function deckSpelling(typed: string): string {
  return typed.startsWith('.') ? `0${typed}` : typed;
}
