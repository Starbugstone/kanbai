<script setup lang="ts">
import MarkdownView from '../markdown/MarkdownView.vue';
import AppIcon from '../ui/AppIcon.vue';
import AppPill from '../ui/AppPill.vue';
import { sprintTitle } from '@kanbai/sprint-planning';
import {
  STATUS_LABELS,
  formatDate,
  formatDateTime,
  formatSp,
  recordFacts,
  recordText,
  recordTitle,
  type BlockCycle,
  type SprintParticipation,
  type TaskDetail,
} from './task.js';

/**
 * History of a task: its sprints, its block cycles, then its
 * comments, oldest first. KanbAI-generated comments are compact cards of what KanbAI read from
 * them; other comments are rendered Markdown.
 */
defineProps<{ task: TaskDetail }>();

const by = (login: string | null) => (login === null ? '' : ` by ${login}`);

function blockedLine(cycle: BlockCycle): string {
  return cycle.blockedAt === null
    ? 'Blocked (the forge has no event for the block)'
    : `Blocked on ${formatDate(cycle.blockedAt)}${by(cycle.blockedBy)}`;
}

function unblockedLine(cycle: BlockCycle): string {
  return cycle.unblockedAt === null
    ? 'Still blocked.'
    : `Unblocked on ${formatDate(cycle.unblockedAt)}${by(cycle.unblockedBy)}`;
}

const sprintFacts = (entry: SprintParticipation) => [
  {
    label: 'Status at start',
    value: entry.start
      ? STATUS_LABELS[entry.start.statusAtStart]
      : entry.closing
        ? STATUS_LABELS[entry.closing.statusAtStart]
        : STATUS_LABELS['not-planned'],
  },
  {
    label: 'Status at end',
    value: entry.closing ? STATUS_LABELS[entry.closing.statusAtEnd] : '-',
  },
  {
    label: 'Estimated SP',
    value: formatSp(
      entry.start?.estimatedSp ?? entry.closing?.estimatedSpAtStart ?? entry.added?.estimatedSp,
    ),
  },
  { label: 'Planned SP', value: formatSp(entry.start?.plannedSp ?? entry.closing?.plannedSp) },
  { label: 'Done SP', value: formatSp(entry.closing?.doneSp) },
  { label: 'Remaining SP', value: formatSp(entry.closing?.remainingSp) },
  { label: 'Revised total', value: formatSp(entry.closing?.revisedTotal) },
];
</script>

