<script setup lang="ts">
import AppIcon from './AppIcon.vue';

/**
 * Warnings KanbAI shows without refusing to show the data: an optional title, one line per
 * warning (`itemTestid` names each line), and what the default slot gives under them (a link).
 */
withDefaults(
  defineProps<{
    title?: string;
    warnings: readonly { readonly code: string; readonly message: string }[];
    itemTestid?: string;
    /** `alert` when the warning means data is missing. */
    role?: 'status' | 'alert';
  }>(),
  { title: '', itemTestid: 'warning', role: 'status' },
);
</script>

<template>
  <div
    v-if="warnings.length > 0"
    :role="role"
    class="flex items-start gap-2.5 rounded-control border border-border bg-warning-soft px-3 py-2 text-[13px] text-warning-text"
  >
    <AppIcon name="alert" class="mt-0.5" />
    <div class="flex min-w-0 flex-1 flex-col gap-1">
      <p v-if="title" class="m-0 font-semibold">{{ title }}</p>
      <ul class="m-0 list-none p-0">
        <li
          v-for="(warning, index) in warnings"
          :key="index"
          :data-testid="itemTestid"
          :data-code="warning.code"
        >
          {{ warning.message }}
        </li>
      </ul>
      <slot />
    </div>
  </div>
</template>
