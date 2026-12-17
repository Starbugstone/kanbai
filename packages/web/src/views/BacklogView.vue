<script setup lang="ts">
import {
  computed,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
  type WritableComputedRef,
} from 'vue';
import { RouterLink, useRouter, type LocationQueryRaw } from 'vue-router';
import { ApiError } from '../api.js';
import BacklogFilterBar from '../components/backlog/BacklogFilterBar.vue';
import BacklogRow from '../components/backlog/BacklogRow.vue';
import NewTaskDialog from '../components/backlog/NewTaskDialog.vue';
import TaskSprintMenu from '../components/backlog/TaskSprintMenu.vue';
import {
  BACKLOG_SORTS,
  DEFAULT_SORT,
  backlogFilterGroups,
  filtersFromQuery,
  filtersToQuery,
  hasFilters,
  repoKey,
  sortFromQuery,
  sortToQuery,
  sprintTasksFromQuery,
  sprintTasksToQuery,
  taskRoute,
  typesByRepo,
  repoNames,
  withAssignees,
  type BacklogFilters,
  type BacklogItem,
  type BacklogSort,
  type BacklogWarning,
  type SprintTasks,
} from '../components/backlog/backlog.js';
import { useListedTasks } from '../components/backlog/useListedTasks.js';
import type { FollowedRepository } from '../components/repositories/repositories.js';
import SprintPlanningRefusedNotice from '../components/sprint/SprintPlanningRefusedNotice.vue';
import SprintSelectionPanel from '../components/sprint/SprintSelectionPanel.vue';
import SprintStartedNotice from '../components/sprint/SprintStartedNotice.vue';
import { sprintTitle } from '../components/sprint/sprint.js';
import { useSprintStart } from '../components/sprint/useSprintStart.js';
import { takeClosedSprint } from '../components/sprints/closed-sprint.js';
import WarningList from '../components/sprints/WarningList.vue';
import AppButton from '../components/ui/AppButton.vue';
import AppDialog from '../components/ui/AppDialog.vue';
import AppIcon from '../components/ui/AppIcon.vue';
import AppLinkButton from '../components/ui/AppLinkButton.vue';
import EmptyState from '../components/ui/EmptyState.vue';
import ErrorBanner from '../components/ui/ErrorBanner.vue';
import { useApi } from '../composables/useApi.js';
import { useQueryState } from '../composables/useQueryState.js';
import { useUnsavedChanges } from '../composables/useUnsavedChanges.js';

/**
 * `/backlog`: the open tasks of every followed repository, filtered and sorted (filters and sort
 * kept in the URL query), with task creation; each row opens its task and edits its priority, type
 * and story points in place. Without an active sprint, "Start a sprint" plans the next one here
 * (`?plan=1`): each row gets a checkbox, and the selected tasks, with their planned story points,
 * show in a panel beside the list (`useSprintStart`). With an active sprint, the toolbar names it
 * and links to its closing, and its tasks are hidden unless the filters bar shows them
 * (`?sprintTasks=shown`). A right click or the row menu button opens the sprint actions. After
 * closing, the Backlog shows a notice linking to the sprint report.
 */
const router = useRouter();
const backlog = useApi();
const reposApi = useApi();

const items = ref<readonly BacklogItem[] | null>(null);
const warnings = ref<readonly BacklogWarning[]>([]);
const repos = ref<readonly FollowedRepository[]>([]);
/** Assignees seen in the backlog, so that filtering on one keeps the others as choices. */
const knownAssignees = ref(new Map<string, string>());
const notice = ref<{ text: string; link?: string; linkLabel?: string } | null>(null);
const actionError = shallowRef<ApiError | null>(null);
/** Why the latest backlog read failed. A stale request never sets it. */
const loadError = shallowRef<ApiError | null>(null);
const creating = ref(false);

const sprint = useSprintStart(items, async (started) => {
  if (started.warnings.length === 0) {
    const failure = await router.push('/kanban');
    if (!failure) return;
  }
  leavePlanning();
  await loadBacklog();
});
const { activeSprint, activeSprintName } = sprint;

/** The state the URL query of the screen holds. */
interface ScreenQuery {
  readonly filters: BacklogFilters;
  readonly sort: BacklogSort;
  readonly sprintTasks: SprintTasks;
  readonly plan: boolean;
}

