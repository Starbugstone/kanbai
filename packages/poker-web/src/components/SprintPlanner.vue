<script setup lang="ts">
import type {
  SprintBoard,
  SprintPreview,
  SprintRow,
  SprintTask,
} from '@kanbai/poker-server/protocol';
import { averageCapacity, parseStoryPoints } from '@kanbai/sprint-planning';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { pointsLabel } from '../cards.js';
import { useRoom } from '../room.js';
import {
  blockersOf,
  boardRows,
  initialPlan,
  isLocked,
  planChanges,
  planMode,
  plannedSprint,
} from '../sprintPlan.js';
import { toast } from '../toasts.js';
import PokerIcon from './PokerIcon.vue';
import SprintPlanRow from './SprintPlanRow.vue';

const PREVIEW_DELAY_MS = 300;

const emit = defineEmits<{ close: [] }>();

const room = useRoom();
const dialog = ref<HTMLDialogElement | null>(null);
const board = ref<SprintBoard | null>(null);
const inSprint = ref(new Set<string>());
const plannedText = ref(new Map<string, string>());
const refusals = ref(new Map<string, string>());
const preview = ref<SprintPreview | null>(null);
const checking = ref(false);
const warningsAccepted = ref(false);
const loadFailed = ref(false);
const busy = ref(false);
const search = ref('');
const estimatedNowOnly = ref(false);
const dragging = ref<{ ref: string; from: 'backlog' | 'sprint' } | null>(null);
const dropTarget = ref<'backlog' | 'sprint' | null>(null);
const announcement = ref('');
let previewRequest = 0;
let previewTimer: ReturnType<typeof setTimeout> | undefined;

const mode = computed(() => (board.value === null ? null : planMode(board.value)));
const starting = computed(() => mode.value === 'start' || mode.value === 'resume');
const sprintName = computed(() =>
  board.value === null ? 'Sprint' : plannedSprint(board.value).name,
);
const rows = computed(() => (board.value === null ? [] : boardRows(board.value)));
const estimatedNow = computed(
  () => new Set((room.snapshot.value?.decisions ?? []).map((decision) => decision.task.ref)),
);
const backlogRows = computed(() => {
  const words = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return rows.value.filter(
    (row) =>
      !inSprint.value.has(row.ref) &&
      (!estimatedNowOnly.value || estimatedNow.value.has(row.ref)) &&
      words.every((word) => `${row.ref} ${row.title}`.toLowerCase().includes(word)),
  );
});
const sprintRows = computed(() => rows.value.filter((row) => inSprint.value.has(row.ref)));
const changes = computed(() =>
  board.value === null ? { add: [], remove: [] } : planChanges(board.value, inSprint.value),
);
const changeCount = computed(() => changes.value.add.length + changes.value.remove.length);
const plannedSp = computed(() => {
  const read = new Map<string, number | null | undefined>();
  for (const row of sprintRows.value) {
    read.set(row.ref, parseStoryPoints(plannedText.value.get(row.ref) ?? ''));
  }
  return read;
});
const isInvalidPlanned = (value: number | null | undefined) =>
  value === undefined || (value ?? 0) < 0;
const invalidPlanned = computed(() => [...plannedSp.value.values()].some(isInvalidPlanned));
const total = computed(() =>
  starting.value
    ? [...plannedSp.value.values()].reduce<number>((sum, value) => sum + (value ?? 0), 0)
    : sprintRows.value.reduce((sum, row) => sum + (row.estimate ?? 0), 0),
);
const plannedTotal = computed(() =>
  sprintRows.value
    .filter((row) => row.planned === true)
    .reduce((sum, row) => sum + (row.estimate ?? 0), 0),
);
const average = computed(() => averageCapacity(board.value?.capacity ?? []));
const problems = computed(
  () => new Map((preview.value?.problems ?? []).map((problem) => [problem.ref, problem.messages])),
);
const title = computed(() => {
  if (mode.value === 'start') return `Plan ${sprintName.value}`;
  if (mode.value === 'resume') return `Finish starting ${sprintName.value}`;
  return sprintName.value;
});
const canSubmit = computed(() => {
  if (busy.value || board.value === null) return false;
  if (mode.value === 'update') return changeCount.value > 0;
  return (
    sprintRows.value.length > 0 &&
    !checking.value &&
    !invalidPlanned.value &&
    preview.value?.canStart === true &&
    (preview.value.warnings.length === 0 || warningsAccepted.value)
  );
});

