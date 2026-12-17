<script setup lang="ts">
import { useRepoNames } from '../../composables/useRepoNames.js';
import { computed } from 'vue';
import { STATUS_LABELS } from '../task/task.js';
import AppButton from '../ui/AppButton.vue';
import {
  REPORT_STATUSES,
  hasReportFilters,
  type ReportFilterKey,
  type ReportFilters,
} from './sprints.js';

/**
 * Filters of the sprint screens: one drop-down per filter of `GET /api/sprints/:number/report`,
 * each taking one value. The filters live in the parent (`v-model`).
 */
const props = defineProps<{
  /** `host/path` of each repository of the sprint. */
  repos: readonly string[];
  /** Type keys and logins seen in the sprint. */
  types: readonly string[];
  assignees: readonly string[];
}>();
const model = defineModel<ReportFilters>({ required: true });

/** Value of the "every task" option. An empty value means "none", so it cannot stand for it. */
const ALL = '*';

interface Choice {
  readonly value: string;
  readonly label: string;
}

const { repoLabelOr } = useRepoNames();
/** A `host/path` value, shown as the display name of its repository when it has one. */
function labelOf(value: string): string {
  const slash = value.indexOf('/');
  return repoLabelOr({ host: value.slice(0, slash), path: value.slice(slash + 1) }, value);
}

/** The choices, plus the selected value when the choices do not hold it (from a URL). */
function withSelected(key: ReportFilterKey, choices: Choice[]): Choice[] {
  const selected = model.value[key];
  if (selected === undefined || choices.some((choice) => choice.value === selected)) return choices;
  return [...choices, { value: selected, label: selected === '' ? '(none)' : selected }];
}

const groups = computed(() => [
  {
    key: 'repo' as const,
    title: 'Repository',
    all: 'All repositories',
    choices: withSelected(
      'repo',
      props.repos.map((repo) => ({ value: repo, label: labelOf(repo) })),
    ),
  },
  {
    key: 'type' as const,
    title: 'Type',
    all: 'All types',
    choices: withSelected('type', [
      ...props.types.map((type) => ({ value: type, label: type })),
      { value: '', label: 'No type' },
    ]),
  },
  {
    key: 'assignee' as const,
    title: 'Assignee',
    all: 'Everyone',
    choices: withSelected('assignee', [
      { value: '', label: 'Unassigned' },
      ...props.assignees.map((login) => ({ value: login, label: login })),
    ]),
  },
  {
    key: 'status' as const,
    title: 'Status',
    all: 'All statuses',
    choices: REPORT_STATUSES.map((status) => ({ value: status, label: STATUS_LABELS[status] })),
  },
]);

function set(key: ReportFilterKey, value: string): void {
  const next: ReportFilters = { ...model.value };
  const status = REPORT_STATUSES.find((candidate) => candidate === value);
  if (value === ALL) delete next[key];
  else if (key !== 'status') next[key] = value;
  else if (status !== undefined) next.status = status;
  model.value = next;
}
</script>

<template>
  <div
    class="flex flex-wrap items-center gap-2"
    role="group"
    aria-label="Filters"
    data-testid="report-filters"
  >
    <span class="mr-1 text-xs font-semibold text-text-muted">Filters</span>
    <label
      v-for="group in groups"
      :key="group.key"
      class="inline-flex items-center gap-1.5 text-xs text-text-secondary"
    >
      {{ group.title }}
      <select
        class="min-h-7 rounded-control border px-2 text-xs"
        :class="
          model[group.key] === undefined
            ? 'border-border-strong bg-surface text-text'
            : 'border-accent bg-accent-soft text-accent-text'
        "
        :value="model[group.key] ?? ALL"
        :data-testid="`report-filter-${group.key}`"
        @change="set(group.key, ($event.target as HTMLSelectElement).value)"
      >
        <option :value="ALL">{{ group.all }}</option>
        <option v-for="choice in group.choices" :key="choice.value" :value="choice.value">
          {{ choice.label }}
        </option>
      </select>
    </label>
    <AppButton
      v-if="hasReportFilters(model)"
      variant="ghost"
      size="sm"
      icon="close"
      data-testid="report-filters-clear"
      @click="model = {}"
    >
      Clear filters
    </AppButton>
  </div>
</template>
