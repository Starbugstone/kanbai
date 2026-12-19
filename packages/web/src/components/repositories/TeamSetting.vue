<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue';
import { useApi } from '../../composables/useApi.js';
import { useTeam } from '../../composables/useTeam.js';
import ErrorBanner from '../ui/ErrorBanner.vue';
import { repoHostPath, type FollowedRepository } from './repositories.js';

/**
 * "Your team": the team whose tasks and sprints the screens show in repositories shared by
 * several teams (those whose `.kanbai.yaml` declares `teams`). The choices are the teams the
 * followed repositories declare; a change is saved at once. Shown only when a followed
 * repository declares teams, or the user already has a team.
 */
const props = defineProps<{ repos: readonly FollowedRepository[] }>();

const { send, loading, error } = useApi();
const { team, setTeam } = useTeam();
const selectId = useId();

/** Teams declared by the followed repositories, with the repositories that declare each. */
const declared = computed(() => {
  const byTeam = new Map<string, string[]>();
  for (const item of props.repos) {
    if (item.rules.status !== 'ok') continue;
    for (const key of item.rules.rules.teams ?? []) {
      byTeam.set(key, [...(byTeam.get(key) ?? []), item.name ?? repoHostPath(item.repo)]);
    }
  }
  return byTeam;
});
const shared = computed(() =>
  props.repos.filter((item) => item.rules.status === 'ok' && item.rules.rules.teams !== undefined),
);
const choices = computed(() => {
  const keys = [...declared.value.keys()].sort();
  const current = team.value;
  return current == null || keys.includes(current) ? keys : [...keys, current].sort();
});
const visible = computed(() => declared.value.size > 0 || (team.value ?? null) !== null);

const selected = ref('');
watch(team, (value) => (selected.value = value ?? ''), { immediate: true });
const saved = ref(false);

/** Repositories with teams that do not declare the selected team: all their teams' tasks hide. */
const missingIn = computed(() =>
  selected.value === ''
    ? []
    : shared.value
        .filter(
          (item) =>
            item.rules.status === 'ok' && !(item.rules.rules.teams ?? []).includes(selected.value),
        )
        .map((item) => item.name ?? repoHostPath(item.repo)),
);

async function save(): Promise<void> {
  saved.value = false;
  const value = selected.value === '' ? null : selected.value;
  try {
    const body = await send((api) => api.api.team.$put({ json: { team: value } }));
    setTeam(body.team);
    saved.value = true;
  } catch {
    selected.value = team.value ?? '';
  }
}
</script>

<template>
  <section
    v-if="visible"
    class="flex flex-col gap-3 rounded-card border border-border bg-surface px-5 py-4"
    aria-labelledby="team-title"
    data-testid="team-setting"
  >
    <h2 id="team-title" class="m-0 text-[15px] font-semibold">Your team</h2>
    <div class="flex flex-wrap items-end gap-3">
      <div class="flex min-w-48 flex-col gap-1">
        <label :for="selectId" class="text-xs font-medium text-text-secondary">Team</label>
        <select
          :id="selectId"
          v-model="selected"
          :disabled="loading || team === undefined"
          class="min-h-8 rounded-control border border-border-strong bg-surface px-2 text-[13px] text-text focus:border-accent focus:outline-none"
          data-testid="team-select"
          @change="save"
        >
          <option value="">No team: show every task</option>
          <option v-for="key in choices" :key="key" :value="key">{{ key }}</option>
        </select>
      </div>
      <p
        v-if="saved && !loading"
        role="status"
        class="m-0 pb-1.5 text-[13px] text-success-text"
        data-testid="team-saved"
      >
        Saved.
      </p>
    </div>
    <p class="m-0 text-xs text-text-muted">
      In a repository shared by several teams, the backlog, the Kanban and the sprints show the
      tasks of your team, and the tasks you create get its label. Tasks without team stay visible to
      everyone.
    </p>
    <p
      v-if="missingIn.length > 0"
      class="m-0 rounded-control border border-border bg-warning-soft px-3 py-2 text-[13px] text-warning-text"
      data-testid="team-missing"
    >
      {{ missingIn.join(', ') }} {{ missingIn.length === 1 ? 'does' : 'do' }} not declare
      {{ selected }}: the tasks of {{ missingIn.length === 1 ? 'its' : 'their' }} teams are hidden.
    </p>
    <ErrorBanner v-if="error" :error="error" title="Your team cannot be saved." />
  </section>
</template>
