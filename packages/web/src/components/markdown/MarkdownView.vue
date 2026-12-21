<script setup lang="ts">
import { renderMarkdown } from '@kanbai/markdown';
import { computed } from 'vue';
import { isBlank } from '../../markdown/dod.js';

/**
 * Markdown from the forge (description, comment), rendered and sanitized. `baseUrl` is the web URL
 * of the issue it comes from, against which relative links and images are resolved; `uploadsUrl`
 * where the browser opens the GitLab uploads it links as `/uploads/…` (see `renderMarkdown`).
 */
const props = withDefaults(
  defineProps<{
    source: string;
    emptyText?: string;
    baseUrl?: string | undefined;
    uploadsUrl?: string | undefined;
  }>(),
  { emptyText: 'Nothing to show.', baseUrl: undefined, uploadsUrl: undefined },
);

const blank = computed(() => isBlank(props.source));
const html = computed(() =>
  blank.value
    ? ''
    : renderMarkdown(props.source, { baseUrl: props.baseUrl, uploadsUrl: props.uploadsUrl }),
);
</script>

<template>
  <p v-if="blank" class="m-0 text-[13px] text-text-muted italic" data-testid="markdown-empty">
    {{ emptyText }}
  </p>
  <!-- eslint-disable-next-line vue/no-v-html -- sanitized by renderMarkdown. -->
  <div v-else class="markdown" data-testid="markdown-view" v-html="html" />
</template>
