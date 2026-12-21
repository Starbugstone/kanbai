<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue';
import { RouterLink, useRoute } from 'vue-router';
import { sectionFrom } from '../navigation.js';
import { typesByRepo } from '../components/backlog/backlog.js';
import { repoHostPath, type FollowedRepository } from '../components/repositories/repositories.js';
import { NUMBER_CELL, doneTotals, plural, taskKey } from '../components/sprints/closing.js';
import ClosingIncompleteReport from '../components/sprints/ClosingIncompleteReport.vue';
import ClosingTaskRow from '../components/sprints/ClosingTaskRow.vue';
import { useSprintClosing } from '../components/sprints/useSprintClosing.js';
import { sprintTitle } from '@kanbai/sprint-planning';
import { formatSp } from '../components/task/task.js';
import AppButton from '../components/ui/AppButton.vue';
import ConfirmDialog from '../components/ui/ConfirmDialog.vue';
import EmptyState from '../components/ui/EmptyState.vue';
import ErrorBanner from '../components/ui/ErrorBanner.vue';
import WarningList from '../components/ui/WarningList.vue';
import { useApi } from '../composables/useApi.js';
import { useRepoNames } from '../composables/useRepoNames.js';

/**
 * `/sprints/close`: closes the active sprint. For each task the user enters Done SP and Remaining
 * SP (Remaining 0 and read-only for a Done task; Done 0 and Remaining the estimate prefilled for
 * a task still To do, following its status while untouched), and a comment as soon as the revised total typed
 * differs from the estimate at start (none for a task without estimate at start). The first field
 * to fill gets the focus. The server checks the entries as the user types
 * (`POST /api/sprints/active/closing/validate`, debounced); a refused field gets a red border,
 * its reason read by screen readers. "Close sprint" (or Enter) is enabled once the latest check
 * of the entries shown has no violation; the closing then opens the backlog, where the next
 * sprint starts, with a notice linking to the report of the closed sprint. A closing that stops
 * half way reports what was written in each repository. The status of a task without
 * closing comment can be changed from the form: it is written on the forge at once, and the
 * closing writes the status read from the forge. The type of each task can be changed the same
 * way, among the types of its repository's `.kanbai.yaml`.
 * Next to "Close sprint", the Done SP typed so far, planned and Not planned apart, as the capacity
 * shown at the next sprint start counts them.
 * Each task shows the working
 * hours tracked on it, which the user corrects when someone forgot to pause: the closing writes
 * them in the milestone descriptions.
 */
const route = useRoute();
const { repoLabel, refLabel } = useRepoNames();
/** The way back: the screen that opened the closing (`?from=`), else the Kanban. */
const back = computed(() =>
  sectionFrom(route) === 'backlog'
    ? { to: '/backlog', label: 'Back to the Backlog' }
    : { to: '/kanban', label: 'Back to the Kanban' },
);
const form = ref<HTMLElement | null>(null);

const {
  preparation,
  sprintTeam,
  loadError,
  noActiveSprint,
  validateError,
  closed,
  incomplete,
  acceptCorrupted,
  reading,
  closing,
  tasks,
  openTasks,
  corruptedTasks,
  repoCount,
  checking,
  upToDate,
  closable,
  violationCount,
  hoursViolationCount,
  strayChecks,
  sprintGone,
  draftOf,
  showsComment,
  trackedOf,
  hoursDraftOf,
  setHoursDraft,
  hoursMessagesOf,
  invalid,
  messagesOf,
  onStatusChanged,
  onTypeChanged,
  onSaving,
  validate,
  reloadSprint,
  closeSprint,
} = useSprintClosing(() => void focusFirstField());

const totals = computed(() => doneTotals(tasks.value, draftOf));

/**
 * Type keys by repository (`host/path`), from the cached rules; none until they are read. A
 * failed read says so above the table, with a button to read them again.
 */
const reposApi = useApi();
const repos = ref<readonly FollowedRepository[]>([]);
const typesOfRepos = computed(() => typesByRepo(repos.value));
/** Followed repositories of the sprint's tasks whose rules cannot be read, as the screen names them. */
const unreadableRules = computed(() =>
  repos.value
    .filter(
      (item) =>
        item.rules.status !== 'ok' &&
        tasks.value.some((task) => repoHostPath(task.ref.repo) === repoHostPath(item.repo)),
    )
    .map((item) => repoLabel(item.repo)),
);
async function loadRepos(): Promise<void> {
  const body = await reposApi.call((api) => api.api.repos.$get({ query: { cached: 'true' } }));
  if (body !== undefined) repos.value = body.repos;
}
onMounted(loadRepos);

/** Puts the focus in the first empty field, else the first field. */
async function focusFirstField(): Promise<void> {
  await nextTick();
  const fields = [
    ...(form.value?.querySelectorAll<HTMLInputElement>(
      '[data-testid="closing-done"]:not([readonly]), [data-testid="closing-remaining"]:not([readonly])',
    ) ?? []),
  ];
  (fields.find((field) => field.value.trim() === '') ?? fields[0])?.focus();
}

