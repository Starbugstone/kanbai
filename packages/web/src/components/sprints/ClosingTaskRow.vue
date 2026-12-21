<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { createWriteQueue } from '../../composables/useOptimisticField.js';
import AppPill from '../ui/AppPill.vue';
import { STATUS_LABELS, STATUS_TONES, formatSp, type TaskStatus } from '../task/task.js';
import { formatDuration } from '../task/time.js';
import ClosingStatusSelect from './ClosingStatusSelect.vue';
import ClosingTypeSelect from './ClosingTypeSelect.vue';
import { NUMBER_CELL, fixedSp, localRevisedTotal, taskKey, type ClosingTask } from './closing.js';
import { shortRef } from './sprints.js';
import type { ClosingMessage } from './useSprintClosing.js';

/**
 * One task of the closing form, a `<tbody>` of its table: the task with its type (changed on the
 * forge from here, under its title), its status (changed on the forge from here while no closing
 * comment is posted), its start values, the Done SP, Remaining SP and Hours typed, and the comment
 * field when the revised total differs from the estimate at start. A task whose closing comment
 * is posted shows what it wrote, and only its hours and its type can be changed. The messages
 * under the task are for screen readers only; the fields they are about get a red border.
 */
const props = defineProps<{
  task: ClosingTask;
  /** The task as the screen names it (`refLabel`). */
  label: string;
  /** Type keys of the task's repository, empty when its rules are not known. */
  types: readonly string[];
  /** Working hours tracked on the task up to now. */
  trackedHours: number;
  /** The comment field is shown. */
  showsComment: boolean;
  /** Fields refused, by the server or because what is typed is not a number. */
  invalid: { done: boolean; remaining: boolean; comment: boolean; hours: boolean };
  messages: readonly ClosingMessage[];
  /** The status and the type cannot be changed: the closing is on its way. */
  writesDisabled: boolean;
}>();
const emit = defineEmits<{
  statusChanged: [change: { status: TaskStatus; assignee: string | null }];
  typeChanged: [type: string | null];
  /** A write of the status or the type is on its way, or none is any more. */
  saving: [saving: boolean];
}>();
/** The status and the type write one after the other, so that the forge ends with both. */
const writes = createWriteQueue();
const savingStatus = ref(false);
const savingType = ref(false);
watch(
  computed(() => savingStatus.value || savingType.value),
  (saving) => emit('saving', saving),
);
const done = defineModel<string>('done', { required: true });
const remaining = defineModel<string>('remaining', { required: true });
const comment = defineModel<string>('comment', { required: true });
/**
 * Hours as typed. The view binds it with `:hours` and `@update:hours` rather than `v-model`: the draft
 * of a task's hours is made the first time it is read.
 */
const hours = defineModel<string>('hours', { required: true });

const messageId = `closing-messages-${taskKey(props.task.ref).replace(/[^a-z0-9]+/g, '-')}`;

const inputClass =
  'min-h-8 w-21 rounded-control border border-border-strong bg-surface px-2 text-right text-[13px] text-text tabular-nums read-only:bg-surface-hover read-only:text-text-secondary aria-invalid:border-danger';
</script>

