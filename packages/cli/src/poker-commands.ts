import { RefusalError } from '@kanbai/forges';
import {
  DECK,
  MAX_REASON_LENGTH,
  MAX_REASON_SENTENCES,
  normalizeReason,
  reasonProblem,
  type Card,
  type RoomSnapshot,
} from '@kanbai/poker-server/protocol';
import type { Command } from 'commander';
import type { CommandContext, JsonOption } from './command-context.js';
import { UsageError, refuse } from './errors.js';
import type {
  PokerJoinOutput,
  PokerLeaveOutput,
  PokerSeatView,
  PokerStateOutput,
  PokerTaskOutput,
  PokerVoteOutput,
} from './output.js';
import {
  createPokerClient,
  createSeatStore,
  resolvePokerUrl,
  seatsFilePath,
  type PokerClient,
  type PokerSeat,
} from './poker-client.js';

/** How often `kanbai poker wait` asks the room. Each ask also tells the room the seat is used. */
export const POKER_POLL_MS = 2_000;
const DEFAULT_WAIT_SECONDS = 900;
/** How long `task` waits for the room to finish reading the issue of a new task. */
const DETAILS_ATTEMPTS = 10;
const DETAILS_RETRY_MS = 300;

interface UrlOption extends JsonOption {
  readonly url?: string;
}

/**
 * `kanbai poker …`: sit at a scrum poker room (`@kanbai/poker-server`) over HTTP, as a person or
 * as an AI agent. The seat's token is saved next to the configuration, per room.
 */
