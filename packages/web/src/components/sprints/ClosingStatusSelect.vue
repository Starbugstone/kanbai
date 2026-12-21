<script setup lang="ts">
import { ref, watch } from 'vue';
import type { ApiClient } from '../../api.js';
import { useApi } from '../../composables/useApi.js';
import { useOptimisticField, type WriteQueue } from '../../composables/useOptimisticField.js';
import { isBlank } from '../../markdown/dod.js';
import AppIcon from '../ui/AppIcon.vue';
import ConfirmDialog from '../ui/ConfirmDialog.vue';
import { PILL_CHEVRON, PILL_SELECT, PILL_TONES } from '../ui/pill.js';
import SaveStatus from '../ui/SaveStatus.vue';
import {
  STATUS_LABELS,
  STATUS_TONES,
  TASK_STATUSES,
  taskEndpoint,
  taskParam,
  type TaskBody,
  type TaskStatus,
} from '../task/task.js';
import type { ClosingTask } from './closing.js';
import { shortRef } from './sprints.js';

/**
 * Status of a task in the closing form, changed on the forge at once with the workflow actions:
 * To do, Start (keeping the assignees: closing a sprint does not take tasks over), Done, and
 * Abandon, which asks for its reason first. The closing then writes the status read from the
 * forge. `changed` gives the status and assignee read back after the write; `saving` says
 * whether a write is on its way, so that the sprint is not closed meanwhile.
 */
const props = defineProps<{
  task: ClosingTask;
  disabled?: boolean;
  /** Shared with the other writes of the task, so that the forge receives them in order. */
  queue: WriteQueue;
}>();
const emit = defineEmits<{
  changed: [change: { status: TaskStatus; assignee: string | null }];
  saving: [saving: boolean];
}>();

const ABANDON_CONSEQUENCES = [
  'KanbAI posts the reason as a comment, adds the abandoned label and closes the issue as not planned.',
  'The sprint closing then counts it as not Done.',
];

const { send } = useApi();

/** Reason typed in the Abandon dialog. */
const abandonReason = ref('');
/** The reason sent: the one confirmed, even when the write waits in the queue of the task. */
let confirmedReason = '';
/** The last write is an abandon, whose refusal the dialog shows instead of the select. */
const lastWriteIsAbandon = ref(false);
const abandonDialog = ref<InstanceType<typeof ConfirmDialog> | null>(null);

function write(status: TaskStatus) {
  return (api: ApiClient) => {
    const endpoint = taskEndpoint(api);
    const param = taskParam(props.task.ref);
    switch (status) {
      case 'todo':
        return endpoint.todo.$post({ param });
      case 'in-progress':
        return endpoint.start.$post({ param, json: { keepAssignee: true } });
      case 'done':
        return endpoint.done.$post({ param });
      case 'abandoned':
        return endpoint.abandon.$post({ param, json: { reason: confirmedReason } });
    }
  };
}

const status = useOptimisticField(
  () => props.task.status,
  async (next: TaskStatus) => {
    const body: TaskBody = await send(write(next));
    emit('changed', { status: body.task.status, assignee: body.task.assignee?.login ?? null });
  },
  { queue: props.queue },
);

watch(
  () => status.state.value === 'saving',
  (saving) => emit('saving', saving),
);

function onChange(event: Event): void {
  const select = event.target;
  if (!(select instanceof HTMLSelectElement)) return;
  const next = TASK_STATUSES.find((candidate) => candidate === select.value);
  if (next === undefined) return;
  if (next === 'abandoned') {
    // Shown as it was until the reason is given.
    select.value = status.value.value;
    abandonReason.value = '';
    abandonDialog.value?.show();
    return;
  }
  lastWriteIsAbandon.value = false;
  void status.set(next);
}

/** The action of the Abandon dialog: a refusal throws, so that the dialog keeps it. */
async function abandon(): Promise<void> {
  confirmedReason = abandonReason.value;
  lastWriteIsAbandon.value = true;
  await status.set('abandoned');
  if (status.error.value !== null) throw status.error.value;
}
</script>

<template>
  <span class="flex flex-col items-start gap-1">
    <span class="flex items-center gap-1">
      <span class="group relative inline-flex items-center">
        <select
          :value="status.value.value"
          :aria-label="`Status of ${task.title}`"
          :disabled="disabled || status.state.value === 'saving'"
          :class="[PILL_SELECT, PILL_TONES[STATUS_TONES[status.value.value]]]"
          data-testid="closing-status-select"
          :data-status="status.value.value"
          @change="onChange"
        >
          <option v-for="choice in TASK_STATUSES" :key="choice" :value="choice">
            {{ STATUS_LABELS[choice] }}
          </option>
        </select>
        <AppIcon name="chevron" :size="10" :class="PILL_CHEVRON" />
      </span>
      <SaveStatus :state="status.state.value" class="w-3" />
    </span>
    <span
      v-if="status.error.value && !lastWriteIsAbandon"
      role="alert"
      class="max-w-48 text-xs text-danger-text"
      data-testid="closing-status-error"
      >{{ status.error.value.message }}</span
    >

    <ConfirmDialog
      ref="abandonDialog"
      :title="`Abandon ${shortRef(task.ref)}?`"
      :consequences="ABANDON_CONSEQUENCES"
      confirm-label="Abandon"
      :confirm-disabled="isBlank(abandonReason)"
      :action="abandon"
    >
      <template #default="{ pending }">
        <label class="flex flex-col gap-1 text-[13px] font-medium">
          Reason (required)
          <input
            v-model="abandonReason"
            type="text"
            class="min-h-8 rounded-control border border-border-strong bg-surface px-2.5 text-[13px] font-normal text-text"
            data-testid="closing-abandon-reason"
            :readonly="pending"
          />
        </label>
      </template>
    </ConfirmDialog>
  </span>
</template>
