/**
 * What the poker server and its web app exchange. No Node import here: the web app bundles this
 * module (`@kanbai/poker-server/protocol`).
 */

export const DECK = [
  '0',
  '0.5',
  '1',
  '2',
  '3',
  '5',
  '8',
  '13',
  '20',
  '40',
  '100',
  '?',
  'coffee',
] as const;

export type Card = (typeof DECK)[number];

/** The cards that are an estimate, in deck order. `?` and `coffee` are not. */
export const ESTIMATE_CARDS = DECK.filter((card) => cardPoints(card) !== null);

/**
 * The seat buddies, thrown items and emotes are ids: the web app draws each one
 * (`packages/poker-web/src/art`). Ids are lower-case words, never the picture itself.
 */
export const AVATARS = [
  'goat',
  'rabbit',
  'fox',
  'panda',
  'octopus',
  'owl',
  'frog',
  'unicorn',
  'tiger',
  'penguin',
  'koala',
  'dino',
  'bee',
  'otter',
  'bear',
  'cat',
  'dog',
  'pig',
  'cow',
  'lion',
  'monkey',
  'chicken',
  'duck',
  'hedgehog',
  'sloth',
  'flamingo',
  'turtle',
  'whale',
  'crab',
  'llama',
  'raccoon',
  'snail',
] as const;

export type Avatar = (typeof AVATARS)[number];

/** Thrown at another player. The alarm clock is a nudge: its target is told to pick a card. */
export const THROWABLES = ['tomato', 'target', 'heart', 'rocket', 'roll', 'alarm'] as const;

export type Throwable = (typeof THROWABLES)[number];

export const NUDGE: Throwable = 'alarm';

/** Floats up from the player's own seat, for everyone to see. */
export const EMOTES = ['clap', 'fire', 'laugh', 'mindblown', 'eyes', 'hide'] as const;

export type EmoteId = (typeof EMOTES)[number];

export const TIMER_SECONDS = [30, 60] as const;

/**
 * KanbAI's priorities. The room reaches KanbAI over HTTP only and never imports `@kanbai/core`:
 * `protocol.test.ts` keeps this copy equal to the core list.
 */
export const PRIORITIES = ['critical', 'high', 'normal', 'low'] as const;

/** A room or player name as the room keeps it: spaces collapsed, trimmed, then cut to this length. */
export const MAX_ROOM_NAME_LENGTH = 60;
export const MAX_NAME_LENGTH = 24;

/** The longest name a request may carry, before the room collapses its spaces and cuts it. */
export const MAX_ROOM_NAME_INPUT_LENGTH = 120;
export const MAX_NAME_INPUT_LENGTH = 60;

/** The most tasks the queue holds, so also the most one request may add. */
export const MAX_QUEUE_LENGTH = 200;

/** An AI player's explanation of its card: at most this many sentences and characters. */
export const MAX_REASON_SENTENCES = 2;
export const MAX_REASON_LENGTH = 400;
export const MAX_REASON_INPUT_LENGTH = MAX_REASON_LENGTH * 10;

/**
 * What is wrong with an AI player's explanation, or null when it is one or two sentences of at
 * most `MAX_REASON_LENGTH` characters. A sentence ends with `.`, `!`, `?` or `…` followed by a
 * space or the end: `0.5` or `v1.2` end nothing.
 */
export function reasonProblem(reason: string): string | null {
  const text = normalizeReason(reason);
  if (text === '') {
    return 'Explain the card: which story points and why, in at most 2 sentences.';
  }
  if (text.length > MAX_REASON_LENGTH) {
    return `Keep the explanation to ${String(MAX_REASON_LENGTH)} characters at most (it has ${String(text.length)}).`;
  }
  const sentences = splitSentences(text);
  if (sentences.length > MAX_REASON_SENTENCES) {
    const ends = sentences.map((sentence) => `"${sentenceEnd(sentence)}"`).join(', ');
    return (
      `Keep the explanation to ${String(MAX_REASON_SENTENCES)} sentences at most: it has ${String(sentences.length)}, ending at ${ends}. ` +
      'A sentence ends at ".", "!", "?" or "…" followed by a space, so an abbreviation such as "e.g." ends one too: write it out or rephrase.'
    );
  }
  return null;
}

