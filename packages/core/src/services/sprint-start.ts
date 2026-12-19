import { requiresStoryPoints } from '../config/repo-rules.js';
import { formatStartComment } from '../domain/sprint-records.js';
import {
  SP_TOLERANCE,
  canFormatStoryPoints,
  formatStoryPointsOrRaw,
} from '../domain/story-points.js';
import type { RepoRef, Status, StoryPoints, TaskRef } from '../domain/types.js';
import { ForgeError, ForgeNotFoundError, ForgePermissionError } from '../forge/errors.js';
import type { ForgeClient } from '../forge/forge-client.js';
import type { ReadyBlocker } from './readiness.js';
import { capacityWarning, type CapacityHistory } from './reports.js';
import {
  describeRepo,
  errorMessage,
  refusal,
  repoKey,
  sameRepo,
  type Refusal,
  type RepoWarning,
  violationList,
} from './common.js';
import {
  activeSprintOf,
  otherOpenSprint,
  sprintMilestoneTitle,
  type ClosingSprintsRead,
  type Sprint,
  type SprintContext,
} from './sprint-model.js';
import {
  ensureMilestone,
  hasSprintComment,
  leaveNextSprintQueue,
  type InspectedTask,
  type Unavailable,
} from './sprint-tasks.js';
import type { TaskReadService } from './tasks-read.js';

// ---------------------------------------------------------------------------------------------
// Capacity

/** Where the sprint service gets the capacity history from. */
export interface CapacitySource {
  capacityHistory(): Promise<CapacityHistory>;
}

// ---------------------------------------------------------------------------------------------
// Start

/** A task selected to start a sprint, with its planned story points (null for none). */
export interface SprintSelection {
  readonly ref: TaskRef;
  readonly plannedSp: StoryPoints | null;
}

export interface SprintStartPreviewRequest {
  readonly selections: readonly SprintSelection[];
  /**
   * Continue the start of sprint N that stopped half way (`SprintStartIncompleteError`). The
   * active sprint must be N, or there must be no active sprint and N be the next number; the
   * milestones, assignments and start comments already there are kept.
   */
  readonly resume?: number;
}

export interface SprintStartRequest extends SprintStartPreviewRequest {
  /**
   * The codes of the preview warnings the user confirmed. Each warning present must be
   * confirmed; a code of a warning that is not there is ignored.
   */
  readonly confirmations?: readonly SprintStartWarningCode[];
}

/** Why a selected task cannot be part of the sprint. */
export type SelectionViolation =
  | {
      /** The repository is not followed, its rules are invalid, or the issue does not exist. */
      readonly code: 'task-unavailable';
      readonly message: string;
    }
  | { readonly code: 'duplicate'; readonly message: string }
  | {
      /** The task belongs to another team than the user's (`isOtherTeam`). */
      readonly code: 'other-team';
      readonly team: string;
      readonly message: string;
    }
  | {
      /**
       * The task is attached to the open milestone of a sprint of another team (or of a sprint
       * without team): taking it would pull it out of that sprint.
       */
      readonly code: 'in-other-sprint';
      /** Name of that sprint, its milestone title (`Sprint 3 · web`). */
      readonly sprint: string;
      readonly message: string;
    }
  | {
      readonly code: 'not-ready';
      readonly reasons: readonly ReadyBlocker[];
      readonly message: string;
    }
  | { readonly code: 'missing-story-points'; readonly message: string }
  | { readonly code: 'planned-invalid'; readonly message: string }
  | { readonly code: 'planned-negative'; readonly message: string }
  | {
      readonly code: 'planned-above-estimate';
      readonly estimate: StoryPoints | null;
      readonly message: string;
    }
  | { readonly code: 'planned-required'; readonly message: string };

export type SelectionViolationCode = SelectionViolation['code'];

/** What KanbAI read about a selected task. */
export interface SelectedTask {
  readonly title: string;
  readonly status: Status;
  readonly type: string | null;
  readonly team: string | null;
  readonly estimate: StoryPoints | null;
  readonly ready: boolean;
  readonly milestone: string | null;
}

