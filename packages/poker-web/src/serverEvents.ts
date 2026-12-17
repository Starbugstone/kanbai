import {
  DECK,
  EMOTES,
  THROWABLES,
  type DetailsState,
  type Emote,
  type Lobby,
  type PlayerView,
  type Reaction,
  type RoomSnapshot,
} from '@kanbai/poker-server/protocol';
import { z } from 'zod';

export interface ServerEvents {
  readonly hello: { readonly playerId: string | null };
  readonly lobby: Lobby;
  readonly state: RoomSnapshot;
  readonly player: PlayerView;
  readonly details: DetailsState | null;
  readonly reaction: Reaction;
  readonly emote: Emote;
}

export type ServerEventName = keyof ServerEvents;

const task = z.object({
  ref: z.string(),
  host: z.string(),
  path: z.string(),
  number: z.number(),
  title: z.string(),
  url: z.string(),
  type: z.string().nullable(),
  priority: z.string(),
  estimate: z.number().nullable(),
  missingStoryPoints: z.boolean(),
});

const player = z.object({
  id: z.string(),
  name: z.string(),
  avatar: z.string(),
  online: z.boolean(),
  spectator: z.boolean(),
  voted: z.boolean(),
  card: z.enum(DECK).nullable(),
  hits: z.number(),
  ai: z.boolean(),
  reason: z.string().nullable(),
});

const details = task.extend({
  status: z.string(),
  assignee: z.object({ login: z.string(), name: z.string().nullable() }).nullable(),
  description: z.string(),
  definitionOfDone: z.string().nullable(),
  uploadsUrl: z.string().nullable(),
  types: z.array(z.string()),
});

const SCHEMAS: { readonly [K in ServerEventName]: z.ZodType<ServerEvents[K]> } = {
  hello: z.object({ playerId: z.string().nullable() }),
  lobby: z.object({ open: z.boolean(), name: z.string().nullable(), playerCount: z.number() }),
  state: z.object({
    open: z.boolean(),
    name: z.string().nullable(),
    phase: z.enum(['voting', 'revealed']),
    round: z.number(),
    autoReveal: z.boolean(),
    task: task.nullable(),
    players: z.array(player),
    decisions: z.array(z.object({ task, points: z.number(), at: z.string() })),
    decisionCount: z.number(),
    queueVersion: z.number(),
    timerEndsAt: z.string().nullable(),
  }),
  player,
  details: z
    .object({
      ref: z.string(),
      details: details.nullable(),
      loading: z.boolean(),
      error: z.string().nullable(),
    })
    .nullable(),
  reaction: z.object({
    id: z.number(),
    from: z.string(),
    to: z.string(),
    item: z.enum(THROWABLES),
  }),
  emote: z.object({ id: z.number(), from: z.string(), emote: z.enum(EMOTES) }),
};

export function readEvent<K extends ServerEventName>(
  name: K,
  data: string,
): { readonly value: ServerEvents[K] } | null {
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    return null;
  }
  const parsed = SCHEMAS[name].safeParse(value);
  return parsed.success ? { value: parsed.data } : null;
}