<template>
  <tbody
    class="border-b border-border last:border-b-0"
    data-testid="closing-task"
    :data-ref="shortRef(task.ref)"
  >
    <tr>
      <td class="px-3 py-2">
        <a
          :href="task.webUrl"
          target="_blank"
          rel="noopener noreferrer"
          class="block font-medium text-text"
          >{{ task.title }}</a
        >
        <span class="flex flex-wrap gap-x-2 text-xs text-text-muted">
          <span data-testid="closing-repo">{{ label }}</span>
          <span data-testid="closing-assignee">{{ task.assignee ?? 'Unassigned' }}</span>
        </span>
        <ClosingTypeSelect
          class="mt-1"
          :task="task"
          :types="types"
          :disabled="writesDisabled"
          :queue="writes"
          @changed="(type) => emit('typeChanged', type)"
          @saving="(saving) => (savingType = saving)"
        />
      </td>
      <td class="px-3 py-2">
        <AppPill
          v-if="task.closing"
          :tone="STATUS_TONES[task.status]"
          data-testid="closing-status"
          >{{ STATUS_LABELS[task.status] }}</AppPill
        >
        <ClosingStatusSelect
          v-else
          :task="task"
          :disabled="writesDisabled"
          :queue="writes"
          @changed="(change) => emit('statusChanged', change)"
          @saving="(saving) => (savingStatus = saving)"
        />
      </td>
      <td class="px-3 py-2 whitespace-nowrap" data-testid="closing-planned">
        {{ task.planned ? 'Planned' : 'Not planned' }}
      </td>
      <td :class="NUMBER_CELL" data-testid="closing-estimate">
        {{ formatSp(task.estimateAtStart) }}
      </td>
      <td :class="NUMBER_CELL" data-testid="closing-planned-sp">
        {{ formatSp(task.plannedSp) }}
      </td>
      <template v-if="task.closing">
        <td :class="NUMBER_CELL">{{ formatSp(task.closing.doneSp) }}</td>
        <td :class="NUMBER_CELL">{{ formatSp(task.closing.remainingSp) }}</td>
        <td :class="NUMBER_CELL" class="font-semibold" data-testid="closing-revised">
          {{ formatSp(task.closing.revisedTotal) }}
        </td>
      </template>
      <template v-else>
        <td :class="NUMBER_CELL">
          <input
            v-if="fixedSp(task, 'done')"
            value="0"
            type="text"
            readonly
            :class="inputClass"
            :aria-label="`Done story points of ${task.title}`"
            title="The task is Abandoned: it counts for nothing."
            data-testid="closing-done"
          />
          <input
            v-else
            v-model="done"
            type="text"
            inputmode="decimal"
            :class="inputClass"
            :aria-label="`Done story points of ${task.title}`"
            :aria-invalid="invalid.done ? 'true' : undefined"
            :aria-describedby="messageId"
            data-testid="closing-done"
          />
        </td>
        <td :class="NUMBER_CELL">
          <input
            v-if="fixedSp(task, 'remaining')"
            value="0"
            type="text"
            readonly
            :class="inputClass"
            :aria-label="`Remaining story points of ${task.title}`"
            :title="
              task.status === 'done'
                ? 'The task is Done: nothing remains.'
                : 'The task is Abandoned: it counts for nothing.'
            "
            data-testid="closing-remaining"
          />
          <input
            v-else
            v-model="remaining"
            type="text"
            inputmode="decimal"
            :class="inputClass"
            :aria-label="`Remaining story points of ${task.title}`"
            :aria-invalid="invalid.remaining ? 'true' : undefined"
            :aria-describedby="messageId"
            data-testid="closing-remaining"
          />
        </td>
        <td :class="NUMBER_CELL" class="font-semibold" data-testid="closing-revised">
          {{ formatSp(localRevisedTotal(task, { done, remaining, comment })) }}
        </td>
      </template>
      <td :class="NUMBER_CELL">
        <input
          :value="hours"
          type="text"
          inputmode="decimal"
          :class="inputClass"
          :title="`Tracked: ${formatDuration(trackedHours)} of working hours`"
          :aria-label="`Hours spent on ${task.title}`"
          :readonly="task.closing?.trackedHours !== undefined"
          :aria-invalid="invalid.hours ? 'true' : undefined"
          :aria-describedby="messageId"
          data-testid="closing-hours"
          @input="hours = ($event.target as HTMLInputElement).value"
        />
      </td>
    </tr>
    <tr v-if="task.closing">
      <td colspan="9" class="px-3 pb-2 text-xs text-text-muted" data-testid="closing-posted">
        Closing comment already posted by an earlier attempt{{
          task.closing.comment ? `: ${task.closing.comment}` : '.'
        }}
      </td>
    </tr>
    <tr v-else-if="showsComment">
      <td colspan="9" class="px-3 pb-2">
        <label class="flex max-w-160 flex-col gap-1 text-xs font-medium text-text-secondary">
          Comment (the revised total differs from the estimate at start)
          <textarea
            v-model="comment"
            rows="2"
            placeholder="Explain the gap with the estimate at start…"
            class="rounded-control border border-border-strong bg-surface px-2.5 py-1.5 text-[13px] font-normal text-text placeholder:text-text-muted aria-invalid:border-danger"
            :aria-invalid="invalid.comment ? 'true' : undefined"
            :aria-describedby="messageId"
            data-testid="closing-comment"
          />
        </label>
      </td>
    </tr>
    <tr v-if="messages.length > 0">
      <td colspan="9" class="p-0">
        <ul :id="messageId" class="sr-only">
          <li
            v-for="message in messages"
            :key="message.code"
            data-testid="closing-violation"
            :data-code="message.code"
          >
            {{ message.message }}
          </li>
        </ul>
      </td>
    </tr>
  </tbody>
</template>