/** One selected task and what is wrong with it. */
export interface SelectionCheck {
  readonly ref: TaskRef;
  readonly plannedSp: StoryPoints | null;
  /** Null when the task could not be read (`task-unavailable`). */
  readonly task: SelectedTask | null;
  readonly violations: readonly SelectionViolation[];
}

/** Warnings that need an explicit confirmation to start. */
export type SprintStartWarning =
  | {
      /** Selected tasks have no planned story points (allowed by their type). */
      readonly code: 'tasks-without-story-points';
      readonly tasks: readonly TaskRef[];
      readonly message: string;
    }
  | {
      /** The planned total deviates from the average capacity by more than 10 %. */
      readonly code: 'capacity-deviation';
      readonly plannedSp: StoryPoints;
      readonly averageSp: StoryPoints;
      /** `abs(planned - average) / average`. */
      readonly deviation: number;
      /** Closed sprints the average is taken over, most recent first. */
      readonly sprints: readonly number[];
      readonly message: string;
    };

export type SprintStartWarningCode = SprintStartWarning['code'];

/** Every `SprintStartWarningCode`, for the validation of a start request. */
export const SPRINT_START_WARNING_CODES = [
  'tasks-without-story-points',
  'capacity-deviation',
] as const satisfies readonly SprintStartWarningCode[];

/** Errors that prevent the start whatever the selection. */
export type SprintStartBlockingError =
  | { readonly code: 'active-sprint-exists'; readonly sprint: number; readonly message: string }
  | { readonly code: 'empty-selection'; readonly message: string }
  | {
      /** `resume` names a sprint that is not the active one. */
      readonly code: 'resume-mismatch';
      readonly resume: number;
      readonly active: number | null;
      readonly message: string;
    };

export interface SprintStartPreview {
  /** Number of the sprint the start creates (or continues with `resume`). */
  readonly sprint: number;
  /** Team of the sprint: the user's, null when they have none. */
  readonly team: string | null;
  readonly selections: readonly SelectionCheck[];
  /** Sum of the planned SP of the selected tasks, empty ones counting 0. */
  readonly totalPlannedSp: StoryPoints;
  /** Capacity of the last closed sprints, which the capacity deviation is computed from. */
  readonly capacity: CapacityHistory;
  readonly warnings: readonly SprintStartWarning[];
  readonly errors: readonly SprintStartBlockingError[];
  /** No blocking error and no violation: `start` succeeds once the warnings are confirmed. */
  readonly canStart: boolean;
}

export type SprintStartRefusal =
  | Refusal<'active-sprint-exists', { readonly sprint: number }>
  | Refusal<'empty-selection', Record<string, never>>
  | Refusal<'resume-mismatch', { readonly resume: number; readonly active: number | null }>
  /**
   * Another start won the race: between the checks and the first write, a sprint became active
   * or the sprint number was taken. Not returned for a `resume`.
   */
  | Refusal<'sprint-started-meanwhile', { readonly sprint: number }>
  | Refusal<'invalid-selection', { readonly selections: readonly SelectionCheck[] }>
  | Refusal<'confirmation-required', { readonly warnings: readonly SprintStartWarning[] }>;

/** What the start wrote in one repository. */
export interface RepoStartProgress {
  readonly repo: RepoRef;
  /** Issues of the selection in this repository: none when it only gets the milestone. */
  readonly selected: readonly number[];
  /** The `Sprint <N>` milestone was created by this call (false when it existed). */
  readonly milestoneCreated: boolean;
  /** Issues attached to the milestone by this call. */
  readonly assigned: readonly number[];
  /** Issues that got their start comment from this call. */
  readonly commented: readonly number[];
  /** Every write in the repository went through: its milestone, then each selected issue. */
  readonly complete: boolean;
}

export type SprintStartResult =
  | {
      readonly ok: true;
      readonly sprint: number;
      readonly team: string | null;
      readonly totalPlannedSp: StoryPoints;
      readonly repos: readonly RepoStartProgress[];
      /** `sprint-milestone-not-created` for each repository without task that lacks the milestone. */
      readonly warnings: readonly RepoWarning[];
    }
  | SprintStartRefusal;

