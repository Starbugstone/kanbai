<script setup lang="ts">
import type { Card } from '@kanbai/poker-server/protocol';
import { computed } from 'vue';
import { cardLabel } from '../cards.js';

/**
 * A card on the table: an empty spot, its back (voted, hidden), or its face once flipped.
 * `flipDelay` staggers the cards of a reveal around the table.
 */
const props = withDefaults(
  defineProps<{
    card: Card | null;
    voted: boolean;
    flipped: boolean;
    glow?: boolean;
    flipDelay?: number;
  }>(),
  { glow: false, flipDelay: 0 },
);

const label = computed(() => (props.card === null ? '–' : cardLabel(props.card)));
</script>

<template>
  <div class="relative h-12 w-9 text-base [perspective:600px]">
    <div
      v-if="!voted && !(flipped && card !== null)"
      class="absolute inset-0 rounded-md border-2 border-dashed border-text-muted/50"
    />
    <div
      v-else
      class="flip absolute inset-0"
      :class="{ flipped: flipped && card !== null }"
      :style="{ transitionDelay: flipped ? `${String(flipDelay)}ms` : '0ms' }"
    >
      <div class="card-back deal absolute inset-0 rounded-md border-2 border-card shadow-md" />
      <div
        class="face absolute inset-0 flex items-center justify-center rounded-md border border-border bg-card font-bold text-card-text shadow-md"
        :class="glow ? 'ring-3 ring-gold' : ''"
      >
        {{ label }}
      </div>
    </div>
  </div>
</template>