/** The explanation as stored: whitespace runs, line breaks included, become one space. */
export function normalizeReason(reason: string): string {
  return reason.replace(/\s+/g, ' ').trim();
}

/** The sentences of a normalized explanation: each ends at `.`, `!`, `?` or `…` and a space. */
function splitSentences(text: string): string[] {
  return text.split(/(?<=[.!?\u2026])\s+/).filter((sentence) => sentence !== '');
}

/** The last words of a sentence, enough to see where it was cut. */
function sentenceEnd(sentence: string): string {
  return sentence.length <= 24 ? sentence : `…${sentence.slice(-24).trimStart()}`;
}

export function cardPoints(card: Card): number | null {
  if (card === '?' || card === 'coffee') return null;
  return Number(card);
}

export interface TaskSummary {
  /** `acme/api#12`, as KanbAI writes it. */
  readonly ref: string;
  readonly host: string;
  readonly path: string;
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly type: string | null;
  readonly priority: string;
  readonly estimate: number | null;
  readonly missingStoryPoints: boolean;
}

export interface PlayerView {
  readonly id: string;
  readonly name: string;
  /** One of `AVATARS`. */
  readonly avatar: string;
  readonly online: boolean;
  readonly spectator: boolean;
  readonly voted: boolean;
  /** The card played, once revealed; null before. */
  readonly card: Card | null;
  /** Rounds where this player's card was the final decision. */
  readonly hits: number;
  /** An AI agent, seated through the `kanbai poker` commands. */
  readonly ai: boolean;
  /**
   * An AI player's explanation of its card (which story points and why, in at most 2 sentences),
   * once revealed; null before, and always null for a human.
   */
  readonly reason: string | null;
}

export interface Decision {
  readonly task: TaskSummary;
  readonly points: number;
  readonly at: string;
}

export type Phase = 'voting' | 'revealed';

/**
 * The table as every seated player sees it. The queue is the facilitator's: `queueVersion` tells
 * them when to read it again from `GET /api/host/queue`.
 */
export interface RoomSnapshot {
  /** Players can join only once the facilitator opened the room. */
  readonly open: boolean;
  readonly name: string | null;
  readonly phase: Phase;
  /** Increments on each new round, so clients can tell a revote from the same round. */
  readonly round: number;
  readonly autoReveal: boolean;
  readonly task: TaskSummary | null;
  readonly players: readonly PlayerView[];
  /** Newest first. */
  readonly decisions: readonly Decision[];
  readonly decisionCount: number;
  readonly queueVersion: number;
  /** When the facilitator's timer reveals the cards, null without a timer. */
  readonly timerEndsAt: string | null;
}

export interface Reaction {
  readonly id: number;
  readonly from: string;
  readonly to: string;
  readonly item: Throwable;
}

export interface Emote {
  readonly id: number;
  readonly from: string;
  readonly emote: EmoteId;
}

/** `GET /api/host/queue`: the tasks waiting after the current one, for the facilitator only. */
export interface QueueResponse {
  readonly queue: readonly TaskSummary[];
}

export interface TaskDetails extends TaskSummary {
  readonly status: string;
  readonly assignee: { readonly login: string; readonly name: string | null } | null;
  readonly description: string;
  /** The Definition of Done section as Markdown, null when the issue has none. */
  readonly definitionOfDone: string | null;
  readonly uploadsUrl: string | null;
  /** The type keys of the repository's `.kanbai.yaml`. */
  readonly types: readonly string[];
}

/** The issue of the current task, as the room shows it to everyone. */
export interface DetailsState {
  readonly ref: string;
  readonly details: TaskDetails | null;
  readonly loading: boolean;
  readonly error: string | null;
}

export interface Lobby {
  readonly open: boolean;
  readonly name: string | null;
  readonly playerCount: number;
}

/**
 * `POST /api/invite`: the team invitation, for an invitation ticket of the KanbAI on the same
 * machine (`kanbai poker join --local`). Give it to `POST /api/join` as `invite`.
 */
export interface InviteResponse {
  readonly invite: string;
}

