<script setup lang="ts">
import {
  ESTIMATE_CARDS,
  NUDGE,
  THROWABLES,
  TIMER_SECONDS,
  cardPoints,
  voteStats,
  type Decision,
  type Mood,
  type PlayerView,
  type Throwable,
} from '@kanbai/poker-server/protocol';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { AI_WAIT_MS, aiHoldingTheRound } from '../aiWait.js';
import { preloadArt } from '../art/index.js';
import { cardLabel, pointsLabel } from '../cards.js';
import { confetti, floatEmote, throwItem } from '../effects.js';
import { useRoom } from '../room.js';
import { sounds } from '../sounds.js';
import { actionToast, dismissToast, toast } from '../toasts.js';
import ArtImage from './ArtImage.vue';
import PlayerAvatar from './PlayerAvatar.vue';
import PlayingCard from './PlayingCard.vue';
import PokerIcon from './PokerIcon.vue';

const COUNTDOWN_STEP_MS = 200;
const FLIP_STAGGER_MS = 70;
const BOUNCE_MS = 450;

const MOODS: Record<Exclude<Mood, 'normal'>, string> = {
  consensus: 'Consensus!',
  spicy: 'Spicy round! Talk it out.',
  coffee: 'Coffee break?',
  clueless: 'Nobody knows. Dig into it!',
};

const THROW_LABELS: Record<Throwable, string> = {
  tomato: 'Throw a tomato',
  target: 'Throw a dartboard',
  heart: 'Send a heart',
  rocket: 'Launch a rocket',
  roll: 'Throw a toilet roll',
  alarm: 'Nudge: pick a card!',
};

const room = useRoom();
const snapshot = computed(() => room.snapshot.value);
const players = computed(() => snapshot.value?.players ?? []);
const voters = computed(() => players.value.filter((player) => !player.spectator && player.online));
const votedCount = computed(() => voters.value.filter((player) => player.voted).length);
const isMe = (player: PlayerView) => player.id === room.playerId.value;

const countdown = ref<number | null>(null);
const flipped = ref(snapshot.value?.phase === 'revealed');
const stats = computed(() => voteStats(players.value));
const mood = computed(() =>
  stats.value.mood === 'normal' ? null : { name: stats.value.mood, text: MOODS[stats.value.mood] },
);
const deciding = ref(false);
const throwAt = ref<PlayerView | null>(null);
const bouncing = ref(new Set<string>());
const stamped = ref<Decision | null>(null);
const now = ref(Date.now());
let timers: ReturnType<typeof setTimeout>[] = [];

const wide = window.matchMedia('(min-width: 640px)');
const seatSize = ref(wide.matches ? 48 : 36);
const resize = () => (seatSize.value = wide.matches ? 48 : 36);
wide.addEventListener('change', resize);

const table = ref<HTMLElement | null>(null);
const tableCenter = ref<HTMLElement | null>(null);
const width = ref(window.innerWidth);
const compact = computed(() => width.value < 800 || players.value.length > 8);
const menuStyle = ref<Record<string, string>>({});
let observer: ResizeObserver | undefined;
onMounted(() => {
  if (table.value && typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(([entry]) => {
      if (entry) width.value = entry.target.getBoundingClientRect().width;
    });
    observer.observe(table.value);
  }
});
onBeforeUnmount(() => observer?.disconnect());
watch(
  () => snapshot.value?.timerEndsAt,
  (end, _, cleanup) => {
    if (!end) return;
    now.value = Date.now();
    const clock = setInterval(() => (now.value = Date.now()), 250);
    cleanup(() => clearInterval(clock));
  },
  { immediate: true },
);

const timerLeft = computed(() => {
  const endsAt = snapshot.value?.timerEndsAt;
  if (endsAt == null) return null;
  return Math.max(0, Math.ceil((Date.parse(endsAt) - now.value) / 1000));
});
const timerTotal = ref<number>(TIMER_SECONDS[0]);
watch(
  () => snapshot.value?.timerEndsAt,
  (endsAt) => {
    if (endsAt != null) timerTotal.value = Math.round((Date.parse(endsAt) - Date.now()) / 1000);
  },
  { immediate: true },
);
watch(timerLeft, (left, previous) => {
  if (left !== null && left !== previous && left > 0 && left <= 5) sounds.tick();
});

