<script setup lang="ts">
import { DECK, EMOTES, type Card } from '@kanbai/poker-server/protocol';
import { computed, onBeforeUnmount, onMounted } from 'vue';
import { CARD_INPUT_WAIT_MS, readCardInput, settleCardInput } from '../cardInput.js';
import { cardLabel } from '../cards.js';

/** The deck in front of the player. Click a card, or type it (`5`, `13`, `.5`, `?`, `c`). */
const props = defineProps<{ selected: Card | null; locked: boolean }>();
const emit = defineEmits<{ play: [card: Card | null]; emote: [emoji: string] }>();

const hint = computed(() =>
  props.locked ? 'Cards are on the table' : 'Pick a card, or type it: 5, 13, .5, ?, c',
);

function play(card: Card) {
  if (props.locked) return;
  emit('play', card === props.selected ? null : card);
}

let typed = '';
let timer: ReturnType<typeof setTimeout> | undefined;

function onKey(event: KeyboardEvent) {
  if (event.ctrlKey || event.metaKey || event.altKey || event.key.length !== 1) return;
  const target = event.target;
  if (
    target instanceof Element &&
    target.closest('input, textarea, select, [contenteditable="true"]')
  ) {
    return;
  }
  if (!/^[\d.?c]$/.test(event.key)) return;

  clearTimeout(timer);
  typed += event.key;
  const read = readCardInput(typed);
  if (read.state === 'card') {
    typed = '';
    play(read.card);
  } else if (read.state === 'none') {
    typed = '';
  } else {
    timer = setTimeout(() => {
      const card = settleCardInput(typed);
      typed = '';
      if (card !== null) play(card);
    }, CARD_INPUT_WAIT_MS);
  }
}

onMounted(() => window.addEventListener('keydown', onKey));
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey);
  clearTimeout(timer);
});
</script>

<template>
  <div class="border-t border-border bg-surface/90 px-3 pt-3 pb-4 backdrop-blur">
    <div class="mx-auto flex max-w-4xl flex-wrap justify-center gap-1.5 sm:gap-2">
      <button
        v-for="card in DECK"
        :key="card"
        type="button"
        :data-card="card"
        :disabled="locked"
        :aria-pressed="card === selected"
        class="flex h-16 w-11 cursor-pointer items-center justify-center rounded-lg border-2 bg-card text-lg font-bold text-card-text shadow-sm transition-all duration-150 enabled:hover:-translate-y-1.5 enabled:hover:shadow-md disabled:cursor-not-allowed sm:h-20 sm:w-14 sm:text-xl"
        :class="
          card === selected
            ? '-translate-y-3 border-accent shadow-lg ring-2 ring-accent/30'
            : 'border-border-strong'
        "
        @click="play(card)"
      >
        {{ cardLabel(card) }}
      </button>
    </div>
    <div class="mx-auto mt-2 flex max-w-4xl items-center justify-center gap-3">
      <p class="text-xs text-text-muted">{{ hint }}</p>
      <div class="flex gap-0.5" role="group" aria-label="Emotes">
        <button
          v-for="emoji in EMOTES"
          :key="emoji"
          type="button"
          class="cursor-pointer rounded-full px-1 text-lg transition hover:-translate-y-0.5 hover:scale-125 active:scale-90"
          @click="emit('emote', emoji)"
        >
          {{ emoji }}
        </button>
      </div>
    </div>
  </div>
</template>