export interface JoinResponse {
  readonly playerId: string;
}

/** `GET /api/seat`: who a player token seats. */
export interface SeatResponse {
  readonly playerId: string;
  readonly name: string;
  readonly ai: boolean;
  readonly expiresAt: string | null;
}

/** How long an AI seat's token works, from its join: a session's length, then it joins again. */
export const AI_SEAT_HOURS = 4;

export const POKER_REQUEST_HEADER = 'x-poker-request';

export interface ErrorBody {
  readonly error: { readonly code: string; readonly message: string };
}

export interface VoteStats {
  /** One entry per card played, most played first. */
  readonly tally: readonly { readonly card: Card; readonly players: readonly PlayerView[] }[];
  readonly average: number | null;
  readonly median: number | null;
  /** Every estimate the same, with at least two of them. */
  readonly consensus: boolean;
  /** The most played estimate, the higher one on a tie. */
  readonly suggestion: number | null;
  /** Players of the lowest and the highest estimate, empty when they agree. */
  readonly lowest: readonly PlayerView[];
  readonly highest: readonly PlayerView[];
  readonly mood: Mood;
}

/**
 * How the round went: `coffee` and `clueless` when more than half the cards are coffee or `?`,
 * `consensus`, `spicy` when the lowest and highest estimates are 3 or more cards apart.
 */
export type Mood = 'consensus' | 'spicy' | 'coffee' | 'clueless' | 'normal';

const SPICY_CARD_GAP = 3;

export function voteStats(players: readonly PlayerView[]): VoteStats {
  const played = players.filter(
    (player): player is PlayerView & { card: Card } => player.card !== null,
  );
  const byCard = new Map<Card, PlayerView[]>();
  for (const player of played)
    byCard.set(player.card, [...(byCard.get(player.card) ?? []), player]);
  const tally = [...byCard.entries()]
    .map(([card, cardPlayers]) => ({ card, players: cardPlayers }))
    .sort(
      (a, b) => b.players.length - a.players.length || DECK.indexOf(a.card) - DECK.indexOf(b.card),
    );

  const estimates = played
    .map((player) => cardPoints(player.card))
    .filter((points): points is number => points !== null)
    .sort((a, b) => a - b);
  const majority = (card: Card) => (byCard.get(card)?.length ?? 0) * 2 > played.length;
  const special: Mood | null = majority('coffee') ? 'coffee' : majority('?') ? 'clueless' : null;
  if (estimates.length === 0) {
    return {
      tally,
      average: null,
      median: null,
      consensus: false,
      suggestion: null,
      lowest: [],
      highest: [],
      mood: special ?? 'normal',
    };
  }

  const min = estimates[0] ?? 0;
  const max = estimates[estimates.length - 1] ?? 0;
  const middle = Math.floor(estimates.length / 2);
  const median =
    estimates.length % 2 === 1
      ? (estimates[middle] ?? 0)
      : ((estimates[middle - 1] ?? 0) + (estimates[middle] ?? 0)) / 2;
  const average = estimates.reduce((sum, points) => sum + points, 0) / estimates.length;

  let suggestion = min;
  let best = 0;
  for (const { card, players: cardPlayers } of tally) {
    const points = cardPoints(card);
    if (points === null) continue;
    if (cardPlayers.length > best || (cardPlayers.length === best && points > suggestion)) {
      suggestion = points;
      best = cardPlayers.length;
    }
  }

  const agree = min === max;
  const consensus = agree && estimates.length >= 2;
  const gap =
    ESTIMATE_CARDS.findIndex((card) => cardPoints(card) === max) -
    ESTIMATE_CARDS.findIndex((card) => cardPoints(card) === min);
  const withPoints = (points: number) =>
    played.filter((player) => cardPoints(player.card) === points);
  return {
    tally,
    average: Math.round(average * 10) / 10,
    median,
    consensus,
    suggestion,
    lowest: agree ? [] : withPoints(min),
    highest: agree ? [] : withPoints(max),
    mood: special ?? (consensus ? 'consensus' : gap >= SPICY_CARD_GAP ? 'spicy' : 'normal'),
  };
}
