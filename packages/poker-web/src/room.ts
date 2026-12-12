import type {
  Card,
  DetailsState,
  Emote,
  JoinResponse,
  Lobby,
  TaskSummary,
  PlayerView,
  Reaction,
  RoomSnapshot,
} from '@kanbai/poker-server/protocol';
import { computed, inject, ref, watch, type App, type InjectionKey } from 'vue';
import { api, ApiError } from './api.js';
import { toast, toastError } from './toasts.js';

const STORAGE = {
  token: 'kanbai-poker:token',
  name: 'kanbai-poker:name',
  avatar: 'kanbai-poker:avatar',
  host: 'kanbai-poker:host',
} as const;

function stored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function store(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Private windows may refuse storage: the room still works, it just forgets on reload.
  }
}

export function createRoom() {
  const snapshot = ref<RoomSnapshot | null>(null);
  const playerId = ref<string | null>(null);
  const fragment = new URLSearchParams(location.hash.slice(1));
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  store(STORAGE.token, null);
  store(STORAGE.host, null);
  const lobby = ref<Lobby | null>(null);
  const isHost = ref(false);
  let invite = fragment.get('invite');
  let voteSequence = 0;
  let stopped = false;
  const connection = ref<'connecting' | 'live' | 'lost'>('connecting');
  const myCard = ref<Card | null>(null);
  const details = ref<DetailsState | null>(null);
  const reactionListeners = new Set<(reaction: Reaction) => void>();
  const emoteListeners = new Set<(emote: Emote) => void>();
  let events: EventSource | null = null;
  // True while this browser leaves by itself: a seat removed otherwise was the facilitator's doing.
  let leaving = false;

  const me = computed<PlayerView | null>(
    () => snapshot.value?.players.find((player) => player.id === playerId.value) ?? null,
  );
  watch(
    () => snapshot.value?.queueVersion,
    async (version, _, onCleanup) => {
      if (!isHost.value || version === undefined) return;
      let active = true;
      onCleanup(() => {
        active = false;
      });
      const answer = await host<{ queue: TaskSummary[] }>('GET', 'queue');
      if (active && answer && snapshot.value)
        snapshot.value = { ...snapshot.value, queue: answer.queue };
    },
  );
  watch(
    () => [snapshot.value?.round, me.value?.voted] as const,
    ([round, voted], previous) => {
      if (round !== previous?.[0] || (previous[1] === true && voted === false)) myCard.value = null;
    },
  );

  function connect(): void {
    events?.close();
    connection.value = 'connecting';
    const source = new EventSource('/api/events');
    events = source;
    source.addEventListener('open', () => (connection.value = 'live'));
    source.addEventListener('error', () => (connection.value = 'lost'));
    source.addEventListener('hello', (event) => {
      const hello = JSON.parse((event as MessageEvent<string>).data) as { playerId: string | null };
      playerId.value = hello.playerId;
    });
    source.addEventListener('lobby', (event) => {
      const next = JSON.parse((event as MessageEvent<string>).data) as Lobby;
      if (snapshot.value) {
        toast(
          !next.open
            ? 'The facilitator ended the session.'
            : leaving
              ? 'You left the table.'
              : 'The facilitator removed you from the table.',
        );
        if (!next.open) {
          invite = null;
          isHost.value = false;
        }
      }
      lobby.value = next;
      playerId.value = null;
      snapshot.value = null;
      details.value = null;
    });
    source.addEventListener('player', (event) => {
      const player = JSON.parse((event as MessageEvent<string>).data) as PlayerView;
      const current = snapshot.value;
      if (current)
        snapshot.value = {
          ...current,
          players: current.players.map((p) => (p.id === player.id ? player : p)),
        };
    });
    source.addEventListener('state', (event) => {
      const next = JSON.parse((event as MessageEvent<string>).data) as RoomSnapshot;
      snapshot.value = { ...next, queue: snapshot.value?.queue ?? [] };
      connection.value = 'live';
    });
    source.addEventListener('details', (event) => {
      details.value = JSON.parse((event as MessageEvent<string>).data) as DetailsState | null;
    });
    source.addEventListener('reaction', (event) => {
      const reaction = JSON.parse((event as MessageEvent<string>).data) as Reaction;
      for (const listener of reactionListeners) listener(reaction);
    });
    source.addEventListener('emote', (event) => {
      const emote = JSON.parse((event as MessageEvent<string>).data) as Emote;
      for (const listener of emoteListeners) listener(emote);
    });
  }

  async function start() {
    try {
      const ticket = fragment.get('launch');
      fragment.delete('launch');
      if (ticket) await api('POST', '/api/launch', { body: { ticket } });
      const session = await api<{ host: boolean }>('GET', '/api/host/session');
      isHost.value = session.host;
    } catch (error) {
      toastError(error);
    } finally {
      if (!stopped) connect();
    }
  }

  async function teamLink(rotate = false) {
    const answer = rotate
      ? await host<{ teamUrl: string }>('POST', 'rotate')
      : await host<{ teamUrl: string }>('GET', 'info');
    return answer?.teamUrl ?? null;
  }

  async function copyTeamLink(rotate = false) {
    if (rotate && !window.confirm('Replace the invitation? Existing players keep their seats.'))
      return;
    const link = await teamLink(rotate);
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      toast('Team link copied.', 'success');
    } catch {
      window.prompt('Copy the team link', link);
    }
  }

  async function join(name: string, avatar: string): Promise<void> {
    if (isHost.value) {
      const link = await teamLink();
      if (!link) return;
      invite = new URLSearchParams(new URL(link).hash.slice(1)).get('invite');
    }
    const joined = await api<JoinResponse>('POST', '/api/join', {
      body: { name, avatar, invite: invite ?? '' },
    });
    store(STORAGE.name, name);
    store(STORAGE.avatar, avatar);
    playerId.value = joined.playerId;
    connect();
  }

  async function leave(): Promise<void> {
    leaving = true;
    try {
      if (isHost.value) {
        await api('POST', '/api/host/logout');
        isHost.value = false;
        invite = null;
      }
      await api('POST', '/api/leave');
      playerId.value = null;
      snapshot.value = null;
      details.value = null;
      connect();
    } catch (error) {
      toastError(error);
    } finally {
      leaving = false;
    }
  }

  async function vote(card: Card | null): Promise<void> {
    const round = snapshot.value?.round;
    if (round === undefined) return;
    const sequence = ++voteSequence;
    const previous = myCard.value;
    myCard.value = card;
    try {
      await api('POST', '/api/vote', { body: { card, round } });
    } catch (error) {
      if (sequence !== voteSequence || snapshot.value?.round !== round) return;
      myCard.value = previous;
      toastError(error);
    }
  }

  async function updateProfile(profile: { name?: string; avatar?: string; spectator?: boolean }) {
    if (profile.name !== undefined) store(STORAGE.name, profile.name);
    if (profile.avatar !== undefined) store(STORAGE.avatar, profile.avatar);
    await api('POST', '/api/profile', { body: profile }).catch(toastError);
  }

  async function openRoom(roomName: string, name: string, avatar: string): Promise<void> {
    await api('POST', '/api/host/open', { body: { name: roomName } });
    await join(name, avatar);
  }

  async function emote(emoji: string): Promise<void> {
    await api('POST', '/api/emote', { body: { emoji } }).catch(toastError);
  }

  async function react(to: string, emoji: string): Promise<void> {
    await api('POST', '/api/react', { body: { to, emoji } }).catch(toastError);
  }

  /** A facilitator call; refusals become a toast and resolve to null. */
  async function host<T = void>(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
  ): Promise<T | null> {
    try {
      return await api<T>(method, `/api/host/${path}`, {
        ...(body === undefined ? (method === 'POST' ? { body: {} } : {}) : { body }),
      });
    } catch (error) {
      if (error instanceof ApiError && error.code === 'not-host') isHost.value = false;
      toastError(error);
      return null;
    }
  }

  function onReaction(listener: (reaction: Reaction) => void): () => void {
    reactionListeners.add(listener);
    return () => reactionListeners.delete(listener);
  }

  function onEmote(listener: (emote: Emote) => void): () => void {
    emoteListeners.add(listener);
    return () => emoteListeners.delete(listener);
  }

  return {
    snapshot,
    details,
    playerId,
    lobby,
    copyTeamLink,
    me,
    myCard,
    connection,
    isHost,
    get savedName() {
      return stored(STORAGE.name) ?? '';
    },
    get savedAvatar() {
      return stored(STORAGE.avatar);
    },
    start,
    stop() {
      stopped = true;
      events?.close();
    },
    join,
    openRoom,
    leave,
    vote,
    updateProfile,
    react,
    emote,
    host,
    onReaction,
    onEmote,
  };
}

export type RoomStore = ReturnType<typeof createRoom>;

const ROOM: InjectionKey<RoomStore> = Symbol('room');

export function provideRoom(app: App, room: RoomStore): void {
  app.provide(ROOM, room);
}

export function useRoom(): RoomStore {
  const room = inject(ROOM);
  if (room === undefined) throw new Error('useRoom needs provideRoom.');
  return room;
}
