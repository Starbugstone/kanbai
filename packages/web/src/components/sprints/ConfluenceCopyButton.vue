<script setup lang="ts">
import { ref, useId, watch } from 'vue';
import { ApiError } from '../../api.js';
import { useApi } from '../../composables/useApi.js';
import AppButton from '../ui/AppButton.vue';
import { sprintEndpoint, type ExportColumn } from './sprints.js';

/**
 * "Copy for Confluence": puts the meeting report on the clipboard as an HTML table, sorted on
 * `sort`, or in the report's default order when `sort` is null (the reports listing). Pasted in
 * a Confluence page (Cloud or Data Center), it becomes a native table. Plain text targets get the
 * same table, tab-separated.
 */
const props = withDefaults(
  defineProps<{
    number: number;
    sort: { column: ExportColumn; descending: boolean } | null;
    /**
     * Why the button cannot copy: disables it, and describes it to screen readers. Either the
     * reason itself, which the button carries, or the id of an element of the screen that already
     * says it, so that a list of buttons does not repeat it.
     */
    disabledReason?: string | { describedBy: string } | undefined;
    /** The button's accessible name, when several buttons share a screen. */
    label?: string | undefined;
    /** False once another button has copied since: the clipboard no longer holds this copy. */
    current?: boolean;
    /** The message under the button, wrapped, so that a table cell keeps its width. */
    stacked?: boolean;
  }>(),
  {
    disabledReason: undefined,
    label: undefined,
    current: true,
    stacked: false,
  },
);

/** `copied`: the clipboard now holds this report. */
const emit = defineEmits<{ copied: [] }>();

const { send, loading } = useApi();
const status = ref<'idle' | 'copied' | 'failed'>('idle');
const failure = ref('');
const reasonId = useId();

watch(
  () => [props.number, props.sort],
  () => {
    status.value = 'idle';
  },
);
// Another button copied since: "Copied" no longer tells what the clipboard holds. A failure still
// tells why this copy did not happen, so it stays.
watch(
  () => props.current,
  (current) => {
    if (!current && status.value === 'copied') status.value = 'idle';
  },
);

async function exportHtml(): Promise<string> {
  const body = await send((api) =>
    sprintEndpoint(api).report.confluence.$get({
      param: { number: String(props.number) },
      query: {
        ...(props.sort === null
          ? {}
          : { sort: props.sort.column, order: props.sort.descending ? 'desc' : 'asc' }),
      },
    }),
  );
  return body.html;
}

/** The table as text: one line per row, cells separated by tabs. */
function tableText(html: string): string {
  const table = new DOMParser().parseFromString(html, 'text/html');
  // A line break of a comment reads as a space, not as two words stuck together.
  for (const lineBreak of table.querySelectorAll('br')) lineBreak.replaceWith(' ');
  return [...table.querySelectorAll('tr')]
    .map((row) =>
      [...row.querySelectorAll('th, td')]
        .map((cell) =>
          [...cell.childNodes]
            .map((node) => node.textContent ?? '')
            .join(' ')
            .replace(/\s+/g, ' ')
            .trim(),
        )
        .join('\t'),
    )
    .join('\n');
}

async function copy(): Promise<void> {
  status.value = 'idle';
  // The clipboard write starts in the click, the content follows: browsers that require a user
  // gesture (Safari) keep it while the report is read.
  const html = exportHtml();
  try {
    if (typeof ClipboardItem === 'undefined') throw new Error('No ClipboardItem');
    await navigator.clipboard.write([
      new ClipboardItem({
        'text/html': html.then((text) => new Blob([text], { type: 'text/html' })),
        'text/plain': html.then((text) => new Blob([tableText(text)], { type: 'text/plain' })),
      }),
    ]);
    status.value = 'copied';
    emit('copied');
  } catch (error) {
    const apiError = await html.then(
      () => null,
      (reason: unknown) => ApiError.from(reason),
    );
    failure.value =
      apiError?.message ??
      (error instanceof Error && error.name === 'NotAllowedError'
        ? 'The browser refused the clipboard.'
        : 'The clipboard is not available in this browser.');
    status.value = 'failed';
  }
}
</script>

<template>
  <span
    class="inline-flex"
    :class="stacked ? 'flex-col-reverse items-end gap-1' : 'items-center gap-2'"
  >
    <span
      class="text-xs"
      :class="[
        status === 'failed' ? 'text-danger-text' : 'text-success-text',
        stacked ? 'max-w-48 text-right' : '',
      ]"
      role="status"
      data-testid="confluence-status"
    >
      <template v-if="status === 'copied'">Copied: paste it in a Confluence page.</template>
      <template v-else-if="status === 'failed'">{{ failure }}</template>
    </span>
    <AppButton
      size="sm"
      class="whitespace-nowrap"
      icon="copy"
      :disabled="disabledReason !== undefined || loading"
      :aria-label="label"
      :aria-describedby="
        disabledReason === undefined
          ? undefined
          : typeof disabledReason === 'string'
            ? reasonId
            : disabledReason.describedBy
      "
      data-testid="confluence-copy"
      @click="copy"
      >Copy for Confluence</AppButton
    >
    <span v-if="typeof disabledReason === 'string'" :id="reasonId" class="sr-only">{{
      disabledReason
    }}</span>
  </span>
</template>
