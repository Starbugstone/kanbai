import { randomBytes } from 'node:crypto';
import {
  AI_SEAT_HOURS,
  AVATARS,
  MAX_NAME_LENGTH,
  MAX_QUEUE_LENGTH,
  MAX_ROOM_NAME_LENGTH,
  cardPoints,
  normalizeReason,
  priorityRank,
  reasonProblem,
  type Card,
  type Decision,
  type DetailsState,
  type Emote,
  type EmoteId,
  type JoinResponse,
  type Phase,
  type PlayerView,
  type Reaction,
  type RoomSnapshot,
  type SeatResponse,
  type TaskSummary,
  type Throwable,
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
  name: string;
  avatar: string;
  spectator: boolean;
  readonly ai: boolean;
  readonly expiresAt: number | null;
  card: Card | null;
  reason: string | null;
  hits: number;
  connections: number;
  lastSeen: number;
  /** Stops the wait for a voter who dropped; null when the round is not waiting for them. */
  cancelGrace: (() => void) | null;
  sent: number[];
}

const MAX_PLAYERS = 40;
const MAX_SENT_PER_WINDOW = 6;
const SENT_WINDOW_MS = 2_000;
const MAX_DECISIONS = 50;
const AI_SEAT_MS = AI_SEAT_HOURS * 3_600_000;

function defaultSchedule(run: () => void, ms: number): () => void {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
}

