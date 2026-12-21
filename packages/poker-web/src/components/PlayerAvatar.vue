<script setup lang="ts">
import ArtImage from './ArtImage.vue';

defineProps<{ avatar: string; size: number; mine?: boolean; decorative?: boolean }>();
</script>

<template>
  <span class="avatar-frame" :class="{ 'avatar-frame-mine': mine }">
    <ArtImage kind="avatars" :name="avatar" :size="size" :decorative="decorative" />
  </span>
</template>
