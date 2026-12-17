<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import { RouterLink } from 'vue-router';
import { ApiError } from '../api.js';
import BacklogFilterBar from '../components/backlog/BacklogFilterBar.vue';
import NewTaskDialog from '../components/backlog/NewTaskDialog.vue';
import {
  hasFilters,
  repoKey,
  taskRoute,
  type BacklogFilters,
  type FilterGroup,
} from '../components/backlog/backlog.js';
import KanbanCard from '../components/kanban/KanbanCard.vue';
import {
  COLUMNS,
  byColumn,
  columnOf,
  type ColumnKey,
  type KanbanItem,
  kanbanFiltersFromQuery,
  kanbanFiltersToQuery,
  type ActiveSprint,
} from '../components/kanban/kanban.js';
import type { FollowedRepository } from '../components/repositories/repositories.js';
import { assigneesOf, taskEndpoint, taskParam } from '../components/task/task.js';
import AppButton from '../components/ui/AppButton.vue';
import AppDialog from '../components/ui/AppDialog.vue';
import AppIcon from '../components/ui/AppIcon.vue';
import AppLinkButton from '../components/ui/AppLinkButton.vue';
import EmptyState from '../components/ui/EmptyState.vue';
import ErrorBanner from '../components/ui/ErrorBanner.vue';
import { useApi } from '../composables/useApi.js';
import { useQueryState } from '../composables/useQueryState.js';

/**
 * `/kanban`: the tasks of the active sprint in three columns (To do, In progress, Done), in
 * backlog order, filtered like the backlog (filters kept in the URL query). An open card dropped on
 * another column moves there at once while the forge is written: In progress starts the task (a
 * task assigned to someone else asks whether to take it over or keep the assignee), To do moves
 * it back, Done closes it. A refused move puts the card back and shows why. The board is read again after each write.
 * A written move keeps the card in its new column until a later board read succeeds.
 * The columns of a row stretch to the tallest one, so a card low in a long column drops anywhere
 * beside it, even below the last card of a short column.
 * New task creates a task straight in the active sprint, as Not planned.
 */
const board = useApi();
const reposApi = useApi();

const active = ref<ActiveSprint | null>(null);
const repos = ref<readonly FollowedRepository[]>([]);
/** Assignees seen on the board, so that filtering on one keeps the others as choices. */
const knownAssignees = ref(new Map<string, string>());
/** Types seen on the board, added to those of the repository rules. */
const knownTypes = ref(new Set<string>());
/** Cards moved and being written: the column they show in until the board is read again. */
const moves = ref(new Map<string, ColumnKey>());
/** The column a card is dragged over. */
const dragOver = ref<ColumnKey | null>(null);
/** Start refused because someone else is assigned: the task and who has it, until the user chooses. */
const takeOver = shallowRef<{ item: KanbanItem; from: readonly string[] } | null>(null);
const takeOverError = shallowRef<ApiError | null>(null);
const writes = useApi();
const actionError = shallowRef<ApiError | null>(null);
const creating = ref(false);
const notice = ref<{ text: string; link: string } | null>(null);
let noticeTimer: ReturnType<typeof setTimeout> | undefined;
onBeforeUnmount(() => clearTimeout(noticeTimer));
/** Why the latest board read failed. A stale request never sets it. */
const loadError = shallowRef<ApiError | null>(null);

const filters = useQueryState<BacklogFilters>({
  read: kanbanFiltersFromQuery,
  write: kanbanFiltersToQuery,
  onChange: () => void loadBoard(),
});

const sprint = computed(() => active.value?.sprint ?? null);
const okRepos = computed(() => repos.value.filter((item) => item.rules.status === 'ok'));
const columns = computed(() =>
  byColumn(
    (active.value?.tasks ?? []).map((item) => {
      const moved = moves.value.get(item.ref);
      return moved === undefined ? item : { ...item, status: moved };
    }),
  ),
);
const sprintWarnings = computed(() => active.value?.sprintWarnings ?? []);
const repoWarnings = computed(() => active.value?.warnings ?? []);

/** Story points of the Done column over those of the board, as v1 shows them. */
const progress = computed(() => {
  let done = 0;
  let total = 0;
  for (const item of active.value?.tasks ?? []) {
    const points = item.estimate ?? 0;
    total += points;
    if (item.status === 'done') done += points;
  }
  const percent = total === 0 ? 0 : Math.round((done / total) * 100);
  return { done, total, percent };
});

