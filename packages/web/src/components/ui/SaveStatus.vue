<script setup lang="ts">
import type { SaveState } from '../../composables/useOptimisticField.js';
import AppIcon from './AppIcon.vue';

/**
 * Where a field write stands: a spinner while saving, a check once saved, a cross when it failed.
 * Nothing when idle. Screen readers hear the state.
 */
defineProps<{ state: SaveState }>();

const LABELS: Record<SaveState, string> = {
  idle: '',
  saving: 'Saving',
  saved: 'Saved',
  failed: 'Not saved',
};
</script>

<template>
  <span
    class="inline-flex shrink-0 items-center justify-center"
    role="status"
    :data-state="state"
    data-testid="save-status"
  >
    <span
      v-if="state === 'saving'"
      class="inline-block size-3 animate-spin rounded-full border-2 border-border-strong border-t-accent"
    />
    <AppIcon v-else-if="state === 'saved'" name="check" :size="12" class="text-success" />
    <AppIcon v-else-if="state === 'failed'" name="close" :size="12" class="text-danger" />
    <span class="sr-only">{{ LABELS[state] }}</span>
  </span>
</template>
