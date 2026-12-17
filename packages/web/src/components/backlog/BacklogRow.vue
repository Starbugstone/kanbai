<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue';
import { RouterLink, useRouter } from 'vue-router';
import { ApiError, type ApiClient } from '../../api.js';
import { useApi, type ApiResponse } from '../../composables/useApi.js';
import { createWriteQueue, useOptimisticField } from '../../composables/useOptimisticField.js';
import AppIcon from '../ui/AppIcon.vue';
import AppPill from '../ui/AppPill.vue';
import { PILL_CHEVRON, PILL_SELECT, PILL_TONES } from '../ui/pill.js';
import SaveStatus from '../ui/SaveStatus.vue';
import { inActiveSprint as inActive } from './sprint-actions.js';
import type { TaskBody } from '../task/task.js';
import UserAvatar from '../ui/UserAvatar.vue';
import {
  PRIORITIES,
  parseStoryPoints,
  priorityOf,
  repoKey,
  rowState,
  taskParam,
  taskRoute,
  type BacklogItem,
  type Priority,
} from './backlog.js';

/**
 * One task of the backlog (v1 `BacklogView` row, without drag and drop). The whole card opens
 * the task. The band on the left tells its state (blocked, needs attention, in progress,
 * Ready).
 * The priority, the type and the story points are edited in place: the new value shows at once,
 * a spinner runs while the forge is written, then a check, or a cross and the old value back.
 * A write emits `updated`, a refusal `failed`.
 * While a sprint is planned (`selection` given), a checkbox selects the task, disabled with the
 * reasons in its tooltip and for screen readers when it cannot be; a click on the card ticks it,
 * and the title opens the task in a new tab, so the selection being prepared stays as it is.
 * A right click or the menu button emits `menu`.
 */
const props = defineProps<{
  item: BacklogItem;
  /** Type keys of the task's repository, empty when its rules are not known. */
  types: readonly string[];
  /** Display name of the repository, null to show `host/path`. */
  repoName?: string | null;
  /** Sprint planning: whether the task is selected, and why it cannot be (empty when it can). */
  selection?: { readonly selected: boolean; readonly blockers: readonly string[] } | undefined;
  /** Name of the active sprint, null when none is active. */
  activeSprintName?: string | null;
  /** The sprint menu of this task is open. */
  menuOpen?: boolean;
}>();
const emit = defineEmits<{
  updated: [task: TaskBody['task']];
  failed: [error: ApiError];
  toggle: [on: boolean];
  /** Where to open the sprint menu, and the row's menu button, which gets the focus back. */
  menu: [position: { x: number; y: number }, opener: HTMLElement | null];
}>();

const menuButton = ref<HTMLButtonElement | null>(null);

const inActiveSprint = computed(() => inActive(props.item, props.activeSprintName ?? null));

const blockersId = useId();
const selectDisabled = computed(
  () =>
    props.selection !== undefined &&
    props.selection.blockers.length > 0 &&
    !props.selection.selected,
);

const router = useRouter();
const { send } = useApi();

const state = computed(() => rowState(props.item));

const STRIPES: Record<ReturnType<typeof rowState>['state'], string> = {
  blocked: 'bg-danger',
  attention: 'bg-warning',
  'in-progress': 'bg-accent',
  ready: 'bg-success',
  none: 'bg-transparent',
};

async function write(request: (api: ApiClient) => Promise<ApiResponse<TaskBody>>): Promise<void> {
  let result;
  try {
    result = await send(request);
  } catch (error) {
    emit('failed', ApiError.from(error));
    throw error;
  }
  emit('updated', result.task);
}

// The fields of the row write one after the other, so that the forge ends with the last values.
const queue = createWriteQueue();

const priority = useOptimisticField(
  () => props.item.priority,
  (value: Priority) =>
    write((api) =>
      api.api.tasks[':host'][':path{.+}'][':number{[1-9][0-9]*}'].priority.$put({
        param: taskParam(props.item),
        json: { priority: value },
      }),
    ),
  { queue },
);

const type = useOptimisticField(
  () => props.item.type,
  (value: string | null) =>
    write((api) =>
      api.api.tasks[':host'][':path{.+}'][':number{[1-9][0-9]*}'].type.$put({
        param: taskParam(props.item),
        json: { type: value ?? '' },
      }),
    ),
  { queue },
);

const points = useOptimisticField(
  () => props.item.estimate,
  (value: number | null) =>
    write((api) =>
      api.api.tasks[':host'][':path{.+}'][':number{[1-9][0-9]*}']['story-points'].$put({
        param: taskParam(props.item),
        json: { storyPoints: value },
      }),
    ),
  { queue },
);

