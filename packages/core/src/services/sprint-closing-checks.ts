/**
 * Sprint closing checks: the tasks of the closing, the values the user enters for each, and the
 * closing request as a whole, checked before anything is written. Pure. See `docs/forge-conventions.md`, "Sprints".
 */
import type { SprintClosingRecord } from '../domain/sprint-records.js';
import type { SprintTaskStatus } from '../domain/status.js';
import type { Status, StoryPoints, TaskRef } from '../domain/types.js';
import {
  SP_TOLERANCE,
  canFormatStoryPoints,
  formatStoryPoints,
  formatStoryPointsOrRaw,
} from '../domain/story-points.js';
import { isWritableHours } from '../domain/time-tracking.js';
import { refusal, sameRepo, violationList, type Refusal } from './common.js';

/** A task of the active sprint, as the closing form shows it. */
export interface SprintClosingTask {
  readonly ref: TaskRef;
  readonly title: string;
  readonly webUrl: string;
  /** Type key of its `type:*` label, null without a single one (see `TaskFacts.type`). */
  readonly type: string | null;
  /** Login of the assignee, null when there is none. */
  readonly assignee: string | null;
  /** Status now: the status at end the closing writes. */
  readonly status: Status;
  /** Current estimate. */
  readonly estimate: StoryPoints | null;
  /** From the start comment; for a Not planned task, from the added comment, else the current estimate. */
  readonly estimateAtStart: StoryPoints | null;
  /** From the start comment, null for a Not planned task. */
  readonly plannedSp: StoryPoints | null;
  /** False without a start comment, or with an added comment. */
  readonly planned: boolean;
  /** `not-planned` for a Not planned task. */
  readonly statusAtStart: SprintTaskStatus;
  /**
   * Closing comment already posted by an interrupted closing. The task keeps it: it needs no
   * entry, and an entry given for it is ignored.
   */
  readonly closing: SprintClosingRecord | null;
  /** A start or added comment of this sprint has an intact header but cannot be read. */
  readonly corruptedRecords: boolean;
}

export type NoActiveSprintRefusal = Refusal<'no-active-sprint', Record<string, never>>;

/** What the user enters for one task. */
export interface SprintClosingEntry {
  readonly ref: TaskRef;
  readonly doneSp: StoryPoints | null;
  readonly remainingSp: StoryPoints | null;
  readonly comment?: string | null;
}

/** Hours spent on a task during the sprint, corrected at closing (a pause forgotten). */
export interface TaskHoursEntry {
  readonly ref: TaskRef;
  readonly hours: number;
}

/** Why an entry, or a task without one, prevents the closing. */
export type ClosingCheckViolation =
  | ClosingViolation
  | { readonly code: 'not-in-sprint'; readonly message: string }
  | { readonly code: 'duplicate'; readonly message: string }
  | { readonly code: 'missing-entry'; readonly message: string }
  | { readonly code: 'corrupted-records'; readonly message: string };

export interface ClosingCheck {
  readonly ref: TaskRef;
  /** Null when the entry names a task that is not in the sprint. */
  readonly task: SprintClosingTask | null;
  /** Null for a sprint task without entry. */
  readonly entry: SprintClosingEntry | null;
  readonly violations: readonly ClosingCheckViolation[];
  /**
   * Done + Remaining as the closing would write it (Remaining 0 for a Done task, both 0 for an Abandoned one), or the value of
   * a closing comment already posted. Null when the entry is missing or its story points are
   * refused.
   */
  readonly revisedTotal: StoryPoints | null;
}

/** Why the hours of a task are refused. */
export interface HoursViolation {
  readonly code: 'hours-invalid' | 'hours-not-in-sprint' | 'hours-duplicate';
  readonly message: string;
}

/** The check of one hours entry. */
export interface HoursCheck {
  readonly ref: TaskRef;
  readonly hours: number;
  readonly violations: readonly HoursViolation[];
}

export type SprintCloseRefusal =
  | NoActiveSprintRefusal
  | SprintMismatchRefusal
  | Refusal<'invalid-entries', { readonly checks: readonly ClosingCheck[] }>
  | Refusal<'invalid-hours', { readonly checks: readonly HoursCheck[] }>;

/** What the user enters for a task at sprint closing. */
export interface ClosingEntryInput {
  /** Status of the task now. An Abandoned task counts for nothing: its story points are 0. */
  readonly status: Status;
  /** Estimate at the start of the sprint (or at entry), null when there was none: counts 0. */
  readonly estimateAtStart: StoryPoints | null;
  /** Null when left empty. */
  readonly doneSp: StoryPoints | null;
  /** Null when left empty. */
  readonly remainingSp: StoryPoints | null;
  readonly comment?: string | null;
}

export type ClosingViolationCode =
  | 'done-required'
  | 'done-invalid'
  | 'done-negative'
  | 'done-must-be-zero'
  | 'remaining-required'
  | 'remaining-invalid'
  | 'remaining-must-be-positive'
  | 'remaining-must-be-zero'
  | 'comment-required';

/** Why a closing entry is refused. */
export interface ClosingViolation {
  readonly code: ClosingViolationCode;
  readonly message: string;
}

