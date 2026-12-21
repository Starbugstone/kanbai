<script setup lang="ts">
import { RouterLink } from 'vue-router';
import AppButton from '../ui/AppButton.vue';
import EmptyState from '../ui/EmptyState.vue';

/**
 * Why the backlog lists no task: every task hidden in the active sprint, no task matching the
 * filters, no repository followed, or no open issue.
 */
defineProps<{
  /** Tasks hidden because they are in the active sprint, named `sprintName`. */
  hidden: number;
  sprintName: string | null;
  filtered: boolean;
  noRepository: boolean;
}>();
const emit = defineEmits<{ showSprint: []; clearFilters: [] }>();
</script>

<template>
  <EmptyState
    v-if="hidden > 0"
    :title="
      filtered
        ? `Every task that matches the filters is in ${sprintName}`
        : `Every open task is in ${sprintName}`
    "
    icon="sprints"
    data-testid="backlog-empty"
  >
    <template #description>
      <p class="m-0">The tasks of the active sprint are hidden.</p>
    </template>
    <AppButton data-testid="backlog-empty-show-sprint" @click="emit('showSprint')"
      >Show them</AppButton
    >
  </EmptyState>
  <EmptyState
    v-else-if="filtered"
    title="No task matches the filters"
    icon="backlog"
    data-testid="backlog-empty"
  >
    <template #description>
      <p class="m-0">Change or clear the filters to see more tasks.</p>
    </template>
    <AppButton data-testid="backlog-empty-clear" @click="emit('clearFilters')"
      >Clear filters</AppButton
    >
  </EmptyState>
  <EmptyState
    v-else-if="noRepository"
    title="No repository followed"
    icon="projects"
    data-testid="backlog-empty"
  >
    <template #description>
      <p class="m-0">The backlog lists the open issues of the repositories KanbAI follows.</p>
    </template>
    <RouterLink to="/repositories" class="text-[13px] font-semibold text-accent-text"
      >Follow a repository</RouterLink
    >
  </EmptyState>
  <EmptyState v-else title="The backlog is empty" icon="backlog" data-testid="backlog-empty">
    <template #description>
      <p class="m-0">No open issue in the followed repositories.</p>
    </template>
  </EmptyState>
</template>
