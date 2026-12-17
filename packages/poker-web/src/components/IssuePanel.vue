<script setup lang="ts">
import { renderMarkdown } from '@kanbai/markdown';
import { PRIORITIES, type DetailsState, type TaskDetails } from '@kanbai/poker-server/protocol';
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue';
import { ApiError } from '../api.js';
import { pointsLabel } from '../cards.js';
import { useRoom } from '../room.js';
import { toast, toastError } from '../toasts.js';
import PokerIcon from './PokerIcon.vue';

const PRIORITY_PILLS: Record<string, string> = {
  critical: 'bg-danger-soft text-danger-text',
  high: 'bg-tint-orange-bg text-tint-orange-fg',
  normal: 'bg-tint-blue-bg text-tint-blue-fg',
  low: 'bg-surface-muted text-text-secondary',
};

const FIELDS = ['title', 'type', 'priority', 'description', 'definitionOfDone'] as const;
type Field = (typeof FIELDS)[number];
type Draft = Record<Field, string>;

const FIELD_LABELS: Record<Field, string> = {
  title: 'title',
  type: 'type',
  priority: 'priority',
  description: 'description',
  definitionOfDone: 'Definition of Done',
};

function draftOf(task: TaskDetails): Draft {
  return {
    title: task.title,
    type: task.type ?? '',
    priority: task.priority,
    description: task.description,
    definitionOfDone: task.definitionOfDone ?? '',
  };
}

const room = useRoom();
const state = computed(() => room.details.value);
const details = computed(() => state.value?.details ?? null);
const titleInput = useTemplateRef<HTMLInputElement>('titleInput');
const editButton = useTemplateRef<HTMLButtonElement>('editButton');
const editing = ref(false);
const saving = ref(false);
const draft = ref<Draft>({
  title: '',
  type: '',
  priority: '',
  description: '',
  definitionOfDone: '',
});
const baseline = ref<TaskDetails | null>(null);
const staleUntilNewerRead = ref<{
  readonly ref: string;
  readonly stale: DetailsState | null;
} | null>(null);
const conflicts = ref<Partial<Draft>>({});
const conflicting = computed(() => FIELDS.filter((field) => conflicts.value[field] !== undefined));
const notice = ref<string | null>(null);

const description = computed(() =>
  details.value === null || details.value.description.trim() === ''
    ? ''
    : renderMarkdown(details.value.description, {
        baseUrl: details.value.url,
        uploadsUrl: details.value.uploadsUrl ?? undefined,
      }),
);
const definitionOfDone = computed(() =>
  details.value?.definitionOfDone == null
    ? ''
    : renderMarkdown(details.value.definitionOfDone, { baseUrl: details.value.url }),
);

watch(
  () => state.value?.ref,
  () => stopEditing(),
);

watch([state, staleUntilNewerRead], ([current, pending]) => {
  if (pending === null || current === null || current === pending.stale) return;
  if (current.ref !== pending.ref || current.loading) return;
  staleUntilNewerRead.value = null;
  if (current.details === null) {
    notice.value = `${current.error ?? 'The issue could not be read again.'} Your draft is kept.`;
    return;
  }
  rebase(current.details);
});

async function startEditing() {
  if (details.value === null) return;
  baseline.value = details.value;
  draft.value = draftOf(details.value);
  editing.value = true;
  await nextTick();
  titleInput.value?.focus();
}

function stopEditing() {
  editing.value = false;
  baseline.value = null;
  staleUntilNewerRead.value = null;
  conflicts.value = {};
  notice.value = null;
}

async function closeEditor() {
  stopEditing();
  await nextTick();
  editButton.value?.focus();
}

function rebase(fresh: TaskDetails) {
  const old = baseline.value === null ? draftOf(fresh) : draftOf(baseline.value);
  const forge = draftOf(fresh);
  const next = { ...draft.value };
  const both: Partial<Draft> = {};
  for (const field of FIELDS) {
    if (forge[field] === old[field] || forge[field] === next[field]) continue;
    if (next[field] === old[field]) next[field] = forge[field];
    else both[field] = forge[field];
  }
  draft.value = next;
  conflicts.value = both;
  baseline.value = fresh;
  const fields = FIELDS.filter((field) => both[field] !== undefined).map((f) => FIELD_LABELS[f]);
  notice.value =
    fields.length === 0
      ? 'Your draft now builds on what the forge has: save again.'
      : `You and the forge both changed the ${fields.join(' and ')}. Choose which to keep, then save again.`;
}

function choose(field: Field, forge: boolean) {
  const value = conflicts.value[field];
  if (value === undefined) return;
  if (forge) draft.value = { ...draft.value, [field]: value };
  const rest = { ...conflicts.value };
  delete rest[field];
  conflicts.value = rest;
}