<template>
  <div class="flex flex-col gap-5" data-testid="task-history">
    <section class="flex flex-col gap-2" aria-label="Sprints" data-testid="sprint-history">
      <h3 class="m-0 text-[13px] font-semibold text-text-secondary">Sprints</h3>
      <p v-if="task.sprintHistory.length === 0" class="m-0 text-[13px] text-text-muted">
        Never part of a sprint.
      </p>
      <article
        v-for="entry in task.sprintHistory"
        :key="`${entry.sprint} ${entry.team ?? ''}`"
        class="flex flex-col gap-2 rounded-control border border-border bg-surface-muted px-3 py-2.5"
        data-testid="sprint-entry"
        :data-sprint="entry.sprint"
      >
        <div class="flex flex-wrap items-center gap-1.5">
          <strong class="text-[13px] font-semibold">{{
            sprintTitle(entry.sprint, entry.team)
          }}</strong>
          <AppPill :tone="entry.notPlanned ? 'neutral' : 'accent'" data-testid="sprint-planned">
            {{ entry.notPlanned ? 'Not planned' : 'Planned' }}
          </AppPill>
          <AppPill v-if="entry.added" tone="violet">Added during the sprint</AppPill>
          <AppPill v-if="entry.removed" tone="orange" data-testid="sprint-removed"
            >Removed from the sprint</AppPill
          >
          <AppPill
            v-if="entry.milestoneState"
            :tone="entry.milestoneState === 'open' ? 'blue' : 'neutral'"
          >
            {{ entry.milestoneState === 'open' ? 'Active' : 'Closed' }}
          </AppPill>
          <AppPill v-if="entry.current" tone="aqua">Current milestone</AppPill>
        </div>
        <dl class="m-0 grid grid-cols-[repeat(auto-fill,minmax(120px,1fr))] gap-x-3 gap-y-1">
          <div v-for="fact in sprintFacts(entry)" :key="fact.label" data-testid="sprint-fact">
            <dt class="text-[11px] text-text-muted">{{ fact.label }}</dt>
            <dd class="m-0 text-[13px]">{{ fact.value }}</dd>
          </div>
        </dl>
        <p
          v-if="entry.closing?.comment"
          class="m-0 text-[13px] text-text-secondary"
          data-testid="sprint-closing-comment"
        >
          Comment: {{ entry.closing.comment }}
        </p>
        <p
          v-if="entry.corrupted.length > 0"
          class="m-0 text-[12px] text-warning-text"
          data-testid="sprint-corrupted"
        >
          <AppIcon name="alert" class="inline align-[-3px]" />
          {{ entry.corrupted.length }} sprint comment{{ entry.corrupted.length === 1 ? '' : 's' }}
          of this sprint cannot be read.
        </p>
      </article>
    </section>

    <section class="flex flex-col gap-2" aria-label="Blocks" data-testid="block-history">
      <h3 class="m-0 text-[13px] font-semibold text-text-secondary">Blocks</h3>
      <p v-if="task.blockHistory.length === 0" class="m-0 text-[13px] text-text-muted">
        Never blocked.
      </p>
      <ol v-else class="m-0 flex list-none flex-col gap-1.5 p-0">
        <li
          v-for="(cycle, index) in task.blockHistory"
          :key="index"
          class="flex flex-col gap-0.5 rounded-control border border-border px-3 py-2 text-[13px]"
          data-testid="block-cycle"
          :data-open="cycle.unblockedAt === null"
        >
          <span>
            <AppIcon name="lock" :size="13" class="inline align-[-2px] text-danger-text" />
            {{ blockedLine(cycle) }}
          </span>
          <span class="text-text-secondary" data-testid="block-reason">
            {{ cycle.reason ?? 'No reason given.' }}
          </span>
          <span class="text-[12px] text-text-muted">{{ unblockedLine(cycle) }}</span>
        </li>
      </ol>
    </section>

    <section class="flex flex-col gap-2" aria-label="Comments" data-testid="comments">
      <h3 class="m-0 text-[13px] font-semibold text-text-secondary">Comments</h3>
      <p v-if="task.comments.length === 0" class="m-0 text-[13px] text-text-muted">
        No comment yet.
      </p>
      <template v-for="comment in task.comments" :key="comment.id">
        <article
          v-if="comment.record"
          class="flex flex-col gap-1 rounded-control border border-border bg-surface-muted px-3 py-2"
          data-testid="generated-comment"
          :data-kind="comment.record.kind"
        >
          <div class="flex flex-wrap items-center gap-2 text-[12px]">
            <span class="font-semibold text-accent-text" data-testid="generated-title">
              KanbAI · {{ recordTitle(comment.record) }}
            </span>
            <span class="text-text-muted">
              {{ comment.author }} · {{ formatDateTime(comment.createdAt) }}
            </span>
          </div>
          <dl
            v-if="recordFacts(comment.record).length > 0"
            class="m-0 flex flex-wrap gap-x-3 gap-y-0.5 text-[12px]"
          >
            <div v-for="fact in recordFacts(comment.record)" :key="fact.label" class="flex gap-1">
              <dt class="text-text-muted">{{ fact.label }}</dt>
              <dd class="m-0">{{ fact.value }}</dd>
            </div>
          </dl>
          <p
            v-if="recordText(comment.record)"
            class="m-0 text-[13px] whitespace-pre-line text-text-secondary"
            data-testid="generated-text"
          >
            {{ recordText(comment.record) }}
          </p>
        </article>
        <article
          v-else
          class="flex flex-col gap-1.5 rounded-control border border-border px-3 py-2"
          data-testid="comment"
        >
          <div class="flex flex-wrap items-center gap-2 text-[12px]">
            <span class="font-semibold">{{ comment.author }}</span>
            <span class="text-text-muted">{{ formatDateTime(comment.createdAt) }}</span>
          </div>
          <MarkdownView
            :source="comment.body"
            :base-url="task.url"
            :uploads-url="task.uploadsUrl ?? undefined"
            empty-text="Empty comment."
          />
        </article>
      </template>
    </section>
  </div>
</template>