/** The whole URL query of the screen: filters, sort, active sprint tasks and sprint planning. */
function queryOf(change: Partial<ScreenQuery>): LocationQueryRaw {
  const next: ScreenQuery = {
    filters: filters.value,
    sort: sort.value,
    sprintTasks: sprintTasks.value,
    plan: planRequested.value,
    ...change,
  };
  return {
    ...filtersToQuery(next.filters),
    ...sortToQuery(next.sort),
    ...sprintTasksToQuery(next.sprintTasks),
    ...(next.plan ? { plan: '1' } : {}),
  };
}

const filters: WritableComputedRef<BacklogFilters> = useQueryState<BacklogFilters>({
  read: filtersFromQuery,
  write: (next) => queryOf({ filters: next }),
});

const sort: WritableComputedRef<BacklogSort> = useQueryState<BacklogSort>({
  read: sortFromQuery,
  write: (next) => queryOf({ sort: next }),
});

/** `?sprintTasks=shown`: the tasks of the active sprint are listed too. */
const sprintTasks: WritableComputedRef<SprintTasks> = useQueryState<SprintTasks>({
  read: sprintTasksFromQuery,
  write: (next) => queryOf({ sprintTasks: next }),
});

/** `?plan=1`: the next sprint is being planned. */
const planRequested: WritableComputedRef<boolean> = useQueryState<boolean>({
  read: (query) => query.plan === '1',
  write: (next) => queryOf({ plan: next }),
});
useUnsavedChanges(() => planRequested.value && sprint.selectionChanged.value, {
  keptOnRefresh: true,
  question: 'Drop the selected tasks? The sprint has not been started.',
  discardOnQueryChange: (query) => query.plan !== '1',
});
const planningAvailable = computed(
  () =>
    (activeSprint.value === null &&
      sprint.sprintsError.value === null &&
      sprint.sprintRepoWarnings.value.length === 0) ||
    (sprint.resumeSprint.value !== null &&
      (activeSprint.value === null || activeSprint.value === sprint.resumeSprint.value)),
);
const planning = computed(() => planRequested.value && planningAvailable.value);
watch(planning, (on) => on && void sprint.loadCapacity(), { immediate: true });
watch([planning, items], ([on, found]) => {
  if (on && found !== null) sprint.preselect(found);
});
// Drop the selection after navigation succeeds. A successful start already cleared it.
watch(planRequested, (on) => {
  if (!on && sprint.started.value === null) sprint.clearSelection();
});

/** A read, the latest preview or a sprint start is on its way. */
const busy = computed(() => backlog.loading.value || reposApi.loading.value || sprint.busy.value);

/** Repository errors send the user to `/repositories`; other warnings are about tasks. */
const REPO_ERRORS = new Set(['repo-not-found', 'missing-rules', 'invalid-rules', 'unreachable']);
const repoErrors = computed(() => warnings.value.filter((w) => REPO_ERRORS.has(w.code)));
const otherWarnings = computed(() => warnings.value.filter((w) => !REPO_ERRORS.has(w.code)));

const okRepos = computed(() => repos.value.filter((item) => item.rules.status === 'ok'));
const typesOfRepos = computed(() => typesByRepo(okRepos.value));
const names = computed(() => repoNames(repos.value));

const groups = computed(() => backlogFilterGroups(repos.value, knownAssignees.value));

const backlogQuery = computed(() => ({
  ...filtersToQuery(filters.value),
  ...(sort.value === DEFAULT_SORT ? {} : { sort: sort.value }),
}));
watch(() => JSON.stringify(backlogQuery.value), loadBacklog);

let latest = 0;

async function loadBacklog(): Promise<void> {
  const request = ++latest;
  let body;
  try {
    body = await backlog.send((api) => api.api.backlog.$get({ query: backlogQuery.value }));
  } catch (error) {
    if (request === latest) loadError.value = ApiError.from(error);
    return;
  }
  // A newer request (filters or sort changed meanwhile) wins.
  if (request !== latest) return;
  loadError.value = null;
  items.value = body.items;
  warnings.value = body.warnings;
  knownAssignees.value = withAssignees(knownAssignees.value, body.items);
}

async function loadRepos(): Promise<void> {
  const body = await reposApi.call((api) => api.api.repos.$get({ query: { cached: 'true' } }));
  if (body !== undefined) repos.value = body.repos;
}

onMounted(() => {
  const closed = takeClosedSprint(router.options.history);
  if (closed !== null) {
    notice.value = {
      text: `${closed.title} closed.`,
      link: `/reports/${String(closed.number)}/report`,
      linkLabel: 'Open its report',
    };
  }
  void loadRepos();
  void sprint.loadSprints();
  void loadBacklog();
});

