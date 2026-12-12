import { randomBytes } from 'node:crypto';
import {
  AVATARS,
  MAX_NAME_LENGTH,
  MAX_QUEUED_AT_ONCE,
  MAX_ROOM_NAME_LENGTH,
  cardPoints,
  type Card,
  type Decision,
  type DetailsState,
  type Emote,
  type Phase,
  type PlayerView,
  type Reaction,
  type RoomSnapshot,
  type TaskSummary,
} from './protocol.js';

export type RoomEvent =
  | {
      readonly type: 'state';
      readonly playerId?: string | undefined;
      readonly snapshot: RoomSnapshot;
    }
  | { readonly type: 'reaction'; readonly reaction: Reaction }
  | { readonly type: 'emote'; readonly emote: Emote }
  | { readonly type: 'details'; readonly details: DetailsState | null };

export class RoomRefusal extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface RoomOptions {
  readonly now?: () => number;
  readonly randomToken?: () => string;
  /** Runs `run` after `ms`; returns a function that cancels it. */
  readonly schedule?: (run: () => void, ms: number) => () => void;
  /**
   * How long a voter may be offline before the round reveals without their card: a reload or a
   * network blip is not leaving. 5 s by default.
   */
  readonly disconnectGraceMs?: number;
}

interface Player {
  readonly id: string;
  readonly token: string;
  name: string;
  avatar: string;
  spectator: boolean;
  card: Card | null;
  hits: number;
  connections: number;
  lastSeen: number;
  graceUntil: number;
  sent: number[];
}

const MAX_PLAYERS = 40;
const MAX_SENT_PER_WINDOW = 6;
const SENT_WINDOW_MS = 2_000;
const MAX_DECISIONS = 50;

function defaultSchedule(run: () => void, ms: number): () => void {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
}

/**
 * The poker room: closed until the facilitator opens it, then its players, the task under
 * estimation, its queue and the decisions made.
 */
export class Room {
  private readonly players = new Map<string, Player>();
  private readonly listeners = new Set<(event: RoomEvent) => void>();
  private readonly now: () => number;
  private readonly randomToken: () => string;
  private readonly schedule: (run: () => void, ms: number) => () => void;
  private readonly disconnectGraceMs: number;
  private isOpen = false;
  private name: string | null = null;
  private phase: Phase = 'voting';
  private round = 1;
  private autoReveal = true;
  private task: TaskSummary | null = null;
  private details: DetailsState | null = null;
  private queue: TaskSummary[] = [];
  private queueVersion = 0;
  private decisionCount = 0;
  private decisions: Decision[] = [];
  private timerEndsAt: number | null = null;
  private cancelTimer: () => void = () => undefined;
  private nextPlayerId = 1;
  private nextEventId = 1;
  private sessionNumber = 1;

  constructor(options: RoomOptions = {}) {
    this.now = options.now ?? Date.now;
    this.randomToken = options.randomToken ?? (() => randomBytes(18).toString('base64url'));
    this.schedule = options.schedule ?? defaultSchedule;
    this.disconnectGraceMs = options.disconnectGraceMs ?? 5_000;
  }