const groups = computed<FilterGroup[]>(() => {
  const types = new Set(knownTypes.value);
  for (const item of repos.value) {
    if (item.rules.status === 'ok')
      for (const type of Object.keys(item.rules.rules.types)) types.add(type);
  }
  const assignees = [...knownAssignees.value.entries()].sort(([a], [b]) => a.localeCompare(b));
  return [
    {
      key: 'repo',
      title: 'Repository',
      choices: repos.value.map((item) => ({
        value: repoKey(item.repo),
        label: item.name ?? repoKey(item.repo),
      })),
    },
    {
      key: 'type',
      title: 'Type',
      choices: [
        ...[...types].sort().map((type) => ({ value: type, label: type })),
        { value: '', label: 'No type' },
      ],
    },
    {
      key: 'assignee',
      title: 'Assignee',
      choices: [
        { value: '', label: 'Unassigned' },
        ...assignees.map(([login, label]) => ({ value: login, label })),
      ],
    },
  ];
});

let latest = 0;
/** The number of the last read whose answer is on screen. */
let loaded = 0;

/** Reads the board. Returns the number of this read, to compare with `loaded`. */
async function loadBoard(): Promise<number> {
  const request = ++latest;
  const query = kanbanFiltersToQuery(filters.value);
  let body;
  try {
    body = await board.send<ActiveSprint>((api) => api.api.sprints.active.$get({ query }));
  } catch (error) {
    if (request === latest) loadError.value = ApiError.from(error);
    return request;
  }
  // A newer request (filters changed meanwhile) wins.
  if (request !== latest) return request;
  loadError.value = null;
  loaded = request;
  active.value = body;
  const assignees = new Map(knownAssignees.value);
  const types = new Set(knownTypes.value);
  for (const item of body.tasks) {
    if (item.assignee !== null) {
      const { login, name } = item.assignee;
      assignees.set(login, name === null ? login : `${name} (${login})`);
    }
    if (item.type !== null) types.add(item.type);
  }
  knownAssignees.value = assignees;
  knownTypes.value = types;
  return request;
}

async function loadRepos(): Promise<void> {
  const body = await reposApi.call((api) => api.api.repos.$get({ query: { cached: 'true' } }));
  if (body !== undefined) repos.value = body.repos;
}

onMounted(() => {
  void loadRepos();
  void loadBoard();
});

function withMove(ref: string, column: ColumnKey | null): void {
  const next = new Map(moves.value);
  if (column === null) next.delete(ref);
  else next.set(ref, column);
  moves.value = next;
}

function onDragOver(column: ColumnKey, event: DragEvent): void {
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
  dragOver.value = column;
}

function onDrop(column: ColumnKey, event: DragEvent): void {
  event.preventDefault();
  dragOver.value = null;
  const ref = event.dataTransfer?.getData('text/plain') ?? '';
  const item = active.value?.tasks.find((task) => task.ref === ref);
  if (item !== undefined) void move(item, column);
}

/** Writes the move of an open card: start, back to To do, or done. */
async function move(
  item: KanbanItem,
  to: ColumnKey,
  assigned: 'take-over' | 'keep' | null = null,
): Promise<void> {
  const takingOver = assigned !== null;
  if (item.status === 'done' || item.status === 'abandoned') return;
  if (columnOf(item.status) === to || (moves.value.has(item.ref) && !takingOver)) return;
  withMove(item.ref, to);
  actionError.value = null;
  const param = taskParam(item);
  try {
    await writes.send((api) =>
      to === 'in-progress'
        ? taskEndpoint(api).start.$post({ param, json: startOptions(assigned) })
        : to === 'todo'
          ? taskEndpoint(api).todo.$post({ param })
          : taskEndpoint(api).done.$post({ param }),
    );
  } catch (failure) {
    const error = ApiError.from(failure);
    withMove(item.ref, null);
    if (error.code === 'assigned-to-someone-else' && !takingOver) {
      takeOverError.value = null;
      takeOver.value = { item, from: assigneesOf(error.details) };
      return;
    }
    if (takingOver) takeOverError.value = error;
    else actionError.value = error;
    void loadBoard();
    return;
  }
  takeOver.value = null;
  const read = await loadBoard();
  // The forge was written: until a read issued after the write lands, the card stays in its new
  // column, even when this read fails or a newer one (still running or failed) superseded it.
  const current = active.value;
  if (loaded < read && current !== null && current.sprint !== null) {
    const tasks = current.tasks.map((task) =>
      task.ref === item.ref ? { ...task, status: to } : task,
    );
    active.value = { ...current, tasks };
  }
  withMove(item.ref, null);
}