export function registerPokerCommands(program: Command, context: CommandContext): void {
  const { command, emit, runtime } = context;
  const fetchFn = runtime.fetch ?? fetch;
  const sleep = runtime.sleep ?? ((ms: number) => new Promise((done) => setTimeout(done, ms)));
  const now = runtime.now ?? Date.now;

  const poker = program
    .command('poker')
    .description('sit at a scrum poker room: read the task on the table, join, vote')
    .helpCommand(false);

  const withUrl = (sub: Command) =>
    sub.option('--url <url>', 'the poker room (the team link), default KANBAI_POKER_URL');

  function open(options: UrlOption) {
    const url = resolvePokerUrl(options.url, runtime.env);
    const client = createPokerClient(url, fetchFn);
    const seats = createSeatStore(seatsFilePath(runtime.env));
    /** ` --url <url>` when the URL came from the option, for the commands `next` suggests. */
    const urlFlag = options.url?.trim() ? ` --url ${url}` : '';
    return { url, client, seats, urlFlag };
  }

  /** Runs a call made with the seat's token; a seat the room forgot is forgotten here too. */
  async function asSeat<T>(
    seats: ReturnType<typeof createSeatStore>,
    seat: PokerSeat,
    call: () => Promise<T>,
  ): Promise<T> {
    try {
      return await call();
    } catch (error) {
      if (error instanceof RefusalError && error.refusal.code === 'unknown-player') {
        await seats.forget(seat.url);
        refuse({
          ok: false,
          code: 'not-seated',
          message:
            'The room no longer knows your seat (the session was closed or you were removed): run kanbai poker join again.',
          details: { url: seat.url },
        });
      }
      throw error;
    }
  }

  async function requireSeat(
    seats: ReturnType<typeof createSeatStore>,
    url: string,
  ): Promise<PokerSeat> {
    const seat = await seats.get(url);
    if (seat === null) {
      refuse({
        ok: false,
        code: 'not-seated',
        message: `You hold no seat in ${url}: run kanbai poker join --name <name> first (--ai for an agent).`,
        details: { url },
      });
    }
    return seat;
  }

  async function taskOutput(
    client: PokerClient,
    seat: PokerSeat | null,
    urlFlag: string,
    known?: RoomSnapshot,
  ): Promise<PokerTaskOutput> {
    const room = known ?? (await client.state(seat?.token));
    let details = room.task === null ? null : await client.details(seat?.token);
    for (
      let attempt = 1;
      room.task !== null &&
      (details === null || details.ref !== room.task.ref || details.loading) &&
      attempt < DETAILS_ATTEMPTS;
      attempt++
    ) {
      await sleep(DETAILS_RETRY_MS);
      details = await client.details(seat?.token);
    }
    const current = room.task !== null && details?.ref === room.task.ref ? details : null;
    const you = seatView(room, seat);
    return {
      url: client.url,
      phase: room.phase,
      round: room.round,
      task: room.task,
      details: current?.details ?? null,
      detailsError:
        room.task === null || current?.details != null
          ? null
          : (current?.error ?? 'The room has not read the issue yet: run the command again.'),
      cards: DECK,
      reasonRules: { maxSentences: MAX_REASON_SENTENCES, maxLength: MAX_REASON_LENGTH },
      decisions: room.decisions,
      you,
      next: nextStep(room, you, urlFlag),
    };
  }

  withUrl(
    command(poker, 'state', 'show the room: players, who voted, the task on the table'),
  ).action(async (options: UrlOption) => {
    const { url, client, seats } = open(options);
    const seat = await seats.get(url);
    const room = await client.state(seat?.token);
    const output: PokerStateOutput = { url, room, you: seatView(room, seat) };
    emit(options, output, formatState(output));
  });

  withUrl(
    command(
      poker,
      'task',
      'show what an estimate needs: the task on the table, its issue, the cards, the round',
    ),
  ).action(async (options: UrlOption) => {
    const { url, client, seats, urlFlag } = open(options);
    const output = await taskOutput(client, await seats.get(url), urlFlag);
    emit(options, output, formatTask(output));
  });

  withUrl(
    command(poker, 'join', 'take a seat in the room, as an AI agent with --ai')
      .requiredOption('--name <name>', 'the name shown at the table')
      .option('--ai', 'sit as an AI agent: every card then needs --reason')
      .option('--avatar <avatar>', 'the seat buddy (owl, fox, …), picked by the room by default'),
  ).action(async (options: UrlOption & { name: string; ai?: boolean; avatar?: string }) => {
    const { url, client, seats } = open(options);
    const held = await seats.get(url);
    if (held !== null) {
      const room = await client.state(held.token);
      const you = seatView(room, held);
      if (you?.seated === true) {
        const output: PokerJoinOutput = { url, you, alreadySeated: true, seatsFile: seats.file };
        emit(options, output, `Already seated in ${url} as ${seatLabel(held)}.\n`);
        return;
      }
      await seats.forget(url);
    }
    const ai = options.ai === true;
    const joined = await client.join({
      name: options.name,
      ai,
      ...(options.avatar === undefined ? {} : { avatar: options.avatar }),
    });
    const room = await client.state(joined.token);
    const name = room.players.find((player) => player.id === joined.playerId)?.name ?? options.name;
    const seat: PokerSeat = { url, token: joined.token, playerId: joined.playerId, name, ai };
    await seats.save(seat);
    const you = seatView(room, seat) ?? notSeated(seat);
    const output: PokerJoinOutput = { url, you, alreadySeated: false, seatsFile: seats.file };
    emit(options, output, `Seated in ${url} as ${seatLabel(seat)}.\n`);
  });

  withUrl(
    command(
      poker,
      'wait',
      'wait until the table needs your card, then show the task like poker task',
    ).option(
      '--timeout <seconds>',
      `give up after this many seconds (default ${String(DEFAULT_WAIT_SECONDS)})`,
      parseSeconds,
      DEFAULT_WAIT_SECONDS,
    ),
  ).action(async (options: UrlOption & { timeout: number }) => {
    const { url, client, seats, urlFlag } = open(options);
    const seat = await requireSeat(seats, url);
    const deadline = now() + options.timeout * 1000;
    for (;;) {
      const room = await asSeat(seats, seat, () => client.state(seat.token));
      const you = seatView(room, seat);
      if (you?.seated !== true) {
        await seats.forget(url);
        refuse({
          ok: false,
          code: 'not-seated',
          message:
            'The room no longer knows your seat (the session was closed or you were removed): run kanbai poker join again.',
          details: { url },
        });
      }
      if (!room.open) {
        refuse({
          ok: false,
          code: 'room-closed',
          message: 'The facilitator closed the room.',
          details: { url },
        });
      }
      if (room.task !== null && room.phase === 'voting' && !you.spectator && !you.voted) {
        const output = await taskOutput(client, seat, urlFlag, room);
        emit(options, output, formatTask(output));
        return;
      }
      if (now() >= deadline) {
        refuse({
          ok: false,
          code: 'wait-timeout',
          message: `No task needed your card within ${String(options.timeout)} seconds. Run kanbai poker wait again to keep your seat.`,
          details: { url },
        });
      }
      await sleep(Math.min(POKER_POLL_MS, Math.max(0, deadline - now())));
    }
  });

  withUrl(
    command(poker, 'vote <card>', 'play a card this round; an AI seat explains it with --reason')
      .option(
        '--reason <text>',
        `why this card: which story points and why, in at most ${String(MAX_REASON_SENTENCES)} sentences (AI seats only, required there)`,
      )
      .option(
        '--round <number>',
        'the round the card was chosen in (from poker task): refused once the table moved on',
        parseRound,
      ),
  ).action(async (card: string, options: UrlOption & { reason?: string; round?: number }) => {
    const { url, client, seats } = open(options);
    const played = deckCard(card);
    const seat = await requireSeat(seats, url);
    if (seat.ai) {
      const problem = reasonProblem(options.reason ?? '');
      if (problem !== null) throw new UsageError('invalid-reason', problem);
    } else if (options.reason !== undefined) {
      throw new UsageError(
        'reason-not-allowed',
        'Only a seat joined with --ai explains its card: leave out --reason.',
      );
    }
    await asSeat(seats, seat, () =>
      client.vote(seat.token, {
        card: played,
        ...(options.reason === undefined ? {} : { reason: options.reason }),
        ...(options.round === undefined ? {} : { round: options.round }),
      }),
    );
    const room = await client.state(seat.token);
    const output: PokerVoteOutput = {
      url,
      card: played,
      reason: seat.ai ? normalizeReason(options.reason ?? '') : null,
      round: room.round,
      task: room.task,
    };
    const on = room.task === null ? 'the free round' : room.task.ref;
    emit(
      options,
      output,
      `Played ${played} on ${on}.${output.reason === null ? '' : ` Reason: ${output.reason}`}\n`,
    );
  });

  withUrl(command(poker, 'leave', 'leave the room and forget the seat')).action(
    async (options: UrlOption) => {
      const { url, client, seats } = open(options);
      const seat = await seats.get(url);
      if (seat !== null) {
        await client.leave(seat.token);
        await seats.forget(url);
      }
      const output: PokerLeaveOutput = { url, left: seat !== null };
      emit(options, output, seat === null ? `You held no seat in ${url}.\n` : `Left ${url}.\n`);
    },
  );
}

