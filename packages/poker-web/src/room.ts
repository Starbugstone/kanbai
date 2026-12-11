import type {
  Card,
  DetailsState,
  Emote,
  JoinResponse,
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

/** Takes the facilitator key out of the link (`#host=<key>`), so it does not linger in the URL. */
function hostKeyFromLink(): string | null {
  const match = /^#host=([\w-]+)$/.exec(window.location.hash);
  if (match?.[1] === undefined) return null;
  history.replaceState(null, '', window.location.pathname + window.location.search);
  return match[1];
}

export function createRoom() {
  const snapshot = ref<RoomSnapshot | null>(null);
  const playerId = ref<string | null>(null);
  const token = ref<string | null>(stored(STORAGE.token));
  const hostKey = ref<string | null>(hostKeyFromLink() ?? stored(STORAGE.host));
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
  const credentials = () => ({ player: token.value, host: hostKey.value });

  watch(token, (value) => store(STORAGE.token, value));
  watch(hostKey, (value) => store(STORAGE.host, value), { immediate: true });
  watch(
    () => [snapshot.value?.round, me.value?.voted] as const,
    ([round, voted], previous) => {
      if (round !== previous?.[0] || (previous[1] === true && voted === false)) myCard.value = null;
    },
  );

  function connect(): void {
    events?.close();
    connection.value = 'connecting';
    const query = token.value === null ? '' : `?token=${encodeURIComponent(token.value)}`;
    const source = new EventSource(`/api/events${query}`);
    events = source;
    source.addEventListener('open', () => (connection.value = 'live'));
    source.addEventListener('error', () => (connection.value = 'lost'));
    source.addEventListener('hello', (event) => {
      const hello = JSON.parse((event as MessageEvent<string>).data) as { playerId: string | null };
      playerId.value = hello.playerId;
      if (hello.playerId === null && token.value !== null) {
        // The room was closed or restarted since this browser joined: join again.
        token.value = null;
      }
    });
    source.addEventListener('state', (event) => {
      const next = JSON.parse((event as MessageEvent<string>).data) as RoomSnapshot;
      snapshot.value = next;
      connection.value = 'live';
      if (token.value !== null && !next.players.some((player) => player.id === playerId.value)) {
        token.value = null;
        playerId.value = null;
        toast(
          !next.open
            ? 'The facilitator ended the session.'
            : leaving
              ? 'You left the table.'
              : 'The facilitator removed you from the table.',
        );
      }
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

  async function checkHost(): Promise<void> {
    if (hostKey.value === null) return;
    try {
      await api('GET', '/api/host/check', { credentials: credentials() });
    } catch (error) {
      if (error instanceof ApiError && error.code === 'not-host') {
        hostKey.value = null;
        toast('That facilitator link is from an older session.', 'error');
      }
    }
  }

  async function join(name: string, avatar: string): Promise<void> {
    const joined = await api<JoinResponse>('POST', '/api/join', { body: { name, avatar } });
    store(STORAGE.name, name);
    store(STORAGE.avatar, avatar);
    token.value = joined.token;
    playerId.value = joined.playerId;
    connect();
  }

  async function leave(): Promise<void> {
    leaving = true;
    await api('POST', '/api/leave', { credentials: credentials() }).catch(() => undefined);
    leaving = false;
    token.value = null;
    playerId.value = null;
    connect();
  }

  async function vote(card: Card | null): Promise<void> {
    const previous = myCard.value;
    myCard.value = card;
    try {
      await api('POST', '/api/vote', { body: { card }, credentials: credentials() });
    } catch (error) {
      myCard.value = previous;
      toastError(error);
    }
  }

  async function updateProfile(profile: { name?: string; avatar?: string; spectator?: boolean }) {
    if (profile.name !== undefined) store(STORAGE.name, profile.name);
    if (profile.avatar !== undefined) store(STORAGE.avatar, profile.avatar);
    await api('POST', '/api/profile', { body: profile, credentials: credentials() }).catch(
      toastError,
    );
  }

  async function openRoom(roomName: string, name: string, avatar: string): Promise<void> {
    await api('POST', '/api/host/open', { body: { name: roomName }, credentials: credentials() });
    await join(name, avatar);
  }

  async function emote(emoji: string): Promise<void> {
    await api('POST', '/api/emote', { body: { emoji }, credentials: credentials() }).catch(
      toastError,
    );
  }

  async function react(to: string, emoji: string): Promise<void> {
    await api('POST', '/api/react', { body: { to, emoji }, credentials: credentials() }).catch(
      toastError,
    );
  }

  /** A facilitator call; refusals become a toast and resolve to null. */
  async function host<T = void>(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
  ): Promise<T | null> {
    try {
      return await api<T>(method, `/api/host/${path}`, {
        credentials: credentials(),
        ...(body === undefined ? (method === 'POST' ? { body: {} } : {}) : { body }),
      });
    } catch (error) {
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
    token,
    me,
    myCard,
    connection,
    isHost: computed(() => hostKey.value !== null),
    get savedName() {
      return stored(STORAGE.name) ?? '';
    },
    get savedAvatar() {
      return stored(STORAGE.avatar);
    },
    start() {
      connect();
      void checkHost();
    },
    stop() {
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
