<script setup lang="ts">
import { computed, onMounted, shallowRef } from 'vue';
import { RouterLink } from 'vue-router';
import ReportFilterBar from '../components/sprints/ReportFilterBar.vue';
import {
  COMMENT_KINDS,
  SPRINT_STATES,
  assigneeLabel,
  hasReportFilters,
  repoNamer,
  rowKey,
  shortRef,
  sprintDates,
  sprintEndpoint,
  statusLabel,
  statusTone,
  uniqueByMessage,
  type ConsistencyBody,
} from '../components/sprints/sprints.js';
import { useSprintReport } from '../components/sprints/useSprintReport.js';
import { useRepoNames } from '../composables/useRepoNames.js';
import { formatSp, taskPath } from '../components/task/task.js';
import { sprintTitle } from '@kanbai/sprint-planning';
import AppIcon from '../components/ui/AppIcon.vue';
import AppPill from '../components/ui/AppPill.vue';
import EmptyState from '../components/ui/EmptyState.vue';
import ErrorBanner from '../components/ui/ErrorBanner.vue';
import WarningList from '../components/ui/WarningList.vue';
import { useApi } from '../composables/useApi.js';

/**
 * `/reports/:number`: the tasks of one sprint, active or closed, with their sprint values (status
 * at start and at end, story points, relevant comments), filtered (filters kept in the URL query),
 * and the warnings about the sprint history, including the consistency check of the closing
 * comments against the milestone summaries.
 */
const { number, report, sprint, repos, filters, knownTypes, knownAssignees, loadError, loading } =
  useSprintReport();
const consistencyApi = useApi();
const consistency = shallowRef<ConsistencyBody | null>(null);

const rows = computed(() => report.value?.rows ?? []);
const { nameOf, repoLabel } = useRepoNames();
const repoName = computed(() => repoNamer(rows.value, nameOf));
const totals = computed(
  () => report.value?.totals ?? { plannedSp: 0, doneSp: null, notPlannedDoneSp: 0 },
);
// The meeting report has no filters: it always shows the whole sprint.
const reportLink = computed(() => `/reports/${String(number.value)}/report`);

const historyWarnings = computed(() =>
  uniqueByMessage([...(consistency.value?.mismatches ?? []), ...(report.value?.warnings ?? [])]),
);
const repoWarnings = computed(() =>
  uniqueByMessage([
    ...(report.value?.repoWarnings ?? []),
    ...(consistency.value?.repoWarnings ?? []),
  ]),
);

onMounted(async () => {
  const current = number.value;
  if (current === null) return;
  const body = await consistencyApi.call((api) =>
    sprintEndpoint(api).consistency.$get({ param: { number: String(current) } }),
  );
  if (body !== undefined) consistency.value = body;
});
</script>

