<script setup lang="ts">
import type { Card } from '@kanbai/poker-server/protocol';
import { computed } from 'vue';
import CardFace from './CardFace.vue';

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

const turned = computed(() => props.flipped && props.card !== null);
const delay = computed(() => (props.flipped ? `${String(props.flipDelay)}ms` : '0ms'));
</script>

<template>
  <div class="relative h-12 w-9 text-base [perspective:600px]">
    <div
      v-if="!voted && !turned"
      class="absolute inset-0 empty-card rounded-md border-2 border-dashed border-text-muted/50"
    />
    <div
      v-else
      class="absolute inset-0 [transform-style:preserve-3d]"
      :class="{ 'flip-lift': turned }"
      :style="{ animationDelay: delay }"
    >
      <div
        class="flip absolute inset-0"
        :class="{ flipped: turned }"
        :style="{ transitionDelay: delay }"
      >
        <div class="card-back deal absolute inset-0 rounded-md border-2 border-card shadow-md" />
        <div
          class="face printed-card absolute inset-0 flex items-center justify-center rounded-md border border-border bg-card font-bold text-card-text shadow-md"
          :class="glow ? 'ring-3 ring-gold' : ''"
        >
          <CardFace v-if="card !== null" :card="card" :size="26" />
          <template v-else>–</template>
        </div>
      </div>
    </div>
  </div>
</template>
