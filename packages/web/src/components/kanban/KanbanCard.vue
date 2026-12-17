<script setup lang="ts">
import { computed } from 'vue';
import { RouterLink, useRouter } from 'vue-router';
import { useRepoNames } from '../../composables/useRepoNames.js';
import { repoKey, rowState, taskRoute } from '../backlog/backlog.js';
import { forgeLinkLabel } from '../task/task.js';
import AppPill from '../ui/AppPill.vue';
import ForgeLink from '../ui/ForgeLink.vue';
import SaveStatus from '../ui/SaveStatus.vue';
import UserAvatar from '../ui/UserAvatar.vue';
import type { KanbanItem } from './kanban.js';

/**
 * One card of the Kanban. Every card has the same height. The band on the left tells the state of
 * an open task, as on the backlog (red blocked, yellow needs attention, blue in progress, green
 * Ready). An open card is dragged to another column to start it, move it back to To do or mark
 * it done (the board does the write). While a write runs, the card shows a spinner. The
 * repository and number open the issue on the forge, in a new tab; the rest of the card opens
 * the task. The Definition of Done is never shown.
 */
const props = withDefaults(
  defineProps<{
    item: KanbanItem;
    /** A move of this card is being written. */
    pending?: boolean;
  }>(),
  { pending: false },
);

const router = useRouter();
const { repoLabelOr } = useRepoNames();

const open = computed(() => props.item.status === 'todo' || props.item.status === 'in-progress');
const state = computed(() => rowState(props.item));

const STRIPES: Record<ReturnType<typeof rowState>['state'], string> = {
  blocked: 'bg-danger',
  attention: 'bg-warning',
  'in-progress': 'bg-accent',
  ready: 'bg-success',
  none: 'bg-transparent',
};

function onDragStart(event: DragEvent): void {
  event.dataTransfer?.setData('text/plain', props.item.ref);
  if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
}

/** A click on the card opens the task, unless it lands on a control. */
function onCardClick(event: MouseEvent): void {
  const target = event.target instanceof Element ? event.target : null;
  if (target?.closest('a, button, input, select, textarea, label') != null) return;
  void router.push(taskRoute(props.item.ref));
}
</script>

<template>
  <li
    class="relative flex h-30 cursor-pointer flex-col gap-1.5 overflow-hidden rounded-card border border-border bg-surface py-2.5 pr-3 pl-4 transition-[colors,opacity] hover:border-border-strong"
    :class="pending ? 'opacity-70' : ''"
    :draggable="open && !pending"
    data-testid="kanban-card"
    :data-ref="item.ref"
    :data-status="item.status"
    :data-blocked="item.blocked ? 'true' : 'false'"
    :data-state="state.state"
    :aria-busy="pending"
    @dragstart="onDragStart"
    @click="onCardClick"
  >
    <span
      v-if="open"
      class="absolute inset-y-0 left-0 w-1"
      :class="STRIPES[state.state]"
      :title="state.label"
      aria-hidden="true"
      data-testid="card-state"
    />
    <span class="sr-only" data-testid="card-state-label">{{ state.label }}</span>

    <div class="flex min-h-6 items-center gap-1.5">
      <ForgeLink
        :href="item.url"
        :forge="item.repo.forge"
        :icon-size="12"
        class="min-h-6 min-w-0 text-[11px]"
        :title="forgeLinkLabel(item.repo)"
        :aria-label="`${repoLabelOr(item.repo, repoKey(item.repo))} #${item.number}, ${forgeLinkLabel(item.repo)} (new tab)`"
        :draggable="false"
        data-testid="card-forge-link"
      >
        <span class="min-w-0 truncate">
          <span data-testid="card-repo">{{ repoLabelOr(item.repo, repoKey(item.repo)) }}</span>
          <span data-testid="card-number"> #{{ item.number }}</span>
        </span>
      </ForgeLink>
      <SaveStatus class="ml-auto" :state="pending ? 'saving' : 'idle'" data-testid="card-status" />
    </div>

    <RouterLink
      :to="taskRoute(item.ref)"
      class="line-clamp-2 text-sm leading-snug font-semibold no-underline hover:underline"
      :class="open ? 'text-text' : 'text-text-secondary'"
      :draggable="false"
      data-testid="card-title"
      >{{ item.title }}</RouterLink
    >

    <div class="mt-auto flex items-center gap-1.5 text-[11px] text-text-muted">
      <AppPill v-if="item.type !== null" tone="violet" data-testid="card-type">{{
        item.type
      }}</AppPill>
      <AppPill v-else tone="neutral" data-testid="card-type">No type</AppPill>
      <AppPill v-if="item.status === 'abandoned'" tone="neutral" data-testid="card-abandoned"
        >Abandoned</AppPill
      >
      <AppPill v-if="item.paused" tone="warning" data-testid="card-paused">Paused</AppPill>
      <AppPill v-if="!item.planned" tone="orange" data-testid="card-not-planned"
        >Not planned</AppPill
      >
      <span class="flex-1" />
      <span class="font-medium text-text-secondary" title="Story points" data-testid="card-estimate"
        ><template v-if="item.estimate !== null"
          >{{ item.estimate }} {{ item.estimate === 1 ? 'pt' : 'pts' }}</template
        ><template v-else>-</template></span
      >
      <span
        class="inline-flex w-5.5 justify-center"
        data-testid="card-assignee"
        :data-login="item.assignee?.login"
      >
        <UserAvatar v-if="item.assignee" :user="item.assignee" :size="22" />
      </span>
    </div>
  </li>
</template>
