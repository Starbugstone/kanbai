<script setup lang="ts">
import { computed, ref } from 'vue';
import { RouterLink } from 'vue-router';
import ConfluenceCopyButton from '../components/sprints/ConfluenceCopyButton.vue';
import SprintTimeSection from '../components/sprints/SprintTimeSection.vue';
import {
  COMMENT_KINDS,
  SPRINT_STATES,
  assigneeLabel,
  assigneeSortKey,
  repoNamer,
  rowKey,
  sprintDates,
  statusLabel,
  statusTone,
  uniqueByMessage,
  valueTones,
  type ExportColumn,
  type SprintTaskStatus,
} from '../components/sprints/sprints.js';
import { useSprintReport } from '../components/sprints/useSprintReport.js';
import { useRepoNames } from '../composables/useRepoNames.js';
import { taskPath } from '../components/task/task.js';
import { sprintTitle } from '@kanbai/sprint-planning';
import AppIcon from '../components/ui/AppIcon.vue';
import AppPill from '../components/ui/AppPill.vue';
import EmptyState from '../components/ui/EmptyState.vue';
import ErrorBanner from '../components/ui/ErrorBanner.vue';
import WarningList from '../components/ui/WarningList.vue';

/**
 * `/reports/:number/report`: the meeting report of a sprint (v1 `SprintMeetingView`), one table
 * row per task of the whole sprint (no filters: the sprint screen has them), sorted by the column
 * whose header was clicked (again for the reverse order). Projects, types and statuses are
 * colored pills; the assignee reads `Unassigned` when there is none, `-` when the issue could not
 * be read. No story points or status at start: the sprint screen has them. For an active sprint
 * the end values read `-`; a Not planned task expects nothing (`-`). Read only, and never the
 * Definition of Done. The time section follows the tasks.
 */
const { number, report, loadError, loading } = useSprintReport({ filtered: false });

const rows = computed(() => report.value?.rows ?? []);
const { nameOf } = useRepoNames();
const repoName = computed(() => repoNamer(rows.value, nameOf));
const sprintLink = computed(() => `/reports/${String(number.value)}`);
const projectTone = computed(() => valueTones(rows.value.map((row) => repoName.value(row))));
const typeTone = computed(() =>
  valueTones(rows.value.flatMap((row) => (row.type === null ? [] : [row.type]))),
);
const warnings = computed(() =>
  uniqueByMessage([...(report.value?.sprintWarnings ?? []), ...(report.value?.warnings ?? [])]),
);

type Row = (typeof rows.value)[number];

/** Expected status of a row: a Not planned task expects nothing. */
function expectedStatus(row: Row): SprintTaskStatus | null {
  return row.expectedStatus === 'not-planned' ? null : row.expectedStatus;
}

/**
 * The columns, with the value each one sorts on and the column of the Confluence export, so that
 * the copy keeps the sort of the screen.
 */
const COLUMNS: readonly {
  label: string;
  sortValue: (row: Row) => string | number;
  exportColumn: ExportColumn;
}[] = [
  { label: 'Project', sortValue: (row) => repoName.value(row), exportColumn: 'project' },
  { label: 'Issue', sortValue: (row) => row.ref.number, exportColumn: 'issue' },
  { label: 'Title', sortValue: (row) => row.title, exportColumn: 'title' },
  { label: 'Type', sortValue: (row) => row.type ?? '', exportColumn: 'type' },
  { label: 'Assignee', sortValue: assigneeSortKey, exportColumn: 'assignee' },
  {
    label: 'Status at end',
    sortValue: (row) => statusLabel(row.statusAtEnd),
    exportColumn: 'statusAtEnd',
  },
  {
    label: 'Expected status',
    sortValue: (row) => statusLabel(expectedStatus(row)),
    exportColumn: 'expectedStatus',
  },
  { label: 'Comments', sortValue: (row) => row.comments.length, exportColumn: 'comments' },
];

/** The column the rows are sorted on, null for the order of the report. */
const sort = ref<{ column: string; descending: boolean } | null>(null);

function sortBy(column: string): void {
  sort.value =
    sort.value?.column === column
      ? { column, descending: !sort.value.descending }
      : { column, descending: false };
}

/** The sort of the screen, for the export. */
const exportSort = computed(() => {
  const current = sort.value;
  const column = COLUMNS.find((candidate) => candidate.label === current?.column)?.exportColumn;
  return current === null || column === undefined
    ? null
    : { column, descending: current.descending };
});

const sortedRows = computed(() => {
  const current = sort.value;
  const column = COLUMNS.find((candidate) => candidate.label === current?.column);
  if (current === null || column === undefined) return rows.value;
  return [...rows.value].sort((a, b) => {
    const x = column.sortValue(a);
    const y = column.sortValue(b);
    const order =
      typeof x === 'number' && typeof y === 'number'
        ? x - y
        : String(x).localeCompare(String(y), undefined, { numeric: true });
    return current.descending ? -order : order;
  });
});
</script>

