<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, useId, watch } from 'vue';
import { ApiError } from '../../api.js';
import { useApi } from '../../composables/useApi.js';
import { FORGE_NAMES, type RepoRef } from '../repositories/repositories.js';
import AppIcon from '../ui/AppIcon.vue';
import MarkdownView from './MarkdownView.vue';
import {
  insertOnOwnLine,
  pastedFiles,
  replacePlaceholder,
  transferredFiles,
  uploadPlaceholder,
} from './uploads.js';

/**
 * Markdown textarea with Write and Preview tabs. The text is emitted exactly as typed: no trim,
 * no reformatting. The textarea stays mounted while the preview shows, so switching tabs keeps
 * the text, the cursor and the undo history.
 *
 * With `repo`, files can be added to the text. On GitLab, a file chosen with the Attach button,
 * dropped or pasted is stored in the project's uploads (`POST /api/repos/…/uploads`) and its
 * Markdown goes where the cursor was, a placeholder standing there meanwhile; `uploading` is true
 * until every upload answered, or the editor is closed, and `uploaded` gives the Markdown of each
 * stored file with the repository it went to: `repo` when the file was chosen. GitHub has no API for it: the editor links to the issue on GitHub,
 * where files are dragged in.
 */
const props = withDefaults(
  defineProps<{
    /** Accessible name of the textarea. */
    label: string;
    placeholder?: string;
    rows?: number;
    disabled?: boolean;
    /** Web URL of the issue, for relative links and images in the preview. */
    baseUrl?: string | undefined;
    /**
     * Where the browser opens the GitLab uploads the text links as `/uploads/…`, for the preview.
     * Left out, the preview uses the one of the last file uploaded here.
     */
    uploadsUrl?: string | undefined;
    /** Repository the text belongs to, where files go. Left out: no files. */
    repo?: RepoRef | undefined;
  }>(),
  {
    placeholder: '',
    rows: 6,
    disabled: false,
    baseUrl: undefined,
    uploadsUrl: undefined,
    repo: undefined,
  },
);
const model = defineModel<string>({ required: true });
/** True while files are being uploaded: their placeholders are still in the text. */
const uploading = defineModel<boolean>('uploading', { default: false });
/** `uploaded`: the Markdown of a stored file, and the repository it went to (`repo` when chosen). */
const emit = defineEmits<{ uploaded: [markdown: string, repo: RepoRef] }>();

type Tab = 'write' | 'preview';
const TABS: readonly { id: Tab; label: string }[] = [
  { id: 'write', label: 'Write' },
  { id: 'preview', label: 'Preview' },
];

const { api } = useApi();
const tab = ref<Tab>('write');
const id = useId();
const tabButtons = ref<HTMLButtonElement[]>([]);
const textarea = ref<HTMLTextAreaElement | null>(null);
const fileInput = ref<HTMLInputElement | null>(null);
/** Where the browser opens the files uploaded here, from the forge's answer. */
const lastUploadsUrl = ref<string | undefined>(undefined);
const previewUploadsUrl = computed(() => props.uploadsUrl ?? lastUploadsUrl.value);

const canUpload = computed(() => props.repo?.forge === 'gitlab');
/** Name of a forge without upload API, null when files can be uploaded or there is no repo. */
const forgeWithoutUploads = computed(() =>
  props.repo === undefined || canUpload.value ? null : FORGE_NAMES[props.repo.forge],
);
const pending = ref(0);
const dragging = ref(false);
/** Files dropped or pasted where they cannot be uploaded: the hint says where to add them. */
const refused = ref(false);
const failures = ref<{ readonly name: string; readonly message: string }[]>([]);
/** Placeholders of the uploads still running, so that a new one never reuses their text. */
const placeholdersInUse = new Set<string>();

watch(pending, (count) => {
  uploading.value = count > 0;
});
// Uploads still running when the editor closes (Cancel, a closed dialog) end in a text nobody
// sees anymore: the parent must not stay blocked on them.
onBeforeUnmount(() => {
  if (pending.value > 0) uploading.value = false;
});

function select(next: Tab): void {
  tab.value = next;
  if (next === 'write') void nextTick(() => textarea.value?.focus());
}