/** Enter closes the sprint with what is typed, once checked: it opens the confirmation. */
async function onEnter(event: KeyboardEvent): Promise<void> {
  // Only from a one-line field: Enter keeps following links, pressing buttons and adding
  // lines to the comment.
  const target = event.target;
  if (!(target instanceof HTMLInputElement) || target.type !== 'text') return;
  event.preventDefault();
  if (!upToDate.value) await validate();
  if (closable.value) {
    form.value?.querySelector<HTMLButtonElement>('[data-testid="confirm-trigger"]')?.click();
  }
}

const consequences = computed(() => {
  const sprint = sprintTitle(preparation.value?.sprint ?? 0, sprintTeam.value);
  return [
    `Post a closing comment on ${plural(openTasks.value.length, 'task', 'tasks')}.`,
    `Close the ${sprint} milestones in ${plural(repoCount.value, 'repository', 'repositories')}, with a summary and the hours of each task in their description and today as due date.`,
    'Queue the tasks still open and not Done for the next sprint (next-sprint label): the next sprint start selects them.',
    'Nothing is rolled back if a forge fails half way: closing again finishes the rest.',
  ];
});
</script>

<template>
  <div
    ref="form"
    class="flex flex-col gap-4"
    data-testid="view-sprint-close"
    @keydown.enter="onEnter"
  >
    <p v-if="preparation === null && reading" class="m-0 text-[13px]">Loading…</p>
    <ErrorBanner v-if="loadError" :error="loadError" title="The sprint cannot be read." />
    <ErrorBanner
      v-if="reposApi.error.value && preparation"
      :error="reposApi.error.value"
      title="The repository rules cannot be read: the types cannot be changed."
      data-testid="closing-repos-error"
    >
      <AppButton
        size="sm"
        :disabled="reposApi.loading.value"
        data-testid="closing-repos-retry"
        @click="loadRepos"
        >Read again</AppButton
      >
    </ErrorBanner>
    <p
      v-if="unreadableRules.length > 0 && preparation"
      class="m-0 rounded-control border border-border bg-warning-soft px-3 py-2 text-[13px] text-warning-text"
      data-testid="closing-rules-warning"
    >
      The rules of {{ unreadableRules.join(', ') }} cannot be read: the types of
      {{ unreadableRules.length === 1 ? 'its' : 'their' }} tasks cannot be changed. Fix them from
      <RouterLink to="/repositories" class="font-semibold text-warning-text"
        >Repositories</RouterLink
      >.
    </p>

    <EmptyState
      v-if="noActiveSprint && closed === null"
      title="No active sprint"
      icon="sprints"
      data-testid="closing-no-sprint"
    >
      <template #description>
        <p class="m-0">There is no open sprint milestone to close.</p>
      </template>
      <RouterLink
        to="/backlog?plan=1"
        class="text-[13px] font-semibold text-accent-text"
        data-testid="closing-start-sprint"
        >Start a sprint</RouterLink
      >
    </EmptyState>

    <ClosingIncompleteReport v-if="incomplete" :report="incomplete" :repo-label="repoLabel" />

    <div v-if="preparation && closed === null" class="flex flex-col gap-4">
      <div class="flex flex-wrap items-baseline gap-2">
        <h2 class="m-0 text-base font-semibold" data-testid="closing-title">
          {{ sprintTitle(preparation.sprint, preparation.team) }}
        </h2>
        <span v-if="preparation.startedOn" class="text-[13px] text-text-muted"
          >started on {{ preparation.startedOn }}</span
        >
        <span class="flex-1" />
        <span class="text-xs text-text-muted">{{ plural(tasks.length, 'task', 'tasks') }}</span>
      </div>

      <WarningList title="The sprint milestones need attention." :warnings="preparation.warnings" />

      <label
        v-if="corruptedTasks.length > 0"
        class="flex items-start gap-2 rounded-control border border-border bg-warning-soft px-3 py-2 text-[13px] text-warning-text"
      >
        <input
          v-model="acceptCorrupted"
          type="checkbox"
          class="mt-0.5"
          data-testid="closing-accept-corrupted"
        />
        <span>
          {{ plural(corruptedTasks.length, 'task has', 'tasks have') }} a sprint comment KanbAI
          cannot read ({{ corruptedTasks.map((task) => refLabel(task.ref)).join(', ') }}). Repair it
          on the forge, or close {{ corruptedTasks.length === 1 ? 'it' : 'them' }} anyway as Not
          planned.
        </span>
      </label>

      <div
        v-if="strayChecks.length > 0 || sprintGone"
        role="alert"
        class="flex items-start gap-2.5 rounded-control border border-border bg-warning-soft px-3 py-2 text-[13px] text-warning-text"
        data-testid="closing-sprint-changed"
      >
        <div class="flex min-w-0 flex-1 flex-col gap-1">
          <p class="m-0 font-semibold">
            The sprint changed on the forge since this screen read it.
          </p>
          <p v-if="sprintGone && validateError" class="m-0" data-testid="closing-sprint-gone">
            {{ validateError.message }}
          </p>
          <ul v-if="strayChecks.length > 0" class="m-0 list-none p-0">
            <li
              v-for="check in strayChecks"
              :key="taskKey(check.ref)"
              data-testid="closing-stray"
              :data-code="check.violations[0]?.code"
            >
              {{ refLabel(check.ref) }}: {{ check.violations.map((v) => v.message).join(' ') }}
            </li>
          </ul>
          <p class="m-0">
            Read it again: what you typed is kept, unless another sprint is now active.
          </p>
        </div>
        <AppButton
          size="sm"
          icon="refresh"
          :disabled="reading"
          data-testid="closing-reload"
          @click="reloadSprint"
          >Read the sprint again</AppButton
        >
      </div>

      <EmptyState
        v-if="tasks.length === 0"
        title="The sprint has no task"
        icon="sprints"
        data-testid="closing-empty"
      >
        <template #description>
          <p class="m-0">Closing it only closes its milestones.</p>
        </template>
      </EmptyState>

      <div v-else class="overflow-x-auto rounded-card border border-border bg-surface">
        <table class="w-full min-w-200 border-collapse text-[13px]" data-testid="closing-table">
          <thead class="text-left text-xs text-text-secondary">
            <tr class="border-b border-border">
              <th scope="col" class="px-3 py-2 font-medium">Task</th>
              <th scope="col" class="px-3 py-2 font-medium">Status</th>
              <th scope="col" class="px-3 py-2 font-medium">Planned</th>
              <th scope="col" :class="NUMBER_CELL" class="font-medium">Estimate at start</th>
              <th scope="col" :class="NUMBER_CELL" class="font-medium">Planned SP</th>
              <th scope="col" :class="NUMBER_CELL" class="font-medium">Done SP</th>
              <th scope="col" :class="NUMBER_CELL" class="font-medium">Remaining SP</th>
              <th scope="col" :class="NUMBER_CELL" class="font-medium">Revised total</th>
              <th scope="col" :class="NUMBER_CELL" class="font-medium">Hours</th>
            </tr>
          </thead>
          <ClosingTaskRow
            v-for="task in tasks"
            :key="taskKey(task.ref)"
            v-model:done="draftOf(task).done"
            v-model:remaining="draftOf(task).remaining"
            v-model:comment="draftOf(task).comment"
            :task="task"
            :label="refLabel(task.ref)"
            :types="typesOfRepos.get(repoHostPath(task.ref.repo)) ?? []"
            :tracked-hours="trackedOf(task)"
            :hours="hoursDraftOf(task)"
            :shows-comment="showsComment(task)"
            :invalid="{
              done: invalid(task, 'done'),
              remaining: invalid(task, 'remaining'),
              comment: invalid(task, 'comment'),
              hours: hoursMessagesOf(task).length > 0,
            }"
            :messages="messagesOf(task)"
            :writes-disabled="closing"
            @update:hours="(text) => setHoursDraft(task, text)"
            @status-changed="(change) => onStatusChanged(task, change)"
            @type-changed="(type) => onTypeChanged(task, type)"
            @saving="(saving) => onSaving(task, saving)"
          />
        </table>
      </div>

      <ErrorBanner
        v-if="validateError && !checking && !sprintGone"
        :error="validateError"
        title="The entries cannot be checked."
      >
        <AppButton size="sm" data-testid="closing-check-again" @click="validate"
          >Check again</AppButton
        >
      </ErrorBanner>
    </div>

    <div class="flex flex-wrap items-center gap-2">
      <RouterLink
        :to="back.to"
        class="text-[13px] font-semibold text-accent-text"
        data-testid="closing-back"
        >{{ back.label }}</RouterLink
      >
      <template v-if="preparation && closed === null">
        <span class="flex-1" />
        <span
          v-if="upToDate && violationCount > 0"
          class="text-xs text-danger-text"
          data-testid="closing-hint"
        >
          {{ plural(violationCount, 'task needs', 'tasks need') }} a correction before the sprint
          can close.
        </span>
        <span
          v-else-if="hoursViolationCount > 0"
          class="text-xs text-danger-text"
          data-testid="closing-hours-hint"
        >
          Correct the hours of {{ plural(hoursViolationCount, 'task', 'tasks') }} before the sprint
          can close.
        </span>
        <span v-else-if="checking" class="text-xs text-text-muted" data-testid="closing-checking"
          >Checking…</span
        >
        <span class="text-[13px] text-text-secondary tabular-nums" data-testid="closing-totals">
          Done SP:
          <strong class="text-text" data-testid="closing-total-done">{{
            formatSp(totals.plannedDoneSp)
          }}</strong>
          planned ·
          <strong class="text-text" data-testid="closing-total-not-planned">{{
            formatSp(totals.notPlannedDoneSp)
          }}</strong>
          not planned
        </span>
        <ConfirmDialog
          trigger-label="Close sprint"
          trigger-variant="primary"
          :trigger-disabled="!closable"
          :title="`Close ${sprintTitle(preparation.sprint, preparation.team)}?`"
          :consequences="consequences"
          confirm-label="Close sprint"
          :action="closeSprint"
        />
      </template>
    </div>
  </div>
</template>
