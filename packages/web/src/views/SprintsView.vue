<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, useId } from 'vue';
import { RouterLink } from 'vue-router';
import { repoHostPath } from '../components/repositories/repositories.js';
import ConfluenceCopyButton from '../components/sprints/ConfluenceCopyButton.vue';
import {
  SPRINT_STATES,
  sprintDates,
  type Sprint,
  type SprintListBody,
} from '../components/sprints/sprints.js';
import { formatSp } from '../components/task/task.js';
import AppIcon from '../components/ui/AppIcon.vue';
import AppPill from '../components/ui/AppPill.vue';
import EmptyState from '../components/ui/EmptyState.vue';
import ErrorBanner from '../components/ui/ErrorBanner.vue';
import WarningList from '../components/ui/WarningList.vue';
import { useApi } from '../composables/useApi.js';
import { useRepoNames } from '../composables/useRepoNames.js';

/**
 * `/reports`: every sprint, highest number first, with its state, dates, repositories and story
 * points, and the sprint warnings. The server sums the story points of each sprint
 * (`GET /api/sprints?totals=true`). Each row copies its meeting report for Confluence.
 */
const listApi = useApi();
const { repoLabel } = useRepoNames();

const body = shallowRef<SprintListBody | null>(null);

const sprints = computed<readonly Sprint[]>(() => body.value?.sprints ?? []);
const active = computed(
  () => sprints.value.find((sprint) => sprint.number === body.value?.activeSprint) ?? null,
);
const repoWarnings = computed(() => body.value?.repoWarnings ?? []);
const sprintWarnings = computed(() => body.value?.warnings ?? []);
const sprintWarningsTitle = computed(() =>
  sprintWarnings.value.every((warning) => warning.code === 'team-not-set')
    ? ''
    : 'The sprint milestones disagree.',
);
/** The sprint whose meeting report was copied last: the clipboard holds it. */
const lastCopied = ref<number | null>(null);
/** The sentence above the table that says why no row may copy. */
const copyDisabledId = useId();
/**
 * Why no row may copy: a repository that cannot be read (its milestones or its issues; the server
 * warns about both) is missing from the reports, so a copy would miss its tasks without a word.
 */
const copyDisabledReason = computed(() =>
  repoWarnings.value.length > 0
    ? 'Copy for Confluence is off while a repository cannot be read: a copy would miss its tasks.'
    : undefined,
);

async function load(): Promise<void> {
  const read = await listApi.call((api) => api.api.sprints.$get({ query: { totals: 'true' } }));
  if (read !== undefined) body.value = read;
}

onMounted(() => void load());
</script>