const leaders = computed(() => {
  const best = Math.max(0, ...players.value.map((player) => player.hits));
  return new Set(best === 0 ? [] : players.value.filter((p) => p.hits === best).map((p) => p.id));
});

watch([() => snapshot.value?.phase, () => snapshot.value?.round], ([phase, round], previous) => {
  timers.forEach(clearTimeout);
  timers = [];
  if (phase !== 'revealed') {
    flipped.value = false;
    countdown.value = null;
    return;
  }
  if (previous?.[0] !== 'voting' || previous[1] !== round) {
    countdown.value = null;
    flipped.value = true;
    return;
  }
  [3, 2, 1].forEach((step, index) =>
    timers.push(
      setTimeout(() => {
        countdown.value = step;
        sounds.tick();
      }, index * COUNTDOWN_STEP_MS),
    ),
  );
  timers.push(
    setTimeout(() => {
      countdown.value = null;
      flipped.value = true;
      sounds.flip();
      const settled = Math.min(players.value.length, 9) * FLIP_STAGGER_MS + 350;
      timers.push(setTimeout(celebrate, settled));
    }, 3 * COUNTDOWN_STEP_MS),
  );
});

function celebrate() {
  if (stats.value.mood === 'consensus') {
    sounds.consensus();
    confetti();
  } else if (stats.value.mood === 'spicy') {
    sounds.spicy();
  }
}

watch(
  () => players.value.filter((player) => player.voted).map((player) => player.id),
  (voted, previous) => {
    const fresh = voted.filter((id) => !(previous ?? []).includes(id));
    if (fresh.length === 0) return;
    if (fresh.some((id) => id !== room.playerId.value)) sounds.card();
    bouncing.value = new Set([...bouncing.value, ...fresh]);
    setTimeout(() => {
      bouncing.value = new Set([...bouncing.value].filter((id) => !fresh.includes(id)));
    }, BOUNCE_MS);
  },
);

let lastDecisionAt: string | null | undefined;
watch(
  () => snapshot.value?.decisions[0] ?? null,
  (decision) => {
    if (snapshot.value === null) return;
    const seen = lastDecisionAt;
    lastDecisionAt = decision?.at ?? null;
    if (seen === undefined || decision === null || decision.at === seen) return;
    stamped.value = decision;
    sounds.stamp();
    setTimeout(() => (stamped.value = null), 1_700);
  },
  { immediate: true },
);

const seats = computed(() => {
  const list = [...players.value];
  const mine = list.findIndex(isMe);
  const ordered = mine > 0 ? [...list.slice(mine), ...list.slice(0, mine)] : list;
  return ordered.map((player, index) => {
    const angle = Math.PI / 2 + (index * 2 * Math.PI) / Math.max(ordered.length, 1);
    return {
      player,
      index,
      left: `${String(50 + 44 * Math.cos(angle))}%`,
      top: `${String(50 + 40 * Math.sin(angle))}%`,
      below: Math.sin(angle) > 0.2,
    };
  });
});

const outliers = computed(() => {
  if (!flipped.value) return new Map<string, 'low' | 'high'>();
  return new Map<string, 'low' | 'high'>([
    ...stats.value.lowest.map((player) => [player.id, 'low'] as const),
    ...stats.value.highest.map((player) => [player.id, 'high'] as const),
  ]);
});

const seatOf = (id: string) => document.querySelector(`[data-seat="${id}"]`);
const nameOf = (id: string) => players.value.find((player) => player.id === id)?.name ?? 'Someone';

