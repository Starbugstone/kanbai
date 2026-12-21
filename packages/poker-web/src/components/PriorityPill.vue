<script setup lang="ts">
const PILLS: Record<string, string> = {
  critical: 'bg-danger-soft text-danger-text',
  high: 'bg-tint-orange-bg text-tint-orange-fg',
  normal: 'bg-tint-blue-bg text-tint-blue-fg',
  low: 'bg-surface-muted text-text-secondary',
};

defineProps<{ priority: string }>();
</script>

<template>
  <span class="rounded-full" :class="PILLS[priority] ?? 'bg-surface-muted text-text-secondary'">
    {{ priority }}
  </span>
</template>
