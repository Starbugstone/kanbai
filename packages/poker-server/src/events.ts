import type { Context } from 'hono';
import { streamSSE } from 'hono/streaming';
import type { RoomSnapshot, Lobby } from './protocol.js';
import type { Room } from './room.js';

function lobby(s: RoomSnapshot): Lobby {
  return { open: s.open, name: s.name, playerCount: s.players.length };
}

function table(s: RoomSnapshot) {
  return { ...s, queue: [] };
}

export function visibleState(room: Room, token: string) {
  const snapshot = room.snapshot();
  return room.playerIdOf(token) ? table(snapshot) : lobby(snapshot);
}

type Frame = { name: string; data: string };
function frame(name: string, value: unknown): Frame {
  return { name, data: JSON.stringify(value) };
}

export function roomEvents(room: Room) {
  const listeners = new Set<(update: Frame | null, waiting: Frame | null) => void>();
  let previous = room.snapshot();
  room.subscribe((event) => {
    let update: Frame | null = null;
    let waiting: Frame | null = null;
    if (event.type === 'state') {
      const current = event.snapshot;
      const before = previous;
      previous = current;
      if (
        before.open !== current.open ||
        before.name !== current.name ||
        before.players.length !== current.players.length
      )
        waiting = frame('lobby', lobby(current));
      if (event.playerId) {
        const player = current.players.find((p) => p.id === event.playerId);
        if (player) update = frame('player', player);
      } else {
        update = frame('state', table(current));
      }
    } else {
      update = frame(
        event.type,
        event.type === 'details'
          ? event.details
          : event.type === 'emote'
            ? event.emote
            : event.reaction,
      );
    }
    for (const listener of listeners) listener(update, waiting);
  });

  return (c: Context, token: string) =>
    streamSSE(c, async (stream) => {
      const ended = new Promise<void>((resolve) => {
        stream.onAbort(resolve);
        if (stream.aborted) resolve();
      });
      let seated = room.playerIdOf(token) !== null;
      const pending: Frame[] = [];
      let writing = false;

      async function flush() {
        if (writing) return;
        writing = true;
        try {
          while (!stream.aborted && pending.length) {
            const message = pending.shift();
            if (!message) break;
            if (message.name === 'ping') await stream.write(': ping\n\n');
            else await stream.writeSSE({ event: message.name, data: message.data });
          }
        } finally {
          writing = false;
        }
      }
      function send(message: Frame) {
        // A stalled reader needs the latest state, never an unbounded replay of old animations.
        if (pending.length >= 16) {
          pending.length = 0;
          if (seated)
            pending.push(
              frame('state', table(room.snapshot())),
              frame('details', room.currentDetails()),
            );
          else pending.push(frame('lobby', lobby(room.snapshot())));
        } else pending.push(message);
        void flush();
      }
      function receive(update: Frame | null, waiting: Frame | null) {
        if (seated && !room.playerIdOf(token)) {
          seated = false;
          pending.length = 0;
          send(frame('lobby', lobby(room.snapshot())));
          return;
        }
        const message = seated ? update : waiting;
        if (message) send(message);
      }

      const disconnect = room.connect(token);
      send(frame('hello', { playerId: room.playerIdOf(token) }));
      send(frame(seated ? 'state' : 'lobby', visibleState(room, token)));
      if (seated) send(frame('details', room.currentDetails()));
      listeners.add(receive);
      const heartbeat = setInterval(() => send({ name: 'ping', data: '' }), 20_000);
      try {
        await ended;
      } finally {
        clearInterval(heartbeat);
        listeners.delete(receive);
        disconnect();
      }
    });
}
