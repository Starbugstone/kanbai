<script setup lang="ts">
import { AVATARS, type Card } from '@kanbai/poker-server/protocol';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import AiReasons from './components/AiReasons.vue';
import ArtImage from './components/ArtImage.vue';
import CardHand from './components/CardHand.vue';
import JoinScreen from './components/JoinScreen.vue';
import PlayerAvatar from './components/PlayerAvatar.vue';
import PokerTable from './components/PokerTable.vue';
import SidePanel from './components/SidePanel.vue';
import { flyCard } from './effects.js';
import { useRoom } from './room.js';
import { muted, sounds } from './sounds.js';
import { toasts } from './toasts.js';

const room = useRoom();
const snapshot = computed(() => room.snapshot.value);
const me = computed(() => room.me.value);
const joined = computed(() => room.token.value !== null);
const profileOpen = ref(false);

onMounted(() => room.start());
onBeforeUnmount(() => room.stop());

function cycleAvatar() {
  const current = AVATARS.findIndex((avatar) => avatar === me.value?.avatar);
  void room.updateProfile({ avatar: AVATARS[(current + 1) % AVATARS.length] ?? AVATARS[0] });
}

function play(card: Card | null) {
  if (card !== null) {
    flyCard(
      document.querySelector(`[data-card="${card}"]`),
      document.querySelector(`[data-seat="${room.playerId.value ?? ''}"]`),
    );
    sounds.card();
  }
  void room.vote(card);
}

function rename(event: Event) {
  const name = (event.target as HTMLInputElement).value.trim();
  if (name !== '' && name !== me.value?.name) void room.updateProfile({ name });
  profileOpen.value = false;
}
</script>

<template>
  <JoinScreen v-if="!joined" />

  <div v-else class="flex min-h-screen flex-col">
    <header class="flex items-center gap-3 border-b border-border bg-surface px-4 py-2">
      <p class="flex items-center gap-1.5 text-base font-semibold">
        <ArtImage kind="misc" name="chip" :size="24" decorative />
        KanbAI Poker
      </p>
      <p
        v-if="snapshot?.name"
        class="hidden truncate text-sm text-text-secondary sm:block"
        :title="snapshot.name"
      >
        {{ snapshot.name }}
      </p>
      <span
        v-if="room.connection.value !== 'live'"
        class="rounded-full bg-warning-soft px-2 py-0.5 text-xs text-warning-text"
      >
        {{ room.connection.value === 'lost' ? 'Reconnecting…' : 'Connecting…' }}
      </span>
      <div class="ml-auto flex items-center gap-2">
        <button
          type="button"
          class="icon-button h-7 w-7 text-text-secondary"
          :title="muted ? 'Sounds off' : 'Sounds on'"
          :aria-label="muted ? 'Sounds off' : 'Sounds on'"
          :aria-pressed="!muted"
          @click="muted = !muted"
        >
          <svg
            viewBox="0 0 24 24"
            class="h-[18px] w-[18px]"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M4 9.5h3.5L12 6v12l-4.5-3.5H4z" fill="currentColor" />
            <path v-if="muted" d="M16 9.5l5 5m0-5l-5 5" />
            <path v-else d="M15.5 9a4.5 4.5 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11" />
          </svg>
        </button>
        <label
          v-if="me"
          class="flex cursor-pointer items-center gap-1.5 text-xs text-text-secondary"
          title="Watch without voting"
        >
          <input
            type="checkbox"
            class="accent-accent"
            :checked="me.spectator"
            @change="room.updateProfile({ spectator: ($event.target as HTMLInputElement).checked })"
          />
          Just watching
        </label>
        <button
          v-if="me"
          type="button"
          class="cursor-pointer rounded-full transition-transform duration-150 hover:scale-110 active:scale-95"
          title="Change your seat buddy"
          aria-label="Change your seat buddy"
          @click="cycleAvatar"
        >
          <PlayerAvatar :key="me.avatar" class="pop-in" :avatar="me.avatar" :size="28" />
        </button>
        <input
          v-if="me && profileOpen"
          :value="me.name"
          maxlength="24"
          class="w-28 rounded-control border border-border-strong bg-surface px-2 py-0.5 text-sm outline-none focus:border-accent"
          @keydown.enter="rename"
          @blur="rename"
        />
        <button
          v-else-if="me"
          type="button"
          class="cursor-pointer text-sm font-medium hover:underline"
          title="Rename yourself"
          @click="profileOpen = true"
        >
          {{ me.name }}
        </button>
        <button
          type="button"
          class="cursor-pointer rounded-control px-2 py-0.5 text-xs text-text-secondary hover:bg-surface-hover"
          @click="room.leave()"
        >
          Leave
        </button>
      </div>
    </header>

    <main
      class="mx-auto grid w-full max-w-7xl flex-1 items-start gap-4 p-3 sm:p-4 lg:grid-cols-[1fr_380px]"
    >
      <div class="flex min-w-0 flex-col gap-3">
        <PokerTable />
        <!-- The bottom seat's card hangs below the table: keep the panel clear of it. -->
        <AiReasons class="mx-auto mt-8 w-full max-w-4xl" />
      </div>
      <SidePanel class="lg:sticky lg:top-4" />
    </main>

    <CardHand
      v-if="me && !me.spectator"
      class="sticky bottom-0"
      :selected="room.myCard.value"
      :locked="snapshot?.phase === 'revealed'"
      @play="play"
      @emote="room.emote"
    />
  </div>

  <TransitionGroup
    tag="div"
    name="toast"
    class="pointer-events-none fixed top-3 left-1/2 z-50 flex -translate-x-1/2 flex-col items-center gap-2"
  >
    <p
      v-for="item in toasts"
      :key="item.id"
      class="flex items-center gap-3 rounded-full px-4 py-1.5 text-sm font-medium shadow-popover"
      :class="{
        'bg-surface text-text': item.kind === 'info',
        'bg-success-soft text-success-text': item.kind === 'success',
        'bg-danger-soft text-danger-text': item.kind === 'error',
        'pointer-events-auto border border-border pr-1.5': item.action,
      }"
      :role="item.action ? 'alert' : undefined"
    >
      {{ item.message }}
      <button
        v-if="item.action"
        type="button"
        class="cursor-pointer rounded-full bg-danger-soft px-3 py-0.5 text-xs font-semibold text-danger-text hover:brightness-95"
        @click="item.action.run()"
      >
        {{ item.action.label }}
      </button>
    </p>
  </TransitionGroup>
</template>