async function save() {
  const current = baseline.value;
  if (current === null || saving.value || staleUntilNewerRead.value !== null) return;
  if (conflicting.value.length > 0) return;
  const before = draftOf(current);
  const priority = PRIORITIES.find((value) => value === draft.value.priority);
  const body = {
    ...(draft.value.title !== before.title ? { title: draft.value.title } : {}),
    ...(draft.value.description !== before.description
      ? { description: draft.value.description }
      : {}),
    ...(draft.value.definitionOfDone !== before.definitionOfDone
      ? { definitionOfDone: draft.value.definitionOfDone }
      : {}),
    ...(draft.value.type !== '' && draft.value.type !== before.type
      ? { type: draft.value.type }
      : {}),
    ...(priority !== undefined && priority !== before.priority ? { priority } : {}),
  };
  if (Object.keys(body).length === 0) {
    await closeEditor();
    return;
  }
  saving.value = true;
  notice.value = null;
  const stale = state.value;
  try {
    await room.facilitate((api) =>
      api.details.$post({
        json: {
          ref: current.ref,
          ...body,
          base: {
            title: current.title,
            description: current.description,
            definitionOfDone: current.definitionOfDone,
            type: current.type,
            priority: current.priority,
          },
        },
      }),
    );
    if (baseline.value === current) await closeEditor();
    toast(`${current.ref} updated`, 'success');
  } catch (error) {
    if (error instanceof ApiError && error.code === 'content-changed') {
      if (baseline.value !== current) return;
      notice.value = `${current.ref} changed on the forge since you started. Reading it again, your draft is kept…`;
      staleUntilNewerRead.value = { ref: current.ref, stale };
    } else {
      toastError(error);
    }
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <div class="flex min-h-0 flex-col gap-3">
    <p v-if="state === null" class="py-6 text-center text-xs text-text-muted">
      No task on the table.
      <template v-if="room.isHost.value">Pick one in the backlog.</template>
    </p>

    <form
      v-else-if="editing && baseline"
      class="flex flex-col gap-2"
      @submit.prevent="save"
      @keydown.esc.prevent="closeEditor"
    >
      <p class="font-mono text-xs text-text-muted">Editing {{ baseline.ref }}</p>
      <label class="text-[11px] font-medium text-text-secondary">
        Title
        <input
          ref="titleInput"
          v-model="draft.title"
          class="mt-0.5 w-full rounded-control border border-border-strong bg-surface px-2 py-1 text-sm outline-none focus:border-accent"
        />
      </label>
      <div class="flex gap-2">
        <label class="flex-1 text-[11px] font-medium text-text-secondary">
          Type
          <select
            v-model="draft.type"
            class="mt-0.5 w-full rounded-control border border-border-strong bg-surface px-1.5 py-1 text-sm"
          >
            <option v-if="baseline.type === null" value="">(none)</option>
            <option v-for="type in baseline.types" :key="type" :value="type">{{ type }}</option>
          </select>
        </label>
        <label class="flex-1 text-[11px] font-medium text-text-secondary">
          Priority
          <select
            v-model="draft.priority"
            class="mt-0.5 w-full rounded-control border border-border-strong bg-surface px-1.5 py-1 text-sm"
          >
            <option v-for="priority in PRIORITIES" :key="priority" :value="priority">
              {{ priority }}
            </option>
          </select>
        </label>
      </div>
      <label class="text-[11px] font-medium text-text-secondary">
        Description (Markdown)
        <textarea
          v-model="draft.description"
          rows="8"
          class="mt-0.5 w-full rounded-control border border-border-strong bg-surface px-2 py-1 font-mono text-xs outline-none focus:border-accent"
        />
      </label>
      <label class="text-[11px] font-medium text-text-secondary">
        Definition of Done: one criterion per line, <code>- [x]</code> keeps it ticked
        <textarea
          v-model="draft.definitionOfDone"
          rows="5"
          class="mt-0.5 w-full rounded-control border border-border-strong bg-surface px-2 py-1 font-mono text-xs outline-none focus:border-accent"
        />
      </label>
      <p
        v-if="notice"
        role="alert"
        class="rounded-control bg-warning-soft p-2 text-xs text-warning-text"
      >
        {{ notice }}
      </p>
      <section
        v-for="field in conflicting"
        :key="field"
        :data-conflict="field"
        class="rounded-control border border-warning-text/40 p-2 text-xs"
      >
        <h4 class="font-semibold">The forge's {{ FIELD_LABELS[field] }}</h4>
        <pre class="mt-1 max-h-32 overflow-auto font-mono whitespace-pre-wrap">{{
          conflicts[field] || '(empty)'
        }}</pre>
        <div class="mt-1.5 flex justify-end gap-2">
          <button
            type="button"
            class="cursor-pointer rounded-control border border-border-strong px-2 py-0.5 hover:bg-surface-hover"
            @click="choose(field, true)"
          >
            Use the forge's
          </button>
          <button
            type="button"
            class="cursor-pointer rounded-control border border-border-strong px-2 py-0.5 hover:bg-surface-hover"
            @click="choose(field, false)"
          >
            Keep mine
          </button>
        </div>
      </section>
      <div class="flex justify-end gap-2">
        <button
          type="button"
          class="cursor-pointer rounded-control px-3 py-1 text-xs hover:bg-surface-hover"
          @click="closeEditor"
        >
          Cancel
        </button>
        <button
          type="submit"
          :disabled="
            saving ||
            staleUntilNewerRead !== null ||
            conflicting.length > 0 ||
            draft.title.trim() === ''
          "
          class="cursor-pointer rounded-control bg-accent px-3 py-1 text-xs font-semibold text-on-accent hover:bg-accent-hover disabled:opacity-50"
        >
          {{ saving ? 'Saving…' : 'Save to the issue' }}
        </button>
      </div>
    </form>

    <div v-else-if="state.loading" class="flex animate-pulse flex-col gap-2 py-1">
      <div class="h-3 w-24 rounded bg-surface-hover" />
      <div class="h-5 w-4/5 rounded bg-surface-hover" />
      <div class="h-3 w-1/2 rounded bg-surface-hover" />
      <div class="mt-2 h-20 rounded bg-surface-hover" />
    </div>

    <p
      v-else-if="state.error"
      role="alert"
      class="rounded-control bg-danger-soft p-2 text-xs text-danger-text"
    >
      {{ state.error }}
    </p>

    <template v-else-if="details && !editing">
      <div class="flex items-start gap-2">
        <div class="min-w-0 flex-1">
          <a
            :href="details.url"
            target="_blank"
            rel="noopener"
            class="inline-flex items-center gap-1 font-mono text-xs text-text-muted hover:text-accent-text hover:underline"
          >
            {{ details.ref }} <span class="sr-only">(new tab)</span>
            <PokerIcon name="external" :size="13" />
          </a>
          <h3 class="text-base leading-snug font-semibold">{{ details.title }}</h3>
        </div>
        <button
          v-if="room.isHost.value"
          ref="editButton"
          type="button"
          class="cursor-pointer rounded-control border border-border-strong px-2 py-0.5 text-xs font-medium hover:bg-surface-hover"
          @click="startEditing"
        >
          Edit
        </button>
      </div>

      <div class="flex flex-wrap gap-1 text-[11px] font-medium">
        <span
          v-if="details.type"
          class="rounded-full bg-tint-violet-bg px-2 py-0.5 text-tint-violet-fg"
        >
          {{ details.type }}
        </span>
        <span class="rounded-full px-2 py-0.5" :class="PRIORITY_PILLS[details.priority] ?? ''">
          {{ details.priority }}
        </span>
        <span class="rounded-full bg-surface-muted px-2 py-0.5 text-text-secondary">
          {{ details.status }}
        </span>
        <span
          class="rounded-full px-2 py-0.5"
          :class="
            details.estimate === null
              ? 'bg-warning-soft text-warning-text'
              : 'bg-success-soft text-success-text'
          "
        >
          {{ details.estimate === null ? 'no estimate' : `${pointsLabel(details.estimate)} SP` }}
        </span>
        <span
          v-if="details.assignee"
          class="rounded-full bg-surface-muted px-2 py-0.5 text-text-secondary"
        >
          @{{ details.assignee.login }}
        </span>
      </div>

      <section>
        <h4 class="mb-1 text-[11px] font-semibold tracking-wide text-text-muted uppercase">
          Description
        </h4>
        <!-- eslint-disable-next-line vue/no-v-html -- sanitized by renderMarkdown (DOMPurify) -->
        <div v-if="description" class="markdown text-[13px]" v-html="description" />
        <p v-else class="text-xs text-text-muted italic">No description.</p>
      </section>

      <section>
        <h4 class="mb-1 text-[11px] font-semibold tracking-wide text-text-muted uppercase">
          Definition of Done
        </h4>
        <!-- eslint-disable-next-line vue/no-v-html -- sanitized by renderMarkdown (DOMPurify) -->
        <div v-if="definitionOfDone" class="markdown text-[13px]" v-html="definitionOfDone" />
        <p v-else class="text-xs text-text-muted italic">No Definition of Done.</p>
      </section>
    </template>
  </div>
</template>