/** Arrow keys move between the tabs, as in a WAI-ARIA tab list. */
function onTabKeydown(event: KeyboardEvent): void {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const index = TABS.findIndex((item) => item.id === tab.value);
  const next =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? TABS.length - 1
        : (index + (event.key === 'ArrowRight' ? 1 : -1) + TABS.length) % TABS.length;
  tab.value = TABS[next]?.id ?? 'write';
  tabButtons.value[next]?.focus();
}

function onInput(event: Event): void {
  if (event.target instanceof HTMLTextAreaElement) model.value = event.target.value;
}

/** Stores one file on the forge and gives its Markdown. */
async function upload(file: File, repo: RepoRef): Promise<string> {
  const response = await api.api.repos[':host'][':path{.+}'].uploads.$post({
    param: { host: repo.host, path: repo.path },
    form: { file },
  });
  if (!response.ok) throw await ApiError.fromResponse(response);
  const { file: stored } = await response.json();
  lastUploadsUrl.value = stored.uploadsUrl;
  return stored.markdown;
}

/** Uploads `files`, their placeholders written at the cursor first, on lines of their own. */
async function addFiles(files: readonly File[]): Promise<void> {
  if (files.length === 0 || props.disabled) return;
  if (!canUpload.value) {
    refused.value = forgeWithoutUploads.value !== null;
    return;
  }
  const repo = props.repo;
  if (repo === undefined) return;
  failures.value = [];
  tab.value = 'write';
  const element = textarea.value;
  const start = element?.selectionStart ?? model.value.length;
  const end = element?.selectionEnd ?? start;
  const placeholders = files.map((file) => {
    const placeholder = uploadPlaceholder(
      file.name,
      (candidate) => placeholdersInUse.has(candidate) || model.value.includes(candidate),
    );
    placeholdersInUse.add(placeholder);
    return placeholder;
  });
  const edit = insertOnOwnLine(model.value, start, end, placeholders.join('\n'));
  model.value = edit.text;
  void nextTick(() => {
    textarea.value?.focus();
    textarea.value?.setSelectionRange(edit.cursor, edit.cursor);
  });
  pending.value += files.length;
  await Promise.all(
    files.map(async (file, index) => {
      const placeholder = placeholders[index] ?? '';
      let markdown = '';
      try {
        markdown = await upload(file, repo);
        emit('uploaded', markdown, repo);
      } catch (error) {
        failures.value = [
          ...failures.value,
          { name: file.name, message: ApiError.from(error).message },
        ];
      }
      model.value = replacePlaceholder(model.value, placeholder, markdown);
      placeholdersInUse.delete(placeholder);
      pending.value -= 1;
    }),
  );
}

function onFilesChosen(event: Event): void {
  const input = event.target;
  if (!(input instanceof HTMLInputElement)) return;
  const files = [...(input.files ?? [])];
  // Choosing the same file again must fire `change` again.
  input.value = '';
  void addFiles(files);
}

function hasFiles(event: DragEvent): boolean {
  return event.dataTransfer?.types.includes('Files') ?? false;
}

function onDragOver(event: DragEvent): void {
  if (props.repo === undefined || props.disabled || !hasFiles(event)) return;
  // Cancelled even where files cannot be uploaded, so that the browser does not open the file.
  event.preventDefault();
  if (canUpload.value) {
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    dragging.value = true;
  } else {
    // With `none`, the browser fires no `drop`: the hint answers the drag itself.
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'none';
    refused.value = true;
  }
}

function onDrop(event: DragEvent): void {
  dragging.value = false;
  const files = transferredFiles(event.dataTransfer);
  if (props.repo === undefined || files.length === 0) return;
  event.preventDefault();
  void addFiles(files);
}

function onPaste(event: ClipboardEvent): void {
  const files = pastedFiles(event.clipboardData);
  if (props.repo === undefined || files.length === 0) return;
  event.preventDefault();
  void addFiles(files);
}
</script>

