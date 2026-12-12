<script setup lang="ts">
import { AVATARS, MAX_NAME_LENGTH, MAX_ROOM_NAME_LENGTH } from '@kanbai/poker-server/protocol';
import { computed, ref, watch } from 'vue';
import { artLabel, avatarOrRandom } from '../art/index.js';
import { useRoom } from '../room.js';
import { sounds } from '../sounds.js';
import { toastError } from '../toasts.js';
import PlayerAvatar from './PlayerAvatar.vue';

const room = useRoom();
const name = ref(room.savedName);
const avatar = ref(avatarOrRandom(room.savedAvatar));
const roomName = ref(
  `Refinement · ${new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}`,
);
const expanded = ref(false);
const portraits = computed(() =>
  expanded.value ? AVATARS : AVATARS.filter((id, i) => i < 8 || id === avatar.value),
);
const busy = ref(false);
/** A player who asked for a seat before the room opened: they sit down as soon as it does. */
const waiting = ref(false);

const open = computed(() => room.lobby.value?.open === true);
const players = computed(() => room.lobby.value?.playerCount ?? 0);
const opening = computed(() => !open.value && room.isHost.value);
const ready = computed(() => name.value.trim() !== '' && !busy.value);

async function submit() {
  if (!ready.value) return;
  if (!open.value && !room.isHost.value) {
    waiting.value = !waiting.value;
    return;
  }
  busy.value = true;
  try {
    if (opening.value) await room.openRoom(roomName.value, name.value.trim(), avatar.value);
    else await room.join(name.value.trim(), avatar.value);
    sounds.pop();
  } catch (error) {
    toastError(error);
  } finally {
    busy.value = false;
  }
}

watch(open, (isOpen) => {
  if (isOpen && waiting.value) {
    waiting.value = false;
    void submit();
  }
});
</script>

<template>
  <main class="flex min-h-screen items-center justify-center p-4">
    <form
      class="pop-in w-full max-w-md rounded-dialog border border-border bg-surface p-6 shadow-popover"
      @submit.prevent="submit"
    >
      <div class="flex h-16 items-end justify-center gap-1" aria-hidden="true">
        <span
          v-for="index in 3"
          :key="index"
          class="card-back h-14 w-10 rounded-md border-2 border-card shadow-md"
          :class="open ? 'deal' : 'shuffle'"
          :style="{ animationDelay: `${String(index * 120)}ms` }"
        />
      </div>

      <template v-if="opening">
        <h1 class="mt-4 text-center text-xl font-semibold">Open the table</h1>
        <p class="mt-1 text-center text-text-secondary">
          Name the session. Your team waits in the lobby until you open it.
        </p>
        <button
          type="button"
          class="mt-2 w-full text-sm text-accent-text underline"
          @click="room.copyTeamLink()"
        >
          Copy team link
        </button>
        <label class="mt-5 block text-xs font-medium text-text-secondary" for="room-name">
          Session
        </label>
        <input
          id="room-name"
          v-model="roomName"
          :maxlength="MAX_ROOM_NAME_LENGTH"
          class="mt-1 w-full rounded-control border border-border-strong bg-surface px-3 py-2 text-[15px] outline-none focus:border-accent"
        />
      </template>
      <template v-else-if="open">
        <p class="mt-4 text-center text-xs font-medium tracking-wide text-accent-text uppercase">
          {{ room.lobby.value?.name }}
        </p>
        <h1 class="mt-1 text-center text-xl font-semibold">Pull up a chair</h1>
        <p class="mt-1 text-center text-text-secondary">
          {{
            players === 0
              ? 'You are the first one at the table.'
              : `${String(players)} ${players === 1 ? 'player is' : 'players are'} already seated.`
          }}
        </p>
      </template>
      <template v-else>
        <h1 class="mt-4 text-center text-xl font-semibold">The table is not open yet</h1>
        <p class="mt-1 text-center text-text-secondary">
          {{
            waiting
              ? 'Your seat is saved: you sit down as soon as the facilitator opens the table.'
              : 'The facilitator opens it. Save your seat meanwhile.'
          }}
        </p>
      </template>

      <label class="mt-5 block text-xs font-medium text-text-secondary" for="name">Your name</label>
      <input
        id="name"
        v-model="name"
        :maxlength="MAX_NAME_LENGTH"
        :disabled="waiting"
        autocomplete="nickname"
        autofocus
        class="mt-1 w-full rounded-control border border-border-strong bg-surface px-3 py-2 text-[15px] outline-none focus:border-accent disabled:opacity-60"
        placeholder="Ada"
      />

      <div class="mt-4 flex items-center justify-between">
        <p id="buddy-label" class="text-xs font-medium text-text-secondary">Your seat buddy</p>
        <p class="text-xs font-medium text-text" aria-live="polite">
          {{ artLabel('avatars', avatar) }}
        </p>
      </div>
      <div
        class="mt-2 grid grid-cols-[repeat(auto-fit,minmax(40px,1fr))] justify-items-center gap-x-1 gap-y-2"
        role="group"
        aria-labelledby="buddy-label"
      >
        <button
          v-for="option in portraits"
          :key="option"
          type="button"
          :disabled="waiting"
          :data-avatar="option"
          class="avatar-option"
          :aria-pressed="option === avatar"
          :aria-label="artLabel('avatars', option)"
          :title="artLabel('avatars', option)"
          @click="avatar = option"
        >
          <PlayerAvatar :avatar="option" :size="40" :mine="option === avatar" decorative />
        </button>
      </div>

      <button
        type="button"
        class="mt-2 text-sm text-accent-text underline"
        :aria-expanded="expanded"
        @click="expanded = !expanded"
      >
        {{ expanded ? 'Show fewer portraits' : 'Show all portraits' }}
      </button>

      <button
        type="submit"
        :disabled="!ready"
        class="mt-6 w-full cursor-pointer rounded-control py-2.5 font-semibold transition enabled:active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
        :class="
          waiting
            ? 'border border-border-strong bg-surface text-text-secondary'
            : 'bg-accent text-on-accent enabled:hover:bg-accent-hover'
        "
      >
        {{
          opening
            ? 'Open the table'
            : open
              ? 'Sit down'
              : waiting
                ? 'Waiting… (cancel)'
                : 'Save my seat'
        }}
      </button>
    </form>
  </main>
</template>