function startPlanning(): void {
  sprint.dismissStarted();
  planRequested.value = true;
}

function leavePlanning(): void {
  planRequested.value = false;
}

/**
 * Planning was asked for while a sprint is active: opened that way, or a sprint was started
 * meanwhile (by someone else) and the start was refused. Says so, rather than closing the
 * planning silently.
 */
const planningRefused = computed(
  () =>
    planRequested.value &&
    typeof activeSprint.value === 'number' &&
    !planningAvailable.value &&
    sprint.started.value === null,
);
const activeSprintTitle = computed(() =>
  typeof activeSprint.value === 'number'
    ? (activeSprintName.value ?? sprintTitle(activeSprint.value, sprint.sprintTeam.value))
    : null,
);

/**
 * The active sprint whose tasks the backlog can hide: none while planning, which lists every
 * task (a resumed start plans the active sprint itself).
 */
const hidableSprint = computed(() => (planning.value ? null : activeSprintTitle.value));

const {
  waitingForSprint,
  listed,
  listSection,
  listElement,
  showSprintTasks,
  menuOpened,
  afterMenuChange,
} = useListedTasks({
  items,
  sprintTasks,
  hidableSprint,
  activeSprint,
  sprintsError: sprint.sprintsError,
});

/** A row wrote a field: its check mark tells it, the backlog is read again for the new order. */
function onUpdated(task: BacklogItem): void {
  sprint.updateSelectedTasks([task]);
  actionError.value = null;
  void loadBacklog();
}

function onFailed(error: ApiError): void {
  notice.value = null;
  actionError.value = error;
}

let noticeTimer: ReturnType<typeof setTimeout> | undefined;
onBeforeUnmount(() => clearTimeout(noticeTimer));

/**
 * Reads the backlog again: the server lists the new task at its place even when the forge does
 * not list it yet.
 */
async function onCreated(task: BacklogItem): Promise<void> {
  creating.value = false;
  actionError.value = null;
  notice.value = { text: `Task created: ${task.ref}.`, link: taskRoute(task.ref) };
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => (notice.value = null), 2000);
  await loadBacklog();
}

/** The task whose sprint menu is open, and where. */
const menu = shallowRef<{
  item: BacklogItem;
  position: { x: number; y: number };
  opener: HTMLElement | null;
} | null>(null);

function openMenu(
  item: BacklogItem,
  position: { x: number; y: number },
  opener: HTMLElement | null,
): void {
  menu.value = { item, position, opener };
  menuOpened(item);
}

/** A sprint change went through: say so and read the backlog again. */
async function onSprintChanged(message: string): Promise<void> {
  actionError.value = null;
  notice.value = { text: message };
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => (notice.value = null), 3000);
  await afterMenuChange(loadBacklog);
}

function clearFilters(): void {
  filters.value = filtersFromQuery({});
}
</script>