/** Whether the start wrote anything in this repository. */
function wroteIn(entry: RepoStartProgress): boolean {
  return entry.milestoneCreated || entry.assigned.length > 0 || entry.commented.length > 0;
}

/**
 * The start stopped on a forge error. What was written stays (the forge is the authority, KanbAI
 * does not roll back); `progress` tells what, repository by repository. Start again with the same
 * selection and `resume: sprint` to finish.
 */
export class SprintStartIncompleteError extends ForgeError {
  override readonly name: string = 'SprintStartIncompleteError';
  readonly sprint: number;
  readonly progress: readonly RepoStartProgress[];

  constructor(
    sprint: number,
    progress: readonly RepoStartProgress[],
    failedRepo: RepoRef,
    cause: unknown,
  ) {
    const reason = errorMessage(cause);
    const done = progress
      .filter(wroteIn)
      .map(
        (entry) =>
          `${describeRepo(entry.repo)}: ${entry.milestoneCreated ? 'milestone created, ' : ''}${String(entry.assigned.length)} assigned, ${String(entry.commented.length)} commented`,
      );
    super(
      `Sprint ${String(sprint)} was only partly started: ${describeRepo(failedRepo)} failed (${reason}). ` +
        `Done so far: ${done.length === 0 ? 'nothing' : done.join('; ')}. ` +
        `Nothing was rolled back. Start again with the same selection and resume ${String(sprint)} to finish.`,
      cause instanceof ForgeError
        ? { forge: cause.forge, host: cause.host, status: cause.status, cause }
        : { forge: failedRepo.forge, host: failedRepo.host, status: null, cause },
    );
    this.sprint = sprint;
    this.progress = progress;
  }
}

// ---------------------------------------------------------------------------------------------
// Service

/**
 * What the start needs from the sprint service. It reads the sprints and milestones of every
 * followed repository; a repository without selected task still gets the milestone.
 */
export interface SprintStartDeps extends Pick<
  SprintContext,
  'readAllSprints' | 'clientOf' | 'limit' | 'today'
> {
  /** Reads a task from the forge (never from a cache) and computes its readiness. */
  readonly inspect: (ref: TaskRef) => Promise<InspectedTask | Unavailable>;
  readonly capacity: CapacitySource;
  readonly taskReads: Pick<TaskReadService, 'invalidate' | 'noteAttached'>;
}

/** The start of a sprint (`SprintService.previewStart` and `start`). */
export interface SprintStart {
  previewStart(request: SprintStartPreviewRequest): Promise<SprintStartPreview>;
  start(request: SprintStartRequest): Promise<SprintStartResult>;
}

interface CheckedStart {
  readonly preview: SprintStartPreview;
  /** The tasks that could be read, by index of their selection. */
  readonly tasks: ReadonlyMap<number, InspectedTask>;
  /** Start date of the active sprint when resuming it, null otherwise or when unknown. */
  readonly startedOn: string | null;
}

/**
 * A followed repository the start writes to, with its selected tasks in the order of the
 * selection: none for a repository that only gets the milestone.
 */
interface RepoGroup {
  readonly repo: RepoRef;
  readonly client: ForgeClient;
  readonly items: { readonly task: InspectedTask; readonly plannedSp: StoryPoints | null }[];
}

/** `RepoStartProgress`, filled while the start writes. */
interface MutableRepoProgress {
  repo: RepoRef;
  selected: number[];
  milestoneCreated: boolean;
  assigned: number[];
  commented: number[];
  complete: boolean;
}