onMounted(() => {
  dialog.value?.showModal();
  void load();
});
onBeforeUnmount(() => clearTimeout(previewTimer));

watch([inSprint, plannedText], () => {
  warningsAccepted.value = false;
  if (starting.value) schedulePreview();
});

async function readBoard(): Promise<SprintBoard | null> {
  const answer = await room.host((api) => api.sprint.$get());
  return answer === null ? null : await answer.json();
}

async function load() {
  loadFailed.value = false;
  const read = await readBoard();
  if (read === null) loadFailed.value = true;
  else adopt(read);
}

function adopt(read: SprintBoard) {
  board.value = read;
  inSprint.value = initialPlan(read);
  const planned = new Map(read.interrupted?.tasks.map((task) => [task.ref, task.plannedSp]));
  plannedText.value = new Map(
    boardRows(read).map((row) => {
      const points = planned.has(row.ref) ? (planned.get(row.ref) ?? null) : row.estimate;
      return [row.ref, points === null ? '' : String(points)];
    }),
  );
  preview.value = null;
}

function resumeOf(): { resume?: number } {
  const interrupted = board.value?.interrupted ?? null;
  return interrupted === null ? {} : { resume: interrupted.number };
}

function messagesOf(row: SprintRow): readonly string[] {
  const refused = refusals.value.get(row.ref);
  if (refused !== undefined) return [refused];
  if (inSprint.value.has(row.ref)) return problems.value.get(row.ref) ?? [];
  return mode.value === null ? [] : blockersOf(row, mode.value);
}

function movable(row: SprintRow): boolean {
  if (busy.value || mode.value === null || isLocked(row)) return false;
  return inSprint.value.has(row.ref) || blockersOf(row, mode.value).length === 0;
}

function changeOf(row: SprintRow): 'add' | 'remove' | null {
  if (mode.value !== 'update') return null;
  if (row.planned === null) return inSprint.value.has(row.ref) ? 'add' : null;
  return inSprint.value.has(row.ref) ? null : 'remove';
}

async function move(row: SprintRow) {
  if (!movable(row)) return;
  const next = new Set(inSprint.value);
  const joins = !next.has(row.ref);
  if (joins) next.add(row.ref);
  else next.delete(row.ref);
  inSprint.value = next;
  const refused = new Map(refusals.value);
  refused.delete(row.ref);
  refusals.value = refused;
  announcement.value = `${row.ref} ${joins ? 'added to' : 'taken out of'} the sprint: ${pointsLabel(total.value)} SP.`;
  await nextTick();
  const label = joins ? `Take ${row.ref} out of the sprint` : `Add ${row.ref} to the sprint`;
  [...(dialog.value?.querySelectorAll('button') ?? [])]
    .find((button) => button.getAttribute('aria-label') === label)
    ?.focus();
}

function setPlanned(row: SprintRow, text: string) {
  plannedText.value = new Map(plannedText.value).set(row.ref, text);
}

function onDragOver(side: 'backlog' | 'sprint', event: DragEvent) {
  if (dragging.value === null || dragging.value.from === side) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
  dropTarget.value = side;
}

function onDrop(side: 'backlog' | 'sprint') {
  const dragged = dragging.value;
  dragging.value = null;
  dropTarget.value = null;
  const row = rows.value.find((candidate) => candidate.ref === dragged?.ref);
  if (row !== undefined && dragged?.from !== side) void move(row);
}

function selection(): SprintTask[] {
  return sprintRows.value.map((row) => ({
    ref: row.ref,
    host: row.host,
    path: row.path,
    number: row.number,
    plannedSp: plannedSp.value.get(row.ref) ?? null,
  }));
}

