<script setup lang="ts">
import AppButton from '../ui/AppButton.vue';
import AppDialog from '../ui/AppDialog.vue';
import ErrorBanner from '../ui/ErrorBanner.vue';
import { sprintTitle } from '@kanbai/sprint-planning';
import type { SprintStart } from './useSprintStart.js';

/** Asks to confirm the warnings of a sprint start before the sprint starts. */
defineProps<{ sprint: SprintStart }>();
</script>

<template>
  <AppDialog
    :open="sprint.confirming.value !== null"
    :title="`Start ${sprint.preview.value ? sprintTitle(sprint.preview.value.sprint, sprint.preview.value.team) : 'the sprint'} anyway?`"
    :dismissible="!sprint.starting.value"
    @close="sprint.closeConfirm"
  >
    <p class="m-0 text-[13px] text-text-secondary">
      The selection needs a confirmation before the sprint starts:
    </p>
    <ul class="m-0 flex flex-col gap-1.5 pl-5 text-[13px]" data-testid="confirm-warnings">
      <li
        v-for="warning in sprint.confirming.value ?? []"
        :key="warning.code"
        data-testid="confirm-warning"
        :data-code="warning.code"
      >
        {{ warning.message }}
        <template v-if="sprint.warningTasks(warning).length > 0">
          ({{ sprint.warningTasks(warning).join(', ') }})</template
        >
      </li>
    </ul>
    <ErrorBanner v-if="sprint.startError.value" :error="sprint.startError.value" />
    <template #actions>
      <AppButton
        :disabled="sprint.starting.value"
        data-testid="confirm-start-cancel"
        @click="sprint.closeConfirm"
        >Cancel</AppButton
      >
      <AppButton
        variant="primary"
        :disabled="sprint.starting.value"
        data-testid="confirm-start"
        @click="sprint.start(sprint.confirming.value ?? [])"
        >Start the sprint</AppButton
      >
    </template>
  </AppDialog>
</template>