<template>
  <div class="flex flex-col gap-4" data-testid="view-sprint-report">
    <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
      <h2 class="m-0 text-base font-semibold" data-testid="report-name">
        {{ number === null ? 'Sprint' : sprintTitle(number, report?.team ?? null) }} · meeting
        report
      </h2>
      <template v-if="report">
        <AppPill :tone="SPRINT_STATES[report.state].tone" data-testid="report-state">{{
          SPRINT_STATES[report.state].label
        }}</AppPill>
        <span class="text-[13px] text-text-secondary" data-testid="report-dates">{{
          sprintDates(report)
        }}</span>
      </template>
      <span class="flex-1" />
      <ConfluenceCopyButton
        v-if="number !== null && report !== null"
        :number="number"
        :sort="exportSort"
        :disabled-reason="rows.length === 0 ? 'The report has no task to copy.' : undefined"
      />
      <RouterLink
        :to="sprintLink"
        class="inline-flex items-center gap-1 text-[13px] font-semibold text-accent-text"
        data-testid="report-sprint-link"
      >
        <AppIcon name="sprints" :size="14" />
        {{ number === null ? 'Sprint' : sprintTitle(number, report?.team ?? null) }}
      </RouterLink>
    </div>

    <WarningList
      title="Some values of the sprint history need a check."
      :warnings="warnings"
      data-testid="report-warnings"
    />
    <WarningList
      title="Some repositories cannot be read: their tasks are missing."
      :warnings="report?.repoWarnings ?? []"
      data-testid="repo-warnings"
    />
    <ErrorBanner v-if="loadError" :error="loadError" title="The report cannot be read." />

    <p v-if="report === null && loading" class="m-0 text-[13px] text-text-muted">Loading…</p>
    <EmptyState
      v-else-if="report !== null && rows.length === 0"
      title="No task in this sprint"
      icon="meeting"
      data-testid="report-empty"
    />
    <div
      v-else-if="report !== null"
      class="overflow-x-auto rounded-card border border-border bg-surface"
    >
      <table class="w-full border-collapse text-[13px]" data-testid="report-table">
        <thead>
          <tr class="border-b border-border text-left align-bottom text-xs text-text-muted">
            <th
              v-for="column in COLUMNS"
              :key="column.label"
              class="px-2 py-2 font-semibold"
              :aria-sort="
                sort?.column === column.label
                  ? sort.descending
                    ? 'descending'
                    : 'ascending'
                  : undefined
              "
              data-testid="report-column"
            >
              <button
                type="button"
                class="inline-flex cursor-pointer items-center gap-0.5 border-0 bg-transparent p-0 text-left text-xs font-semibold text-text-muted hover:text-text"
                :data-column="column.label"
                data-testid="report-sort"
                @click="sortBy(column.label)"
              >
                {{ column.label
                }}<AppIcon
                  name="chevron"
                  :size="10"
                  :class="[
                    sort?.column === column.label ? 'opacity-100' : 'opacity-0',
                    sort?.column === column.label && !sort.descending ? 'rotate-180' : '',
                  ]"
                />
              </button>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="row in sortedRows"
            :key="rowKey(row)"
            class="border-b border-border align-middle last:border-b-0"
            data-testid="report-row"
          >
            <td class="px-2 py-2 whitespace-nowrap" data-testid="report-project">
              <AppPill :tone="projectTone(repoName(row))">{{ repoName(row) }}</AppPill>
            </td>
            <td class="px-2 py-2 font-mono text-xs whitespace-nowrap">
              <a v-if="row.webUrl" :href="row.webUrl" target="_blank" rel="noopener noreferrer"
                >#{{ row.ref.number }}</a
              >
              <template v-else>#{{ row.ref.number }}</template>
            </td>
            <td class="min-w-40 px-2 py-2">
              <RouterLink
                :to="taskPath(rowKey(row))"
                class="font-semibold text-text hover:text-accent-text"
                >{{ row.title || '(untitled)' }}</RouterLink
              >
            </td>
            <td class="px-2 py-2 whitespace-nowrap" data-testid="report-type">
              <AppPill v-if="row.type !== null" :tone="typeTone(row.type)">{{ row.type }}</AppPill>
              <template v-else>-</template>
            </td>
            <td class="px-2 py-2 whitespace-nowrap" data-testid="report-assignee">
              <span :class="row.assignee === null ? 'text-text-muted' : ''">{{
                assigneeLabel(row)
              }}</span>
            </td>
            <td class="px-2 py-2 whitespace-nowrap" data-testid="report-end">
              <AppPill v-if="row.statusAtEnd !== null" :tone="statusTone(row.statusAtEnd)">{{
                statusLabel(row.statusAtEnd)
              }}</AppPill>
              <template v-else>-</template>
            </td>
            <td class="px-2 py-2 whitespace-nowrap" data-testid="report-expected">
              <AppPill
                v-if="expectedStatus(row) !== null"
                :tone="statusTone(expectedStatus(row))"
                >{{ statusLabel(expectedStatus(row)) }}</AppPill
              >
              <template v-else>-</template>
            </td>
            <td class="min-w-44 px-2 py-2">
              <template v-if="row.comments.length === 0">-</template>
              <p
                v-for="(comment, index) in row.comments"
                :key="index"
                class="m-0"
                data-testid="report-comment"
                :data-kind="comment.kind"
              >
                <strong class="font-semibold">{{ COMMENT_KINDS[comment.kind] }}:</strong>
                {{ comment.text }}
              </p>
            </td>
          </tr>
        </tbody>
        <tfoot>
          <tr
            class="border-t border-border-strong text-xs font-semibold"
            data-testid="report-totals"
          >
            <td class="px-2 py-2" :colspan="COLUMNS.length">
              {{ rows.length }} task{{ rows.length === 1 ? '' : 's' }}
            </td>
          </tr>
        </tfoot>
      </table>
    </div>
    <SprintTimeSection :number="number" />
  </div>
</template>
