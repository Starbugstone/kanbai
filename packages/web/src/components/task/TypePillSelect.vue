<script setup lang="ts">
import { computed } from 'vue';
import AppIcon from '../ui/AppIcon.vue';
import { PILL_CHEVRON, PILL_SELECT, PILL_TONES } from '../ui/pill.js';
import { typeChoices } from './task.js';

/**
 * The pill-shaped type select of a task (backlog row, sprint closing): the repository's types,
 * plus the task's own when the rules do not list it, disabled while the rules are not known.
 * Attributes such as `data-testid` go to the select. `change` gives the type picked.
 */
defineOptions({ inheritAttrs: false });

const props = defineProps<{
  /** The type shown, null for none. */
  value: string | null;
  /** Type keys of the task's repository, empty when its rules are not known. */
  types: readonly string[];
  disabled?: boolean;
}>();
const emit = defineEmits<{ change: [type: string] }>();

const choices = computed(() => typeChoices(props.types, props.value));
</script>

<template>
  <span class="group relative inline-flex items-center">
    <select
      v-bind="$attrs"
      :value="value ?? ''"
      :disabled="disabled || types.length === 0"
      :title="types.length === 0 ? 'The rules of this repository cannot be read.' : (value ?? '')"
      :class="[PILL_SELECT, PILL_TONES[value === null ? 'neutral' : 'violet']]"
      @change="emit('change', ($event.target as HTMLSelectElement).value)"
    >
      <option v-if="value === null" value="" disabled>No type</option>
      <option v-for="choice in choices" :key="choice.value" :value="choice.value">
        {{ choice.label }}
      </option>
    </select>
    <AppIcon name="chevron" :size="10" :class="PILL_CHEVRON" />
  </span>
</template>
