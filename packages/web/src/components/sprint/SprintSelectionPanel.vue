<script setup lang="ts">
import { computed } from 'vue';
import { RouterLink } from 'vue-router';
import AppButton from '../ui/AppButton.vue';
import AppIcon from '../ui/AppIcon.vue';
import { useRepoNames } from '../../composables/useRepoNames.js';
import { formatSp, taskPath } from '../task/task.js';
import { type CapacityHistory, type StartWarning } from './sprint.js';
import { averageCapacity, sprintTitle } from '@kanbai/sprint-planning';
import type { SelectionEntry } from './useSprintStart.js';

/**
 * Selected tasks of the sprint start (v1 `SprintPreparation`): the planned story points of each
 * task, the violations the server found, the total, the capacity of the last closed sprints and
 * the warnings that need a confirmation. Every rule is the server's (`POST /api/sprints/preview`);
 * the parent sends the values and passes the answer back. A title opens the task in a new tab,
 * so the selection stays as it is.
 */
const { repoLabel } = useRepoNames();
const props = defineProps<{
  sprint: number | null;
  resume?: boolean;
  /** Team of the sprint, null without team. */
  team?: string | null;
  entries: readonly SelectionEntry[];
  totalPlannedSp: number;
  capacity: CapacityHistory | null;
  warnings: readonly StartWarning[];
  /** A preview is pending: the violations and warnings shown may be stale. */
  checking: boolean;
  canStart: boolean;
  starting: boolean;
}>();
const emit = defineEmits<{
  planned: [ref: string, text: string];
  remove: [ref: string];
  start: [];
}>();

const average = computed(() =>
  props.capacity === null ? null : averageCapacity(props.capacity.sprints),
);
const capacityWarning = computed(
  () => props.warnings.find((warning) => warning.code === 'capacity-deviation') ?? null,
);
const otherWarnings = computed(() =>
  props.warnings.filter((warning) => warning.code !== 'capacity-deviation'),
);

const inputClass =
  'min-h-7 w-20 rounded-control border bg-surface px-2 text-right text-[13px] text-text tabular-nums';
</script>

