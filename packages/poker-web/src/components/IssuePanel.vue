<script setup lang="ts">
import { PRIORITIES, type TaskDetails } from '@kanbai/poker-server/protocol';
import { computed, ref, watch } from 'vue';
import { pointsLabel } from '../cards.js';
import { renderMarkdown } from '../markdown.js';
import { useRoom } from '../room.js';
import { toast } from '../toasts.js';
import PokerIcon from './PokerIcon.vue';

const PRIORITY_PILLS: Record<string, string> = {
  critical: 'bg-danger-soft text-danger-text',
  high: 'bg-tint-orange-bg text-tint-orange-fg',
  normal: 'bg-tint-blue-bg text-tint-blue-fg',
  low: 'bg-surface-muted text-text-secondary',
};

const room = useRoom();
const state = computed(() => room.details.value);
const details = computed(() => state.value?.details ?? null);
const editing = ref(false);
const saving = ref(false);
const draft = ref({ title: '', type: '', priority: '', description: '', definitionOfDone: '' });
/**
 * The issue as it was when editing started. The draft is compared with it, and it is the base
 * KanbAI checks: an edit made meanwhile by someone else is then refused, not overwritten.
 */
let baseline: TaskDetails | null = null;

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
  () => (editing.value = false),
);

function startEditing() {
  if (details.value === null) return;
  baseline = details.value;
  draft.value = {
    title: details.value.title,
    type: details.value.type ?? '',
    priority: details.value.priority,
    description: details.value.description,
    definitionOfDone: details.value.definitionOfDone ?? '',
  };
  editing.value = true;
}

async function save() {
  const current = baseline;
  if (current === null || saving.value) return;
  const changed = <K extends keyof typeof draft.value>(key: K, before: string) =>
    draft.value[key] !== before ? { [key]: draft.value[key] } : {};
  const body = {
    ...changed('title', current.title),
    ...changed('description', current.description),
    ...changed('definitionOfDone', current.definitionOfDone ?? ''),
    ...(draft.value.type !== '' ? changed('type', current.type ?? '') : {}),
    ...changed('priority', current.priority),
  };
  if (Object.keys(body).length === 0) {
    editing.value = false;
    return;
  }
  saving.value = true;
  const saved = await room.host('POST', 'details', {
    ref: current.ref,
    ...body,
    base: {
      title: current.title,
      description: current.description,
      definitionOfDone: current.definitionOfDone,
    },
  });
  saving.value = false;
  if (saved !== null) {
    editing.value = false;
    toast(`${current.ref} updated`, 'success');
  }
}
</script>

<template>
  <div class="flex min-h-0 flex-col gap-3">
    <p v-if="state === null" class="py-6 text-center text-xs text-text-muted">
      No task on the table.
      <template v-if="room.isHost.value">Pick one in the backlog.</template>
    </p>

    <div v-else-if="state.loading" class="flex animate-pulse flex-col gap-2 py-1">
      <div class="h-3 w-24 rounded bg-surface-hover" />
      <div class="h-5 w-4/5 rounded bg-surface-hover" />
      <div class="h-3 w-1/2 rounded bg-surface-hover" />
      <div class="mt-2 h-20 rounded bg-surface-hover" />
    </div>

    <p v-else-if="state.error" class="rounded-control bg-danger-soft p-2 text-xs text-danger-text">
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
            {{ details.ref }} <PokerIcon name="external" :size="13" />
          </a>
          <h3 class="text-base leading-snug font-semibold">{{ details.title }}</h3>
        </div>
        <button
          v-if="room.isHost.value"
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

    <form v-else-if="details" class="flex flex-col gap-2" @submit.prevent="save">
      <p class="font-mono text-xs text-text-muted">Editing {{ details.ref }}</p>
      <label class="text-[11px] font-medium text-text-secondary">
        Title
        <input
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
            <option v-if="details.type === null" value="">(none)</option>
            <option v-for="type in details.types" :key="type" :value="type">{{ type }}</option>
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
      <div class="flex justify-end gap-2">
        <button
          type="button"
          class="cursor-pointer rounded-control px-3 py-1 text-xs hover:bg-surface-hover"
          @click="editing = false"
        >
          Cancel
        </button>
        <button
          type="submit"
          :disabled="saving || draft.title.trim() === ''"
          class="cursor-pointer rounded-control bg-accent px-3 py-1 text-xs font-semibold text-on-accent hover:bg-accent-hover disabled:opacity-50"
        >
          {{ saving ? 'Saving…' : 'Save to the issue' }}
        </button>
      </div>
    </form>
  </div>
</template>
