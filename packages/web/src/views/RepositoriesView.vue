<script setup lang="ts">
import { onMounted, ref } from 'vue';
import FollowRepoForm from '../components/repositories/FollowRepoForm.vue';
import RepoRow from '../components/repositories/RepoRow.vue';
import TeamSetting from '../components/repositories/TeamSetting.vue';
import {
  repoHostPath,
  type FollowedRepository,
  type FollowedResult,
  type RepoRef,
} from '../components/repositories/repositories.js';
import EmptyState from '../components/ui/EmptyState.vue';
import ErrorBanner from '../components/ui/ErrorBanner.vue';
import { useApi } from '../composables/useApi.js';

/**
 * `/repositories`: follow and unfollow repositories, explain `.kanbai.yaml` problems, and choose
 * the team of the user in repositories shared by several teams.
 */
const { call, loading, error } = useApi();
const repos = ref<readonly FollowedRepository[] | null>(null);
const notice = ref<string | null>(null);
/** Labels to rename, reported by the last follow. */
const labelWarnings = ref<readonly string[]>([]);

async function load(): Promise<void> {
  const body = await call((api) => api.api.repos.$get({ query: {} }));
  if (body !== undefined) repos.value = body.repos;
}

function onFollowed(result: FollowedResult): void {
  const name = repoHostPath(result.repo);
  labelWarnings.value = result.caseConflicts.map(
    ({ expected, existing }) =>
      `${name}: the label "${expected}" exists as "${existing}". Rename it to "${expected}" on the forge, KanbAI needs this exact name.`,
  );
  if (result.alreadyFollowed) {
    notice.value = `${name} is already followed.`;
  } else {
    const count = result.labelsCreated;
    const labels = count === 0 ? '' : ` ${String(count)} label${count === 1 ? '' : 's'} created.`;
    notice.value = `Following ${name}.${labels}`;
  }
  void load();
}

function onUnfollowed(repo: RepoRef): void {
  notice.value = `${repoHostPath(repo)} is no longer followed.`;
  labelWarnings.value = [];
  void load();
}

onMounted(load);
</script>

<template>
  <div class="flex flex-col gap-4">
    <FollowRepoForm @followed="onFollowed" />
    <TeamSetting v-if="repos !== null" :repos="repos" />

    <p
      v-if="notice"
      role="status"
      class="m-0 rounded-control border border-border bg-success-soft px-3 py-2 text-[13px] text-success-text"
      data-testid="repos-notice"
    >
      {{ notice }}
    </p>
    <ul
      v-if="labelWarnings.length > 0"
      role="status"
      class="m-0 flex list-none flex-col gap-1 rounded-control border border-border bg-warning-soft px-3 py-2 text-[13px] text-warning-text"
    >
      <li v-for="warning in labelWarnings" :key="warning" data-testid="label-conflict">
        {{ warning }}
      </li>
    </ul>
    <ErrorBanner v-if="error" :error="error" title="The repositories cannot be read." />

    <p v-if="repos === null && loading" class="m-0 text-[13px] text-text-muted">Loading…</p>
    <EmptyState
      v-else-if="repos !== null && repos.length === 0"
      title="No repository followed"
      icon="projects"
      data-testid="repos-empty"
    >
      <template #description>
        <p class="m-0">Follow a repository above: its open issues become the backlog.</p>
      </template>
    </EmptyState>
    <section
      v-else-if="repos !== null"
      class="rounded-card border border-border bg-surface"
      aria-label="Followed repositories"
    >
      <ul class="m-0 list-none p-0" data-testid="repo-list">
        <RepoRow
          v-for="item in repos"
          :key="`${item.repo.forge} ${item.repo.host} ${item.repo.path}`"
          :item="item"
          @unfollowed="onUnfollowed(item.repo)"
        />
      </ul>
    </section>
  </div>
</template>
