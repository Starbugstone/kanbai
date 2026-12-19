<script setup lang="ts">
import { ref, watch } from 'vue';
import AppButton from '../ui/AppButton.vue';
import AppDialog from '../ui/AppDialog.vue';
import { repoHostPath, type RepoRef } from './repositories.js';

/**
 * Explains a repository without `.kanbai.yaml`: the file to commit at the root of the default
 * branch, with the default rules to start from and a Copy button.
 */
const props = defineProps<{
  open: boolean;
  repo: RepoRef;
  file: string;
  defaultBranch: string;
  defaultRules: string;
  /** What to do once the file is committed: `press Refresh` from the list, `follow it again` from the form. */
  nextStep: string;
}>();
const emit = defineEmits<{ close: [] }>();

const copy = ref<'idle' | 'copied' | 'failed'>('idle');

watch(
  () => props.open,
  () => {
    copy.value = 'idle';
  },
);

async function copyRules(): Promise<void> {
  try {
    await navigator.clipboard.writeText(props.defaultRules);
    copy.value = 'copied';
  } catch {
    copy.value = 'failed';
  }
}
</script>

<template>
  <AppDialog
    wide
    :open="open"
    :title="`${repoHostPath(repo)} has no ${file}`"
    @close="emit('close')"
  >
    <p class="m-0 text-[13px] text-text-secondary">
      KanbAI reads the rules of a repository (task types, story points) from
      <code class="font-mono text-xs text-text">{{ file }}</code> at the root of its default branch,
      <code class="font-mono text-xs text-text" data-testid="default-branch">{{
        defaultBranch
      }}</code>. Commit this file there, adapt it to your team, then {{ nextStep }}.
    </p>
    <pre
      class="m-0 max-h-80 overflow-auto rounded-control border border-border bg-surface-muted p-3 font-mono text-xs leading-5 text-text select-all"
      data-testid="default-rules"
    ><code>{{ defaultRules }}</code></pre>
    <p
      class="m-0 min-h-4.5 text-xs"
      :class="copy === 'failed' ? 'text-danger-text' : 'text-success-text'"
      role="status"
      data-testid="copy-status"
    >
      <template v-if="copy === 'copied'">Copied to the clipboard.</template>
      <template v-else-if="copy === 'failed'"
        >The clipboard is not available: select the text above and copy it.</template
      >
    </p>
    <template #actions>
      <AppButton data-testid="rules-dialog-close" @click="emit('close')">Close</AppButton>
      <AppButton variant="primary" icon="copy" data-testid="copy-rules" @click="copyRules">
        Copy
      </AppButton>
    </template>
  </AppDialog>
</template>