/**
 * Checks the values entered for one task at sprint closing. Done SP is required and ≥ 0.
 * Remaining SP is required and > 0 when the task is still To do or In progress, and must be 0
 * when it is Done. An Abandoned task counts for nothing in the sprint: its Done SP and Remaining
 * SP must both be 0, and it needs no comment (the abandon reason explains it). Otherwise a
 * comment is required when the revised total (Done + Remaining) differs from the estimate at
 * start, with a tolerance of 1e-9; a task without estimate at start needs none. The values are
 * checked as the closing writes them, in the canonical format (rounded to 6 decimals): a
 * Remaining SP of `2e-7` is written `0`, so it is refused for a task still open. Pure.
 */
export function validateClosingEntry(entry: ClosingEntryInput): ClosingViolation[] {
  const violations: ClosingViolation[] = [];
  const abandoned = entry.status === 'abandoned';
  // Remaining SP must be 0: nothing remains of a Done task, nor of an Abandoned one.
  const done = entry.status === 'done' || abandoned;
  const ended = abandoned ? 'Abandoned' : 'Done';

  let doneSp: number | null = null;
  if (abandoned && (entry.doneSp === null || !isZero(entry.doneSp))) {
    violations.push({
      code: 'done-must-be-zero',
      message: 'The task is Abandoned: it counts for nothing, done story points must be 0.',
    });
  } else if (entry.doneSp === null) {
    violations.push({ code: 'done-required', message: 'Done story points are required.' });
  } else if (!canFormatStoryPoints(entry.doneSp)) {
    violations.push({
      code: 'done-invalid',
      message: `Done story points "${String(entry.doneSp)}" are not a valid number.`,
    });
  } else if (entry.doneSp < 0) {
    violations.push({ code: 'done-negative', message: 'Done story points cannot be negative.' });
  } else {
    doneSp = canonical(entry.doneSp);
  }

  let remainingSp: number | null = null;
  if (entry.remainingSp === null) {
    violations.push(
      done
        ? {
            code: 'remaining-must-be-zero',
            message: `The task is ${ended}: remaining story points must be 0.`,
          }
        : {
            code: 'remaining-required',
            message: 'Remaining story points are required for a task that is not Done.',
          },
    );
  } else if (!canFormatStoryPoints(entry.remainingSp)) {
    violations.push({
      code: 'remaining-invalid',
      message: `Remaining story points "${String(entry.remainingSp)}" are not a valid number.`,
    });
  } else if (done) {
    if (entry.remainingSp < 0 || canonical(entry.remainingSp) > SP_TOLERANCE) {
      violations.push({
        code: 'remaining-must-be-zero',
        message: `The task is ${ended}: remaining story points must be 0.`,
      });
    } else {
      remainingSp = 0;
    }
  } else if (entry.remainingSp < 0 || canonical(entry.remainingSp) <= SP_TOLERANCE) {
    violations.push({
      code: 'remaining-must-be-positive',
      message: 'The task is not Done: remaining story points must be above 0.',
    });
  } else {
    remainingSp = canonical(entry.remainingSp);
  }

  if (!abandoned && doneSp !== null && remainingSp !== null && entry.estimateAtStart !== null) {
    const revised = canonical(doneSp + remainingSp);
    const estimate = entry.estimateAtStart;
    if (Math.abs(revised - estimate) > SP_TOLERANCE && isEmptyAfterTrim(entry.comment)) {
      violations.push({
        code: 'comment-required',
        message: `The revised total (${formatStoryPointsOrRaw(revised)}) differs from the estimate at start (${formatStoryPointsOrRaw(estimate)}): explain why in a comment.`,
      });
    }
  }
  return violations;
}

/** Why the closing cannot be written: invalid entries first, then invalid hours. Null when it can. */
export function closeRefusal(
  checks: readonly ClosingCheck[],
  hoursChecks: readonly HoursCheck[],
): SprintCloseRefusal | null {
  const invalid = checks.filter((check) => check.violations.length > 0);
  if (invalid.length > 0) {
    return refusal(
      'invalid-entries',
      `${String(invalid.length)} ${invalid.length === 1 ? 'task prevents' : 'tasks prevent'} the closing: ${violationList(invalid)}.`,
      { checks },
    );
  }
  const invalidHours = hoursChecks.filter((check) => check.violations.length > 0);
  if (invalidHours.length > 0) {
    return refusal('invalid-hours', `Hours are refused: ${violationList(invalidHours)}.`, {
      checks: hoursChecks,
    });
  }
  return null;
}

/** Entries made for another sprint than the active one. */
export type SprintMismatchRefusal = Refusal<
  'sprint-mismatch',
  { readonly requested: number; readonly active: number }
>;

/** Refusal of entries made for another sprint than the active one, null when they match. */
export function sprintMismatch(
  active: number,
  requested: number | undefined,
): SprintMismatchRefusal | null {
  if (requested === undefined || requested === active) return null;
  return refusal(
    'sprint-mismatch',
    `Sprint ${String(active)} is the active sprint, not sprint ${String(requested)}.`,
    { requested, active },
  );
}