function startOptions(assigned: 'take-over' | 'keep' | null) {
  if (assigned === 'take-over') return { takeOver: true };
  if (assigned === 'keep') return { keepAssignee: true };
  return {};
}

/** Starts the task assigned to someone else: assigned to the current user, or as it is. */
function startAssigned(choice: 'take-over' | 'keep'): void {
  const current = takeOver.value;
  if (current !== null) void move(current.item, 'in-progress', choice);
}

const takeOverNames = computed(() => {
  const from = takeOver.value?.from ?? [];
  return from.length > 0 ? from.join(', ') : 'someone else';
});

/** The new task is in the sprint: the board is read again to show its card. */
async function onCreated(task: { ref: string }): Promise<void> {
  creating.value = false;
  actionError.value = null;
  notice.value = {
    text: `Task created in ${sprint.value?.name ?? 'the sprint'}: ${task.ref}.`,
    link: taskRoute(task.ref),
  };
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => (notice.value = null), 4000);
  await loadBoard();
}

/** The task exists but the sprint add stopped half way: the message says where it is. */
function onIncomplete(error: ApiError): void {
  creating.value = false;
  notice.value = null;
  actionError.value = error;
  void loadBoard();
}

function clearFilters(): void {
  filters.value = kanbanFiltersFromQuery({});
}
</script>