const stopReactions = room.onReaction((reaction) => {
  sounds.whoosh();
  void throwItem(reaction.item, seatOf(reaction.from), seatOf(reaction.to), () => {
    if (reaction.item === NUDGE) sounds.nudge();
    else sounds.splat();
  });
  if (reaction.item === NUDGE && reaction.to === room.playerId.value) {
    toast(`${nameOf(reaction.from)} says: pick a card!`);
  }
});
const stopEmotes = room.onEmote((emote) => {
  sounds.pop();
  void floatEmote(emote.emote, seatOf(emote.from), tableCenter.value);
});
onMounted(() => preloadArt(['throwables', 'emotes', 'misc']));
const aiWaitKey = (id: string) => `ai-wait-${id}`;
let aiWaitShown: string[] = [];
let aiWaitTimer: ReturnType<typeof setTimeout> | null = null;
function clearAiWait() {
  if (aiWaitTimer !== null) clearTimeout(aiWaitTimer);
  aiWaitTimer = null;
  aiWaitShown.forEach((id) => dismissToast(aiWaitKey(id)));
  aiWaitShown = [];
}
watch(
  () =>
    room.isHost.value
      ? aiHoldingTheRound(snapshot.value)
          .map((player) => player.id)
          .join(' ')
      : '',
  (ids) => {
    clearAiWait();
    if (ids === '') return;
    aiWaitTimer = setTimeout(() => {
      aiWaitTimer = null;
      for (const player of aiHoldingTheRound(snapshot.value)) {
        aiWaitShown.push(player.id);
        actionToast(aiWaitKey(player.id), `Everyone voted but ${player.name} (AI).`, {
          label: `Remove ${player.name}`,
          run: () => void removePlayer(player),
        });
      }
    }, AI_WAIT_MS);
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  clearAiWait();
  stopReactions();
  stopEmotes();
  wide.removeEventListener('change', resize);

  timers.forEach(clearTimeout);
});

const canOpenSeat = (player: PlayerView) =>
  !isMe(player) && (room.playerId.value !== null || room.isHost.value);

function dismissMenu(event: Event) {
  if (event.target instanceof Element && event.target.closest('[data-seat], [data-seat-menu]'))
    return;
  throwAt.value = null;
}
onMounted(() => document.addEventListener('pointerdown', dismissMenu));
onBeforeUnmount(() => document.removeEventListener('pointerdown', dismissMenu));
function pickTarget(player: PlayerView, event: MouseEvent) {
  if (!(event.currentTarget instanceof Element)) return;
  const seat = event.currentTarget.getBoundingClientRect();
  const menuWidth = Math.min(window.innerWidth - 16, room.isHost.value ? 354 : 254);
  const x = Math.max(
    8,
    Math.min(window.innerWidth - menuWidth - 8, seat.left + (seat.width - menuWidth) / 2),
  );
  menuStyle.value =
    window.innerWidth < 640
      ? { left: '8px', right: '8px', bottom: '12px' }
      : {
          left: String(x) + 'px',
          width: String(menuWidth) + 'px',
          top:
            String(seat.bottom + 60 > window.innerHeight ? seat.top - 54 : seat.bottom + 4) + 'px',
        };
  if (!canOpenSeat(player)) return;
  throwAt.value = throwAt.value?.id === player.id ? null : player;
}

async function removePlayer(player: PlayerView) {
  throwAt.value = null;
  if (
    !window.confirm(
      `Remove ${player.name} from the table? This replaces the team link for future joins.`,
    )
  )
    return;
  if ((await room.host((api) => api.kick.$post({ json: { playerId: player.id } }))) !== null) {
    toast(`${player.name} left the table.`);
  }
}

function seatTitle(player: PlayerView): string {
  if (isMe(player)) return 'You';
  if (room.playerId.value === null) return `Remove ${player.name} from the table`;
  return room.isHost.value
    ? `Throw something at ${player.name}, or remove them`
    : `Throw something at ${player.name}`;
}

async function throwAtTarget(item: Throwable) {
  const target = throwAt.value;
  throwAt.value = null;
  if (target !== null) await room.react(target.id, item);
}

function names(list: readonly PlayerView[]): string {
  return list.map((player) => player.name).join(', ');
}

function reveal() {
  const round = snapshot.value?.round;
  if (round !== undefined) void room.host((api) => api.reveal.$post({ json: { round } }));
}

function startTimer(seconds: (typeof TIMER_SECONDS)[number]) {
  const round = snapshot.value?.round;
  if (round !== undefined) void room.host((api) => api.timer.$post({ json: { round, seconds } }));
}

function revote() {
  const round = snapshot.value?.round;
  if (round !== undefined) void room.host((api) => api.revote.$post({ json: { round } }));
}

