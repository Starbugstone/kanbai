<script setup lang="ts">
import { ref, watch } from 'vue';
import type { ApiClient } from '../../api.js';
import { useApi } from '../../composables/useApi.js';
import { useOptimisticField } from '../../composables/useOptimisticField.js';
import { isBlank } from '../../markdown/dod.js';
import AppButton from '../ui/AppButton.vue';
import AppDialog from '../ui/AppDialog.vue';
import AppIcon from '../ui/AppIcon.vue';
import ErrorBanner from '../ui/ErrorBanner.vue';
import { PILL_CHEVRON, PILL_SELECT, PILL_TONES } from '../ui/pill.js';
import SaveStatus from '../ui/SaveStatus.vue';
import {
  STATUS_LABELS,
  STATUS_TONES,
  taskEndpoint,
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
const props = defineProps<{ task: ClosingTask; disabled?: boolean }>();
const emit = defineEmits<{
  changed: [change: { status: TaskStatus; assignee: string | null }];
  saving: [saving: boolean];
}>();

const STATUSES: readonly TaskStatus[] = ['todo', 'in-progress', 'done', 'abandoned'];

const { send } = useApi();
const dialog = useApi();

function param() {
  const { repo, number } = props.task.ref;
  return { host: repo.host, path: repo.path, number: String(number) };
}

function write(status: Exclude<TaskStatus, 'abandoned'>) {
  return (api: ApiClient) => {
    const endpoint = taskEndpoint(api);
    switch (status) {
      case 'todo':
        return endpoint.todo.$post({ param: param() });
      case 'in-progress':
        return endpoint.start.$post({ param: param(), json: { keepAssignee: true } });
      case 'done':
        return endpoint.done.$post({ param: param() });
    }
  };
}

/** Reason typed in the Abandon dialog; null while the dialog is closed. */
const abandonReason = ref<string | null>(null);

const status = useOptimisticField(
  () => props.task.status,
  async (next: TaskStatus) => {
    const body: TaskBody =
      next === 'abandoned'
        ? await dialog.send((api) =>
            taskEndpoint(api).abandon.$post({
              param: param(),
              json: { reason: abandonReason.value ?? '' },
            }),
          )
        : await send(write(next));
    emit('changed', { status: body.task.status, assignee: body.task.assignee?.login ?? null });
  },
);

watch(
  () => status.state.value === 'saving',
  (saving) => emit('saving', saving),
);

function onChange(event: Event): void {
  const select = event.target;
  if (!(select instanceof HTMLSelectElement)) return;
  const next = STATUSES.find((candidate) => candidate === select.value);
  if (next === undefined) return;
  if (next === 'abandoned') {
    // Shown as it was until the reason is given.
    select.value = status.value.value;
    dialog.error.value = null;
    abandonReason.value = '';
    return;
  }
  void status.set(next);
}

async function abandon(): Promise<void> {
  await status.set('abandoned');
  // A refusal keeps the dialog open with its reason.
  if (status.error.value === null) abandonReason.value = null;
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
          <option v-for="choice in STATUSES" :key="choice" :value="choice">
            {{ STATUS_LABELS[choice] }}
          </option>
        </select>
        <AppIcon name="chevron" :size="10" :class="PILL_CHEVRON" />
      </span>
      <SaveStatus :state="status.state.value" class="w-3" />
    </span>
    <span
      v-if="status.error.value && abandonReason === null"
      role="alert"
      class="max-w-48 text-xs text-danger-text"
      data-testid="closing-status-error"
      >{{ status.error.value.message }}</span
    >

    <AppDialog
      :open="abandonReason !== null"
      :title="`Abandon ${shortRef(task.ref)}?`"
      :dismissible="!dialog.loading.value"
      @close="abandonReason = null"
    >
      <p class="m-0 text-[13px] text-text-secondary">
        KanbAI posts the reason as a comment, adds the abandoned label and closes the issue as not
        planned. The sprint closing then counts it as not Done.
      </p>
      <label class="flex flex-col gap-1 text-[13px] font-medium">
        Reason (required)
        <textarea
          v-if="abandonReason !== null"
          v-model="abandonReason"
          rows="3"
          class="rounded-control border border-border-strong bg-surface px-2.5 py-1.5 text-[13px] font-normal text-text"
          data-testid="closing-abandon-reason"
        />
      </label>
      <ErrorBanner v-if="dialog.error.value" :error="dialog.error.value" title="Not done." />
      <template #actions>
        <AppButton
          :disabled="dialog.loading.value"
          data-testid="closing-abandon-cancel"
          @click="abandonReason = null"
          >Cancel</AppButton
        >
        <AppButton
          variant="danger"
          :disabled="dialog.loading.value || isBlank(abandonReason ?? '')"
          data-testid="closing-abandon-confirm"
          @click="abandon"
          >Abandon</AppButton
        >
      </template>
    </AppDialog>
  </span>
</template>