<template>
  <div class="flex flex-col gap-4" data-testid="view-sprint">
    <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
      <h2 class="m-0 text-base font-semibold" data-testid="sprint-name">
        {{ number === null ? 'Sprint' : sprintTitle(number, report?.team ?? null) }}
      </h2>
      <template v-if="report">
        <AppPill :tone="SPRINT_STATES[report.state].tone" data-testid="sprint-state">{{
          SPRINT_STATES[report.state].label
        }}</AppPill>
        <span class="text-[13px] text-text-secondary" data-testid="sprint-dates">{{
          sprintDates(report)
        }}</span>
      </template>
      <span class="flex-1" />
      <RouterLink
        :to="reportLink"
        class="inline-flex items-center gap-1 text-[13px] font-semibold text-accent-text"
        data-testid="sprint-report-link"
      >
        <AppIcon name="meeting" :size="14" />
        Meeting report
      </RouterLink>
    </div>
    <p v-if="sprint" class="m-0 text-xs text-text-muted" data-testid="sprint-repos">
      {{ sprint.repos.map(({ repo }) => repoLabel(repo)).join(' · ') }}
    </p>

    <ReportFilterBar
      v-model="filters"
      :repos="repos"
      :types="knownTypes"
      :assignees="knownAssignees"
    />

    <WarningList
      title="The sprint milestones disagree."
      :warnings="report?.sprintWarnings ?? []"
      data-testid="sprint-warnings"
    />
    <WarningList
      title="The sprint history is not consistent."
      :warnings="historyWarnings"
      data-testid="consistency-warnings"
    />
    <WarningList
      title="Some repositories cannot be read: their tasks are missing."
      :warnings="repoWarnings"
      data-testid="repo-warnings"
    />
    <ErrorBanner
      v-if="consistencyApi.error.value && !loadError"
      :error="consistencyApi.error.value"
      title="The consistency check failed."
    />
    <ErrorBanner v-if="loadError" :error="loadError" title="The sprint cannot be read." />

    <p v-if="report === null && loading" class="m-0 text-[13px] text-text-muted">Loading…</p>
    <EmptyState
      v-else-if="report !== null && rows.length === 0"
      :title="hasReportFilters(filters) ? 'No task matches the filters' : 'No task in this sprint'"
      icon="sprints"
      data-testid="sprint-empty"
    />
    <template v-else-if="report !== null">
      <p class="m-0 text-xs text-text-muted" data-testid="sprint-totals">
        {{ rows.length }} task{{ rows.length === 1 ? '' : 's' }} · Planned
        {{ formatSp(totals.plannedSp) }} SP · Done
        {{ totals.doneSp === null ? '-' : `${formatSp(totals.doneSp)} SP` }}
      </p>
      <ul class="m-0 flex list-none flex-col gap-2 p-0" data-testid="sprint-tasks">
        <li
          v-for="row in rows"
          :key="rowKey(row)"
          class="flex flex-col gap-2 rounded-card border border-border bg-surface px-3.5 py-3"
          data-testid="sprint-task"
          :data-ref="shortRef(row.ref)"
        >
          <div class="flex flex-wrap items-center gap-2">
            <span class="font-mono text-xs text-text-muted"
              >{{ repoName(row) }}#{{ row.ref.number }}</span
            >
            <RouterLink
              :to="taskPath(rowKey(row))"
              class="min-w-48 flex-1 text-[13px] font-semibold text-text hover:text-accent-text"
              >{{ row.title || '(untitled)' }}</RouterLink
            >
            <AppPill v-if="row.type" tone="blue">{{ row.type }}</AppPill>
            <AppPill v-if="!row.planned" tone="violet" data-testid="not-planned"
              >Not planned</AppPill
            >
            <span class="text-xs text-text-secondary" data-testid="task-assignee">{{
              assigneeLabel(row)
            }}</span>
          </div>
          <dl class="m-0 flex flex-wrap gap-x-5 gap-y-1 text-xs">
            <div class="flex items-center gap-1.5">
              <dt class="text-text-muted">Status</dt>
              <dd class="m-0 inline-flex items-center gap-1" data-testid="task-statuses">
                <AppPill :tone="statusTone(row.statusAtStart)">{{
                  statusLabel(row.statusAtStart)
                }}</AppPill>
                →
                <AppPill :tone="statusTone(row.statusAtEnd)">{{
                  statusLabel(row.statusAtEnd)
                }}</AppPill>
              </dd>
            </div>
            <div class="flex gap-1.5">
              <dt class="text-text-muted">Estimated at start</dt>
              <dd class="m-0 tabular-nums">{{ formatSp(row.estimatedSpAtStart) }}</dd>
            </div>
            <div class="flex gap-1.5">
              <dt class="text-text-muted">Planned</dt>
              <dd class="m-0 tabular-nums">{{ formatSp(row.plannedSp) }}</dd>
            </div>
            <div class="flex gap-1.5">
              <dt class="text-text-muted">Done</dt>
              <dd class="m-0 tabular-nums" data-testid="task-done-sp">
                {{ formatSp(row.doneSp) }}
              </dd>
            </div>
            <div class="flex gap-1.5">
              <dt class="text-text-muted">Remaining</dt>
              <dd class="m-0 tabular-nums">{{ formatSp(row.remainingSp) }}</dd>
            </div>
            <div class="flex gap-1.5">
              <dt class="text-text-muted">Revised total</dt>
              <dd class="m-0 tabular-nums">{{ formatSp(row.revisedTotal) }}</dd>
            </div>
          </dl>
          <ul
            v-if="row.comments.length > 0"
            class="m-0 flex list-none flex-col gap-1 border-t border-border p-0 pt-2 text-[13px]"
          >
            <li
              v-for="(comment, index) in row.comments"
              :key="index"
              data-testid="task-comment"
              :data-kind="comment.kind"
            >
              <strong class="font-semibold">{{ COMMENT_KINDS[comment.kind] }}:</strong>
              {{ comment.text }}
            </li>
          </ul>
        </li>
      </ul>
    </template>
  </div>
</template>