<template>
  <aside
    class="flex flex-col gap-4 rounded-card border border-border bg-surface p-4"
    aria-label="Selected tasks"
    data-testid="selection-panel"
  >
    <header class="flex items-baseline justify-between gap-2">
      <h2 class="m-0 text-sm font-semibold">
        {{ sprint === null ? 'New sprint' : sprintTitle(sprint, team ?? null) }}
      </h2>
      <span class="text-xs text-text-muted" data-testid="selection-count">
        {{ entries.length }} task{{ entries.length === 1 ? '' : 's' }} selected
      </span>
    </header>

    <p v-if="entries.length === 0" class="m-0 text-[13px] text-text-muted">
      Select tasks in the backlog to plan the sprint.
    </p>
    <ul v-else class="m-0 flex list-none flex-col gap-2 p-0">
      <li
        v-for="entry in entries"
        :key="entry.item.ref"
        class="flex flex-col gap-1 border-b border-border pb-2 last:border-b-0 last:pb-0"
        data-testid="selected-task"
        :data-ref="entry.item.ref"
      >
        <div class="flex items-start gap-2">
          <span class="flex min-w-0 flex-1 flex-col">
            <RouterLink
              :to="taskPath(entry.item.ref)"
              target="_blank"
              rel="noopener"
              class="truncate text-[13px] font-medium text-text no-underline hover:underline"
              data-testid="selected-title"
              >{{ entry.item.title }}</RouterLink
            >
            <span class="text-[11px] text-text-muted"
              >{{ repoLabel(entry.item.repo) }} #{{ entry.item.number }}
              · estimate
              <span data-testid="selected-estimate">{{ formatSp(entry.item.estimate) }}</span></span
            >
          </span>
          <label class="flex items-center gap-1.5 text-xs text-text-secondary">
            Planned
            <input
              type="text"
              inputmode="decimal"
              :class="[
                inputClass,
                entry.violations.length > 0 ? 'border-danger-border' : 'border-border-strong',
              ]"
              :value="entry.planned"
              :aria-invalid="entry.violations.length > 0"
              :aria-label="`Planned story points of ${entry.item.ref}`"
              data-testid="planned-input"
              @input="emit('planned', entry.item.ref, ($event.target as HTMLInputElement).value)"
            />
          </label>
          <AppButton
            variant="ghost"
            size="sm"
            icon="close"
            :aria-label="`Remove ${entry.item.ref} from the selection`"
            data-testid="selected-remove"
            @click="emit('remove', entry.item.ref)"
          />
        </div>
        <ul
          v-if="entry.violations.length > 0"
          role="alert"
          class="m-0 list-none p-0 text-xs text-danger-text"
        >
          <li v-for="(violation, index) in entry.violations" :key="index" data-testid="violation">
            {{ violation }}
          </li>
        </ul>
      </li>
    </ul>

    <p class="m-0 flex items-baseline justify-between text-[13px]" data-testid="planned-total">
      <span class="font-semibold">Total planned</span>
      <span class="tabular-nums"
        ><strong>{{ formatSp(totalPlannedSp) }}</strong> SP</span
      >
    </p>

    <section class="flex flex-col gap-1.5" aria-label="Capacity" data-testid="capacity">
      <h3 class="m-0 text-xs font-semibold tracking-wider text-text-muted uppercase">
        Capacity of the last sprints
      </h3>
      <p
        v-if="capacity === null || capacity.sprints.length === 0"
        class="m-0 text-xs text-text-muted"
        data-testid="capacity-empty"
      >
        No closed sprint yet: no capacity to compare with.
      </p>
      <template v-else>
        <table class="w-full border-collapse text-xs">
          <thead>
            <tr class="text-left text-text-muted">
              <th class="py-0.5 font-medium">Sprint</th>
              <th class="py-0.5 font-medium">Closed on</th>
              <th class="py-0.5 text-right font-medium">Done SP</th>
              <th class="py-0.5 text-right font-medium">Not planned</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="sprintRow in capacity.sprints"
              :key="sprintRow.sprint"
              class="border-t border-border"
              data-testid="capacity-sprint"
            >
              <td class="py-0.5">Sprint {{ sprintRow.sprint }}</td>
              <td class="py-0.5">{{ sprintRow.closedOn ?? '-' }}</td>
              <td class="py-0.5 text-right tabular-nums" data-testid="capacity-planned">
                {{ formatSp(sprintRow.plannedDoneSp) }}
              </td>
              <td
                class="py-0.5 text-right text-text-muted tabular-nums"
                data-testid="capacity-not-planned"
              >
                {{ formatSp(sprintRow.notPlannedDoneSp) }}
              </td>
            </tr>
          </tbody>
        </table>
        <p class="m-0 text-xs text-text-secondary" data-testid="capacity-average">
          Average of planned Done SP: <strong>{{ formatSp(average) }}</strong> SP. Not planned tasks
          do not count.
        </p>
      </template>
      <ul
        v-if="capacity !== null && capacity.warnings.length > 0"
        class="m-0 list-none p-0 text-xs text-warning-text"
      >
        <li v-for="(warning, index) in capacity.warnings" :key="index">{{ warning.message }}</li>
      </ul>
    </section>

    <div
      v-if="capacityWarning"
      role="status"
      class="flex items-start gap-2 rounded-control border border-border bg-warning-soft px-3 py-2 text-[13px] text-warning-text"
      data-testid="capacity-warning"
    >
      <AppIcon name="alert" class="mt-0.5" />
      <span>{{ capacityWarning.message }}</span>
    </div>
    <div
      v-for="warning in otherWarnings"
      :key="warning.code"
      role="status"
      class="flex items-start gap-2 rounded-control border border-border bg-warning-soft px-3 py-2 text-[13px] text-warning-text"
      data-testid="start-warning"
      :data-code="warning.code"
    >
      <AppIcon name="alert" class="mt-0.5" />
      <span>{{ warning.message }}</span>
    </div>

    <div class="flex items-center justify-end gap-2">
      <span v-if="checking" class="text-xs text-text-muted" data-testid="checking">Checking…</span>
      <AppButton
        variant="primary"
        icon="sprints"
        :disabled="!canStart || checking || starting"
        :data-testid="resume ? 'resume-start' : 'start-sprint'"
        @click="emit('start')"
      >
        {{
          sprint === null
            ? 'Start the sprint'
            : `${resume ? 'Finish starting' : 'Start'} ${sprintTitle(sprint, team ?? null)}`
        }}
      </AppButton>
    </div>
  </aside>
</template>