/**
 * Checks the hours entries: a non-negative finite number, for a task of the sprint, once per
 * task.
 */
export function checkHours(
  tasks: readonly SprintClosingTask[],
  entries: readonly TaskHoursEntry[],
): HoursCheck[] {
  const seen = new Set<SprintClosingTask>();
  return entries.map((entry) => {
    const violations: HoursViolation[] = [];
    const name = `${entry.ref.repo.path}#${String(entry.ref.number)}`;
    const task = tasks.find(
      (candidate) =>
        sameRepo(candidate.ref.repo, entry.ref.repo) && candidate.ref.number === entry.ref.number,
    );
    if (task === undefined) {
      violations.push({
        code: 'hours-not-in-sprint',
        message: `${name} is not in the active sprint.`,
      });
    } else {
      if (seen.has(task)) {
        violations.push({
          code: 'hours-duplicate',
          message: `${name} has several hours entries.`,
        });
      }
      seen.add(task);
    }
    if (!isWritableHours(entry.hours)) {
      violations.push({
        code: 'hours-invalid',
        message: `Hours must be non-negative and small enough to write as a decimal, got "${String(entry.hours)}".`,
      });
    }
    return { ref: task?.ref ?? entry.ref, hours: entry.hours, violations };
  });
}

/**
 * Checks the entries against the tasks of the sprint: one check per entry for a task outside the
 * sprint or given twice, in request order, then one per sprint task in closing order.
 */
export function checkEntries(
  tasks: readonly SprintClosingTask[],
  entries: readonly SprintClosingEntry[],
  acceptCorruptedRecords: boolean,
): ClosingCheck[] {
  const checks: ClosingCheck[] = [];
  const given = new Map<SprintClosingTask, SprintClosingEntry>();
  for (const entry of entries) {
    const task = tasks.find(
      (candidate) =>
        sameRepo(candidate.ref.repo, entry.ref.repo) && candidate.ref.number === entry.ref.number,
    );
    if (task === undefined) {
      checks.push({
        ref: entry.ref,
        task: null,
        entry,
        violations: [
          {
            code: 'not-in-sprint',
            message: `${entry.ref.repo.path}#${String(entry.ref.number)} is not in the active sprint.`,
          },
        ],
        revisedTotal: null,
      });
      continue;
    }
    if (given.has(task)) {
      checks.push({
        ref: task.ref,
        task: task,
        entry,
        violations: [{ code: 'duplicate', message: 'The task has several entries.' }],
        revisedTotal: null,
      });
      continue;
    }
    given.set(task, entry);
  }
  for (const task of tasks) {
    const entry = given.get(task) ?? null;
    if (task.closing !== null) {
      checks.push({
        ref: task.ref,
        task: task,
        entry,
        violations: [],
        revisedTotal: task.closing.revisedTotal,
      });
      continue;
    }
    const entryViolations =
      entry === null
        ? []
        : validateClosingEntry({
            status: task.status,
            estimateAtStart: task.estimateAtStart,
            doneSp: entry.doneSp,
            remainingSp: entry.remainingSp,
            comment: entry.comment ?? null,
          });
    // The story points are writable when the only problem is a missing comment.
    const writable =
      entry !== null && entryViolations.every((violation) => violation.code === 'comment-required');
    checks.push({
      ref: task.ref,
      task: task,
      entry,
      revisedTotal: writable ? closingSp(task, entry).revisedTotal : null,
      violations: [
        ...(task.corruptedRecords && !acceptCorruptedRecords
          ? [
              {
                code: 'corrupted-records' as const,
                message:
                  'A KanbAI sprint comment of this task was edited and cannot be read, so its start values are unknown. Repair it on the forge, or close anyway to write the task as Not planned.',
              },
            ]
          : []),
        ...(entry === null
          ? [
              {
                code: 'missing-entry' as const,
                message: 'Enter the Done and Remaining story points.',
              },
            ]
          : entryViolations),
      ],
    });
  }
  return checks;
}

/**
 * Done, Remaining (0 for a Done or Abandoned task, Done 0 too for an Abandoned one) and revised
 * total of an entry, as the closing writes them.
 */
export function closingSp(
  task: SprintClosingTask,
  entry: SprintClosingEntry,
): { doneSp: StoryPoints; remainingSp: StoryPoints; revisedTotal: StoryPoints } {
  const doneSp = task.status === 'abandoned' ? 0 : canonical(entry.doneSp ?? 0);
  const remainingSp =
    task.status === 'done' || task.status === 'abandoned' ? 0 : canonical(entry.remainingSp ?? 0);
  return { doneSp, remainingSp, revisedTotal: canonical(doneSp + remainingSp) };
}

/** The value as the canonical format writes it, so that `0.1 + 0.2` is stored as `0.3`. */
function canonical(value: number): StoryPoints {
  return Number(formatStoryPoints(value));
}

/** Whether the value is written `0` in the canonical format. */
function isZero(value: number): boolean {
  return canFormatStoryPoints(value) && canonical(Math.abs(value)) <= SP_TOLERANCE;
}

function isEmptyAfterTrim(text: string | null | undefined): boolean {
  return (text ?? '').trim() === '';
}
