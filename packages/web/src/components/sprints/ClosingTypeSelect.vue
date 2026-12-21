<script setup lang="ts">
import { watch } from 'vue';
import { useApi } from '../../composables/useApi.js';
import { useOptimisticField, type WriteQueue } from '../../composables/useOptimisticField.js';
import SaveStatus from '../ui/SaveStatus.vue';
import { typeWrite } from '../task/task.js';
import TypePillSelect from '../task/TypePillSelect.vue';
import type { ClosingTask } from './closing.js';

/**
 * Type of a task in the closing form, written on the forge at once, as in the backlog. The
 * closing writes the types read from the forge in the milestone descriptions. `changed` gives
 * the type read back after the write; `saving` says whether a write is on its way, so that the
 * sprint is not closed meanwhile.
 */
const props = defineProps<{
  task: ClosingTask;
  /** Type keys of the task's repository, empty when its rules are not known. */
  types: readonly string[];
  disabled?: boolean;
  /** Shared with the other writes of the task, so that the forge receives them in order. */
  queue: WriteQueue;
}>();
const emit = defineEmits<{
  changed: [type: string | null];
  saving: [saving: boolean];
}>();

const { send } = useApi();

const type = useOptimisticField(
  () => props.task.type,
  async (next: string | null) => {
    const body = await send(typeWrite(props.task.ref, next));
    emit('changed', body.task.type);
  },
  { queue: props.queue },
);

watch(
  () => type.state.value === 'saving',
  (saving) => emit('saving', saving),
);
</script>

<template>
  <span class="flex flex-col items-start gap-1">
    <span class="flex items-center gap-1">
      <!-- A long type is cut, so that the Task column keeps the table in its frame. -->
      <TypePillSelect
        :value="type.value.value"
        :types="types"
        :disabled="disabled"
        :aria-label="`Type of ${task.title}`"
        class="max-w-28 truncate"
        data-testid="closing-type-select"
        :data-type="type.value.value ?? ''"
        @change="type.set"
      />
      <SaveStatus :state="type.state.value" class="w-3" />
    </span>
    <span
      v-if="type.error.value"
      role="alert"
      class="max-w-48 text-xs text-danger-text"
      data-testid="closing-type-error"
      >{{ type.error.value.message }}</span
    >
  </span>
</template>
