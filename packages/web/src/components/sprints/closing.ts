import type { InferResponseType } from 'hono/client';
import { z } from 'zod';
import type { ApiClient } from '../../api.js';
import { canonicalStoryPoints, parseStoryPoints } from '@kanbai/sprint-planning';
import { repoKey, repoRefSchema } from '../repositories/repositories.js';

type Closing = ApiClient['api']['sprints']['active']['closing'];

/** `GET /api/sprints/active/closing`. */
export type ClosingPreparation = InferResponseType<Closing['$get'], 200>;
/** A task of the active sprint, as the closing form shows it. */
export type ClosingTask = ClosingPreparation['tasks'][number];
/** `POST /api/sprints/active/closing/validate`. */
export type ClosingValidation = InferResponseType<Closing['validate']['$post'], 200>;
export type ClosingCheck = ClosingValidation['checks'][number];
/** `POST /api/sprints/active/close`. */
export type CloseResult = InferResponseType<
  ApiClient['api']['sprints']['active']['close']['$post'],
  200
>;
export type RepoCloseProgress = CloseResult['repos'][number];

/** Tolerance of the server when it compares story points (`SP_TOLERANCE` of `@kanbai/core`). */
const SP_TOLERANCE = 1e-9;

/** Class of the number cells of the closing table, in its header and in each task row. */
export const NUMBER_CELL = 'px-3 py-2 text-right whitespace-nowrap tabular-nums';

/** How long the form waits after the last keystroke before the server checks the entries. */
export const VALIDATE_DELAY_MS = 300;

/** Key of a task in the form: `host/path#number`, case-insensitive like the server. */
export function taskKey(ref: {
  readonly repo: { readonly host: string; readonly path: string };
  readonly number: number;
}): string {
  return `${repoKey(ref.repo)}#${String(ref.number)}`;
}

/** What the user typed for one task. */
export interface EntryDraft {
  done: string;
  remaining: string;
  comment: string;
}

/**
 * Whether the story points of the task are fixed at closing: Remaining SP of a Done task is 0, and
 * an Abandoned task counts for nothing, Done SP and Remaining SP both 0. The form shows them
 * read-only.
 */
export function fixedSp(task: Pick<ClosingTask, 'status'>, field: 'done' | 'remaining'): boolean {
  return task.status === 'abandoned' || (field === 'remaining' && task.status === 'done');
}

/**
 * The draft a task starts with. A Done task: Remaining 0, Done empty. An Abandoned task: Done 0
 * and Remaining 0, the only values it takes. A task still To do: nothing
 * was done, so Done 0 and Remaining its estimate (the current one, else the one at start), left
 * empty when it has none above 0. Any other task: everything empty.
 */
export function initialDraft(
  task: Pick<ClosingTask, 'status' | 'estimate' | 'estimateAtStart'>,
): EntryDraft {
  if (task.status === 'done') return { done: '', remaining: '0', comment: '' };
  if (task.status === 'abandoned') return { done: '0', remaining: '0', comment: '' };
  if (task.status === 'todo') {
    const estimate = task.estimate ?? task.estimateAtStart;
    return {
      done: '0',
      remaining: estimate !== null && estimate > 0 ? String(estimate) : '',
      comment: '',
    };
  }
  return { done: '', remaining: '', comment: '' };
}

/**
 * Story points of a field as the form sends them: 0 when fixed by the status (see `fixedSp`), else
 * what is typed, `null` when empty, `undefined` when not a number.
 */
export function entrySp(
  task: Pick<ClosingTask, 'status'>,
  draft: EntryDraft,
  field: 'done' | 'remaining',
): number | null | undefined {
  return fixedSp(task, field) ? 0 : parseStoryPoints(draft[field]);
}

/**
 * Revised total of what is typed, computed here so that the form answers at once: Done +
 * Remaining (0 for a Done task, both 0 for an Abandoned one), each rounded as the server writes it before they are added, like
 * the server's check. Null while a field is empty or not a number.
 */
export function localRevisedTotal(task: ClosingTask, draft: EntryDraft): number | null {
  const done = entrySp(task, draft, 'done');
  const remaining = entrySp(task, draft, 'remaining');
  if (done === null || done === undefined || remaining === null || remaining === undefined) {
    return null;
  }
  return canonicalStoryPoints(canonicalStoryPoints(done) + canonicalStoryPoints(remaining));
}