/** The repository's types, plus the task's own when `.kanbai.yaml` does not list it. */
const typeOptions = computed(() => {
  const current = type.value.value;
  return current === null || props.types.includes(current)
    ? props.types
    : [...props.types, current];
});

const pointsText = ref('');
watch(
  () => points.value.value,
  (value) => (pointsText.value = value === null ? '' : String(value)),
  { immediate: true },
);
const pointsInvalid = ref(false);

function commitPoints(): void {
  const parsed = parseStoryPoints(pointsText.value);
  if (parsed === null) {
    pointsInvalid.value = true;
    emit(
      'failed',
      new ApiError(0, 'invalid-story-points', `"${pointsText.value.trim()}" is not 0 or more.`),
    );
    pointsText.value = points.value.value === null ? '' : String(points.value.value);
    setTimeout(() => (pointsInvalid.value = false), 2000);
    return;
  }
  void points.set(parsed ?? null);
}

/**
 * A right click opens the sprint menu, except in a field (its own menu edits text) or with Shift
 * (the browser menu).
 */
function onContextMenu(event: MouseEvent): void {
  const target = event.target instanceof Element ? event.target : null;
  if (event.shiftKey || target?.closest('input, select, textarea') != null) return;
  event.preventDefault();
  emit('menu', { x: event.clientX, y: event.clientY }, menuButton.value);
}

function onMenuButton(event: MouseEvent): void {
  if (!(event.currentTarget instanceof Element)) return;
  const rect = event.currentTarget.getBoundingClientRect();
  emit('menu', { x: rect.left, y: rect.bottom + 4 }, menuButton.value);
}

const onSelect = (event: Event): string =>
  event.target instanceof HTMLSelectElement ? event.target.value : '';

/**
 * A click on the card opens the task, or ticks it while a sprint is planned, unless it lands on a
 * control or ends a text selection.
 */
function onRowClick(event: MouseEvent): void {
  const target = event.target instanceof Element ? event.target : null;
  if (target?.closest('a, button, input, select, textarea, label') != null) return;
  if ((window.getSelection()?.toString() ?? '') !== '') return;
  if (props.selection !== undefined) {
    if (!selectDisabled.value) emit('toggle', !props.selection.selected);
    return;
  }
  const route = taskRoute(props.item.ref);
  if (event.metaKey || event.ctrlKey) {
    window.open(router.resolve(route).href, '_blank', 'noopener');
    return;
  }
  void router.push(route);
}
</script>

