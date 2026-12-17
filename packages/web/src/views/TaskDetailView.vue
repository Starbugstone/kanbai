<script setup lang="ts">
import { computed, onMounted, ref, shallowRef } from 'vue';
import { RouterLink, useRoute } from 'vue-router';
import type { FollowedRepository } from '../components/repositories/repositories.js';
import TaskActions from '../components/task/TaskActions.vue';
import TaskChangeRequests from '../components/task/TaskChangeRequests.vue';
import TaskCommentBox from '../components/task/TaskCommentBox.vue';
import TaskContent from '../components/task/TaskContent.vue';
import TaskHeader from '../components/task/TaskHeader.vue';
import TaskHistory from '../components/task/TaskHistory.vue';
import TaskSidePanel from '../components/task/TaskSidePanel.vue';
import TaskTimeCard from '../components/task/TaskTimeCard.vue';
import {
  matchRepos,
  parseTaskRef,
  type RepoWarning,
  type TaskBody,
  type TaskDetail,
} from '../components/task/task.js';
import EmptyState from '../components/ui/EmptyState.vue';
import ErrorBanner from '../components/ui/ErrorBanner.vue';
import { useApi } from '../composables/useApi.js';

/**
 * `/tasks/<ref>`: everything about one task, with its edits and workflow actions. The reference
 * is the CLI one (`acme/api#12`, `github.com/acme/api#12`), its `#` percent-encoded in the URL; it
 * is resolved against the followed repositories, as the CLI does.
 */
const route = useRoute();
const repos = useApi();
const me = useApi();
const reads = useApi();
const sprintsApi = useApi();

const task = shallowRef<TaskDetail | null>(null);
const warnings = ref<readonly RepoWarning[]>([]);
const followed = ref<readonly FollowedRepository[]>([]);
const login = ref<string | null>(null);
/** The active sprint, null when none or when the sprints cannot be read. */
const activeSprint = shallowRef<{ readonly name: string } | null>(null);
/** The task is in the active sprint, as the server says. */
const inActiveSprint = ref(false);
/** Why the reference cannot be opened, before any task read. */
const problem = ref<{ title: string; message: string } | null>(null);

type Tab = 'overview' | 'history';
const tab = ref<Tab>('overview');
const TABS: readonly { id: Tab; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'history', label: 'History' },
];

const refText = computed(() => {
  const param = route.params['ref'];
  return Array.isArray(param) ? param.join('/') : (param ?? '');
});

/** Rules of the task's repository, null while unknown. */
const rules = computed(() => {
  const current = task.value;
  if (current === null) return null;
  const entry = followed.value.find(
    (item) =>
      item.repo.host.toLowerCase() === current.repo.host.toLowerCase() &&
      item.repo.path.toLowerCase() === current.repo.path.toLowerCase(),
  );
  return entry?.rules.status === 'ok' ? entry.rules.rules : null;
});
const types = computed(() => (rules.value === null ? [] : Object.keys(rules.value.types)));
/** Teams of a repository shared by several teams, null when it declares none. */
const teams = computed(() => rules.value?.teams ?? null);

async function load(): Promise<void> {
  const parsed = parseTaskRef(refText.value);
  if (parsed === null) {
    problem.value = {
      title: 'Not a task reference',
      message: `"${refText.value}" is not a task reference. Expected <repo-path>#<number>, e.g. acme/api#12.`,
    };
    return;
  }
  // The configuration names the repository without a forge read: the forge reads then start together.
  const followedBody = await repos.call((api) => api.api.repos.followed.$get());
  if (followedBody === undefined) return;
  const matches = matchRepos(parsed.repo, followedBody.repos);
  const [repo, ...others] = matches;
  if (repo === undefined) {
    problem.value = {
      title: 'Repository not followed',
      message: `${parsed.repo} is not followed. Follow it on the Repositories screen to see its tasks.`,
    };
    return;
  }
  if (others.length > 0) {
    problem.value = {
      title: 'Ambiguous reference',
      message: `${parsed.repo} names several followed repositories: ${matches.map((r) => `${r.host}/${r.path}`).join(', ')}. Prefix the reference with its host.`,
    };
    return;
  }

  const param = { host: repo.host, path: repo.path, number: String(parsed.number) };
  const [body, repoBody, meBody] = await Promise.all([
    reads.call((api) =>
      api.api.tasks[':host'][':path{.+}'][':number{[1-9][0-9]*}'].$get({ param, query: {} }),
    ),
    repos.call((api) => api.api.repos.$get({ query: { cached: 'true' } })),
    me.call((api) => api.api.me.$get()),
    loadSprint(param),
  ]);
  if (repoBody !== undefined) followed.value = repoBody.repos;
  const host = meBody?.hosts.find((entry) => entry.host.toLowerCase() === repo.host.toLowerCase());
  login.value = host?.ok === true ? host.user.login : null;
  if (body !== undefined) onUpdated(body);
}