export function createSprintStart(deps: SprintStartDeps): SprintStart {
  const { readAllSprints, inspect, capacity, clientOf, limit, today, taskReads } = deps;

  /** Reads and checks every selected task. Same index in `selections` as in the request. */
  const checkSelections = async (
    request: SprintStartPreviewRequest,
    sprints: ClosingSprintsRead,
  ): Promise<{ selections: SelectionCheck[]; tasks: Map<number, InspectedTask> }> => {
    const seen = new Set<string>();
    const tasks = new Map<number, InspectedTask>();
    const unavailable = (
      selection: SprintSelection,
      violation: SelectionViolation,
    ): SelectionCheck => ({
      ref: selection.ref,
      plannedSp: selection.plannedSp,
      task: null,
      violations: [violation],
    });
    const selections = await Promise.all(
      request.selections.map(async (selection, index): Promise<SelectionCheck> => {
        const id = `${repoKey(selection.ref.repo)}#${String(selection.ref.number)}`;
        if (seen.has(id)) {
          return unavailable(selection, {
            code: 'duplicate',
            message: 'The task is selected twice.',
          });
        }
        seen.add(id);
        const inspected = await limit(() => inspect(selection.ref));
        if (!inspected.ok) {
          return unavailable(selection, { code: 'task-unavailable', message: inspected.message });
        }
        tasks.set(index, inspected);
        return {
          ref: { repo: inspected.repo, number: selection.ref.number },
          plannedSp: selection.plannedSp,
          task: selectedTask(inspected),
          violations: selectionViolations(
            inspected,
            selection.plannedSp,
            otherOpenSprint(
              inspected.issue.milestone,
              sprints.milestones.get(repoKey(inspected.repo)),
              sprints.team,
            ),
          ),
        };
      }),
    );
    return { selections, tasks };
  };

  const checkStart = async (request: SprintStartPreviewRequest): Promise<CheckedStart> => {
    const sprints = await readAllSprints();
    const active = activeSprintOf(sprints.sprints);
    const { sprint, errors } = sprintToStart(request, sprints, active);
    const { selections, tasks } = await checkSelections(request, sprints);
    const totalPlannedSp = plannedTotal(selections);
    const history = await capacity.capacityHistory();
    const warnings = startWarnings(selections, totalPlannedSp, history);
    const canStart =
      errors.length === 0 && selections.every((check) => check.violations.length === 0);
    return {
      preview: {
        sprint,
        team: sprints.team,
        selections,
        totalPlannedSp,
        capacity: history,
        warnings,
        errors,
        canStart,
      },
      tasks,
      startedOn: request.resume === undefined ? null : (active?.startedOn ?? null),
    };
  };

  /**
   * Writes the start in one repository: its milestone when missing, then for each task the
   * milestone, the start comment and the removal of its next sprint label. A resumed start skips
   * the comments already there.
   */
  const startInRepo = async (
    group: RepoGroup,
    entry: MutableRepoProgress,
    start: {
      readonly sprint: number;
      readonly team: string | null;
      readonly startedOn: string;
      readonly resume: boolean;
      readonly milestones: ClosingSprintsRead['milestones'];
    },
  ): Promise<void> => {
    const { sprint, team } = start;
    const title = sprintMilestoneTitle(sprint, team);
    const ensured = await ensureMilestone(
      group.repo,
      group.client,
      start.milestones.get(repoKey(group.repo)) ?? [],
      sprint,
      team,
      start.startedOn,
    );
    entry.milestoneCreated = ensured.created;
    for (const { task, plannedSp } of group.items) {
      const { issue, facts } = task;
      if (issue.milestone !== title) {
        await group.client.updateIssue(group.repo.path, issue.number, { milestone: title });
        entry.assigned.push(issue.number);
      }
      const resumed =
        start.resume &&
        (await hasSprintComment(group.client, group.repo, issue.number, sprint, team, ['start']));
      if (!resumed) {
        await group.client.createComment(
          group.repo.path,
          issue.number,
          formatStartComment({
            sprint,
            team,
            statusAtStart: facts.status,
            estimatedSp: facts.estimate,
            plannedSp,
          }),
        );
        entry.commented.push(issue.number);
      }
      await leaveNextSprintQueue(group.client, group.repo, issue, facts, team);
    }
    entry.complete = true;
  };

  /**
   * What to throw when the writes in `group` failed: the error itself when nothing was written
   * and there is no sprint to resume (the start can be retried as is), else
   * `SprintStartIncompleteError` with what went through.
   */
  const failedStart = async (
    error: unknown,
    group: RepoGroup,
    entry: MutableRepoProgress,
    progress: readonly MutableRepoProgress[],
    sprint: number,
    title: string,
    resume: boolean,
  ): Promise<unknown> => {
    const wrote = progress.some(wroteIn);
    // Nothing written and no sprint to resume: the start simply failed, retry it as is.
    // A write can land on the forge and still fail (a timeout, a proxy error), so the
    // milestone is looked for before concluding that nothing was written.
    if (!wrote && !resume) {
      const landed = await group.client
        .listMilestones(group.repo.path)
        .then((list) => list.some((milestone) => milestone.title === title))
        .catch(() => null);
      if (landed === false) return error;
      if (landed === true) entry.milestoneCreated = true;
    }
    return new SprintStartIncompleteError(
      sprint,
      progress.map((item) => ({ ...item })),
      group.repo,
      error,
    );
  };

  return {
    async previewStart(request) {
      return (await checkStart(request)).preview;
    },

    async start(request) {
      const { preview, tasks, startedOn: resumedOn } = await checkStart(request);
      const refused = startRefusal(preview, request.confirmations ?? []);
      if (refused !== null) return refused;

      const { sprint, team } = preview;
      const resume = request.resume !== undefined;
      // Milestones are read again: `checkStart` read them, but a resume needs the current list,
      // and another start may have created the sprint while the tasks were checked.
      const current = await readAllSprints();
      if (!resume) {
        const started = startedMeanwhile(current.sprints, sprint);
        if (started !== null) {
          return refusal(
            'sprint-started-meanwhile',
            `${started.name} was started by someone else while this start was being checked. Nothing was written.`,
            { sprint: started.number },
          );
        }
      }
      // A resumed start keeps the date the sprint started on, even on a later day.
      const startedOn = resumedOn ?? today();
      const groups = reposToStart(preview.selections, tasks, current.repos, clientOf);
      const progress: MutableRepoProgress[] = groups.map((group) => ({
        repo: group.repo,
        selected: group.items.map(({ task }) => task.issue.number),
        milestoneCreated: false,
        assigned: [],
        commented: [],
        complete: false,
      }));
      const title = sprintMilestoneTitle(sprint, team);
      const warnings: RepoWarning[] = [];
      for (const [index, group] of groups.entries()) {
        const entry = progress[index];
        if (entry === undefined) continue;
        try {
          await startInRepo(group, entry, {
            sprint,
            team,
            startedOn,
            resume,
            milestones: current.milestones,
          });
        } catch (error) {
          const skipped = skippedMilestone(group, error, title);
          if (skipped !== null) {
            taskReads.invalidate(group.repo);
            warnings.push(skipped);
            continue;
          }
          for (const done of groups) taskReads.invalidate(done.repo);
          throw await failedStart(error, group, entry, progress, sprint, title, resume);
        }
        taskReads.invalidate(group.repo);
        taskReads.noteAttached(
          group.repo,
          { sprint, team },
          group.items.map(({ task }) => task.issue.number),
        );
      }
      return {
        ok: true,
        sprint,
        team,
        totalPlannedSp: preview.totalPlannedSp,
        repos: progress.map((item) => ({ ...item })),
        warnings,
      };
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Helpers

/**
 * The number of the sprint the request starts (the next one, or the resumed one), and the errors
 * that prevent the start whatever the selection.
 */
function sprintToStart(
  request: SprintStartPreviewRequest,
  sprints: ClosingSprintsRead,
  active: Sprint | null,
): { sprint: number; errors: SprintStartBlockingError[] } {
  const { team } = sprints;
  const errors: SprintStartBlockingError[] = [];
  const next = (sprints.sprints[0]?.number ?? 0) + 1;
  let sprint: number;
  if (request.resume === undefined) {
    sprint = next;
    if (active !== null) {
      errors.push({
        code: 'active-sprint-exists',
        sprint: active.number,
        message: `${active.name} is active. Close it before starting another sprint.`,
      });
    }
  } else {
    sprint = request.resume;
    // With no active sprint, resuming the next sprint is a plain start: the interrupted start
    // wrote nothing, or KanbAI could not tell.
    const resumable = active === null ? request.resume === next : active.number === request.resume;
    if (!resumable) {
      // Written by hand: `sprintName` throws on a number that is not a sprint number.
      const resumed = `Sprint ${String(request.resume)}${team === null ? '' : ` · ${team}`}`;
      errors.push({
        code: 'resume-mismatch',
        resume: request.resume,
        active: active?.number ?? null,
        message:
          active === null
            ? `There is no active sprint to resume: ${resumed} cannot be continued.`
            : `${active.name} is the active sprint, not ${resumed}.`,
      });
    }
  }
  if (request.selections.length === 0) {
    errors.push({ code: 'empty-selection', message: 'Select at least one task.' });
  }
  return { sprint, errors };
}

/** Sum of the planned SP of the selection: empty, invalid and negative ones count 0. */
function plannedTotal(selections: readonly SelectionCheck[]): StoryPoints {
  return selections.reduce((sum, check) => {
    const planned = check.plannedSp;
    return isFiniteNumber(planned) && planned >= 0 ? sum + planned : sum;
  }, 0);
}

/** The warnings the user must confirm: tasks without planned SP, a capacity deviation. */
function startWarnings(
  selections: readonly SelectionCheck[],
  totalPlannedSp: StoryPoints,
  history: CapacityHistory,
): SprintStartWarning[] {
  const warnings: SprintStartWarning[] = [];
  const withoutSp = selections.filter(
    (check) => check.task !== null && check.plannedSp === null && check.violations.length === 0,
  );
  if (withoutSp.length > 0) {
    warnings.push({
      code: 'tasks-without-story-points',
      tasks: withoutSp.map((check) => check.ref),
      message: `${String(withoutSp.length)} selected ${withoutSp.length === 1 ? 'task has' : 'tasks have'} no planned story points.`,
    });
  }
  const deviation = capacityWarning(totalPlannedSp, history.sprints);
  if (deviation !== null) {
    warnings.push({
      code: 'capacity-deviation',
      plannedSp: totalPlannedSp,
      averageSp: deviation.average,
      deviation: deviation.deviation,
      sprints: history.sprints.map((entry) => entry.sprint),
      message: `${formatStoryPointsOrRaw(totalPlannedSp)} SP planned, ${String(Math.round(deviation.deviation * 100))} % away from the average capacity of ${formatStoryPointsOrRaw(deviation.average)} SP.`,
    });
  }
  return warnings;
}

/**
 * Why the checked start cannot go on: its first blocking error, an invalid selection, or a
 * warning that `confirmations` does not confirm. Null when it can.
 */
function startRefusal(
  preview: SprintStartPreview,
  confirmations: readonly SprintStartWarningCode[],
): SprintStartRefusal | null {
  const [blocking] = preview.errors;
  if (blocking !== undefined) {
    switch (blocking.code) {
      case 'active-sprint-exists':
        return refusal(blocking.code, blocking.message, { sprint: blocking.sprint });
      case 'empty-selection':
        return refusal(blocking.code, blocking.message, {});
      case 'resume-mismatch':
        return refusal(blocking.code, blocking.message, {
          resume: blocking.resume,
          active: blocking.active,
        });
    }
  }
  if (!preview.canStart) {
    const invalid = preview.selections.filter((check) => check.violations.length > 0);
    return refusal(
      'invalid-selection',
      `${String(invalid.length)} selected ${invalid.length === 1 ? 'task cannot' : 'tasks cannot'} be part of the sprint: ${violationList(invalid)}.`,
      { selections: preview.selections },
    );
  }
  const confirmed = new Set(confirmations);
  const unconfirmed = preview.warnings.filter((warning) => !confirmed.has(warning.code));
  if (unconfirmed.length > 0) {
    return refusal(
      'confirmation-required',
      `Confirm before starting: ${unconfirmed.map((warning) => warning.message).join(' ')}`,
      { warnings: unconfirmed },
    );
  }
  return null;
}

/** The sprint someone else started since the checks: an active one, or `sprint` itself. */
function startedMeanwhile(sprints: readonly Sprint[], sprint: number): Sprint | null {
  const [latest] = sprints;
  return (
    activeSprintOf(sprints) ?? (latest !== undefined && latest.number >= sprint ? latest : null)
  );
}

/**
 * The selected tasks that could be read, grouped by repository in the order of the selection,
 * then the other followed repositories (no task, only the milestone) in the order of the
 * configuration.
 */
function reposToStart(
  selections: readonly SelectionCheck[],
  tasks: ReadonlyMap<number, InspectedTask>,
  followed: readonly RepoRef[],
  clientOf: (repo: RepoRef) => ForgeClient,
): RepoGroup[] {
  const groups: RepoGroup[] = [];
  selections.forEach((check, index) => {
    const task = tasks.get(index);
    if (task === undefined) return;
    let group = groups.find((candidate) => sameRepo(candidate.repo, task.repo));
    if (group === undefined) {
      group = { repo: task.repo, client: task.client, items: [] };
      groups.push(group);
    }
    group.items.push({ task, plannedSp: check.plannedSp });
  });
  for (const repo of followed) {
    if (!groups.some((group) => sameRepo(group.repo, repo))) {
      groups.push({ repo, client: clientOf(repo), items: [] });
    }
  }
  return groups;
}

function selectedTask(task: InspectedTask): SelectedTask {
  return {
    title: task.issue.title,
    status: task.facts.status,
    type: task.facts.type,
    team: task.facts.team,
    estimate: task.facts.estimate,
    ready: task.ready,
    milestone: task.issue.milestone,
  };
}

function selectionViolations(
  task: InspectedTask,
  plannedSp: StoryPoints | null,
  otherSprint: string | null,
): SelectionViolation[] {
  const violations: SelectionViolation[] = [];
  const { estimate, type } = task.facts;
  const required = requiresStoryPoints(task.rules, type);
  if (otherSprint !== null) {
    violations.push({
      code: 'in-other-sprint',
      sprint: otherSprint,
      message: `The task is in ${otherSprint}, a sprint of another team that is still open.`,
    });
  }
  if (task.otherTeam !== null) {
    violations.push({
      code: 'other-team',
      team: task.otherTeam,
      message: `The task belongs to the team ${task.otherTeam}.`,
    });
  }
  if (task.reasons.length > 0) {
    violations.push({
      code: 'not-ready',
      reasons: task.reasons,
      message: `Not Ready for work: ${task.reasons.map((reason) => reason.message).join(' ')}`,
    });
  }
  if (estimate === null && required) {
    violations.push({
      code: 'missing-story-points',
      message: 'The task has no estimate, and its type requires story points.',
    });
  }
  if (plannedSp === null) {
    if (required) {
      violations.push({
        code: 'planned-required',
        message: 'Planned story points are required for this type.',
      });
    }
  } else if (!isFiniteNumber(plannedSp) || !canFormatStoryPoints(plannedSp)) {
    violations.push({
      code: 'planned-invalid',
      message: `Planned story points "${String(plannedSp)}" are not a valid number.`,
    });
  } else if (plannedSp < 0) {
    violations.push({
      code: 'planned-negative',
      message: 'Planned story points cannot be negative.',
    });
  } else if (estimate !== null && plannedSp > estimate + SP_TOLERANCE) {
    // A task without estimate may still be planned: nothing caps its planned story points.
    violations.push({
      code: 'planned-above-estimate',
      estimate,
      message: `Planned story points (${formatStoryPointsOrRaw(plannedSp)}) cannot exceed the estimate (${formatStoryPointsOrRaw(estimate)}).`,
    });
  }
  return violations;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * The warning that replaces the failure of `group`, or null when the failure stops the start. Only
 * a repository without selected task (written after every task) whose milestone the forge refuses
 * for good is skipped: failing would fail every resume too. An outage stops the start, so that a
 * resume writes the milestone.
 */
function skippedMilestone(group: RepoGroup, error: unknown, title: string): RepoWarning | null {
  if (group.items.length > 0 || !refusedForGood(error)) return null;
  return {
    repo: group.repo,
    code: 'sprint-milestone-not-created',
    message:
      `The sprint started without its ${title} milestone in ${describeRepo(group.repo)}: ${errorMessage(error)} ` +
      'Once the repository accepts it, adding one of its tasks to the sprint creates the milestone; it can also be created by hand on the forge.',
  };
}

/**
 * The forge refuses the write whatever the retry: no permission (read-only, archived), or the
 * target cannot be found or used (each adapter says why in its message).
 */
function refusedForGood(error: unknown): boolean {
  return error instanceof ForgePermissionError || error instanceof ForgeNotFoundError;
}