<template>
  <li
    class="relative flex cursor-pointer flex-wrap items-center gap-x-3 gap-y-1.5 overflow-hidden rounded-card border py-2.5 pr-3 pl-4 transition-colors"
    :class="
      selection?.selected
        ? 'border-accent bg-accent-soft'
        : 'border-border bg-surface hover:border-border-strong'
    "
    data-testid="backlog-row"
    :data-ref="item.ref"
    :data-state="state.state"
    :data-selected="selection === undefined ? undefined : String(selection.selected)"
    @click="onRowClick"
    @contextmenu="onContextMenu"
  >
    <span
      class="absolute inset-y-0 left-0 w-1"
      :class="STRIPES[state.state]"
      :title="state.label"
      aria-hidden="true"
      data-testid="row-state"
    />
    <span class="sr-only" data-testid="row-state-label">{{ state.label }}</span>

    <label
      v-if="selection !== undefined"
      class="-my-1 inline-flex items-center self-stretch"
      :class="selectDisabled ? 'cursor-not-allowed' : 'cursor-pointer'"
      :title="selection.blockers.join('\n') || undefined"
      data-testid="row-select-label"
    >
      <input
        type="checkbox"
        class="size-4 accent-accent"
        :checked="selection.selected"
        :disabled="selectDisabled"
        :aria-label="`Select ${item.ref} for the sprint`"
        :aria-describedby="selection.blockers.length > 0 ? blockersId : undefined"
        data-testid="row-select"
        @change="emit('toggle', ($event.target as HTMLInputElement).checked)"
      />
    </label>
    <span
      v-if="selectDisabled"
      class="-ml-1 text-[11px] font-medium text-text-muted"
      aria-hidden="true"
      data-testid="row-select-reason"
      >{{ item.ready ? 'Cannot be planned' : 'Not ready' }}</span
    >
    <ul
      v-if="selection !== undefined && selection.blockers.length > 0"
      :id="blockersId"
      class="sr-only"
      data-testid="row-blockers"
    >
      <li v-for="(blocker, index) in selection.blockers" :key="index">{{ blocker }}</li>
    </ul>

    <span class="flex w-22 items-center gap-1">
      <span class="group relative inline-flex items-center">
        <select
          :value="priority.value.value"
          :aria-label="`Priority of ${item.ref}`"
          :class="[PILL_SELECT, PILL_TONES[priorityOf(priority.value.value).tone]]"
          data-testid="row-priority"
          :data-priority="priority.value.value"
          @change="priority.set(onSelect($event) as Priority)"
        >
          <option v-for="choice in PRIORITIES" :key="choice.value" :value="choice.value">
            {{ choice.label }}
          </option>
        </select>
        <AppIcon name="chevron" :size="10" :class="PILL_CHEVRON" />
      </span>
      <SaveStatus :state="priority.state.value" class="w-3" data-testid="row-priority-status" />
    </span>

    <div class="flex min-w-48 flex-1 flex-col">
      <RouterLink
        :to="taskRoute(item.ref)"
        :target="selection === undefined ? undefined : '_blank'"
        :rel="selection === undefined ? undefined : 'noopener'"
        class="truncate font-semibold text-text no-underline hover:underline"
        data-testid="row-title"
        >{{ item.title }}</RouterLink
      >
      <span class="flex flex-wrap items-center gap-x-1.5 text-[11px] text-text-muted">
        <span
          ><span data-testid="row-repo">{{ repoName ?? repoKey(item.repo) }}</span
          ><span data-testid="row-number"> #{{ item.number }}</span></span
        >
        <AppPill v-if="inActiveSprint" tone="blue" data-testid="row-sprint">{{
          activeSprintName
        }}</AppPill>
        <AppPill v-if="item.nextSprint" tone="aqua" data-testid="row-next-sprint"
          >Next sprint</AppPill
        >
      </span>
    </div>

    <div
      class="ml-auto flex flex-wrap items-center justify-end gap-3 max-sm:ml-0 max-sm:w-full max-sm:justify-start"
    >
      <span class="flex items-center gap-1 sm:min-w-44 sm:justify-end">
        <span class="group relative inline-flex items-center">
          <select
            :value="type.value.value ?? ''"
            :aria-label="`Type of ${item.ref}`"
            :disabled="typeOptions.length === 0"
            :title="typeOptions.length === 0 ? 'The rules of this repository cannot be read.' : ''"
            :class="[PILL_SELECT, PILL_TONES[type.value.value === null ? 'neutral' : 'violet']]"
            data-testid="row-type"
            @change="type.set(onSelect($event))"
          >
            <option v-if="type.value.value === null" value="" disabled>No type</option>
            <option v-for="key in typeOptions" :key="key" :value="key">
              {{ key }}{{ types.includes(key) ? '' : ' (unknown)' }}
            </option>
          </select>
          <AppIcon name="chevron" :size="10" :class="PILL_CHEVRON" />
        </span>
        <SaveStatus :state="type.state.value" class="w-3" data-testid="row-type-status" />
      </span>

      <span class="flex w-20 items-center justify-end gap-1" title="Story points">
        <label
          class="inline-flex h-5 cursor-text items-center gap-1 rounded-full border px-2 text-[11px] transition-colors hover:border-border-strong focus-within:border-accent focus-within:bg-surface"
          :class="[
            pointsInvalid ? 'border-danger' : 'border-transparent',
            points.value.value === null ? 'bg-transparent' : 'bg-surface-hover',
          ]"
        >
          <input
            v-model="pointsText"
            type="text"
            inputmode="decimal"
            placeholder="SP"
            :aria-label="`Story points of ${item.ref}`"
            :aria-invalid="pointsInvalid"
            class="min-w-[2ch] border-0 bg-transparent p-0 text-right text-xs font-semibold text-text [field-sizing:content] outline-none placeholder:font-normal placeholder:text-text-muted"
            data-testid="row-estimate"
            @change="commitPoints"
            @keydown.enter="($event.target as HTMLInputElement).blur()"
          />
          <span v-if="points.value.value !== null" class="text-text-muted">{{
            points.value.value === 1 ? 'pt' : 'pts'
          }}</span>
        </label>
        <SaveStatus
          :state="pointsInvalid ? 'failed' : points.state.value"
          class="w-3"
          data-testid="row-estimate-status"
        />
      </span>

      <span class="inline-flex w-6 justify-center" data-testid="row-assignee">
        <UserAvatar v-if="item.assignee" :user="item.assignee" :size="24" />
      </span>

      <button
        ref="menuButton"
        type="button"
        class="inline-flex size-6 cursor-pointer items-center justify-center rounded-control border-0 bg-transparent text-text-muted hover:bg-surface-hover hover:text-text"
        :aria-label="`Sprint actions of ${item.ref}`"
        title="Sprint actions"
        aria-haspopup="menu"
        :aria-expanded="menuOpen === true"
        data-testid="row-menu"
        @click="onMenuButton"
      >
        <AppIcon name="dots" />
      </button>
    </div>
  </li>
</template>
