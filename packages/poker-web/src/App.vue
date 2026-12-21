<script setup lang="ts">
import { AVATARS, MAX_NAME_LENGTH, type Card } from '@kanbai/poker-server/protocol';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef } from 'vue';
import AiReasons from './components/AiReasons.vue';
import ArtImage from './components/ArtImage.vue';
import CardHand from './components/CardHand.vue';
import JoinScreen from './components/JoinScreen.vue';
import PlayerAvatar from './components/PlayerAvatar.vue';
import PokerIcon from './components/PokerIcon.vue';
import PokerTable from './components/PokerTable.vue';
import SidePanel from './components/SidePanel.vue';
import { flyCard } from './effects.js';
import { interactionsNote } from './interactions.js';
import { useRoom } from './room.js';
import { muted, sounds } from './sounds.js';
import { dismissToast, toasts } from './toasts.js';

const room = useRoom();
const snapshot = computed(() => room.snapshot.value);
const me = computed(() => room.me.value);
const joined = computed(() => me.value !== null);
const profileOpen = ref(false);
const nameInput = useTemplateRef<HTMLInputElement>('nameInput');
const nameButton = useTemplateRef<HTMLButtonElement>('nameButton');
const lasting = computed(() => toasts.value.filter((item) => item.key !== undefined));
const passing = computed(() => toasts.value.filter((item) => item.key === undefined));

onMounted(() => void room.start());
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

async function startRenaming() {
  profileOpen.value = true;
  await nextTick();
  nameInput.value?.focus();
  nameInput.value?.select();
}

async function stopRenaming(keep: boolean, refocus: boolean) {
  if (!profileOpen.value) return;
  const name = nameInput.value?.value.trim() ?? '';
  profileOpen.value = false;
  if (keep && name !== '' && name !== me.value?.name) void room.updateProfile({ name });
  if (!refocus) return;
  await nextTick();
  nameButton.value?.focus();
}
</script>

<template>
  <JoinScreen v-if="!joined" />

  <div v-else class="flex min-h-screen flex-col">
    <header class="flex flex-wrap items-center gap-3 border-b border-border bg-surface px-4 py-2">
      <p class="flex items-center gap-1.5 text-base font-semibold">
        <ArtImage kind="misc" name="chip" :size="30" decorative />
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
      <div class="ml-auto flex flex-wrap items-center gap-2">
        <button
          type="button"
          class="icon-button h-7 w-7 text-text-secondary"
          :title="muted ? 'Sounds off' : 'Sounds on'"
          :aria-label="muted ? 'Sounds off' : 'Sounds on'"
          :aria-pressed="!muted"
          @click="muted = !muted"
        >
          <PokerIcon :name="muted ? 'muted' : 'sound'" :size="19" />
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
          ref="nameInput"
          :value="me.name"
          :maxlength="MAX_NAME_LENGTH"
          aria-label="Your name"
          class="w-28 rounded-control border border-border-strong bg-surface px-2 py-0.5 text-sm outline-none focus:border-accent"
          @keydown.enter.prevent="stopRenaming(true, true)"
          @keydown.esc.prevent="stopRenaming(false, true)"
          @blur="stopRenaming(true, false)"
        />
        <button
          v-else-if="me"
          ref="nameButton"
          type="button"
          class="max-w-28 truncate cursor-pointer text-sm font-medium hover:underline"
          title="Rename yourself"
          @click="startRenaming"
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
      class="mx-auto grid w-full max-w-7xl flex-1 grid-cols-1 items-start gap-4 p-3 sm:p-4 lg:grid-cols-[minmax(0,1fr)_380px]"
    >
      <div class="flex min-w-0 flex-col gap-3">
        <PokerTable />
        <AiReasons class="mx-auto mt-8 w-full max-w-4xl" />
      </div>
      <SidePanel class="lg:sticky lg:top-4" />
    </main>

    <CardHand
      v-if="me && !me.spectator"
      :key="snapshot?.round ?? 0"
      class="sticky bottom-0"
      :selected="room.myCard.value"
      :locked="snapshot?.phase === 'revealed'"
      :emotes-off-note="snapshot ? interactionsNote(snapshot) : null"
      @play="play"
      @emote="room.emote"
    />
  </div>

  <div
    class="pointer-events-none fixed top-3 left-1/2 z-50 flex -translate-x-1/2 flex-col items-center gap-2"
  >
    <TransitionGroup tag="div" name="toast" class="flex flex-col items-center gap-2">
      <p
        v-for="item in lasting"
        :key="item.id"
        role="alert"
        class="pointer-events-auto flex items-center gap-3 rounded-full border border-border py-1.5 pr-1.5 pl-4 text-sm font-medium shadow-popover"
        :class="item.kind === 'error' ? 'bg-danger-soft text-danger-text' : 'bg-surface text-text'"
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
        <button
          type="button"
          class="icon-button h-6 w-6"
          aria-label="Dismiss"
          title="Dismiss"
          @click="item.key !== undefined && dismissToast(item.key)"
        >
          <PokerIcon name="remove" :size="14" />
        </button>
      </p>
    </TransitionGroup>
    <TransitionGroup
      tag="div"
      name="toast"
      role="status"
      aria-live="polite"
      class="flex flex-col items-center gap-2"
    >
      <p
        v-for="item in passing"
        :key="item.id"
        class="rounded-full px-4 py-1.5 text-sm font-medium shadow-popover"
        :class="
          item.kind === 'success' ? 'bg-success-soft text-success-text' : 'bg-surface text-text'
        "
      >
        {{ item.message }}
      </p>
    </TransitionGroup>
  </div>
</template>