<template>
  <div class="flex flex-col gap-4" :aria-busy="busy" data-testid="view-backlog">
    <div class="flex flex-wrap items-center gap-2">
      <AppButton
        variant="primary"
        icon="plus"
        :disabled="okRepos.length === 0"
        data-testid="new-task-open"
        @click="creating = true"
      >
        New task
      </AppButton>
      <AppButton
        v-if="planning"
        variant="ghost"
        icon="close"
        :disabled="sprint.starting.value"
        data-testid="plan-sprint-cancel"
        @click="leavePlanning"
      >
        Cancel planning
      </AppButton>
      <AppButton
        v-else-if="planningAvailable"
        icon="sprints"
        data-testid="plan-sprint"
        @click="startPlanning"
      >
        {{ sprint.resumeSprint.value === null ? 'Start a sprint' : 'Resume sprint planning' }}
      </AppButton>
      <span
        v-else-if="typeof activeSprint === 'number'"
        class="text-xs text-text-muted"
        data-testid="active-sprint"
        >{{ activeSprintTitle }} is active.</span
      >
      <AppLinkButton
        v-if="typeof activeSprint === 'number'"
        to="/sprints/close?from=backlog"
        icon="lock"
        data-testid="close-sprint-link"
        >Close the sprint</AppLinkButton
      >
      <span class="flex-1" />
      <span v-if="listed !== null" class="text-xs text-text-muted" data-testid="backlog-count">
        {{ listed.items.length }} task{{ listed.items.length === 1 ? '' : 's'
        }}<template v-if="listed.hidden > 0">
          · {{ listed.hidden }} in {{ hidableSprint }} hidden</template
        >
      </span>
    </div>

    <WarningList
      title="Some sprint milestones could not be read."
      :warnings="sprint.sprintRepoWarnings.value"
      data-testid="backlog-sprint-warnings"
    />
    <ErrorBanner
      v-if="sprint.sprintsError.value"
      :error="sprint.sprintsError.value"
      title="The sprints cannot be read."
      data-testid="backlog-sprint-error"
    />

    <div class="flex flex-wrap items-start gap-2">
      <BacklogFilterBar
        v-model="filters"
        v-model:sprint-tasks="sprintTasks"
        :groups="groups"
        :sprint-name="hidableSprint"
        class="min-w-0 flex-[1_1_20rem]"
      />
      <label class="inline-flex items-center gap-1.5 text-xs font-semibold text-text-muted">
        Sort
        <select
          v-model="sort"
          class="min-h-7 rounded-control border border-border-strong bg-surface px-2 text-xs font-medium text-text"
          data-testid="backlog-sort"
        >
          <option v-for="choice in BACKLOG_SORTS" :key="choice.value" :value="choice.value">
            {{ choice.label }}
          </option>
        </select>
      </label>
    </div>

    <div
      v-if="repoErrors.length > 0"
      role="alert"
      class="flex items-start gap-2.5 rounded-control border border-border bg-warning-soft px-3 py-2 text-[13px] text-warning-text"
      data-testid="repo-warnings"
    >
      <AppIcon name="alert" class="mt-0.5" />
      <div class="flex min-w-0 flex-1 flex-col gap-1">
        <p class="m-0 font-semibold">
          {{
            repoErrors.length === 1
              ? 'One repository cannot be read: its tasks are missing.'
              : `${repoErrors.length} repositories cannot be read: their tasks are missing.`
          }}
        </p>
        <ul class="m-0 list-none p-0">
          <li
            v-for="warning in repoErrors"
            :key="`${repoKey(warning.repo)} ${warning.code}`"
            data-testid="repo-warning"
            :data-code="warning.code"
          >
            {{ warning.message }}
          </li>
        </ul>
        <RouterLink
          to="/repositories"
          class="font-semibold text-warning-text"
          data-testid="repo-warnings-link"
          >Open Repositories</RouterLink
        >
      </div>
    </div>
    <ul
      v-if="otherWarnings.length > 0"
      role="status"
      class="m-0 flex list-none flex-col gap-1 rounded-control border border-border bg-warning-soft px-3 py-2 text-[13px] text-warning-text"
    >
      <li
        v-for="(warning, index) in otherWarnings"
        :key="index"
        data-testid="task-warning"
        :data-code="warning.code"
      >
        {{ warning.message }}
      </li>
    </ul>

    <p
      v-if="notice"
      role="status"
      class="m-0 rounded-control border border-border bg-success-soft px-3 py-2 text-[13px] text-success-text"
      data-testid="backlog-notice"
    >
      {{ notice.text }}
      <RouterLink v-if="notice.link" :to="notice.link" class="font-semibold text-success-text">{{
        notice.linkLabel ?? 'Open it'
      }}</RouterLink>
    </p>
    <ErrorBanner v-if="actionError" :error="actionError" title="The change was refused." />
    <ErrorBanner v-if="loadError" :error="loadError" title="The backlog cannot be read." />
    <SprintStartedNotice v-if="sprint.started.value" :started="sprint.started.value" />
    <SprintPlanningRefusedNotice
      v-if="planningRefused"
      :sprint-title="activeSprintTitle ?? ''"
      :reason="sprint.startError.value?.message"
      @dismiss="leavePlanning"
    />
    <template v-if="planning">
      <ErrorBanner
        v-if="sprint.previewError.value"
        :error="sprint.previewError.value"
        title="The selection cannot be checked."
      />
      <div
        v-for="error in sprint.previewErrors.value"
        :key="error.code"
        role="alert"
        class="rounded-control border border-danger-border bg-danger-soft px-3 py-2 text-[13px] text-danger-text"
        data-testid="preview-error"
        :data-code="error.code"
      >
        {{ error.message }}
      </div>
      <ErrorBanner
        v-if="sprint.startError.value && sprint.confirming.value === null"
        :error="sprint.startError.value"
        title="The sprint was not started."
      />
    </template>

    <div
      :class="
        planning
          ? 'grid grid-cols-[minmax(0,1fr)_360px] items-start gap-4 max-[1000px]:grid-cols-1'
          : 'flex flex-col'
      "
    >
      <section
        ref="listSection"
        tabindex="-1"
        class="flex min-w-0 flex-col gap-2"
        aria-label="Backlog"
      >
        <p
          v-if="listed === null && (backlog.loading.value || waitingForSprint)"
          class="m-0 text-[13px] text-text-muted"
        >
          Loading…
        </p>
        <template v-else-if="listed !== null && listed.items.length === 0">
          <EmptyState
            v-if="listed.hidden > 0"
            :title="
              hasFilters(filters)
                ? `Every task that matches the filters is in ${hidableSprint}`
                : `Every open task is in ${hidableSprint}`
            "
            icon="sprints"
            data-testid="backlog-empty"
          >
            <template #description>
              <p class="m-0">The tasks of the active sprint are hidden.</p>
            </template>
            <AppButton data-testid="backlog-empty-show-sprint" @click="showSprintTasks"
              >Show them</AppButton
            >
          </EmptyState>
          <EmptyState
            v-else-if="hasFilters(filters)"
            title="No task matches the filters"
            icon="backlog"
            data-testid="backlog-empty"
          >
            <template #description>
              <p class="m-0">Change or clear the filters to see more tasks.</p>
            </template>
            <AppButton data-testid="backlog-empty-clear" @click="clearFilters"
              >Clear filters</AppButton
            >
          </EmptyState>
          <EmptyState
            v-else-if="repos.length === 0"
            title="No repository followed"
            icon="projects"
            data-testid="backlog-empty"
          >
            <template #description>
              <p class="m-0">
                The backlog lists the open issues of the repositories KanbAI follows.
              </p>
            </template>
            <RouterLink to="/repositories" class="text-[13px] font-semibold text-accent-text"
              >Follow a repository</RouterLink
            >
          </EmptyState>
          <EmptyState
            v-else
            title="The backlog is empty"
            icon="backlog"
            data-testid="backlog-empty"
          >
            <template #description>
              <p class="m-0">No open issue in the followed repositories.</p>
            </template>
          </EmptyState>
        </template>
        <ul
          v-else-if="listed !== null"
          ref="listElement"
          tabindex="-1"
          aria-label="Backlog tasks"
          class="m-0 flex list-none flex-col gap-2 p-0"
          data-testid="backlog-list"
        >
          <BacklogRow
            v-for="item in listed.items"
            :key="item.ref"
            :item="item"
            :types="typesOfRepos.get(repoKey(item.repo)) ?? []"
            :repo-name="names.get(repoKey(item.repo)) ?? null"
            :active-sprint-name="activeSprintTitle"
            :menu-open="menu?.item.ref === item.ref"
            :selection="
              planning
                ? {
                    selected: sprint.selectedRefs.value.has(item.ref),
                    blockers: sprint.blockersByRef.value.get(item.ref) ?? [],
                  }
                : undefined
            "
            @updated="onUpdated"
            @failed="onFailed"
            @toggle="sprint.toggle(item, $event)"
            @menu="(position, opener) => openMenu(item, position, opener)"
          />
        </ul>
      </section>

      <SprintSelectionPanel
        v-if="planning"
        class="sticky top-4 max-[1000px]:static"
        :sprint="sprint.resumeSprint.value ?? sprint.preview.value?.sprint ?? null"
        :resume="sprint.resumeSprint.value !== null"
        :team="sprint.sprintTeam.value"
        :entries="sprint.entries.value"
        :total-planned-sp="sprint.totalPlannedSp.value"
        :capacity="sprint.capacity.value"
        :warnings="sprint.checking.value ? [] : (sprint.preview.value?.warnings ?? [])"
        :checking="sprint.checking.value"
        :can-start="sprint.canStart.value"
        :starting="sprint.starting.value"
        @planned="sprint.setPlanned"
        @remove="sprint.remove"
        @start="sprint.requestStart"
      />
    </div>

    <TaskSprintMenu
      :item="menu?.item ?? null"
      :position="menu?.position ?? null"
      :opener="menu?.opener ?? null"
      :active-sprint-name="activeSprintTitle"
      @close="menu = null"
      @done="onSprintChanged"
      @refused="loadBacklog"
    />

    <NewTaskDialog
      :open="creating"
      :repos="okRepos"
      @close="creating = false"
      @created="onCreated"
    />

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
  </div>
</template>
