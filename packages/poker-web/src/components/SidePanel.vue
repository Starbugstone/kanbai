<script setup lang="ts">
import { MAX_QUEUED_AT_ONCE, type TaskSummary } from '@kanbai/poker-server/protocol';
import { computed, defineAsyncComponent, onMounted, ref, watch } from 'vue';
import { pointsLabel } from '../cards.js';
import { tasksToQueue } from '../queueing.js';
import { useRoom } from '../room.js';
import { toast } from '../toasts.js';
import ArtImage from './ArtImage.vue';
import PlayerAvatar from './PlayerAvatar.vue';
import PokerIcon from './PokerIcon.vue';

const IssuePanel = defineAsyncComponent(() => import('./IssuePanel.vue'));

type Tab = 'issue' | 'backlog' | 'queue' | 'done' | 'scores';

const room = useRoom();
const snapshot = computed(() => room.snapshot.value);
const tab = ref<Tab>('issue');
const queueing = ref(false);
let backlogRequest = 0;

const backlog = ref<TaskSummary[] | null>(null);
const loading = ref(false);
const search = ref('');
const unestimatedOnly = ref(true);
const selected = ref(new Set<string>());

const tabs = computed(() => {
  const queue = snapshot.value?.queue.length ?? 0;
  const done = snapshot.value?.decisionCount ?? 0;
  return [
    { key: 'issue', label: 'Issue' },
    ...(room.isHost.value
      ? [
          { key: 'backlog', label: 'Backlog' },
          { key: 'queue', label: `Queue · ${String(queue)}` },
        ]
      : []),
    { key: 'done', label: `Done · ${String(done)}` },
    { key: 'scores', label: 'Scores' },
  ] as { key: Tab; label: string }[];
});

const taken = computed(
  () =>
    new Set([...(snapshot.value?.queue ?? []).map((task) => task.ref), snapshot.value?.task?.ref]),
);
const eligible = computed(() => (backlog.value ?? []).filter((task) => !taken.value.has(task.ref)));
const shown = computed(() => {
  const words = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return eligible.value.filter(
    (task) =>
      (!unestimatedOnly.value || task.estimate === null) &&
      words.every((word) => `${task.ref} ${task.title}`.toLowerCase().includes(word)),
  );
});
const scores = computed(() =>
  [...(snapshot.value?.players ?? [])].sort(
    (a, b) => b.hits - a.hits || a.name.localeCompare(b.name),
  ),
);
const decided = computed(() => snapshot.value?.decisionCount ?? 0);

onMounted(async () => {
  if (!room.isHost.value) return;
  await loadBacklog();
});

watch(
  () => snapshot.value?.decisionCount,
  () => {
    if (room.isHost.value) void loadBacklog();
  },
);

async function loadBacklog() {
  const request = ++backlogRequest;
  loading.value = true;
  const answer = await room.host<{ tasks: TaskSummary[] }>('GET', 'tasks');
  if (request !== backlogRequest) return;
  loading.value = false;
  if (answer !== null) backlog.value = answer.tasks;
}

function toggle(taskRef: string) {
  const next = new Set(selected.value);
  if (next.has(taskRef)) next.delete(taskRef);
  else next.add(taskRef);
  selected.value = next;
}

const batch = computed(() =>
  tasksToQueue(
    shown.value,
    selected.value,
    eligible.value,
    MAX_QUEUED_AT_ONCE - (snapshot.value?.queue.length ?? 0),
  ),
);
async function queueSelected() {
  const { tasks, trimmed } = batch.value;
  if (!tasks.length || queueing.value) return;
  queueing.value = true;
  const queued = await room.host('POST', 'queue', { tasks });
  queueing.value = false;
  if (queued === null) return;
  if (trimmed) toast('Queued ' + String(tasks.length) + ' tasks. The rest are still in Backlog.');
  for (const task of tasks) selected.value.delete(task.ref);
  tab.value = 'queue';
}

async function play(task: TaskSummary) {
  if ((await room.host('POST', 'task', { task })) === null) return;
  selected.value.delete(task.ref);
  tab.value = 'issue';
}

async function endSession() {
  if (!window.confirm('End the session? Everyone goes back to the lobby.')) return;
  await room.host('POST', 'close');
}
</script>

