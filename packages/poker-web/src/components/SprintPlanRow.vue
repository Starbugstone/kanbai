<script setup lang="ts">
import type { SprintRow } from '@kanbai/poker-server/protocol';
import { pointsLabel } from '../cards.js';
import PokerIcon from './PokerIcon.vue';
import PriorityPill from './PriorityPill.vue';

const props = defineProps<{
  row: SprintRow;
  side: 'backlog' | 'sprint';
  /** Why it cannot move, or what KanbAI refused. */
  messages: readonly string[];
  movable: boolean;
  /** A staged change: the task joins or leaves the active sprint on Apply. */
  change: 'add' | 'remove' | null;
  estimatedNow: boolean;
  /** Planned SP as typed, for a start; null otherwise. */
  planned: string | null;
  plannedInvalid: boolean;
}>();
const emit = defineEmits<{ move: []; planned: [text: string]; drag: [] }>();

const STATUS_LABELS: Record<string, string> = {
  todo: 'To do',
  'in-progress': 'In progress',
  done: 'Done',
  abandoned: 'Abandoned',
};

function onDragStart(event: DragEvent) {
  event.dataTransfer?.setData('text/plain', props.row.ref);
  if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
  emit('drag');
}
</script>

<template>
  <li
    :draggable="movable"
    :data-plan-row="row.ref"
    class="group flex items-start gap-2 rounded-control border px-2 py-1.5"
    :class="[
      change === 'add'
        ? 'border-success/40 bg-success-soft/60'
        : change === 'remove'
          ? 'border-danger-border bg-danger-soft/50'
          : 'border-transparent hover:border-border',
      movable ? 'cursor-grab active:cursor-grabbing' : side === 'backlog' ? 'opacity-70' : '',
    ]"
    @dragstart="onDragStart"
  >
    <button
      v-if="side === 'sprint'"
      type="button"
      class="mt-0.5 grid size-7 shrink-0 cursor-pointer place-items-center rounded-control border border-border-strong text-text-secondary hover:bg-surface-hover hover:text-text disabled:cursor-not-allowed disabled:opacity-30"
      :disabled="!movable"
      :aria-label="`Take ${row.ref} out of the sprint`"
      :title="movable ? 'Take it out of the sprint' : 'Closed in this sprint'"
      @click="emit('move')"
    >
      <PokerIcon name="back" :size="14" />
    </button>
    <div class="min-w-0 flex-1">
      <span class="flex flex-wrap items-center gap-1 text-[11px] text-text-muted">
        <span class="font-mono">{{ row.ref }}</span>
        <PriorityPill :priority="row.priority" class="px-1.5" />
        <span
          v-if="side === 'sprint' && row.planned !== null"
          class="rounded-full bg-surface-muted px-1.5 font-medium text-text-secondary"
          >{{ STATUS_LABELS[row.status] ?? row.status }}</span
        >
        <span
          v-if="side === 'sprint' && (row.planned === false || change === 'add')"
          class="rounded-full bg-tint-yellow-bg px-1.5 font-medium text-tint-yellow-fg"
          >Not planned</span
        >
        <span
          v-if="change === 'remove'"
          class="rounded-full bg-danger-soft px-1.5 font-medium text-danger-text"
          >Leaves the sprint</span
        >
        <span
          v-if="estimatedNow"
          class="rounded-full bg-tint-aqua-bg px-1.5 font-medium text-tint-aqua-fg"
          >Estimated now</span
        >
      </span>
      <a
        :href="row.url"
        target="_blank"
        rel="noopener"
        draggable="false"
        class="block truncate text-xs text-text no-underline hover:underline"
        :title="row.title"
        >{{ row.title }}</a
      >
      <p v-for="message in messages" :key="message" class="text-[11px] text-danger-text">
        {{ message }}
      </p>
    </div>
    <label
      v-if="planned !== null"
      class="flex shrink-0 flex-col items-end text-[10px] text-text-muted"
    >
      Planned
      <input
        :value="planned"
        inputmode="decimal"
        class="w-12 rounded-control border bg-surface px-1.5 py-0.5 text-right text-xs text-text tabular-nums"
        :class="plannedInvalid ? 'border-danger-border' : 'border-border-strong'"
        :aria-label="`Planned story points of ${row.ref}`"
        :aria-invalid="plannedInvalid"
        @input="emit('planned', ($event.target as HTMLInputElement).value)"
      />
    </label>
    <span
      v-else
      class="mt-0.5 shrink-0 rounded-full bg-tint-violet-bg px-2 text-xs font-bold text-tint-violet-fg tabular-nums"
      >{{ row.estimate === null ? '–' : pointsLabel(row.estimate) }} SP</span
    >
    <button
      v-if="side === 'backlog'"
      type="button"
      class="mt-0.5 grid size-7 shrink-0 cursor-pointer place-items-center rounded-control border border-border-strong text-text-secondary hover:bg-accent-soft hover:text-accent-text disabled:cursor-not-allowed disabled:opacity-30"
      :disabled="!movable"
      :aria-label="`Add ${row.ref} to the sprint`"
      title="Add it to the sprint"
      @click="emit('move')"
    >
      <PokerIcon name="next" :size="14" />
    </button>
  </li>
</template>