function schedulePreview() {
  clearTimeout(previewTimer);
  const request = ++previewRequest;
  if (sprintRows.value.length === 0 || invalidPlanned.value) {
    preview.value = null;
    checking.value = false;
    return;
  }
  checking.value = true;
  previewTimer = setTimeout(() => {
    void (async () => {
      const tasks = selection();
      const answer = await room.host((api) =>
        api.sprint.preview.$post({ json: { tasks, ...resumeOf() } }),
      );
      const read = answer === null ? null : await answer.json();
      if (request !== previewRequest) return;
      checking.value = false;
      preview.value = read;
    })();
  }, PREVIEW_DELAY_MS);
}

async function submit() {
  if (!canSubmit.value || board.value === null) return;
  const { active } = board.value;
  busy.value = true;
  try {
    await (mode.value === 'update' && active !== null ? apply(active) : start());
  } finally {
    busy.value = false;
  }
}

async function start() {
  const confirmations = (preview.value?.warnings ?? []).map((warning) => warning.code);
  const answer = await room.host((api) =>
    api.sprint.start.$post({ json: { tasks: selection(), confirmations, ...resumeOf() } }),
  );
  if (answer === null) {
    const read = await readBoard();
    if (read?.interrupted) adopt(read);
    else schedulePreview();
    return;
  }
  const started = await answer.json();
  toast(
    `Sprint ${String(started.sprint)} started: ${pointsLabel(started.totalPlannedSp)} SP.`,
    'success',
  );
  close();
}

async function apply(active: NonNullable<SprintBoard['active']>) {
  const { add, remove } = changes.value;
  const leaving = remove.filter((row) => row.status === 'in-progress').map((row) => row.ref);
  if (
    leaving.length > 0 &&
    !window.confirm(
      `${leaving.join(', ')} ${leaving.length === 1 ? 'is' : 'are'} in progress. Take ${leaving.length === 1 ? 'it' : 'them'} out of ${active.name}? The sprint report stops counting ${leaving.length === 1 ? 'it' : 'them'}.`,
    )
  ) {
    return;
  }
  const taskRef = ({ ref, host, path, number }: SprintRow) => ({ ref, host, path, number });
  const answer = await room.host((api) =>
    api.sprint.apply.$post({
      json: {
        sprint: active.number,
        add: add.map(taskRef),
        remove: remove.map(taskRef),
      },
    }),
  );
  if (answer === null) return;
  const result = await answer.json();
  const added = result.applied.filter((done) => done.change === 'add').length;
  const removed = result.applied.length - added;
  if (result.applied.length > 0) {
    toast(`${active.name}: ${String(added)} added, ${String(removed)} taken out.`, 'success');
  }
  if (result.refused.length === 0) {
    close();
    return;
  }
  await load();
  const staged = new Set(inSprint.value);
  for (const refusal of result.refused) {
    if (refusal.change === 'add') staged.add(refusal.ref);
    else staged.delete(refusal.ref);
  }
  inSprint.value = staged;
  refusals.value = new Map(result.refused.map((refusal) => [refusal.ref, refusal.message]));
}

function close() {
  dialog.value?.close();
}
</script>