/**
 * The poker room: closed until the facilitator opens it, then its players, the task under
 * estimation, its queue and the decisions made.
 *
 * The commands that act on a round (vote, timer, reveal, revote, next, decide) name the round
 * they were sent for, and are refused with `round-changed` once the table has moved on: a late
 * one must not act on the next round. None acts on a closed room.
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
  private interactions = true;
  private interactionsBackAt: number | null = null;
  private cancelPause: () => void = () => undefined;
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
      queueVersion: this.queueVersion,
      decisionCount: this.decisionCount,
      players: [...this.players.values()].map((player): PlayerView => ({
        id: player.id,
        name: player.name,
        avatar: player.avatar,
        online: present(player),
        spectator: player.spectator,
        voted: player.card !== null,
        card: revealed ? player.card : null,
        hits: player.hits,
        ai: player.ai,
        reason: revealed ? player.reason : null,
      })),
      decisions: this.decisions,
      timerEndsAt: this.timerEndsAt === null ? null : new Date(this.timerEndsAt).toISOString(),
      interactions: this.interactions,
      interactionsBackAt:
        this.interactionsBackAt === null ? null : new Date(this.interactionsBackAt).toISOString(),
    };
  }

  /** The tasks waiting after the current one: the facilitator's, outside the snapshot. */
  queued(): readonly TaskSummary[] {
    return this.queue;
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
    this.resumeInteractions();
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

  /** Seats a player; `ai` for an agent, which explains each card it plays. */
  join(name: string, avatar?: string, ai = false): JoinResponse & { token: string } {
    this.checkOpen();
    if (this.players.size >= MAX_PLAYERS) {
      throw new RoomRefusal('room-full', 'The room is full.');
    }
    const cleanedName = cleanName(name);
    const token = this.randomToken();
    const index = this.nextPlayerId++;
    const id = `p${String(index)}`;
    this.players.set(token, {
      id,
      name: cleanedName,
      avatar: avatar ?? AVATARS[(index - 1) % AVATARS.length] ?? AVATARS[0],
      spectator: false,
      ai,
      expiresAt: ai ? this.now() + AI_SEAT_MS : null,
      card: null,
      reason: null,
      hits: 0,
      connections: 0,
      lastSeen: this.now(),
      sent: [],
      cancelGrace: null,
    });
    this.changed();
    return { token, playerId: id };
  }

  /** The player id of a token, or null for an unknown or expired token. */
  playerIdOf(token: string): string | null {
    return this.live(token)?.id ?? null;
  }

  /** Who `token` seats; refused when the room does not know it or it expired. */
  seat(token: string): SeatResponse {
    const player = this.player(token);
    return {
      playerId: player.id,
      name: player.name,
      ai: player.ai,
      expiresAt: player.expiresAt === null ? null : new Date(player.expiresAt).toISOString(),
    };
  }

  /** Notes that the player is still around: a read made with its token. */
  seen(token: string): void {
    const player = this.live(token);
    if (player !== undefined) player.lastSeen = this.now();
  }

  /** Marks the player online until the returned function is called. */
  connect(token: string): () => void {
    const player = this.players.get(token);
    if (player === undefined) return () => undefined;
    player.connections++;
    player.cancelGrace?.();
    player.cancelGrace = null;
    player.lastSeen = this.now();
    if (player.connections === 1) this.changed(player.id);
    let connected = true;
    return () => {
      if (!connected) return;
      connected = false;
      player.connections--;
      player.lastSeen = this.now();
      if (player.connections === 0 && this.players.get(token) === player) {
        player.cancelGrace = this.schedule(() => {
          player.cancelGrace = null;
          this.revealIfEveryoneVoted();
        }, this.disconnectGraceMs);
        this.changed(player.id);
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
      if (player.spectator && this.phase !== 'revealed') {
        player.card = null;
        player.reason = null;
      }
    }
    this.changed(player.id);
    this.revealIfEveryoneVoted();
  }

  /**
   * Plays `card` (null takes it back) in `round`. An AI player gives `reason` with every card:
   * which story points and why, in at most 2 sentences. A human gives none.
   */
  vote(token: string, round: number, card: Card | null, reason?: string): void {
    const player = this.player(token);
    this.checkRound(round);
    if (this.phase === 'revealed') {
      throw new RoomRefusal('round-revealed', 'The cards are revealed: wait for the next round.');
    }
    if (player.spectator) {
      throw new RoomRefusal('spectator', 'Spectators do not vote.');
    }
    if (!player.ai && reason !== undefined) {
      throw new RoomRefusal('reason-not-allowed', 'Only AI players explain their card.');
    }
    if (player.ai && card !== null) {
      const problem = reasonProblem(reason ?? '');
      if (problem !== null) throw new RoomRefusal('invalid-reason', problem);
    }
    player.card = card;
    player.reason = player.ai && card !== null ? normalizeReason(reason ?? '') : null;
    this.changed(player.id);
    this.revealIfEveryoneVoted();
  }

  react(token: string, to: string, item: Throwable): void {
    const player = this.sender(token);
    if (![...this.players.values()].some((target) => target.id === to)) {
      throw new RoomRefusal('player-not-found', 'That player left the room.');
    }
    this.emit({
      type: 'reaction',
      reaction: { id: this.nextEventId++, from: player.id, to, item },
    });
  }

  emote(token: string, emote: EmoteId): void {
    const player = this.sender(token);
    this.emit({ type: 'emote', emote: { id: this.nextEventId++, from: player.id, emote } });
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
      const expired = player.expiresAt !== null && player.expiresAt <= now;
      if (expired || (player.connections === 0 && now - player.lastSeen > idleMs)) {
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

  setInteractions(on: boolean, minutes?: number): void {
    this.resumeInteractions();
    if (!on) {
      this.interactions = false;
      if (minutes !== undefined) {
        this.interactionsBackAt = this.now() + minutes * 60_000;
        this.cancelPause = this.schedule(() => {
          this.resumeInteractions();
          this.changed();
        }, minutes * 60_000);
      }
    }
    this.changed();
  }

  /** Reveals the cards of `round` in `seconds`, unless they are revealed before. */
  startTimer(round: number, seconds: number): void {
    this.checkRound(round);
    if (this.phase === 'revealed') return;
    this.stopTimer();
    this.timerEndsAt = this.now() + seconds * 1000;
    this.cancelTimer = this.schedule(() => this.revealCards(), seconds * 1000);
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
    if (this.queue.length + additions.length > MAX_QUEUE_LENGTH) {
      throw new RoomRefusal(
        'queue-full',
        `The queue holds ${String(MAX_QUEUE_LENGTH)} tasks at most. Remove some tasks first.`,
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

  sortQueue(): void {
    this.queue = this.queue.toSorted((a, b) => priorityRank(a.priority) - priorityRank(b.priority));
    this.queueVersion++;
    this.changed();
  }

  dequeue(ref: string): void {
    this.queue = this.queue.filter((task) => task.ref !== ref);
    this.queueVersion++;
    this.changed();
  }

  reveal(round: number): void {
    this.checkRound(round);
    this.revealCards();
  }

  revote(round: number): void {
    this.checkRound(round);
    this.newRound();
  }

  /** Moves on to the next queued task, or a free round when the queue is empty. */
  next(round: number): void {
    this.checkRound(round);
    this.advance();
  }

  /**
   * The current task, when an estimate for `ref` decided in `round` may be written to it. Asked
   * before the write: once refused, nothing reaches the issue.
   */
  decisionTask(ref: string, round: number): TaskSummary {
    this.checkRound(round);
    const task = this.task;
    if (task === null) throw new RoomRefusal('no-task', 'Pick a task before deciding.');
    if (ref !== task.ref) {
      throw new RoomRefusal('task-changed', 'The table has moved on to another task.');
    }
    return task;
  }

  /**
   * Records the estimate written to `task` for `round`, scores the players whose card it was,
   * then moves on. The write may end after the table left that round: the estimate is then
   * recorded, and the table stays where it is.
   */
  recordDecision(task: TaskSummary, points: number, round: number): void {
    this.decisionCount++;
    const current = this.round === round && this.task?.ref === task.ref;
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
      this.advance();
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

  private checkOpen(): void {
    if (!this.isOpen) {
      throw new RoomRefusal(
        'room-closed',
        'The room is not open: the facilitator has not opened it yet, or ended the session.',
      );
    }
  }

  private checkRound(round: number): void {
    this.checkOpen();
    if (round !== this.round) {
      throw new RoomRefusal(
        'round-changed',
        'The table has moved on to another round: read the current task again.',
      );
    }
  }

  private revealCards(): void {
    if (this.phase === 'revealed') return;
    this.stopTimer();
    this.phase = 'revealed';
    this.changed();
  }

  private advance(): void {
    this.startTask(this.queue[0] ?? null);
  }

  private newRound(): void {
    this.stopTimer();
    this.phase = 'voting';
    this.round++;
    for (const player of this.players.values()) {
      player.card = null;
      player.reason = null;
    }
    this.changed();
  }

  private stopTimer(): void {
    this.cancelTimer();
    this.cancelTimer = () => undefined;
    this.timerEndsAt = null;
  }

  private resumeInteractions(): void {
    this.cancelPause();
    this.cancelPause = () => undefined;
    this.interactions = true;
    this.interactionsBackAt = null;
  }

  private noVotes(): boolean {
    return [...this.players.values()].every((player) => player.card === null);
  }

  private revealIfEveryoneVoted(): void {
    if (!this.autoReveal || this.phase === 'revealed') return;
    const players = [...this.players.values()];
    if (players.some((p) => !p.spectator && p.card === null && p.cancelGrace !== null)) return;
    const voters = players.filter((player) => !player.spectator && present(player));
    if (voters.length >= 2 && voters.every((player) => player.card !== null)) this.revealCards();
  }

  private player(token: string): Player {
    const known = this.players.get(token);
    const player = this.live(token);
    if (player === undefined) {
      throw known === undefined
        ? new RoomRefusal('unknown-player', 'Join the room first.')
        : new RoomRefusal(
            'seat-expired',
            `This AI seat expired ${String(AI_SEAT_HOURS)} hours after it joined: join again.`,
          );
    }
    player.lastSeen = this.now();
    return player;
  }

  private live(token: string): Player | undefined {
    const player = this.players.get(token);
    if (player?.expiresAt == null || player.expiresAt > this.now()) return player;
    this.players.delete(token);
    this.changed();
    this.revealIfEveryoneVoted();
    return undefined;
  }

  private sender(token: string): Player {
    const player = this.player(token);
    if (!this.interactions) {
      throw new RoomRefusal(
        'interactions-off',
        'The facilitator turned emotes and thrown items off for now.',
      );
    }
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

function present(player: Player): boolean {
  return player.ai || player.connections > 0;
}

function cleanName(name: string): string {
  const trimmed = name.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME_LENGTH);
  if (trimmed === '') throw new RoomRefusal('invalid-name', 'Pick a name.');
  return trimmed;
}