<template>
  <div class="flex flex-col gap-4" data-testid="view-sprints">
    <div class="flex justify-end">
      <span v-if="body !== null" class="text-xs text-text-muted" data-testid="sprints-count">
        {{ sprints.length }} sprint{{ sprints.length === 1 ? '' : 's' }}
      </span>
    </div>

    <WarningList
      :title="sprintWarningsTitle"
      :warnings="sprintWarnings"
      data-testid="sprint-warnings"
    />
    <WarningList
      :title="
        repoWarnings.length === 1
          ? 'One repository cannot be read: its sprints are missing.'
          : `${repoWarnings.length} repositories cannot be read: their sprints are missing.`
      "
      :warnings="repoWarnings"
      data-testid="repo-warnings"
    />
    <ErrorBanner
      v-if="listApi.error.value"
      :error="listApi.error.value"
      title="The sprints cannot be read."
    />

    <p v-if="body === null && listApi.loading.value" class="m-0 text-[13px] text-text-muted">
      Loading…
    </p>
    <EmptyState
      v-else-if="body !== null && sprints.length === 0"
      title="No sprint yet"
      icon="sprints"
      data-testid="sprints-empty"
    >
      <template #description>
        <p class="m-0">
          A sprint is a <code class="font-mono text-xs">Sprint N</code> milestone in the followed
          repositories. Start one from the Backlog, with the tasks that are Ready.
        </p>
      </template>
      <RouterLink
        to="/backlog"
        class="text-[13px] font-semibold text-accent-text"
        data-testid="sprints-empty-backlog"
        >Open the Backlog</RouterLink
      >
    </EmptyState>
    <template v-else-if="body !== null">
      <p
        v-if="copyDisabledReason !== undefined"
        :id="copyDisabledId"
        class="m-0 text-xs text-text-secondary"
        data-testid="copy-disabled"
      >
        {{ copyDisabledReason }}
      </p>
      <div class="overflow-x-auto rounded-card border border-border bg-surface">
        <table class="w-full border-collapse text-[13px]" data-testid="sprints-table">
          <thead>
            <tr class="border-b border-border text-left text-xs text-text-muted">
              <th class="px-3 py-2 font-semibold">Sprint</th>
              <th class="px-3 py-2 font-semibold">State</th>
              <th class="px-3 py-2 font-semibold">Dates</th>
              <th class="px-3 py-2 font-semibold">Repositories</th>
              <th class="px-3 py-2 text-right font-semibold">Planned SP</th>
              <th class="px-3 py-2 text-right font-semibold">Done SP</th>
              <th class="px-3 py-2 font-semibold"><span class="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="sprint in sprints"
              :key="sprint.number"
              class="border-b border-border last:border-b-0"
              :data-testid="`sprint-row-${sprint.number}`"
            >
              <td class="px-3 py-2 font-semibold">
                <RouterLink
                  :to="`/reports/${sprint.number}`"
                  class="text-text hover:text-accent-text"
                  data-testid="sprint-link"
                  >{{ sprint.name }}</RouterLink
                >
              </td>
              <td class="px-3 py-2">
                <span class="inline-flex flex-wrap gap-1">
                  <AppPill :tone="SPRINT_STATES[sprint.state].tone" data-testid="sprint-state">{{
                    SPRINT_STATES[sprint.state].label
                  }}</AppPill>
                  <AppPill
                    v-if="active?.number === sprint.number && sprint.state !== 'active'"
                    tone="accent"
                    data-testid="sprint-active"
                    >Active</AppPill
                  >
                </span>
              </td>
              <td class="px-3 py-2 whitespace-nowrap" data-testid="sprint-dates">
                {{ sprintDates(sprint) }}
              </td>
              <td class="px-3 py-2" data-testid="sprint-repos">
                <ul class="m-0 flex list-none flex-col gap-0.5 p-0">
                  <li v-for="entry in sprint.repos" :key="repoHostPath(entry.repo)">
                    {{ repoLabel(entry.repo) }}
                    <span v-if="sprint.state === 'mixed'" class="text-xs text-text-muted"
                      >({{ entry.state }})</span
                    >
                  </li>
                </ul>
              </td>
              <td
                v-if="sprint.totals === null"
                colspan="2"
                class="px-3 py-2 text-right text-xs text-text-muted"
                title="A repository of the sprint cannot be read: see the warnings above."
                data-testid="sprint-totals-missing"
              >
                -
              </td>
              <template v-else>
                <td class="px-3 py-2 text-right tabular-nums" data-testid="sprint-planned-sp">
                  {{ formatSp(sprint.totals.plannedSp) }}
                </td>
                <td class="px-3 py-2 text-right tabular-nums" data-testid="sprint-done-sp">
                  {{ formatSp(sprint.totals.doneSp) }}
                  <span
                    v-if="sprint.totals.notPlannedDoneSp > 0"
                    class="block text-xs text-text-muted"
                    data-testid="sprint-not-planned-sp"
                    >incl. {{ formatSp(sprint.totals.notPlannedDoneSp) }} Not planned</span
                  >
                </td>
              </template>
              <td class="px-3 py-2 text-right">
                <span class="inline-flex items-start justify-end gap-3">
                  <ConfluenceCopyButton
                    :number="sprint.number"
                    :sort="null"
                    :label="`Copy for Confluence, ${sprint.name}`"
                    :disabled-reason="
                      copyDisabledReason === undefined ? undefined : { describedBy: copyDisabledId }
                    "
                    :current="lastCopied === null || lastCopied === sprint.number"
                    stacked
                    @copied="lastCopied = sprint.number"
                  />
                  <RouterLink
                    :to="`/reports/${sprint.number}/report`"
                    class="inline-flex min-h-6.5 items-center gap-1 text-xs font-semibold whitespace-nowrap text-accent-text"
                    data-testid="sprint-report-link"
                  >
                    <AppIcon name="meeting" :size="14" />
                    Meeting report
                  </RouterLink>
                </span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
  </div>
</template>