function seatView(room: RoomSnapshot, seat: PokerSeat | null): PokerSeatView | null {
  if (seat === null) return null;
  const player = room.players.find((candidate) => candidate.id === seat.playerId);
  if (player === undefined) return notSeated(seat);
  return {
    playerId: player.id,
    name: player.name,
    ai: player.ai,
    seated: true,
    spectator: player.spectator,
    voted: player.voted,
  };
}

function notSeated(seat: PokerSeat): PokerSeatView {
  return {
    playerId: seat.playerId,
    name: seat.name,
    ai: seat.ai,
    seated: false,
    spectator: false,
    voted: false,
  };
}

function nextStep(room: RoomSnapshot, you: PokerSeatView | null, urlFlag: string): string {
  if (you === null || !you.seated) {
    return `Join first: kanbai poker join${urlFlag} --name <name> (--ai for an agent).`;
  }
  if (!room.open) return 'The room is closed.';
  if (you.spectator) return 'You are watching: spectators do not vote.';
  if (room.task === null) {
    return `No task on the table: kanbai poker wait${urlFlag} waits for the next one.`;
  }
  if (room.phase === 'revealed') {
    return `The cards are revealed: kanbai poker wait${urlFlag} waits for the next round.`;
  }
  if (you.voted) {
    return `You played a card this round: kanbai poker wait${urlFlag} waits for the next one.`;
  }
  const vote = `kanbai poker vote <card>${urlFlag} --round ${String(room.round)}`;
  return you.ai
    ? `${vote} --reason "<the story points you chose and why, in at most ${String(MAX_REASON_SENTENCES)} sentences>"`
    : vote;
}

