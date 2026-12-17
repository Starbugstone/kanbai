<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';
import { formatDod, parseDod, type DodCriterion } from '../../markdown/dod.js';
import AppButton from '../ui/AppButton.vue';
import AppIcon from '../ui/AppIcon.vue';
import MarkdownEditor from './MarkdownEditor.vue';

/**
 * Edits the criteria of a Definition of Done: add, remove, reorder, edit their text. The checked
 * state of a criterion is kept through every change. With `checkable` (editing a task), each
 * criterion shows its checkbox and can be ticked; without it (creating one), checkboxes are
 * hidden. "Edit as Markdown" switches to a `- [ ] text` task list in a `MarkdownEditor`, read back
 * into criteria as it is typed. Map the value with `dodForCreation` or `dodForEdit` for the API.
 */
const props = withDefaults(defineProps<{ label?: string; checkable?: boolean }>(), {
  label: 'Definition of Done',
  checkable: false,
});
const model = defineModel<DodCriterion[]>({ required: true });

interface Row {
  readonly id: number;
  text: string;
  checked: boolean;
}

let nextId = 0;
const toRow = (criterion: DodCriterion): Row => ({ id: nextId++, ...criterion });
const sameCriteria = (a: readonly DodCriterion[], b: readonly DodCriterion[]) =>
  a.length === b.length &&
  a.every((item, index) => item.text === b[index]?.text && item.checked === b[index]?.checked);

/** The criteria with a stable key each, so that inputs keep their focus while rows move. */
const rows = ref<Row[]>(model.value.map(toRow));
const raw = ref(false);
const rawText = ref('');
const list = ref<HTMLElement | null>(null);

watch(model, (criteria) => {
  if (sameCriteria(criteria, rows.value)) return;
  rows.value = criteria.map(toRow);
  // Otherwise the next keystroke in the textarea would write the old criteria back.
  if (raw.value) rawText.value = formatDod(rows.value, props.checkable);
});

function emitRows(): void {
  model.value = rows.value.map(({ text, checked }) => ({ text, checked }));
}

/** Focuses a control of a row once rendered: the first of `testIds` that is enabled. */
function focusRow(index: number, ...testIds: string[]): void {
  void nextTick(() => {
    const row = list.value?.querySelectorAll('[data-testid="dod-row"]')[index];
    for (const testId of [...testIds, 'dod-text']) {
      const control = row?.querySelector<HTMLInputElement | HTMLButtonElement>(
        `[data-testid="${testId}"]`,
      );
      if (control !== null && control !== undefined && !control.disabled) {
        control.focus();
        return;
      }
    }
  });
}

function add(at = rows.value.length): void {
  rows.value.splice(at, 0, toRow({ text: '', checked: false }));
  emitRows();
  focusRow(at);
}

function remove(index: number): void {
  rows.value.splice(index, 1);
  emitRows();
  if (rows.value.length > 0) focusRow(Math.min(index, rows.value.length - 1));
}

function move(index: number, offset: -1 | 1): void {
  const target = index + offset;
  const row = rows.value[index];
  if (row === undefined || target < 0 || target >= rows.value.length) return;
  rows.value.splice(index, 1);
  rows.value.splice(target, 0, row);
  emitRows();
  // Vue moves the row in the DOM, which drops the focus; keep it on the row for the next move.
  const pressed = offset < 0 ? 'dod-up' : 'dod-down';
  focusRow(target, pressed, offset < 0 ? 'dod-down' : 'dod-up');
}

/**
 * Enter adds a criterion after this one, unless it confirms an input method composition. Safari
 * sends that Enter with `isComposing` false, but with the composition key code 229.
 */
function onEnter(index: number, event: KeyboardEvent): void {
  if (event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  add(index + 1);
}

function setText(row: Row, event: Event): void {
  if (!(event.target instanceof HTMLInputElement)) return;
  row.text = event.target.value;
  emitRows();
}

function setChecked(row: Row, event: Event): void {
  if (!(event.target instanceof HTMLInputElement)) return;
  row.checked = event.target.checked;
  emitRows();
}

function toggleRaw(): void {
  if (!raw.value) rawText.value = formatDod(rows.value, props.checkable);
  raw.value = !raw.value;
}

/** Reads the criteria back on every keystroke, so the value is always up to date. */
function onRawInput(text: string): void {
  rawText.value = text;
  rows.value = parseDod(text).map(toRow);
  emitRows();
}

const ariaText = (index: number) => `${props.label}: criterion ${index + 1}`;
</script>

<template>
  <div class="flex flex-col gap-2" data-testid="dod-editor">
    <div class="flex items-center justify-end">
      <AppButton
        variant="ghost"
        size="sm"
        :icon="raw ? 'backlog' : 'markdown'"
        data-testid="dod-raw-toggle"
        :aria-pressed="raw"
        @click="toggleRaw"
      >
        {{ raw ? 'Edit as list' : 'Edit as Markdown' }}
      </AppButton>
    </div>

    <MarkdownEditor
      v-if="raw"
      :model-value="rawText"
      :label="label"
      :placeholder="checkable ? '- [ ] A verifiable criterion' : '- A verifiable criterion'"
      @update:model-value="onRawInput"
    />

    <template v-else>
      <ol v-if="rows.length > 0" ref="list" class="m-0 flex list-none flex-col gap-1.5 p-0">
        <li
          v-for="(row, index) in rows"
          :key="row.id"
          class="flex items-center gap-1.5"
          data-testid="dod-row"
        >
          <input
            v-if="checkable"
            type="checkbox"
            class="size-4 flex-none accent-accent"
            :checked="row.checked"
            :aria-label="`${ariaText(index)} done`"
            data-testid="dod-checked"
            @change="setChecked(row, $event)"
          />
          <input
            type="text"
            class="min-h-8 min-w-0 flex-1 rounded-control border border-border-strong bg-surface px-2.5 text-[13px] text-text placeholder:text-text-muted"
            :value="row.text"
            :aria-label="ariaText(index)"
            placeholder="A verifiable criterion"
            data-testid="dod-text"
            @input="setText(row, $event)"
            @keydown.enter="onEnter(index, $event)"
          />
          <AppButton
            variant="ghost"
            size="sm"
            icon="arrowUp"
            :disabled="index === 0"
            :aria-label="`Move ${ariaText(index)} up`"
            data-testid="dod-up"
            @click="move(index, -1)"
          />
          <AppButton
            variant="ghost"
            size="sm"
            icon="arrowDown"
            :disabled="index === rows.length - 1"
            :aria-label="`Move ${ariaText(index)} down`"
            data-testid="dod-down"
            @click="move(index, 1)"
          />
          <AppButton
            variant="ghost"
            size="sm"
            icon="trash"
            :aria-label="`Remove ${ariaText(index)}`"
            data-testid="dod-remove"
            @click="remove(index)"
          />
        </li>
      </ol>
      <p v-else class="m-0 text-[13px] text-text-muted" data-testid="dod-empty">
        <AppIcon name="alert" class="inline align-[-3px]" /> No criteria yet.
      </p>
      <div>
        <AppButton size="sm" icon="plus" data-testid="dod-add" @click="add()">
          Add a criterion
        </AppButton>
      </div>
    </template>
  </div>
</template>
