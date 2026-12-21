<script setup lang="ts">
import type { Card } from '@kanbai/poker-server/protocol';
import { cardLabel } from '../cards.js';
import ArtImage from './ArtImage.vue';

defineProps<{ card: Card; size: number }>();
</script>

<template>
  <ArtImage v-if="card === 'coffee'" kind="moods" name="coffee" :size="size" label="Coffee break" />
  <template v-else>{{ cardLabel(card) }}</template>
</template>
