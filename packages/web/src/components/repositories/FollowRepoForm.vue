<script setup lang="ts">
import { computed, ref, useId } from 'vue';
import { z } from 'zod';
import { useApi } from '../../composables/useApi.js';
import AppButton from '../ui/AppButton.vue';
import ErrorBanner from '../ui/ErrorBanner.vue';
import MissingRulesDialog from './MissingRulesDialog.vue';
import RulesErrorList from './RulesErrorList.vue';
import {
  FORGE_NAMES,
  PUBLIC_HOSTS,
  hostOf,
  repoRefSchema,
  type FollowedResult,
  type ForgeKind,
} from './repositories.js';

/**
 * "Follow a repository": the URL the user pastes, and the forge kind when the host is not
 * github.com or gitlab.com. A repository without `.kanbai.yaml` opens the dialog with the file
 * to commit; an invalid one lists its errors.
 */
const emit = defineEmits<{ followed: [result: FollowedResult] }>();

const { send, loading, error } = useApi();
const urlId = useId();
const forgeId = useId();

const url = ref('');
const forge = ref<ForgeKind | ''>('');
const rulesDialogOpen = ref(false);

const host = computed(() => hostOf(url.value));
const needsForge = computed(() => host.value !== null && PUBLIC_HOSTS[host.value] === undefined);
const canSubmit = computed(
  () => url.value.trim() !== '' && (!needsForge.value || forge.value !== '') && !loading.value,
);

const missingRules = computed(() => {
  if (error.value?.code !== 'missing-rules') return null;
  const details = z
    .object({
      repo: repoRefSchema,
      file: z.string(),
      defaultBranch: z.string(),
      defaultRules: z.string(),
    })
    .safeParse(error.value.details);
  return details.success ? details.data : null;
});
const rulesErrors = computed(() => {
  if (error.value?.code !== 'invalid-rules') return [];
  const details = z.object({ errors: z.array(z.string()) }).safeParse(error.value.details);
  return details.success ? details.data.errors : [];
});

async function submit(): Promise<void> {
  if (!canSubmit.value) return;
  const json = {
    url: url.value.trim(),
    ...(needsForge.value && forge.value !== '' ? { forge: forge.value } : {}),
  };
  try {
    const body = await send((api) => api.api.repos.$post({ json }));
    url.value = '';
    forge.value = '';
    emit('followed', {
      repo: body.repo,
      alreadyFollowed: body.alreadyFollowed,
      labelsCreated: body.labels.created.length,
      caseConflicts: body.labels.caseConflicts,
    });
  } catch {
    if (missingRules.value !== null) rulesDialogOpen.value = true;
  }
}
</script>

<template>
  <section
    class="flex flex-col gap-3 rounded-card border border-border bg-surface px-5 py-4"
    aria-labelledby="follow-title"
  >
    <h2 id="follow-title" class="m-0 text-[15px] font-semibold">Follow a repository</h2>
    <form
      class="flex flex-wrap items-end gap-3"
      data-testid="follow-form"
      novalidate
      @submit.prevent="submit"
    >
      <div class="flex min-w-64 flex-1 flex-col gap-1">
        <label :for="urlId" class="text-xs font-medium text-text-secondary">Repository URL</label>
        <input
          :id="urlId"
          v-model="url"
          type="text"
          name="url"
          autocomplete="off"
          spellcheck="false"
          placeholder="https://github.com/acme/api"
          class="min-h-8 rounded-control border border-border-strong bg-surface px-2.5 text-[13px] text-text placeholder:text-text-muted focus:border-accent focus:outline-none"
          data-testid="follow-url"
        />
      </div>
      <div v-if="needsForge" class="flex flex-col gap-1">
        <label :for="forgeId" class="text-xs font-medium text-text-secondary">
          Forge of {{ host }}
        </label>
        <select
          :id="forgeId"
          v-model="forge"
          name="forge"
          required
          class="min-h-8 rounded-control border border-border-strong bg-surface px-2 text-[13px] text-text focus:border-accent focus:outline-none"
          data-testid="follow-forge"
        >
          <option value="" disabled>Choose…</option>
          <option v-for="(name, kind) in FORGE_NAMES" :key="kind" :value="kind">{{ name }}</option>
        </select>
      </div>
      <AppButton
        type="submit"
        variant="primary"
        icon="plus"
        :disabled="!canSubmit"
        data-testid="follow-submit"
      >
        {{ loading ? 'Following…' : 'Follow' }}
      </AppButton>
    </form>
    <p class="m-0 text-xs text-text-muted">
      HTTPS or SSH clone URL, or the address of the repository page. Hosts other than github.com and
      gitlab.com need their forge.
    </p>

    <ErrorBanner v-if="error" :error="error" data-testid="follow-error">
      <AppButton
        v-if="missingRules"
        size="sm"
        data-testid="show-rules-dialog"
        @click="rulesDialogOpen = true"
      >
        Show the file
      </AppButton>
    </ErrorBanner>
    <RulesErrorList v-if="rulesErrors.length > 0" :errors="rulesErrors" />

    <MissingRulesDialog
      v-if="missingRules"
      :open="rulesDialogOpen"
      :repo="missingRules.repo"
      :file="missingRules.file"
      :default-branch="missingRules.defaultBranch"
      :default-rules="missingRules.defaultRules"
      next-step="follow it again"
      @close="rulesDialogOpen = false"
    />
  </section>
</template>