async function decide(points: number) {
  const task = snapshot.value?.task;
  const round = snapshot.value?.round;
  if (task == null || round === undefined || deciding.value) return;
  deciding.value = true;
  const written = await room.host((api) =>
    api.decide.$post({ json: { points, ref: task.ref, round } }),
  );
  deciding.value = false;
  if (written !== null) toast(`${pointsLabel(points)} SP written to ${task.ref}`, 'success');
}
</script>

<template>
  <section
    ref="table"
    class="relative mx-auto w-full max-w-4xl select-none"
    :class="compact ? 'compact-table felt' : 'oval-table'"
    @keydown.esc="throwAt = null"
  >
    <div v-if="!compact" class="felt absolute inset-[9%_7%] rounded-[50%]" />

    <div
      ref="tableCenter"
      class="table-center flex flex-col items-center justify-center gap-2 text-center text-felt-text [overflow-wrap:anywhere]"
    >
      <p v-if="countdown !== null" :key="countdown" class="count text-7xl font-black text-gold">
        {{ countdown }}
      </p>

      <template v-else>
        <Transition name="fade" mode="out-in">
          <div v-if="snapshot?.task" :key="snapshot.task.ref" class="flex flex-col items-center">
            <a
              :href="snapshot.task.url"
              target="_blank"
              rel="noopener"
              class="font-mono text-xs text-felt-muted hover:underline"
            >
              {{ snapshot.task.ref }} <span class="sr-only">(new tab)</span>
            </a>
            <p class="line-clamp-2 max-w-md text-base font-semibold sm:text-lg">
              {{ snapshot.task.title }}
            </p>
          </div>
          <p v-else key="free" class="text-base font-semibold sm:text-lg">
            <template v-if="room.isHost.value">
              Pick a task in the panel <PokerIcon name="next" class="max-lg:rotate-90" />
            </template>
            <template v-else>Free round</template>
          </p>
        </Transition>

        <template v-if="!flipped">
          <div
            v-if="timerLeft !== null"
            role="timer"
            :aria-label="`Cards turn over in ${String(timerLeft)} seconds`"
            class="relative h-14 w-14"
          >
            <svg viewBox="0 0 36 36" class="h-full w-full -rotate-90">
              <circle
                cx="18"
                cy="18"
                r="15.5"
                fill="none"
                stroke="currentColor"
                stroke-opacity="0.2"
                stroke-width="3"
              />
              <circle
                cx="18"
                cy="18"
                r="15.5"
                fill="none"
                stroke="var(--color-gold)"
                stroke-width="3"
                stroke-linecap="round"
                :stroke-dasharray="97.4"
                :stroke-dashoffset="97.4 * (1 - timerLeft / Math.max(timerTotal, 1))"
                class="transition-[stroke-dashoffset] duration-300"
              />
            </svg>
            <span
              :key="timerLeft <= 5 ? timerLeft : 'calm'"
              class="absolute inset-0 flex items-center justify-center font-bold"
              :class="timerLeft <= 5 ? 'pop-in text-gold' : ''"
            >
              {{ timerLeft }}
            </span>
          </div>
          <p class="text-sm text-felt-muted">
            {{ votedCount }} / {{ voters.length }} voted
            <span v-if="snapshot?.autoReveal" class="opacity-80">· auto-reveal</span>
          </p>
          <div
            v-if="room.isHost.value"
            class="mt-1 flex flex-wrap justify-center items-center gap-2"
          >
            <button
              type="button"
              :disabled="votedCount === 0"
              class="inline-flex items-center gap-1.5 cursor-pointer rounded-full bg-gold px-5 py-1.5 font-bold text-card-text shadow transition enabled:hover:scale-105 enabled:active:scale-95 disabled:cursor-not-allowed disabled:opacity-50"
              :class="votedCount > 0 && votedCount === voters.length ? 'pulse-ring' : ''"
              @click="reveal"
            >
              <PokerIcon name="reveal" :size="18" /> Reveal
            </button>
            <template v-if="timerLeft === null">
              <button
                v-for="seconds in TIMER_SECONDS"
                :key="seconds"
                type="button"
                class="cursor-pointer rounded-full bg-felt-text/15 px-2.5 py-1 text-xs font-semibold text-felt-text transition hover:bg-felt-text/25"
                :title="`Reveal in ${String(seconds)} seconds`"
                @click="startTimer(seconds)"
              >
                {{ seconds }}s
              </button>
            </template>
          </div>
        </template>

        <template v-else>
          <p
            v-if="mood"
            :data-mood="mood.name"
            class="flex items-center justify-center gap-2 text-lg leading-tight font-black text-gold sm:text-2xl"
          >
            <ArtImage class="mood-badge" kind="moods" :name="mood.name" :size="40" decorative />
            <span class="pop-in">{{ mood.text }}</span>
          </p>
          <p v-if="stats.average !== null" class="text-sm">
            avg <strong class="text-lg">{{ stats.average }}</strong> · median
            <strong class="text-lg">{{ stats.median }}</strong>
          </p>
          <p
            v-if="stats.lowest.length > 0 && stats.highest.length > 0"
            class="flex max-w-md flex-wrap items-center justify-center gap-1 text-xs text-felt-muted"
          >
            <ArtImage kind="misc" name="low" :size="14" />
            {{ names(stats.lowest) }}
            <span class="opacity-70">vs</span>
            <ArtImage kind="misc" name="high" :size="14" />
            {{ names(stats.highest) }}
          </p>

          <div v-if="room.isHost.value" class="mt-1 flex flex-col items-center gap-1.5">
            <template v-if="snapshot?.task">
              <p class="text-[11px] font-semibold tracking-wide text-felt-muted uppercase">
                Final decision
              </p>
              <div class="flex max-w-full flex-wrap justify-center gap-1">
                <button
                  v-for="card in ESTIMATE_CARDS"
                  :key="card"
                  type="button"
                  :disabled="deciding"
                  class="min-w-9 cursor-pointer rounded-md px-2 py-1 text-sm font-bold shadow transition enabled:hover:-translate-y-1 enabled:hover:rotate-2 enabled:active:scale-90 disabled:opacity-50"
                  :class="
                    cardPoints(card) === stats.suggestion
                      ? 'pulse-ring bg-gold text-card-text ring-2 ring-card'
                      : 'bg-card text-card-text'
                  "
                  :title="`Write ${cardLabel(card)} SP to ${snapshot.task.ref}`"
                  @click="decide(cardPoints(card) ?? 0)"
                >
                  {{ cardLabel(card) }}
                </button>
              </div>
            </template>
            <button
              type="button"
              class="cursor-pointer text-xs font-medium text-felt-text underline underline-offset-2"
              @click="revote"
            >
              Revote
            </button>
          </div>
          <p v-else-if="snapshot?.task" class="thinking text-xs text-felt-muted">
            The facilitator decides<span>.</span><span>.</span><span>.</span>
          </p>
        </template>
      </template>
    </div>

    <div
      v-if="stamped"
      role="status"
      class="pointer-events-none absolute inset-0 z-30 flex items-center justify-center"
    >
      <div
        class="stamp rounded-2xl border-4 border-gold bg-card px-6 py-3 text-center text-card-text shadow-popover"
      >
        <p class="text-4xl font-black">{{ pointsLabel(stamped.points) }} SP</p>
        <p class="font-mono text-xs">{{ stamped.task.ref }} <PokerIcon name="check" /></p>
      </div>
    </div>

    <div
      v-for="seat in seats"
      :key="seat.player.id"
      class="seat flex min-w-0 items-center gap-1.5"
      :class="
        compact
          ? 'flex-col-reverse justify-end'
          : [
              'absolute -translate-x-1/2 -translate-y-1/2',
              seat.below ? 'flex-col-reverse' : 'flex-col',
            ]
      "
      :style="compact ? undefined : { left: seat.left, top: seat.top }"
    >
      <div v-if="seat.player.spectator" class="flex h-12 w-9 items-center justify-center">
        <ArtImage kind="emotes" name="eyes" :size="28" label="Just watching" />
      </div>
      <div v-else class="relative">
        <PlayingCard
          :card="seat.player.card"
          :voted="seat.player.voted"
          :flipped="flipped"
          :flip-delay="Math.min(seat.index, 8) * FLIP_STAGGER_MS"
          :glow="flipped && stats.consensus && seat.player.card !== null"
        />
        <span
          v-if="!flipped && !seat.player.voted && seat.player.online"
          class="thinking absolute inset-0 flex items-center justify-center text-lg font-black text-text-muted"
          aria-label="Thinking"
        >
          <span>·</span><span>·</span><span>·</span>
        </span>
      </div>
      <button
        type="button"
        :data-seat="seat.player.id"
        class="pop-in relative flex max-w-full flex-col items-center rounded-card px-1.5 py-0.5 transition-[transform,opacity,filter] duration-200"
        :class="[
          seat.player.online ? '' : 'opacity-40 grayscale',
          canOpenSeat(seat.player) ? 'cursor-pointer hover:scale-110' : 'cursor-default',
        ]"
        :title="seatTitle(seat.player)"
        @click="pickTarget(seat.player, $event)"
      >
        <span class="relative block" :class="bouncing.has(seat.player.id) ? 'bounce' : ''">
          <PlayerAvatar :avatar="seat.player.avatar" :size="seatSize" :mine="isMe(seat.player)" />
          <span
            v-if="seat.player.ai"
            class="ai-badge absolute -top-1 -left-2 shadow-sm"
            title="An AI agent: it explains its card once the cards are revealed"
            >AI</span
          >
          <span
            v-if="leaders.has(seat.player.id)"
            class="crown absolute -top-4 left-1/2 -ml-[11px]"
            :title="`Sharpshooter: ${String(seat.player.hits)} on target`"
          >
            <ArtImage kind="misc" name="crown" :size="22" label="Sharpshooter" />
          </span>
          <span
            v-if="outliers.get(seat.player.id)"
            class="pop-in absolute -right-2 -bottom-0.5 rounded-full bg-surface p-0.5 shadow-sm"
            :title="outliers.get(seat.player.id) === 'high' ? 'Highest' : 'Lowest'"
          >
            <ArtImage
              kind="misc"
              :name="outliers.get(seat.player.id) === 'high' ? 'high' : 'low'"
              :size="13"
            />
          </span>
        </span>
        <span
          class="mt-1 w-fit max-w-full truncate rounded-full bg-surface/90 px-1.5 text-xs font-medium shadow-sm"
          :class="isMe(seat.player) ? 'font-semibold text-accent-text' : 'text-text'"
        >
          {{ seat.player.name }}
        </span>
      </button>
    </div>
    <div
      v-if="throwAt && players.some((p) => p.id === throwAt?.id)"
      data-seat-menu
      :style="menuStyle"
      class="pop-in fixed z-50 flex flex-wrap justify-center items-center gap-1 rounded-2xl border border-border bg-surface p-1 shadow-popover"
      role="group"
      :aria-label="seatTitle(throwAt)"
    >
      <template v-if="room.playerId.value !== null">
        <button
          v-for="item in THROWABLES"
          :key="item"
          type="button"
          :data-throw="item"
          class="icon-button h-9 w-9"
          :title="THROW_LABELS[item]"
          :aria-label="THROW_LABELS[item]"
          @click="throwAtTarget(item)"
        >
          <ArtImage kind="throwables" :name="item" :size="26" decorative />
        </button>
      </template>
      <template v-if="room.isHost.value">
        <span
          v-if="room.playerId.value !== null"
          class="mx-0.5 h-6 w-px bg-border"
          aria-hidden="true"
        />
        <button
          type="button"
          data-remove-player
          class="h-9 cursor-pointer rounded-full px-3 text-xs font-semibold whitespace-nowrap text-danger-text hover:bg-danger-soft"
          :title="`Remove ${throwAt.name} from the table`"
          @click="removePlayer(throwAt)"
        >
          Remove
        </button>
      </template>
    </div>
  </section>
</template>

<style scoped>
.oval-table {
  display: grid;
  place-items: center;
  min-height: 34rem;
  padding: 9rem 22%;
}
.oval-table .table-center {
  position: relative;
  width: 100%;
  min-width: 0;
}
.oval-table .seat {
  width: 6.5rem;
}
.compact-table {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(4.6rem, 1fr));
  gap: 1rem 0.25rem;
  padding: 1rem 0.5rem;
  border-width: 6px;
  border-radius: 1.5rem;
}
.compact-table .table-center {
  grid-column: 1/-1;
  min-width: 0;
}
.compact-table .seat {
  padding-top: 0.5rem;
}
.compact-table .thinking {
  color: var(--color-felt-muted);
}
</style>
