import {
  EMOTES,
  THROWABLES,
  detailsStateSchema,
  lobbySchema,
  playerViewSchema,
  roomSnapshotSchema,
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

const SCHEMAS: { readonly [K in ServerEventName]: z.ZodType<ServerEvents[K]> } = {
  hello: z.object({ playerId: z.string().nullable() }),
  lobby: lobbySchema,
  state: roomSnapshotSchema,
  player: playerViewSchema,
  details: detailsStateSchema.nullable(),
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
