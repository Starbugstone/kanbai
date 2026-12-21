<script setup lang="ts">
import { AVATARS, MAX_NAME_LENGTH, MAX_ROOM_NAME_LENGTH } from '@kanbai/poker-server/protocol';
import { computed, ref, watch } from 'vue';
import { artLabel, avatarOrRandom } from '../art/index.js';
import { REOPEN_FROM_KANBAI, useRoom } from '../room.js';
import { sounds } from '../sounds.js';
import { toastError } from '../toasts.js';
import PlayerAvatar from './PlayerAvatar.vue';
import PokerIcon from './PokerIcon.vue';

const room = useRoom();
const name = ref(room.savedName);
const avatar = ref(avatarOrRandom(room.savedAvatar));
const roomName = ref(
  `Refinement · ${new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}`,
);
const expanded = ref(false);
const portraits = computed(() => {
  if (expanded.value) return AVATARS;
  const first = AVATARS.slice(0, 8);
  return first.includes(avatar.value) ? first : [...first.slice(0, -1), avatar.value];
});
const busy = ref(false);
const seatSavedBeforeOpen = ref(false);

const open = computed(() => room.lobby.value?.open === true);
const lobbyFresh = computed(() => room.lobby.value !== null && room.connection.value !== 'lost');
const players = computed(() => room.lobby.value?.playerCount ?? 0);
const opening = computed(() => !open.value && room.isHost.value);
const seatable = computed(() => room.isHost.value || room.hasInvite.value);
const ready = computed(() => name.value.trim() !== '' && !busy.value);
const connectionText = computed(() =>
  room.connection.value === 'lost'
    ? 'The room does not answer. Reconnecting…'
    : room.connection.value === 'connecting'
      ? 'Connecting…'
      : '',
);

async function submit() {
  if (!ready.value || !seatable.value) return;
  if (!open.value && !room.isHost.value) {
    seatSavedBeforeOpen.value = !seatSavedBeforeOpen.value;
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

watch(seatable, (can) => {
  if (!can) seatSavedBeforeOpen.value = false;
});

watch(open, (isOpen) => {
  if (isOpen && seatSavedBeforeOpen.value) {
    seatSavedBeforeOpen.value = false;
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
      <div class="relative mx-auto flex h-24 items-center justify-center" aria-hidden="true">
        <svg class="absolute" width="216" height="90" viewBox="0 0 216 90" fill="var(--color-gold)">
          <path
            d="M28 0Q29 11 38 12Q29 13 28 24Q27 13 18 12Q27 11 28 0ZM191 56Q192 68 202 69Q192 70 191 82Q190 70 180 69Q190 68 191 56Z"
          />
          <path d="M15 54l5 7-5 7-5-7ZM187 10l5 7-5 7-5-7Z" fill="var(--color-card-pip)" />
        </svg>
        <span
          class="card-back absolute h-16 w-12 -translate-x-12 -rotate-25 rounded-lg border-[3px] border-card shadow-md"
        />
        <span
          class="card-back absolute h-16 w-12 translate-x-12 rotate-25 rounded-lg border-[3px] border-card shadow-md"
        />
        <PlayerAvatar
          :key="avatar"
          :avatar="avatar"
          :size="84"
          class="pop-in relative"
          decorative
        />
      </div>

      <template v-if="opening">
        <h1 class="mt-4 text-center text-xl font-semibold">Open the table</h1>
        <p class="mt-1 text-center text-text-secondary">
          Name the session. Your team waits in the lobby until you open it.
        </p>
        <button
          type="button"
          class="mt-2 inline-flex w-full cursor-pointer items-center justify-center gap-1.5 text-sm font-medium text-accent-text hover:underline"
          @click="room.copyTeamLink()"
        >
          <PokerIcon name="link" /> Copy team link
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
      <template v-else-if="lobbyFresh && open">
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
      <template v-else-if="lobbyFresh">
        <h1 class="mt-4 text-center text-xl font-semibold">The table is not open yet</h1>
        <p v-if="seatable" class="mt-1 text-center text-text-secondary">
          {{
            seatSavedBeforeOpen
              ? 'Your seat is saved: you sit down as soon as the facilitator opens the table.'
              : 'The facilitator opens it. Save your seat meanwhile.'
          }}
        </p>
      </template>
      <h1 v-else class="mt-4 text-center text-xl font-semibold">
        {{
          room.connection.value === 'lost' ? 'The room does not answer' : 'Connecting to the room'
        }}
      </h1>
      <p
        role="status"
        class="mt-2 text-center text-xs text-warning-text"
        :class="connectionText === '' ? 'sr-only' : ''"
      >
        {{ connectionText }}
      </p>

      <p v-if="!seatable" class="mt-5 text-center text-text-secondary" data-no-invite>
        {{
          room.facilitated.value
            ? `To facilitate again, ${REOPEN_FROM_KANBAI}.`
            : 'To take a seat, open the team link the facilitator shares.'
        }}
      </p>

      <template v-else>
        <label class="mt-5 block text-xs font-medium text-text-secondary" for="name"
          >Your name</label
        >
        <input
          id="name"
          v-model="name"
          :maxlength="MAX_NAME_LENGTH"
          :disabled="seatSavedBeforeOpen"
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
          class="mt-3 grid grid-cols-4 justify-items-center gap-y-3 min-[450px]:grid-cols-8"
          role="group"
          aria-labelledby="buddy-label"
        >
          <button
            v-for="option in portraits"
            :key="option"
            type="button"
            :disabled="seatSavedBeforeOpen"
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
          class="mt-3 inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-accent-text hover:underline"
          :aria-expanded="expanded"
          @click="expanded = !expanded"
        >
          <PokerIcon name="chevron" :class="{ 'rotate-180': expanded }" />
          {{ expanded ? 'Show fewer portraits' : 'Show all portraits' }}
        </button>

        <button
          type="submit"
          :disabled="!ready"
          class="mt-6 w-full cursor-pointer rounded-control py-2.5 font-semibold transition enabled:active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
          :class="
            seatSavedBeforeOpen
              ? 'border border-border-strong bg-surface text-text-secondary'
              : 'bg-accent text-on-accent enabled:hover:bg-accent-hover'
          "
        >
          {{
            opening
              ? 'Open the table'
              : open
                ? 'Sit down'
                : seatSavedBeforeOpen
                  ? 'Waiting… (cancel)'
                  : 'Save my seat'
          }}
        </button>
      </template>
    </form>
  </main>
</template>
