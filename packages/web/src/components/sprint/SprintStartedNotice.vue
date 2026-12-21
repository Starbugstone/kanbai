<script setup lang="ts">
import { computed } from 'vue';
import { RouterLink } from 'vue-router';
import AppIcon from '../ui/AppIcon.vue';
import { repoHostPath } from '../repositories/repositories.js';
import { type StartedSprint } from './sprint.js';
import { sprintTitle } from '@kanbai/sprint-planning';

/**
 * What a sprint start wrote in each repository, with its warnings. Shown in the backlog when the
 * start has warnings to read; without any, the backlog opens the Kanban at once.
 */
const props = defineProps<{ started: StartedSprint }>();

const taskRepoCount = computed(
  () => props.started.repos.filter((entry) => entry.selected.length > 0).length,
);
</script>

<template>
  <section
    class="flex flex-col gap-2 rounded-card border border-border bg-success-soft p-4 text-[13px] text-success-text"
    role="status"
    data-testid="sprint-started"
  >
    <h2 class="m-0 text-base font-semibold">
      {{ sprintTitle(started.sprint, started.team) }} started
    </h2>
    <p class="m-0">
      {{ started.totalPlannedSp }} SP planned, in {{ taskRepoCount }}
      {{ taskRepoCount === 1 ? 'repository' : 'repositories' }}.
    </p>
    <ul class="m-0 pl-5">
      <li v-for="entry in started.repos" :key="repoHostPath(entry.repo)">
        <template v-if="entry.selected.length > 0">
          {{ repoHostPath(entry.repo) }}: {{ entry.assigned.length }} task{{
            entry.assigned.length === 1 ? '' : 's'
          }}
          attached{{ entry.milestoneCreated ? ', milestone created' : '' }}
        </template>
        <template v-else-if="entry.milestoneCreated">
          {{ repoHostPath(entry.repo) }}: milestone created
        </template>
        <template v-else-if="!entry.complete">
          {{ repoHostPath(entry.repo) }}: milestone not created
        </template>
        <template v-else>{{ repoHostPath(entry.repo) }}: already up to date</template>
      </li>
    </ul>
    <ul
      v-if="started.warnings.length > 0"
      class="m-0 flex list-none flex-col gap-1 rounded-control border border-border bg-warning-soft px-3 py-2 text-[13px] text-warning-text"
      data-testid="sprint-started-warnings"
    >
      <li
        v-for="(warning, index) in started.warnings"
        :key="index"
        class="flex items-start gap-2"
        :data-code="warning.code"
      >
        <AppIcon name="alert" class="mt-0.5 shrink-0" />{{ warning.message }}
      </li>
    </ul>
    <RouterLink
      to="/kanban"
      class="font-semibold text-success-text"
      data-testid="sprint-started-link"
      >Open the Kanban</RouterLink
    >
  </section>
</template>
