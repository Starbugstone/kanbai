<script setup lang="ts">
import { repoHostPath } from '../repositories/repositories.js';
import type { NamedRepo } from '../../composables/useRepoNames.js';
import { plural, type RepoCloseProgress } from './closing.js';
import type { IncompleteClosing } from './useSprintClosing.js';

/**
 * A closing that stopped half way: the server's message, then what was written in each
 * repository, when the server said it. Closing again finishes the rest.
 */
defineProps<{
  report: IncompleteClosing;
  /** Names a repository the way the screen does (`useRepoNames`). */
  repoLabel: (repo: NamedRepo) => string;
}>();

function progressLabel(progress: RepoCloseProgress): string {
  const parts = [
    `${plural(progress.commented.length, 'closing comment', 'closing comments')} posted`,
  ];
  if (progress.reestimated.length > 0) {
    parts.push(`${plural(progress.reestimated.length, 'estimate', 'estimates')} carried over`);
  }
  if (progress.partlyReestimated.length > 0) {
    parts.push(
      `${plural(progress.partlyReestimated.length, 'estimate', 'estimates')} partly carried over`,
    );
  }
  if (progress.carriedOver.length > 0) {
    parts.push(
      `${plural(progress.carriedOver.length, 'unfinished task', 'unfinished tasks')} moved to the next sprint`,
    );
  }
  parts.push(`milestone ${progress.milestoneClosed ? 'closed' : 'not closed'}`);
  return parts.join(', ');
}
</script>

<template>
  <section
    role="alert"
    class="flex flex-col gap-2 rounded-card border border-danger-border bg-danger-soft px-4 py-3 text-[13px] text-danger-text"
    data-testid="closing-incomplete"
  >
    <p class="m-0 font-semibold">The sprint was only partly closed.</p>
    <p class="m-0">{{ report.message }}</p>
    <ul v-if="report.progress" class="m-0 list-none p-0">
      <li
        v-for="progress in report.progress"
        :key="repoHostPath(progress.repo)"
        data-testid="closing-repo-report"
        :data-complete="String(progress.complete)"
      >
        <strong>{{ repoLabel(progress.repo) }}</strong>:
        {{ progress.complete ? 'done' : 'not finished' }} ({{ progressLabel(progress) }})
      </li>
    </ul>
    <p class="m-0">Fix the problem, then close the sprint again to finish.</p>
  </section>
</template>
