<script setup lang="ts">
import ArtImage from './ArtImage.vue';

/** A player's seat buddy as a round, framed portrait. `mine` rings it with the accent color. */
withDefaults(
  defineProps<{ avatar: string; size: number; mine?: boolean; decorative?: boolean }>(),
  {
    mine: false,
    decorative: false,
  },
);
</script>

<template>
  <span class="avatar-frame" :class="{ 'avatar-frame-mine': mine }">
    <ArtImage kind="avatars" :name="avatar" :size="size" :decorative="decorative" />
  </span>
</template>