function deckCard(value: string): Card {
  const card = DECK.find((candidate) => candidate === value.trim());
  if (card === undefined) {
    throw new UsageError('invalid-card', `"${value}" is not a card. Cards: ${DECK.join(', ')}.`, {
      cards: DECK,
    });
  }
  return card;
}

function parseSeconds(value: string): number {
  const seconds = Number(value);
  if (!/^\d+$/.test(value.trim()) || seconds < 1 || seconds > 86_400) {
    throw new UsageError('usage', `--timeout must be a number of seconds from 1 to 86400.`);
  }
  return seconds;
}

function parseRound(value: string): number {
  const round = Number(value);
  if (!/^\d+$/.test(value.trim()) || round < 1) {
    throw new UsageError('usage', `--round must be a positive whole number, from poker task.`);
  }
  return round;
}

function seatLabel(seat: Pick<PokerSeat, 'name' | 'ai'>): string {
  return seat.ai ? `${seat.name} (AI)` : seat.name;
}

function formatState(output: PokerStateOutput): string {
  const { room } = output;
  const lines = [
    `${room.name ?? 'Poker room'} (${output.url})${room.open ? '' : ': closed'}`,
    `Round ${String(room.round)}, ${room.phase === 'revealed' ? 'cards revealed' : 'voting'}`,
    `Task: ${room.task === null ? 'none (free round)' : `${room.task.ref} ${room.task.title}`}`,
    '',
    'Players:',
    ...room.players.map((player) => {
      const tags = [
        player.ai ? 'AI' : null,
        player.spectator ? 'watching' : null,
        player.online ? null : 'offline',
        player.id === output.you?.playerId ? 'you' : null,
      ].filter((tag) => tag !== null);
      const card =
        player.card !== null ? `played ${player.card}` : player.voted ? 'voted' : 'thinking';
      const reason = player.reason === null ? '' : `\n      ${player.reason}`;
      return `  ${player.name}${tags.length > 0 ? ` [${tags.join(', ')}]` : ''}: ${player.spectator ? '-' : card}${reason}`;
    }),
  ];
  if (output.you === null) lines.push('', 'You hold no seat here: kanbai poker join.');
  return `${lines.join('\n')}\n`;
}

function formatTask(output: PokerTaskOutput): string {
  const lines: string[] = [];
  if (output.task === null) {
    lines.push('No task on the table.');
  } else {
    const { task, details } = output;
    lines.push(
      `${task.ref} ${task.title}`,
      task.url,
      `Type: ${task.type ?? 'none'} · Priority: ${task.priority} · Estimate: ${task.estimate === null ? 'none' : `${String(task.estimate)} SP`}`,
      `Round ${String(output.round)}, ${output.phase === 'revealed' ? 'cards revealed' : 'voting'}`,
    );
    if (details !== null) {
      lines.push('', 'Description:', details.description.trim() || '(empty)');
      lines.push('', 'Definition of Done:', details.definitionOfDone?.trim() ?? '(none)');
    } else if (output.detailsError !== null) {
      lines.push('', `Issue not read: ${output.detailsError}`);
    }
  }
  if (output.decisions.length > 0) {
    lines.push(
      '',
      'Decided this session:',
      ...output.decisions.map(
        (decision) =>
          `  ${String(decision.points)} SP  ${decision.task.ref} ${decision.task.title}`,
      ),
    );
  }
  lines.push('', `Cards: ${output.cards.join(' ')}`, '', `Next: ${output.next}`);
  return `${lines.join('\n')}\n`;
}