<template>
  <div
    class="overflow-hidden rounded-control border bg-surface"
    :class="dragging ? 'border-accent' : 'border-border-strong'"
  >
    <div
      class="flex items-end justify-between gap-2 border-b border-border bg-surface-muted px-1.5 pt-1.5"
    >
      <div role="tablist" class="flex gap-1" :aria-label="`${label}: editor mode`">
        <button
          v-for="item in TABS"
          :id="`${id}-${item.id}-tab`"
          ref="tabButtons"
          :key="item.id"
          type="button"
          role="tab"
          :aria-selected="tab === item.id"
          :aria-controls="`${id}-${item.id}-panel`"
          :tabindex="tab === item.id ? 0 : -1"
          :data-testid="`markdown-tab-${item.id}`"
          class="-mb-px cursor-pointer rounded-t-control border border-b-0 px-3 py-1 text-[13px] font-medium"
          :class="
            tab === item.id
              ? 'border-border bg-surface text-text'
              : 'border-transparent bg-transparent text-text-secondary hover:text-text'
          "
          @click="select(item.id)"
          @keydown="onTabKeydown"
        >
          {{ item.label }}
        </button>
      </div>
      <button
        v-if="canUpload"
        type="button"
        class="mb-1 inline-flex cursor-pointer items-center gap-1 rounded-control border-0 bg-transparent px-2 py-0.5 text-xs font-medium text-text-secondary enabled:hover:bg-surface-hover enabled:hover:text-text disabled:cursor-not-allowed disabled:opacity-50"
        :disabled="disabled"
        :aria-label="`Attach files to ${label}`"
        data-testid="markdown-attach"
        @click="fileInput?.click()"
      >
        <AppIcon name="attach" :size="14" />
        <span class="max-[480px]:hidden">Attach files</span>
      </button>
      <input
        v-if="canUpload"
        ref="fileInput"
        type="file"
        multiple
        hidden
        data-testid="markdown-file-input"
        @change="onFilesChosen"
      />
    </div>
    <div
      v-show="tab === 'write'"
      :id="`${id}-write-panel`"
      role="tabpanel"
      :aria-labelledby="`${id}-write-tab`"
      @dragover="onDragOver"
      @dragleave="dragging = false"
      @drop="onDrop"
    >
      <textarea
        ref="textarea"
        :value="model"
        :aria-label="label"
        :placeholder="placeholder"
        :rows="rows"
        :disabled="disabled"
        spellcheck="true"
        data-testid="markdown-input"
        class="block w-full resize-y border-0 bg-surface px-3 py-2 font-mono text-[13px] text-text placeholder:text-text-muted focus-visible:-outline-offset-2 disabled:opacity-50"
        @input="onInput"
        @paste="onPaste"
      />
    </div>
    <div
      v-if="tab === 'preview'"
      :id="`${id}-preview-panel`"
      role="tabpanel"
      tabindex="0"
      :aria-labelledby="`${id}-preview-tab`"
      class="min-h-24 px-3 py-2"
      data-testid="markdown-preview"
    >
      <MarkdownView
        :source="model"
        :base-url="baseUrl"
        :uploads-url="previewUploadsUrl"
        empty-text="Nothing to preview."
      />
    </div>
    <p
      v-if="canUpload"
      class="m-0 border-t border-border bg-surface-muted px-3 py-1 text-xs text-text-muted"
      data-testid="markdown-files-hint"
    >
      <template v-if="pending > 0"
        >Uploading {{ pending }} file{{ pending === 1 ? '' : 's' }}…</template
      >
      <template v-else>Attach files by dragging and dropping or pasting them.</template>
    </p>
    <p
      v-else-if="forgeWithoutUploads !== null"
      :role="refused ? 'status' : undefined"
      class="m-0 border-t px-3 py-1 text-xs"
      :class="
        refused
          ? 'border-warning bg-warning-soft text-warning-text'
          : 'border-border bg-surface-muted text-text-muted'
      "
      data-testid="markdown-files-hint"
    >
      {{ forgeWithoutUploads }} has no API to upload files:
      <template v-if="baseUrl"
        ><a
          :href="baseUrl"
          target="_blank"
          rel="noopener noreferrer"
          class="inline-flex items-center gap-0.5 font-medium text-accent-text"
          data-testid="markdown-forge-link"
          >add them on {{ forgeWithoutUploads }}<AppIcon name="external" :size="11" /></a
        >, by dragging them into the issue description.</template
      >
      <template v-else>add them on {{ forgeWithoutUploads }} once the task is created.</template>
    </p>
    <div
      v-if="failures.length > 0"
      role="alert"
      class="flex flex-col gap-0.5 border-t border-danger-border bg-danger-soft px-3 py-1.5 text-xs text-danger-text"
      data-testid="markdown-upload-errors"
    >
      <p v-for="failure in failures" :key="failure.name" class="m-0">
        Could not upload {{ failure.name }}: {{ failure.message }}
      </p>
    </div>
  </div>
</template>