/**
 * Done SP of the sprint as the capacity counts it, from what is typed: the planned tasks, and the
 * Not planned ones apart. A task whose closing comment is posted counts with the Done SP it wrote;
 * an empty field, one that is not a number or a negative one (refused at the closing) counts for
 * nothing until it is corrected.
 */
export function doneTotals(
  tasks: readonly ClosingTask[],
  draftOf: (task: ClosingTask) => EntryDraft,
): { plannedDoneSp: number; notPlannedDoneSp: number } {
  let plannedDoneSp = 0;
  let notPlannedDoneSp = 0;
  for (const task of tasks) {
    const done = task.closing === null ? entrySp(task, draftOf(task), 'done') : task.closing.doneSp;
    if (done === null || done === undefined || done < 0) continue;
    if (task.planned) plannedDoneSp += canonicalStoryPoints(done);
    else notPlannedDoneSp += canonicalStoryPoints(done);
  }
  return {
    plannedDoneSp: canonicalStoryPoints(plannedDoneSp),
    notPlannedDoneSp: canonicalStoryPoints(notPlannedDoneSp),
  };
}

/**
 * The comment field is shown as soon as the revised total typed differs from the estimate at
 * start. A task without estimate at start needs no comment, nor an Abandoned one: its reason is
 * already on the forge.
 */
export function needsComment(task: ClosingTask, draft: EntryDraft): boolean {
  if (task.estimateAtStart === null || task.status === 'abandoned') return false;
  const revised = localRevisedTotal(task, draft);
  return revised !== null && Math.abs(revised - task.estimateAtStart) > SP_TOLERANCE;
}

/** The field of the form a violation is about. */
export type ViolationField = 'done' | 'remaining' | 'comment' | 'task';

const FIELD_OF: Readonly<Record<string, ViolationField>> = {
  'done-required': 'done',
  'done-invalid': 'done',
  'done-negative': 'done',
  'done-must-be-zero': 'done',
  'remaining-required': 'remaining',
  'remaining-invalid': 'remaining',
  'remaining-must-be-positive': 'remaining',
  'remaining-must-be-zero': 'remaining',
  'comment-required': 'comment',
};

export function fieldOf(violation: { readonly code: string }): ViolationField {
  return FIELD_OF[violation.code] ?? 'task';
}

/** `1 repository`, `3 repositories`. */
export function plural(count: number, one: string, many: string): string {
  return `${String(count)} ${count === 1 ? one : many}`;
}

const taskRefSchema = z.object({ repo: repoRefSchema, number: z.number() });
const violationSchema = z.object({ code: z.string(), message: z.string() });

const progressSchema = z.array(
  z.object({
    repo: repoRefSchema,
    commented: z.array(z.number()),
    reestimated: z.array(z.number()).default([]),
    partlyReestimated: z.array(z.number()).default([]),
    carriedOver: z.array(z.number()).default([]),
    milestoneClosed: z.boolean(),
    complete: z.boolean(),
  }),
);

/**
 * What the form reads of a check of the entries (story points or hours): the task and why it is
 * refused. A `ClosingCheck` of the validation is one; a refused closing gives only this much,
 * parsed from its details.
 */
export interface TaskCheck {
  readonly ref: ClosingCheck['ref'];
  readonly violations: readonly CheckViolation[];
}

/** Why an entry is refused: `ClosingCheck` violations, whose codes the form only compares. */
export interface CheckViolation {
  readonly code: string;
  readonly message: string;
}

const checksSchema = z.object({
  checks: z.array(z.object({ ref: taskRefSchema, violations: z.array(violationSchema) })),
});

/** `details.progress` of a 502 `sprint-close-incomplete`; null when it cannot be read. */
export function closeProgressOf(details: unknown): RepoCloseProgress[] | null {
  const parsed = z.object({ progress: progressSchema }).safeParse(details);
  return parsed.success ? parsed.data.progress : null;
}

/** `details.checks` of a 422 `invalid-entries` or `invalid-hours`; null when it cannot be read. */
export function invalidChecksOf(details: unknown): TaskCheck[] | null {
  const parsed = checksSchema.safeParse(details);
  return parsed.success ? parsed.data.checks : null;
}