<template>
  <aside
    class="min-w-0 flex flex-col gap-3 rounded-card border border-border bg-surface p-3 shadow-sm"
  >
    <template v-if="room.isHost.value">
      <div class="flex items-center justify-between gap-2">
        <h2 class="text-sm font-semibold">Facilitator</h2>
        <label class="flex cursor-pointer items-center gap-1.5 text-xs text-text-secondary">
          <input
            type="checkbox"
            class="accent-accent"
            :checked="snapshot?.autoReveal"
            @change="
              room.host('POST', 'settings', {
                autoReveal: ($event.target as HTMLInputElement).checked,
              })
            "
          />
          Auto-reveal
        </label>
      </div>

      <div class="flex items-center gap-2 rounded-control bg-surface-muted p-2">
        <button
          type="button"
          class="inline-flex items-center gap-1.5 cursor-pointer text-xs text-accent-text font-medium"
          @click="room.copyTeamLink()"
        >
          <PokerIcon name="link" /> Copy team link
        </button>
        <button
          type="button"
          class="ml-auto cursor-pointer text-xs text-text-secondary underline"
          @click="room.copyTeamLink(true)"
        >
          Replace link
        </button>
      </div>

      <div class="flex gap-2">
        <button
          type="button"
          class="flex-1 cursor-pointer rounded-control border border-border-strong px-2 py-1 text-xs font-medium hover:bg-surface-hover"
          :title="
            snapshot?.queue.length ? 'Skip to the next queued task' : 'End the task, free round'
          "
          @click="room.host('POST', 'next')"
        >
          Skip task
        </button>
        <button
          type="button"
          class="flex-1 cursor-pointer rounded-control border border-danger-border px-2 py-1 text-xs font-medium text-danger-text hover:bg-danger-soft"
          @click="endSession"
        >
          End session
        </button>
      </div>
    </template>

    <nav class="flex gap-0.5 overflow-x-auto border-b border-border text-xs font-medium">
      <button
        v-for="item in tabs"
        :key="item.key"
        type="button"
        class="-mb-px cursor-pointer border-b-2 px-2 py-1.5 whitespace-nowrap transition-colors"
        :class="
          tab === item.key
            ? 'border-accent text-accent-text'
            : 'border-transparent text-text-secondary hover:text-text'
        "
        @click="tab = item.key"
      >
        {{ item.label }}
      </button>
    </nav>

    <Transition name="fade" mode="out-in">
      <IssuePanel v-if="tab === 'issue'" key="issue" />

      <div v-else-if="tab === 'backlog'" key="backlog" class="flex min-h-0 flex-col gap-2">
        <div class="flex items-center gap-2">
          <input
            v-model="search"
            placeholder="Filter"
            class="min-w-0 flex-1 rounded-control border border-border-strong bg-surface px-2 py-1 text-xs outline-none focus:border-accent"
          />
          <button
            type="button"
            class="cursor-pointer rounded-control px-1.5 py-1 text-xs text-text-secondary hover:bg-surface-hover"
            :class="loading ? 'animate-spin' : ''"
            :disabled="loading"
            title="Read the backlog again"
            @click="loadBacklog"
          >
            <PokerIcon name="refresh" />
          </button>
        </div>
        <label class="flex cursor-pointer items-center gap-1.5 text-xs text-text-secondary">
          <input v-model="unestimatedOnly" type="checkbox" class="accent-accent" />
          Without an estimate only
        </label>
        <TransitionGroup tag="ul" name="list" class="max-h-[28rem] overflow-y-auto">
          <li
            v-for="task in shown"
            :key="task.ref"
            class="group flex cursor-pointer items-start gap-2 rounded-control px-1 py-1.5 transition-colors hover:bg-accent-soft"
          >
            <input
              type="checkbox"
              class="mt-0.5 accent-accent"
              :checked="selected.has(task.ref)"
              :aria-label="`Select ${task.ref}`"
              @click.stop
              @change="toggle(task.ref)"
            />
            <button
              type="button"
              title="Put it on the table"
              class="min-w-0 flex-1 cursor-pointer text-left"
              @click="play(task)"
            >
              <span class="block truncate font-mono text-[11px] text-text-muted">
                {{ task.ref }}
                <span
                  v-if="task.estimate !== null"
                  class="ml-1 rounded bg-tint-violet-bg px-1 text-tint-violet-fg"
                >
                  {{ pointsLabel(task.estimate) }} SP
                </span>
              </span>
              <span class="block truncate text-xs" :title="task.title">{{ task.title }}</span>
            </button>
            <span class="text-xs text-accent-text opacity-0 transition group-hover:opacity-100">
              <PokerIcon name="play" :size="14" />
            </span>
          </li>
        </TransitionGroup>
        <p v-if="backlog !== null && shown.length === 0" class="px-1 py-3 text-xs text-text-muted">
          Nothing left to estimate here.
        </p>
        <p v-if="backlog === null && !loading" class="px-1 py-3 text-xs text-text-muted">
          KanbAI's backlog could not be read.
        </p>
        <button
          type="button"
          :disabled="queueing || !batch.tasks.length"
          class="cursor-pointer rounded-control bg-accent py-1.5 text-xs font-semibold text-on-accent transition hover:bg-accent-hover active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
          @click="queueSelected"
        >
          {{
            batch.full
              ? 'Queue full'
              : selected.size > 0
                ? `Queue ${String(batch.tasks.length)} selected`
                : `Queue ${batch.trimmed ? 'first' : 'all'} ${String(batch.tasks.length)}`
          }}
        </button>
      </div>

      <div v-else-if="tab === 'queue'" key="queue">
        <TransitionGroup tag="ul" name="list" class="max-h-[32rem] overflow-y-auto">
          <li
            v-for="(task, index) in snapshot?.queue ?? []"
            :key="task.ref"
            class="group flex cursor-pointer items-start gap-2 rounded-control px-1 py-1.5 transition-colors hover:bg-accent-soft"
          >
            <span class="w-4 pt-0.5 text-right text-[11px] text-text-muted">{{ index + 1 }}</span>
            <button
              type="button"
              title="Put it on the table"
              class="min-w-0 flex-1 cursor-pointer text-left"
              @click="play(task)"
            >
              <span class="block truncate font-mono text-[11px] text-text-muted">{{
                task.ref
              }}</span>
              <span class="block truncate text-xs" :title="task.title">{{ task.title }}</span>
            </button>
            <button
              type="button"
              class="cursor-pointer rounded-control px-1.5 text-xs text-text-secondary hover:bg-danger-soft hover:text-danger-text"
              title="Take it out of the queue"
              @click.stop="room.host('POST', 'queue/remove', { ref: task.ref })"
            >
              <PokerIcon name="remove" />
            </button>
          </li>
        </TransitionGroup>
        <p v-if="(snapshot?.queue.length ?? 0) === 0" class="px-1 py-3 text-xs text-text-muted">
          The queue is empty: pick tasks in the backlog.
        </p>
      </div>

      <div v-else-if="tab === 'done'" key="done">
        <TransitionGroup tag="ul" name="list" class="max-h-[32rem] overflow-y-auto">
          <li
            v-for="decision in snapshot?.decisions ?? []"
            :key="`${decision.task.ref}-${decision.at}`"
            class="flex items-start gap-2 px-1 py-1.5"
          >
            <span
              class="min-w-8 rounded bg-tint-violet-bg px-1 text-center text-xs font-bold text-tint-violet-fg"
            >
              {{ pointsLabel(decision.points) }}
            </span>
            <a
              :href="decision.task.url"
              target="_blank"
              rel="noopener"
              class="min-w-0 flex-1 hover:underline"
            >
              <p class="font-mono text-[11px] text-text-muted">{{ decision.task.ref }}</p>
              <p class="truncate text-xs">{{ decision.task.title }}</p>
            </a>
          </li>
        </TransitionGroup>
        <p v-if="decided === 0" class="px-1 py-3 text-xs text-text-muted">
          No estimate written yet.
        </p>
      </div>

      <div v-else key="scores">
        <p class="mb-2 text-xs text-text-secondary">
          Sharpshooters: a point each time your card was the final decision.
        </p>
        <TransitionGroup tag="ol" name="list" class="flex flex-col gap-1">
          <li
            v-for="(player, index) in scores"
            :key="player.id"
            class="flex items-center gap-2 rounded-control px-2 py-1"
            :class="index === 0 && player.hits > 0 ? 'bg-warning-soft' : 'bg-surface-muted'"
          >
            <span class="flex w-5 justify-center text-xs font-bold text-text-muted">
              <ArtImage
                v-if="index === 0 && player.hits > 0"
                kind="misc"
                name="crown"
                :size="18"
                label="Leader"
              />
              <template v-else>{{ index + 1 }}</template>
            </span>
            <PlayerAvatar :avatar="player.avatar" :size="26" decorative />
            <span class="min-w-0 flex-1 truncate text-xs font-medium">{{ player.name }}</span>
            <span class="text-xs font-bold">{{ player.hits }}</span>
            <span class="w-10 text-right text-[11px] text-text-muted">
              {{ decided === 0 ? '' : `${String(Math.round((player.hits / decided) * 100))}%` }}
            </span>
          </li>
        </TransitionGroup>
      </div>
    </Transition>
  </aside>
</template>