<template>
  <dialog
    ref="dialog"
    aria-labelledby="sprint-planner-title"
    class="m-auto flex max-h-[calc(100dvh-2rem)] w-[min(68rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-dialog bg-surface p-0 text-text shadow-popover backdrop:bg-backdrop max-sm:h-dvh max-sm:max-h-none max-sm:w-screen max-sm:max-w-none max-sm:rounded-none"
    @close="emit('close')"
    @dragend="
      dragging = null;
      dropTarget = null;
    "
  >
    <header class="flex items-start gap-3 border-b border-border px-5 py-3">
      <div class="min-w-0 flex-1">
        <h2 id="sprint-planner-title" class="text-base font-semibold">{{ title }}</h2>
        <p class="text-xs text-text-secondary">
          <template v-if="board === null && loadFailed">
            The sprints could not be read from KanbAI.
            <button
              type="button"
              class="cursor-pointer font-medium text-accent-text underline"
              @click="load"
            >
              Try again
            </button>
          </template>
          <template v-else-if="board === null">Reading the sprints from KanbAI…</template>
          <template v-else-if="mode === 'start'">
            No sprint is running. Move the tasks of the next sprint to the right, then start it.
          </template>
          <template v-else-if="mode === 'resume'">
            The start of {{ sprintName }} stopped half way. What KanbAI wrote stays: start it again
            with the same tasks to finish it.
          </template>
          <template v-else>
            Move tasks in or out of the running sprint. Nothing changes in KanbAI before Apply;
            added tasks join as Not planned.
          </template>
        </p>
      </div>
      <button
        type="button"
        class="grid size-8 cursor-pointer place-items-center rounded-control text-text-secondary hover:bg-surface-hover"
        aria-label="Close the sprint planner"
        @click="close"
      >
        <PokerIcon name="remove" />
      </button>
    </header>

    <div
      v-if="board !== null"
      class="grid min-h-0 flex-1 gap-3 overflow-y-auto p-4 md:grid-cols-2 md:overflow-hidden"
    >
      <section
        aria-label="Backlog"
        class="flex min-h-0 flex-col gap-2 rounded-card border p-3 transition-colors"
        :class="
          dropTarget === 'backlog'
            ? 'border-accent bg-accent-soft'
            : 'border-border bg-surface-muted'
        "
        data-plan-column="backlog"
        @dragover="onDragOver('backlog', $event)"
        @dragleave="dropTarget = dropTarget === 'backlog' ? null : dropTarget"
        @drop.prevent="onDrop('backlog')"
      >
        <div class="flex items-baseline justify-between gap-2">
          <h3 class="text-sm font-semibold">Backlog</h3>
          <span class="text-xs text-text-muted">{{ backlogRows.length }} with an estimate</span>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <input
            v-model="search"
            aria-label="Filter the backlog"
            placeholder="Filter by ref or title"
            class="min-w-0 flex-1 rounded-control border border-border-strong bg-surface px-2 py-1 text-xs outline-none focus:border-accent"
          />
          <label class="flex cursor-pointer items-center gap-1.5 text-xs text-text-secondary">
            <input v-model="estimatedNowOnly" type="checkbox" class="accent-accent" />
            Estimated now
          </label>
        </div>
        <ul class="flex min-h-24 flex-col gap-1 overflow-y-auto md:min-h-0 md:flex-1">
          <SprintPlanRow
            v-for="row in backlogRows"
            :key="row.ref"
            :row="row"
            side="backlog"
            :messages="messagesOf(row)"
            :movable="movable(row)"
            :change="changeOf(row)"
            :estimated-now="estimatedNow.has(row.ref)"
            :planned="null"
            :planned-invalid="false"
            @move="move(row)"
            @drag="dragging = { ref: row.ref, from: 'backlog' }"
          />
          <li v-if="backlogRows.length === 0" class="px-1 py-4 text-center text-xs text-text-muted">
            {{
              search || estimatedNowOnly
                ? 'No task matches the filter.'
                : 'No other task has an estimate.'
            }}
          </li>
        </ul>
      </section>

      <section
        aria-label="Sprint"
        class="flex min-h-0 flex-col gap-2 rounded-card border p-3 transition-colors"
        :class="dropTarget === 'sprint' ? 'border-accent bg-accent-soft' : 'border-border'"
        data-plan-column="sprint"
        @dragover="onDragOver('sprint', $event)"
        @dragleave="dropTarget = dropTarget === 'sprint' ? null : dropTarget"
        @drop.prevent="onDrop('sprint')"
      >
        <div class="flex items-baseline justify-between gap-2">
          <h3 class="text-sm font-semibold">
            {{ sprintName }}
          </h3>
          <span class="text-xs text-text-muted">
            {{ sprintRows.length }} {{ sprintRows.length === 1 ? 'task' : 'tasks' }}
          </span>
        </div>
        <ul class="flex min-h-24 flex-col gap-1 overflow-y-auto md:min-h-0 md:flex-1">
          <SprintPlanRow
            v-for="row in sprintRows"
            :key="row.ref"
            :row="row"
            side="sprint"
            :messages="messagesOf(row)"
            :movable="movable(row)"
            :change="changeOf(row)"
            :estimated-now="estimatedNow.has(row.ref)"
            :planned="starting ? (plannedText.get(row.ref) ?? '') : null"
            :planned-invalid="isInvalidPlanned(plannedSp.get(row.ref))"
            @move="move(row)"
            @planned="setPlanned(row, $event)"
            @drag="dragging = { ref: row.ref, from: 'sprint' }"
          />
          <li
            v-if="sprintRows.length === 0"
            class="rounded-control border border-dashed border-border-strong px-1 py-6 text-center text-xs text-text-muted"
          >
            Drag tasks here, or use their arrow.
          </li>
        </ul>
        <div class="flex flex-col gap-1 border-t border-border pt-2 text-xs">
          <p class="flex items-baseline justify-between">
            <span class="font-semibold">{{ starting ? 'Total planned' : 'Total estimated' }}</span>
            <span class="tabular-nums">
              <span v-if="checking" class="mr-2 text-text-muted">Checking…</span>
              <strong class="text-sm" data-sprint-total>{{ pointsLabel(total) }}</strong> SP
            </span>
          </p>
          <p v-if="mode === 'update'" class="flex justify-between text-text-muted">
            <span>Planned at the start · Not planned</span>
            <span class="tabular-nums">
              {{ pointsLabel(plannedTotal) }} · {{ pointsLabel(total - plannedTotal) }} SP
            </span>
          </p>
          <p class="flex justify-between text-text-muted" data-capacity>
            <template v-if="average === null"
              >No closed sprint yet: no capacity to compare with.</template
            >
            <template v-else>
              <span
                >Average capacity, last {{ board.capacity.length }}
                {{ board.capacity.length === 1 ? 'sprint' : 'sprints' }}</span
              >
              <span class="tabular-nums">{{ pointsLabel(average) }} SP</span>
            </template>
          </p>
        </div>
      </section>
    </div>

    <footer v-if="board !== null" class="flex flex-col gap-2 border-t border-border px-5 py-3">
      <p v-for="error in preview?.errors ?? []" :key="error.code" class="text-xs text-danger-text">
        {{ error.message }}
      </p>
      <div
        v-if="starting && (preview?.warnings.length ?? 0) > 0"
        class="flex flex-col gap-1 rounded-control bg-warning-soft px-3 py-2 text-xs text-warning-text"
        role="status"
      >
        <p v-for="warning in preview?.warnings" :key="warning.code">{{ warning.message }}</p>
        <label class="flex cursor-pointer items-center gap-1.5 font-medium">
          <input v-model="warningsAccepted" type="checkbox" class="accent-accent" />
          Start anyway
        </label>
      </div>
      <div class="flex items-center justify-end gap-2">
        <span
          v-if="mode === 'update'"
          class="mr-auto text-xs text-text-secondary"
          data-plan-changes
        >
          {{ changes.add.length }} to add · {{ changes.remove.length }} to take out
        </span>
        <button
          type="button"
          class="cursor-pointer rounded-control border border-border-strong px-3 py-1.5 text-xs font-medium whitespace-nowrap hover:bg-surface-hover"
          @click="close"
        >
          Cancel
        </button>
        <button
          type="button"
          :disabled="!canSubmit"
          class="cursor-pointer rounded-control bg-accent px-3 py-1.5 text-xs font-semibold whitespace-nowrap text-on-accent hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
          data-plan-submit
          @click="submit"
        >
          {{
            mode === 'start'
              ? `Start ${sprintName}`
              : mode === 'resume'
                ? `Finish starting ${sprintName}`
                : `Apply ${String(changeCount)} ${changeCount === 1 ? 'change' : 'changes'}`
          }}
        </button>
      </div>
    </footer>
    <p class="sr-only" aria-live="polite">{{ announcement }}</p>
  </dialog>
</template>
