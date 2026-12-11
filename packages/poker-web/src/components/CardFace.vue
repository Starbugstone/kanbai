<script setup lang="ts">
import type { Card } from '@kanbai/poker-server/protocol';
import { cardLabel } from '../cards.js';
import ArtImage from './ArtImage.vue';

/** What is printed on a card: its points, or the cup of the coffee card, `size` pixels wide. */
defineProps<{ card: Card; size: number }>();
</script>

<template>
  <ArtImage v-if="card === 'coffee'" kind="moods" name="coffee" :size="size" label="Coffee break" />
  <template v-else>{{ cardLabel(card) }}</template>
</template>