  subscribe(listener: (event: RoomEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  snapshot(): RoomSnapshot {
    const revealed = this.phase === 'revealed';
    return {
      open: this.isOpen,
      name: this.name,
      phase: this.phase,
      round: this.round,
      autoReveal: this.autoReveal,
      task: this.task,
      queue: this.queue,
      queueVersion: this.queueVersion,
      decisionCount: this.decisionCount,
      players: [...this.players.values()].map((player): PlayerView => ({
        id: player.id,
        name: player.name,
        avatar: player.avatar,
        online: player.connections > 0,
        spectator: player.spectator,
        voted: player.card !== null,
        card: revealed ? player.card : null,
        hits: player.hits,
      })),
      decisions: this.decisions,
      timerEndsAt: this.timerEndsAt === null ? null : new Date(this.timerEndsAt).toISOString(),
    };
  }

  /** Changes each time the facilitator ends the session. */
  session(): number {
    return this.sessionNumber;
  }

  currentDetails(): DetailsState | null {
    return this.details;
  }

  /** Opens the room under `name`, or renames it when it is open already. */
  open(name: string): void {
    const trimmed = name.replace(/\s+/g, ' ').trim().slice(0, MAX_ROOM_NAME_LENGTH);
    if (trimmed === '') throw new RoomRefusal('invalid-name', 'Name the room.');
    this.isOpen = true;
    this.name = trimmed;
    this.changed();
  }

  /** Ends the session: everyone leaves, and the room forgets its tasks and decisions. */
  close(): void {
    this.sessionNumber++;
    this.stopTimer();
    this.isOpen = false;
    this.name = null;
    this.players.clear();
    this.phase = 'voting';
    this.round++;
    this.task = null;
    this.queue = [];
    this.queueVersion++;
    this.decisionCount = 0;
    this.decisions = [];
    this.setDetails(null);
    this.changed();
  }

  join(name: string, avatar?: string): { token: string; playerId: string } {
    if (!this.isOpen) {
      throw new RoomRefusal('room-closed', 'The facilitator has not opened the room yet.');
    }
    if (this.players.size >= MAX_PLAYERS) {
      throw new RoomRefusal('room-full', 'The room is full.');
    }
    const cleanedName = cleanName(name);
    const token = this.randomToken();
    const index = this.nextPlayerId++;
    const id = `p${String(index)}`;
    this.players.set(token, {
      id,
      token,
      name: cleanedName,
      avatar: avatar ?? AVATARS[(index - 1) % AVATARS.length] ?? AVATARS[0],
      spectator: false,
      card: null,
      hits: 0,
      connections: 0,
      lastSeen: this.now(),
      sent: [],
      graceUntil: 0,
    });
    this.changed();
    return { token, playerId: id };
  }

  /** The player id of a token, or null for an unknown token (the room was closed since). */
  playerIdOf(token: string): string | null {
    return this.players.get(token)?.id ?? null;
  }

  /** Marks the player online until the returned function is called. */
  connect(token: string): () => void {
    const player = this.players.get(token);
    if (player === undefined) return () => undefined;
    player.connections++;
    player.graceUntil = 0;
    player.lastSeen = this.now();
    if (player.connections === 1) this.changed(player.id);
    let connected = true;
    return () => {
      if (!connected) return;
      connected = false;
      player.connections--;
      player.lastSeen = this.now();
      if (player.connections === 0 && this.players.get(token) === player) {
        player.graceUntil = this.now() + this.disconnectGraceMs;
        this.changed(player.id);
        // The others may all have voted already: the one who left was the last card awaited.
        this.schedule(() => this.revealIfEveryoneVoted(), this.disconnectGraceMs);
      }
    };
  }

  updateProfile(
    token: string,
    profile: {
      name?: string | undefined;
      avatar?: string | undefined;
      spectator?: boolean | undefined;
    },
  ): void {
    const player = this.player(token);
    if (profile.name !== undefined) player.name = cleanName(profile.name);
    if (profile.avatar !== undefined) player.avatar = profile.avatar;
    if (profile.spectator !== undefined) {
      player.spectator = profile.spectator;
      if (player.spectator) player.card = null;
    }
    this.changed(player.id);
    this.revealIfEveryoneVoted();
  }

  vote(token: string, card: Card | null): void {
    const player = this.player(token);
    if (this.phase === 'revealed') {
      throw new RoomRefusal('round-revealed', 'The cards are revealed: wait for the next round.');
    }
    if (player.spectator) {
      throw new RoomRefusal('spectator', 'Spectators do not vote.');
    }
    player.card = card;
    this.changed(player.id);
    this.revealIfEveryoneVoted();
  }

  react(token: string, to: string, emoji: string): Reaction {
    const player = this.sender(token);
    if (![...this.players.values()].some((target) => target.id === to)) {
      throw new RoomRefusal('player-not-found', 'That player left the room.');
    }
    const reaction: Reaction = { id: this.nextEventId++, from: player.id, to, emoji };
    this.emit({ type: 'reaction', reaction });
    return reaction;
  }

  emote(token: string, emoji: string): Emote {
    const player = this.sender(token);
    const emote: Emote = { id: this.nextEventId++, from: player.id, emoji };
    this.emit({ type: 'emote', emote });
    return emote;
  }

  leave(token: string): void {
    if (this.players.delete(token)) {
      this.changed();
      this.revealIfEveryoneVoted();
    }
  }

  kick(playerId: string): void {
    for (const [token, player] of this.players) {
      if (player.id === playerId) this.leave(token);
    }
  }

  /** Removes the players offline for longer than `idleMs`. */
  prune(idleMs: number): void {
    const now = this.now();
    let removed = false;
    for (const [token, player] of this.players) {
      if (player.connections === 0 && now - player.lastSeen > idleMs) {
        this.players.delete(token);
        removed = true;
      }
    }
    if (removed) {
      this.changed();
      this.revealIfEveryoneVoted();
    }
  }

  setAutoReveal(autoReveal: boolean): void {
    this.autoReveal = autoReveal;
    this.changed();
    this.revealIfEveryoneVoted();
  }

  /** Reveals the cards in `seconds`, unless they are revealed before. */
  startTimer(seconds: number): void {
    if (this.phase === 'revealed') return;
    this.stopTimer();
    this.timerEndsAt = this.now() + seconds * 1000;
    this.cancelTimer = this.schedule(() => this.reveal(), seconds * 1000);
    this.changed();
  }

  /** Starts a round on `task` (null: a free round), taking it out of the queue. */
  startTask(task: TaskSummary | null): void {
    this.task = task;
    if (task !== null && this.queue.some((queued) => queued.ref === task.ref)) {
      this.queue = this.queue.filter((queued) => queued.ref !== task.ref);
      this.queueVersion++;
    }
    this.newRound();
  }

  /** Replaces the current task's summary after an edit, keeping the round. */
  updateTask(task: TaskSummary): void {
    if (this.task?.ref !== task.ref) return;
    this.task = task;
    this.changed();
  }

  enqueue(tasks: readonly TaskSummary[]): void {
    const known = new Set([...this.queue.map((task) => task.ref), this.task?.ref]);
    const additions = tasks.filter((task) => {
      if (known.has(task.ref)) return false;
      known.add(task.ref);
      return true;
    });
    if (this.queue.length + additions.length > MAX_QUEUED_AT_ONCE) {
      throw new RoomRefusal(
        'queue-full',
        'Queue up to 200 tasks at a time. Remove some tasks first.',
      );
    }
    this.queue = [...this.queue, ...additions];
    this.queueVersion++;
    if (this.task === null && this.queue.length > 0 && this.noVotes()) {
      this.startTask(this.queue[0] ?? null);
      return;
    }
    this.changed();
  }

  dequeue(ref: string): void {
    this.queue = this.queue.filter((task) => task.ref !== ref);
    this.queueVersion++;
    this.changed();
  }

  reveal(): void {
    if (this.phase === 'revealed') return;
    this.stopTimer();
    this.phase = 'revealed';
    this.changed();
  }

  revote(): void {
    this.newRound();
  }

  /** Moves on to the next queued task, or a free round when the queue is empty. */
  next(): void {
    this.startTask(this.queue[0] ?? null);
  }

  /**
   * Records the estimate written to the current task, scores the players whose card it was,
   * then moves on.
   */
  recordDecision(task: TaskSummary, points: number, round = this.round): void {
    this.decisionCount++;
    const current = this.round === round && this.task?.ref === task.ref;
    // The table may have moved to another task's cards while the estimate was being written.
    if (this.phase === 'revealed' && current) {
      for (const player of this.players.values()) {
        if (player.card !== null && cardPoints(player.card) === points) player.hits++;
      }
    }
    this.decisions = [
      {
        task: { ...task, estimate: points, missingStoryPoints: false },
        points,
        at: new Date(this.now()).toISOString(),
      },
      ...this.decisions,
    ].slice(0, MAX_DECISIONS);
    if (current) {
      this.next();
    } else {
      this.changed();
    }
  }

  currentTask(): TaskSummary | null {
    return this.task;
  }

  setDetails(details: DetailsState | null): void {
    this.details = details;
    this.emit({ type: 'details', details });
  }

  private newRound(): void {
    this.stopTimer();
    this.phase = 'voting';
    this.round++;
    for (const player of this.players.values()) player.card = null;
    this.changed();
  }

  private stopTimer(): void {
    this.cancelTimer();
    this.cancelTimer = () => undefined;
    this.timerEndsAt = null;
  }

  private noVotes(): boolean {
    return [...this.players.values()].every((player) => player.card === null);
  }

  private revealIfEveryoneVoted(): void {
    if (!this.autoReveal || this.phase === 'revealed') return;
    const now = this.now();
    const players = [...this.players.values()];
    if (players.some((p) => !p.spectator && p.card === null && p.graceUntil > now)) return;
    const voters = players.filter((player) => !player.spectator && player.connections > 0);
    if (voters.length >= 2 && voters.every((player) => player.card !== null)) this.reveal();
  }

  private player(token: string): Player {
    const player = this.players.get(token);
    if (player === undefined) {
      throw new RoomRefusal('unknown-player', 'Join the room first.');
    }
    player.lastSeen = this.now();
    return player;
  }

  /** The player, once they are within the limit of reactions and emotes they may send. */
  private sender(token: string): Player {
    const player = this.player(token);
    const now = this.now();
    player.sent = player.sent.filter((at) => now - at < SENT_WINDOW_MS);
    if (player.sent.length >= MAX_SENT_PER_WINDOW) {
      throw new RoomRefusal('slow-down', 'Easy there, champion.');
    }
    player.sent.push(now);
    return player;
  }

  private changed(playerId?: string): void {
    this.emit({ type: 'state', playerId, snapshot: this.snapshot() });
  }

  private emit(event: RoomEvent): void {
    for (const listener of this.listeners) listener(event);
  }
}

function cleanName(name: string): string {
  const trimmed = name.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME_LENGTH);
  if (trimmed === '') throw new RoomRefusal('invalid-name', 'Pick a name.');
  return trimmed;
}