<template>
  <div class="flex flex-col gap-4" data-testid="view-kanban">
    <BacklogFilterBar v-model="filters" :groups="groups" />

    <ul
      v-if="sprintWarnings.length > 0"
      role="status"
      class="m-0 flex list-none flex-col gap-1 rounded-control border border-border bg-warning-soft px-3 py-2 text-[13px] text-warning-text"
      data-testid="sprint-warnings"
    >
      <li
        v-for="(warning, index) in sprintWarnings"
        :key="index"
        class="flex items-start gap-2"
        data-testid="sprint-warning"
        :data-code="warning.code"
      >
        <AppIcon name="alert" class="mt-0.5 shrink-0" />{{ warning.message }}
      </li>
    </ul>
    <div
      v-if="repoWarnings.length > 0"
      role="status"
      class="flex items-start gap-2.5 rounded-control border border-border bg-warning-soft px-3 py-2 text-[13px] text-warning-text"
      data-testid="repo-warnings"
    >
      <AppIcon name="alert" class="mt-0.5" />
      <div class="flex min-w-0 flex-1 flex-col gap-1">
        <ul class="m-0 list-none p-0">
          <li
            v-for="(warning, index) in repoWarnings"
            :key="index"
            data-testid="repo-warning"
            :data-code="warning.code"
          >
            {{ warning.message }}
          </li>
        </ul>
        <RouterLink to="/repositories" class="font-semibold text-warning-text"
          >Open Repositories</RouterLink
        >
      </div>
    </div>

    <ErrorBanner
      v-if="actionError"
      :error="actionError"
      :title="
        actionError.code === 'sprint-add-incomplete'
          ? 'The task was created.'
          : 'The change was refused.'
      "
    />
    <ErrorBanner v-if="loadError" :error="loadError" title="The Kanban cannot be read." />

    <p v-if="active === null && board.loading.value" class="m-0 text-[13px] text-text-muted">
      Loading…
    </p>
    <EmptyState
      v-else-if="active !== null && sprint === null"
      title="No active sprint"
      icon="sprints"
      data-testid="kanban-empty"
    >
      <template #description>
        <p class="m-0">The Kanban shows the tasks of the active sprint. Start one to fill it.</p>
      </template>
      <RouterLink
        to="/backlog?plan=1"
        class="text-[13px] font-semibold text-accent-text"
        data-testid="kanban-start-sprint"
        >Start a sprint</RouterLink
      >
    </EmptyState>
    <template v-else-if="sprint !== null">
      <div class="flex flex-wrap items-center gap-3.5">
        <h2 class="m-0 text-xl font-semibold" data-testid="kanban-sprint">
          {{ sprint.name }}
        </h2>
        <div
          class="flex w-56 items-center gap-2"
          :title="`${progress.done} / ${progress.total} points done`"
          data-testid="kanban-progress"
        >
          <span
            class="h-2 flex-1 overflow-hidden rounded-full border border-border bg-surface"
            aria-hidden="true"
          >
            <span
              class="block h-full rounded-full bg-success"
              :style="{ width: `${progress.percent}%` }"
            />
          </span>
          <span class="text-xs text-text-secondary">{{ progress.percent }} %</span>
        </div>
        <span class="text-xs text-text-secondary"
          >{{ progress.done }} / {{ progress.total }} pts</span
        >
        <span class="flex-1" />
        <AppLinkButton to="/sprints/close?from=kanban" icon="lock" data-testid="kanban-close-sprint"
          >Close the sprint</AppLinkButton
        >
        <AppButton
          variant="primary"
          icon="plus"
          :disabled="okRepos.length === 0"
          data-testid="kanban-new-task"
          @click="creating = true"
        >
          New task
        </AppButton>
      </div>
      <p class="m-0 text-xs text-text-muted" data-testid="kanban-help">
        Drag a card to another column to move it. Without dragging, open the task to start it or
        move it back to To do.
      </p>

      <p
        v-if="notice"
        role="status"
        class="m-0 rounded-control border border-border bg-success-soft px-3 py-2 text-[13px] text-success-text"
        data-testid="kanban-notice"
      >
        {{ notice.text }}
        <RouterLink :to="notice.link" class="font-semibold text-success-text">Open it</RouterLink>
      </p>

      <EmptyState
        v-if="active !== null && active.tasks.length === 0 && hasFilters(filters)"
        title="No task matches the filters"
        icon="kanban"
        data-testid="kanban-no-match"
      >
        <template #description>
          <p class="m-0">Change or clear the filters to see more tasks.</p>
        </template>
        <AppButton data-testid="kanban-clear" @click="clearFilters">Clear filters</AppButton>
      </EmptyState>

      <div v-else class="grid grid-cols-1 gap-4 lg:grid-cols-3" data-testid="kanban-board">
        <section
          v-for="column in COLUMNS"
          :key="column.key"
          class="min-h-40 min-w-0 rounded-card p-1 transition-colors"
          :class="dragOver === column.key ? 'bg-accent-soft' : ''"
          :aria-labelledby="`kanban-column-${column.key}`"
          data-testid="kanban-column"
          :data-status="column.key"
          @dragover="onDragOver(column.key, $event)"
          @dragleave="dragOver = dragOver === column.key ? null : dragOver"
          @drop="onDrop(column.key, $event)"
        >
          <header class="mb-2.5 flex items-baseline gap-1 px-0.5">
            <h3
              :id="`kanban-column-${column.key}`"
              class="m-0 text-sm font-semibold"
              data-testid="kanban-column-title"
            >
              {{ column.title }}
            </h3>
            <span class="text-[13px] text-text-muted" data-testid="kanban-column-count"
              >· {{ columns[column.key].length }}</span
            >
          </header>
          <ul v-if="columns[column.key].length > 0" class="m-0 flex list-none flex-col gap-2.5 p-0">
            <KanbanCard
              v-for="item in columns[column.key]"
              :key="item.ref"
              :item="item"
              :pending="moves.has(item.ref)"
            />
          </ul>
          <p
            v-else
            class="m-0 rounded-card border border-dashed border-border-strong p-4.5 text-center text-xs text-text-muted"
            data-testid="kanban-column-empty"
          >
            No task
          </p>
        </section>
      </div>
    </template>

    <NewTaskDialog
      :open="creating"
      :repos="okRepos"
      :sprint="sprint?.name ?? null"
      @close="creating = false"
      @created="onCreated"
      @incomplete="onIncomplete"
    />

    <AppDialog
      :open="takeOver !== null"
      :title="`Start ${takeOver?.item.ref ?? ''}`"
      :dismissible="!writes.loading.value"
      @close="takeOver = null"
    >
      <p class="m-0 text-[13px] text-text-secondary" data-testid="take-over-message">
        {{ takeOver?.item.ref }} is assigned to {{ takeOverNames }}. Take it over (you become the
        only assignee), or keep the current assignee?
      </p>
      <ErrorBanner v-if="takeOverError" :error="takeOverError" />
      <template #actions>
        <AppButton
          :disabled="writes.loading.value"
          data-testid="take-over-cancel"
          @click="takeOver = null"
        >
          Cancel
        </AppButton>
        <AppButton
          :disabled="writes.loading.value"
          data-testid="take-over-keep"
          @click="startAssigned('keep')"
        >
          Keep assignee and start
        </AppButton>
        <AppButton
          variant="primary"
          :disabled="writes.loading.value"
          data-testid="take-over-confirm"
          @click="startAssigned('take-over')"
        >
          Take over and start
        </AppButton>
      </template>
    </AppDialog>
  </div>
</template>
