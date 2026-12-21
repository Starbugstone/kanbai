<script setup lang="ts" generic="Value extends string">
import { filterPillClass } from '../ui/pill.js';

/**
 * One drop-down of the backlog filters bar: a pill-shaped button (its text in the default slot)
 * that opens a list of choices, checkboxes for a filter or radio buttons for a single choice.
 * `active` highlights the button while it narrows the list. The bar keeps one drop-down open at
 * a time (`toggle`).
 */
defineProps<{
  /** Names the test ids: `filter-<id>`, `filter-toggle-<id>`, `filter-option-<id>`. */
  id: string;
  legend: string;
  choices: readonly { readonly value: Value; readonly label: string }[];
  type: 'checkbox' | 'radio';
  active: boolean;
  checked: (value: Value) => boolean;
}>();
const emit = defineEmits<{ change: [value: Value, checked: boolean]; toggle: [event: Event] }>();
</script>

<template>
  <details class="relative" :data-testid="`filter-${id}`" @toggle="emit('toggle', $event)">
    <summary
      class="list-none [&::-webkit-details-marker]:hidden"
      :class="filterPillClass(active)"
      :data-testid="`filter-toggle-${id}`"
    >
      <slot />
    </summary>
    <fieldset
      class="absolute top-full left-0 z-30 mt-1 flex max-h-72 min-w-48 flex-col gap-0.5 overflow-y-auto rounded-card border border-border bg-surface p-1.5 shadow-popover"
    >
      <legend class="sr-only">{{ legend }}</legend>
      <p v-if="choices.length === 0" class="m-0 px-2 py-1 text-xs text-text-muted">No choice</p>
      <label
        v-for="choice in choices"
        :key="choice.value"
        class="flex cursor-pointer items-center gap-2 rounded-control px-2 py-1 text-[13px] whitespace-nowrap text-text hover:bg-surface-hover"
      >
        <input
          :type="type"
          :name="type === 'radio' ? `filter-${id}` : undefined"
          class="size-3.5 accent-accent"
          :checked="checked(choice.value)"
          :data-testid="`filter-option-${id}`"
          :data-value="choice.value"
          @change="emit('change', choice.value, ($event.target as HTMLInputElement).checked)"
        />
        {{ choice.label }}
      </label>
    </fieldset>
  </details>
</template>