/** The active sprint and whether the task is in it. Left unknown when it cannot be read. */
async function loadSprint(param: { host: string; path: string; number: string }): Promise<void> {
  const body = await sprintsApi.call((api) =>
    api.api.tasks[':host'][':path{.+}'][':number{[1-9][0-9]*}'].sprint.$get({ param }),
  );
  activeSprint.value = body?.activeSprint ?? null;
  inActiveSprint.value = body?.inActiveSprint ?? false;
}

function onUpdated(body: TaskBody): void {
  const before = task.value;
  task.value = body.task;
  warnings.value = body.warnings;
  // Added to a sprint, or taken out of one: ask the server where the task stands now.
  if (before !== null && before.milestone !== body.task.milestone) {
    void loadSprint({
      host: body.task.repo.host,
      path: body.task.repo.path,
      number: String(body.task.number),
    });
  }
}

onMounted(load);
</script>

<template>
  <div class="flex flex-col gap-4" data-testid="task-detail">
    <ErrorBanner v-if="repos.error.value" :error="repos.error.value" />
    <ErrorBanner
      v-if="reads.error.value"
      :error="reads.error.value"
      title="The task cannot be read."
    />
    <ul
      v-if="warnings.length > 0"
      role="status"
      class="m-0 flex list-none flex-col gap-1 rounded-control border border-border bg-warning-soft px-3 py-2 text-[13px] text-warning-text"
      data-testid="task-warnings"
    >
      <li v-for="(warning, index) in warnings" :key="index">{{ warning.message }}</li>
    </ul>

    <EmptyState v-if="problem" :title="problem.title" icon="alert" data-testid="task-problem">
      <template #description>
        <p class="m-0">{{ problem.message }}</p>
      </template>
      <RouterLink to="/repositories" class="text-[13px] text-accent-text">Repositories</RouterLink>
      <RouterLink to="/backlog" class="text-[13px] text-accent-text">Backlog</RouterLink>
    </EmptyState>

    <p
      v-else-if="task === null && (repos.loading.value || reads.loading.value)"
      class="m-0 text-[13px] text-text-muted"
    >
      Loading…
    </p>

    <template v-else-if="task">
      <section class="flex flex-col gap-3 rounded-card border border-border bg-surface p-5">
        <TaskHeader :task="task" @updated="onUpdated" />
        <div class="border-t border-border pt-3">
          <TaskActions
            :task="task"
            :me="login"
            :active-sprint="activeSprint"
            :in-active-sprint="inActiveSprint"
            @updated="onUpdated"
          />
        </div>
      </section>

      <div class="grid grid-cols-[minmax(0,1fr)_300px] items-start gap-4 max-[1000px]:grid-cols-1">
        <div class="flex min-w-0 flex-col gap-3">
          <div role="tablist" aria-label="Task sections" class="flex gap-1 border-b border-border">
            <button
              v-for="item in TABS"
              :id="`task-tab-${item.id}`"
              :key="item.id"
              type="button"
              role="tab"
              :aria-selected="tab === item.id"
              :aria-controls="`task-panel-${item.id}`"
              :data-testid="`tab-${item.id}`"
              class="-mb-px cursor-pointer border-0 border-b-2 bg-transparent px-3 py-1.5 text-[13px] font-medium"
              :class="
                tab === item.id
                  ? 'border-accent text-text'
                  : 'border-transparent text-text-secondary hover:text-text'
              "
              @click="tab = item.id"
            >
              {{
                item.id === 'history'
                  ? `${item.label} (${String(task.comments.length)})`
                  : item.label
              }}
            </button>
          </div>
          <!-- v-show, not v-if: switching tabs keeps an edit or a comment being typed. -->
          <div
            v-show="tab === 'overview'"
            id="task-panel-overview"
            role="tabpanel"
            aria-labelledby="task-tab-overview"
            data-testid="panel-overview"
          >
            <TaskContent :task="task" @updated="onUpdated" />
          </div>
          <section
            v-show="tab === 'history'"
            id="task-panel-history"
            role="tabpanel"
            aria-labelledby="task-tab-history"
            data-testid="panel-history"
            class="flex flex-col gap-5 rounded-card border border-border bg-surface p-5"
          >
            <TaskHistory :task="task" />
            <TaskCommentBox :task="task" @updated="onUpdated" />
          </section>
        </div>
        <div class="flex min-w-0 flex-col gap-4">
          <TaskChangeRequests :task="task" />
          <TaskTimeCard :task="task" />
          <TaskSidePanel
            :task="task"
            :types="types"
            :teams="teams"
            :me="login"
            @updated="onUpdated"
          />
        </div>
      </div>
    </template>
  </div>
</template>
