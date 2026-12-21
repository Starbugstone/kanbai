<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import AppButton from '../ui/AppButton.vue';
import { filterPillClass } from '../ui/pill.js';
import FilterDropdown from './FilterDropdown.vue';
import {
  hasFilters,
  isNotReadyNotBlocked,
  toggleNotReadyNotBlocked,
  type BacklogFilters,
  type FilterChoice,
  type FilterGroup,
  type FilterKey,
  type SprintTasks,
} from './backlog.js';

/**
 * Filters bar of the backlog (v1 `TaskFilterBar`): one drop-down of checkboxes per filter, whose
 * button names the single selected value or counts them. The filters live in the parent
 * (`v-model`). One drop-down is open at a time; a click outside or Escape closes it.
 * When the groups hold Ready and Blocked (the backlog, not the Kanban), a Needs attention button
 * after the drop-downs ticks Not ready and Not blocked, or unticks them when it is on
 * (`aria-pressed`).
 * With `sprintName` (the active sprint) and `v-model:sprint-tasks`, a last drop-down hides or
 * shows the tasks of that sprint; it is not one of the filters, so Clear filters leaves it.
 */
const props = defineProps<{
  groups: readonly FilterGroup[];
  sprintName?: string | null;
}>();
const model = defineModel<BacklogFilters>({ required: true });
const sprintTasks = defineModel<SprintTasks>('sprintTasks');

const SPRINT_TASKS_CHOICES: readonly { value: SprintTasks; label: string }[] = [
  { value: 'hidden', label: 'Hidden' },
  { value: 'shown', label: 'Shown' },
];

/** The choices, plus selected values the choices do not hold (from a URL). */
function choicesOf(group: FilterGroup): FilterChoice[] {
  const known = new Set(group.choices.map((choice) => choice.value));
  const extra = (model.value[group.key] as readonly string[])
    .filter((value) => !known.has(value))
    .map((value) => ({ value, label: value === '' ? '(none)' : value }));
  return [...group.choices, ...extra];
}

const attentionButton = computed(
  () =>
    props.groups.some((group) => group.key === 'ready') &&
    props.groups.some((group) => group.key === 'blocked'),
);

const groupsWithChoices = computed(() =>
  props.groups.map((group) => ({ ...group, all: choicesOf(group) })),
);

function selected(key: FilterKey): readonly string[] {
  return model.value[key];
}

function summary(group: FilterGroup & { all: FilterChoice[] }): string {
  const values = selected(group.key);
  if (values.length !== 1) return '';
  return group.all.find((choice) => choice.value === values[0])?.label ?? '';
}

function toggle(key: FilterKey, value: string, on: boolean): void {
  const current = selected(key);
  const next = on ? [...current, value] : current.filter((item) => item !== value);
  model.value = { ...model.value, [key]: [...new Set(next)] };
}

function clear(): void {
  const next = { ...model.value };
  for (const group of props.groups) (next[group.key] as string[]) = [];
  model.value = next;
}

const bar = ref<HTMLElement | null>(null);
const dropdowns = () => [...(bar.value?.querySelectorAll('details') ?? [])];

function onToggle(event: Event): void {
  const opened = event.target;
  if (!(opened instanceof HTMLDetailsElement) || !opened.open) return;
  for (const details of dropdowns()) if (details !== opened) details.open = false;
}

function onPointerDown(event: PointerEvent): void {
  for (const details of dropdowns()) {
    if (details.open && !(event.target instanceof Node && details.contains(event.target))) {
      details.open = false;
    }
  }
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return;
  const opened = dropdowns().find((details) => details.open);
  if (opened === undefined) return;
  opened.open = false;
  opened.querySelector('summary')?.focus();
}

onMounted(() => document.addEventListener('pointerdown', onPointerDown));
onBeforeUnmount(() => document.removeEventListener('pointerdown', onPointerDown));
</script>

<template>
  <div
    ref="bar"
    class="flex flex-wrap items-center gap-1.5"
    role="group"
    aria-label="Filters"
    data-testid="backlog-filters"
    @keydown="onKeydown"
  >
    <span class="mr-1 text-xs font-semibold text-text-muted">Filters</span>
    <FilterDropdown
      v-for="group in groupsWithChoices"
      :id="group.key"
      :key="group.key"
      :legend="group.title"
      :choices="group.all"
      type="checkbox"
      :active="selected(group.key).length > 0"
      :checked="(value) => selected(group.key).includes(value)"
      @change="(value, on) => toggle(group.key, value, on)"
      @toggle="onToggle"
    >
      <span>
        {{ group.title }}<template v-if="summary(group)">: {{ summary(group) }}</template>
      </span>
      <span
        v-if="selected(group.key).length > 1"
        class="rounded-full bg-accent px-1.5 text-[10px] leading-4 text-on-accent"
        :data-testid="`filter-count-${group.key}`"
        >{{ selected(group.key).length }}<span class="sr-only"> selected</span></span
      >
    </FilterDropdown>
    <button
      v-if="attentionButton"
      type="button"
      :class="filterPillClass(isNotReadyNotBlocked(model))"
      :aria-pressed="isNotReadyNotBlocked(model) ? 'true' : 'false'"
      title="Not ready and not blocked"
      data-testid="filter-needs-attention"
      @click="model = toggleNotReadyNotBlocked(model)"
    >
      Needs attention
    </button>
    <FilterDropdown
      v-if="sprintName && sprintTasks !== undefined"
      id="sprintTasks"
      :legend="`Tasks of ${sprintName}`"
      :choices="SPRINT_TASKS_CHOICES"
      type="radio"
      :active="sprintTasks === 'hidden'"
      :checked="(value) => value === sprintTasks"
      @change="(value) => (sprintTasks = value)"
      @toggle="onToggle"
    >
      {{ sprintName }} tasks: {{ sprintTasks }}
    </FilterDropdown>
    <AppButton
      v-if="hasFilters(model)"
      variant="ghost"
      size="sm"
      icon="close"
      data-testid="filters-clear"
      @click="clear"
    >
      Clear filters
    </AppButton>
  </div>
</template>
