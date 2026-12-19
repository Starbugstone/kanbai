/**
 * Sprint closing: the closing comments and the milestone summaries. The checks of what the user
 * enters are in `sprint-closing-checks.ts`, the check that both copies of the sprint history still
 * agree in `sprint-consistency.ts`. See `docs/forge-conventions.md`, "Sprints" and "Generated
 * comments".
 */
import {
  formatClosingComment,
  formatMilestoneDescription,
  inSprint,
  parseMilestoneDescription,
  type MilestoneSummaryRow,
  type SprintClosingRecord,
  type SprintClosingValues,
  type SprintId,
} from '../domain/sprint-records.js';
import { SP_TOLERANCE } from '../domain/story-points.js';
import { deriveTask } from '../domain/task.js';
import { roundHours } from '../domain/time-tracking.js';
import type { IssueSnapshot, RepoRef, TaskRef } from '../domain/types.js';
import { ForgeError } from '../forge/errors.js';
import type { ForgeClient, ForgeMilestone } from '../forge/forge-client.js';
import { isStoryPointsLabel, nextSprintLabel, storyPointsLabel } from '../domain/labels.js';
import {
  formatEstimateCarriedOverComment,
  parseTaskEventComment,
} from '../domain/sprint-records.js';
import {
  ensureNextSprintLabel,
  ensureStoryPointsLabel,
  LabelCaseConflictError,
  existingLabelName,
} from './labels.js';
import { describeRepo, errorMessage, refusal, sameRepo, withLateIssues } from './common.js';
import {
  checkEntries,
  checkHours,
  closeRefusal,
  closingSp,
  sprintMismatch,
  type ClosingCheck,
  type HoursCheck,
  type NoActiveSprintRefusal,
  type SprintCloseRefusal,
  type SprintClosingEntry,
  type SprintClosingTask,
  type SprintMismatchRefusal,
  type TaskHoursEntry,
} from './sprint-closing-checks.js';
import {
  closingValuesOf,
  findSprintMilestone,
  sprintRecordsOf,
  startValuesOf,
} from './sprint-history.js';
import {
  computeSprintTime,
  readSprintTimeInputs,
  sprintStartOf,
  type SprintTimeInput,
  type SprintTimeTask,
} from './sprint-time.js';
import {
  sprintMilestoneTitle,
  type Sprint,
  type SprintContext,
  type SprintWarning,
} from './sprint-model.js';
import type { TaskReadService } from './tasks-read.js';

// ---------------------------------------------------------------------------------------------
// Carry-over

/**
 * After the closing comment of a task that is still open and not Done, its estimate becomes its
 * Remaining SP. The `KanbAI · Estimate carried over` comment goes first: it marks the
 * carry-over as begun. Then the `sp:*` label is replaced (created when the repository
 * lacks it). A resumed closing that finds the comment of this sprint only writes a label still
 * missing, and nothing once the estimate changed since the comment (someone re-estimated by
 * hand). Nothing is written when the estimate is already the Remaining SP. True when a label was
 * written. `issue` is the open issue, read after its closing comment. `onIssueWrite` is called
 * after the comment and after the removal of old labels, so that a carry-over cut short by a
 * later failure is still reported.
 */
async function carryRemaining(
  client: ForgeClient,
  repoPath: string,
  sprint: number,
  team: string | null,
  task: SprintClosingTask,
  issue: IssueSnapshot,
  values: SprintClosingValues,
  onIssueWrite: () => void,
): Promise<boolean> {
  if (!(values.remainingSp > SP_TOLERANCE)) return false;
  const wanted = storyPointsLabel(values.remainingSp);
  const stale = issue.labels.filter((name) => isStoryPointsLabel(name) && name !== wanted);
  const missing = !issue.labels.includes(wanted);
  if (stale.length === 0 && !missing) return false;

  const comments = await client.listComments(repoPath, task.ref.number);
  const begun = comments.find((comment) => {
    const record = parseTaskEventComment(comment.body);
    return record?.kind === 'estimate-carried-over' && inSprint(record, sprint, team);
  });
  if (begun !== undefined) {
    // A resumed closing: the estimate changed by hand since the comment wins.
    const since = Date.parse(begun.createdAt);
    const events = await client.listLabelEvents(repoPath, task.ref.number);
    // Our own removal of the old label is no change; another estimate added, or ours removed, is.
    const changed = events.some(
      (event) =>
        isStoryPointsLabel(event.label) &&
        Date.parse(event.createdAt) >= since &&
        (event.action === 'added') !== (event.label === wanted),
    );
    if (changed) return false;
  } else {
    await client.createComment(
      repoPath,
      task.ref.number,
      formatEstimateCarriedOverComment({
        sprint,
        team,
        estimate: values.remainingSp,
        previous: deriveTask(issue, []).estimate,
      }),
    );
    onIssueWrite();
  }
  const label = await ensureStoryPointsLabel(client, repoPath, values.remainingSp);
  if (stale.length > 0) {
    await client.removeLabels(repoPath, task.ref.number, stale);
    onIssueWrite();
  }
  if (missing) await client.addLabels(repoPath, task.ref.number, [label]);
  return true;
}

/** Whether a task ends the sprint unfinished: neither Done nor Abandoned. */
function unfinished(values: SprintClosingValues): boolean {
  return values.statusAtEnd !== 'done' && values.statusAtEnd !== 'abandoned';
}

/**
 * After the closing comment of a task that is still open and not Done, it is queued for the next
 * sprint: the next sprint label of the team is added. `labelReady` makes sure the repository has
 * the label, once per repository, and is false when GitHub has it under another case
 * (`Next-Sprint`, which `prepareClosing` warns about): the closing then goes on without queueing.
 * True when the label was added; nothing is written when the task already has it.
 */
async function queueForNextSprint(
  client: ForgeClient,
  repoPath: string,
  team: string | null,
  issue: IssueSnapshot,
  labelReady: () => Promise<boolean>,
): Promise<boolean> {
  const label = nextSprintLabel(team);
  if (issue.labels.includes(label)) return false;
  if (!(await labelReady())) return false;
  await client.addLabels(repoPath, issue.number, [label]);
  return true;
}

/**
 * The next sprint label as a repository has it under another case on GitHub (`Next-Sprint`),
 * null when it has the exact label or none.
 */
async function nextSprintLabelConflict(
  client: ForgeClient,
  repoPath: string,
  team: string | null,
): Promise<string | null> {
  const label = nextSprintLabel(team);
  const existing = await existingLabelName(client, repoPath, label);
  return existing === label ? null : existing;
}

/** The closing comment of a task, from its entry and the hours spent on it. */
export function closingRecord(
  sprint: SprintId,
  task: SprintClosingTask,
  entry: SprintClosingEntry,
  trackedHours: number,
): SprintClosingRecord {
  const { doneSp, remainingSp, revisedTotal } = closingSp(task, entry);
  const comment = entry.comment?.trim() ?? '';
  return {
    kind: 'closing',
    sprint: sprint.sprint,
    team: sprint.team,
    statusAtStart: task.statusAtStart,
    statusAtEnd: task.status,
    estimatedSpAtStart: task.estimateAtStart,
    plannedSp: task.plannedSp,
    doneSp,
    remainingSp,
    revisedTotal,
    trackedHours,
    comment: comment === '' ? null : comment,
  };
}

// ---------------------------------------------------------------------------------------------
// Types

/** Working hours tracked during the sprint, up to now, for the closing to confirm or correct. */
export interface SprintClosingTime {
  /** Every task of the sprint, tracked or not, in closing order. */
  readonly tasks: readonly SprintTimeTask[];
}

export interface SprintClosingPreparation {
  readonly ok: true;
  readonly sprint: number;
  /** Team of the sprint: the user's, null when they have none. */
  readonly team: string | null;
  readonly startedOn: string | null;
  /** In configuration order of the repositories, then by issue number. */
  readonly tasks: readonly SprintClosingTask[];
  readonly time: SprintClosingTime;
  readonly warnings: readonly SprintWarning[];
}

export type PrepareClosingResult = SprintClosingPreparation | NoActiveSprintRefusal;

export interface SprintCloseRequest {
  readonly entries: readonly SprintClosingEntry[];
  /**
   * Hours spent on tasks of the sprint, replacing the hours tracked. A task without entry keeps
   * the hours tracked.
   */
  readonly hours?: readonly TaskHoursEntry[];
  /** The sprint the entries were made for. Refused when another sprint is active. */
  readonly sprint?: number;
  /**
   * Closes even though tasks have a sprint comment that cannot be read (`corruptedRecords`):
   * their start values are then unknown and written as Not planned. Without it, such tasks are
   * refused with `corrupted-records`, so that the user repairs the comment on the forge first.
   */
  readonly acceptCorruptedRecords?: true;
}

/** The checks of a closing request, without writing anything. */
export interface SprintClosingValidation {
  readonly ok: true;
  readonly sprint: number;
  /** Entries for tasks outside the sprint first, then every sprint task in closing order. */
  readonly checks: readonly ClosingCheck[];
  /** One per hours entry, in request order. */
  readonly hoursChecks: readonly HoursCheck[];
  /** No check has a violation: `close` succeeds with these entries. */
  readonly canClose: boolean;
}

export type ValidateClosingResult =
  SprintClosingValidation | NoActiveSprintRefusal | SprintMismatchRefusal;

/** What the closing wrote in one repository. */
export interface RepoCloseProgress {
  readonly repo: RepoRef;
  /** Issues that got their closing comment from this call. */
  readonly commented: readonly number[];
  /** Open issues not Done whose estimate became their Remaining SP in this call. */
  readonly reestimated: readonly number[];
  /**
   * Open issues not Done whose carry-over this call began (comment posted or old `sp:*` label
   * removed) without finishing it. Close again to finish.
   */
  readonly partlyReestimated: readonly number[];
  /** Open issues not Done queued for the next sprint by this call (next sprint label added). */
  readonly carriedOver: readonly number[];
  /** The milestone got its summary, due date and closed state. */
  readonly milestoneClosed: boolean;
  readonly complete: boolean;
}

export type SprintCloseResult =
  | {
      readonly ok: true;
      readonly sprint: number;
      readonly closedOn: string;
      readonly repos: readonly RepoCloseProgress[];
    }
  | SprintCloseRefusal;

/** Whether the closing wrote anything in this repository. */
function wroteIn(entry: RepoCloseProgress): boolean {
  return (
    entry.milestoneClosed ||
    entry.commented.length > 0 ||
    entry.reestimated.length > 0 ||
    entry.partlyReestimated.length > 0 ||
    entry.carriedOver.length > 0
  );
}

/**
 * The closing stopped on a forge error. What was written stays; `progress` tells what. Close
 * again: closing comments already posted are kept and the rest is written.
 */
export class SprintCloseIncompleteError extends ForgeError {
  override readonly name: string = 'SprintCloseIncompleteError';
  readonly sprint: number;
  readonly progress: readonly RepoCloseProgress[];

  constructor(
    sprint: number,
    progress: readonly RepoCloseProgress[],
    failedRepo: RepoRef,
    cause: unknown,
  ) {
    const reason = errorMessage(cause);
    const done = progress.filter(wroteIn).map((entry) => {
      const parts = [`${String(entry.commented.length)} commented`];
      if (entry.reestimated.length > 0) {
        parts.push(`${String(entry.reestimated.length)} re-estimated`);
      }
      if (entry.partlyReestimated.length > 0) {
        parts.push(`${String(entry.partlyReestimated.length)} partly re-estimated`);
      }
      if (entry.carriedOver.length > 0) {
        parts.push(`${String(entry.carriedOver.length)} carried over to the next sprint`);
      }
      if (entry.milestoneClosed) parts.push('milestone closed');
      return `${describeRepo(entry.repo)}: ${parts.join(', ')}`;
    });
    super(
      `Sprint ${String(sprint)} was only partly closed: ${describeRepo(failedRepo)} failed (${reason}). ` +
        `Done so far: ${done.length === 0 ? 'nothing' : done.join('; ')}. ` +
        'Nothing was rolled back. Close again to finish: closing comments already posted are kept.',
      cause instanceof ForgeError
        ? { forge: cause.forge, host: cause.host, status: cause.status, cause }
        : { forge: failedRepo.forge, host: failedRepo.host, status: null, cause },
    );
    this.sprint = sprint;
    this.progress = progress;
  }
}

// ---------------------------------------------------------------------------------------------
// Service part

export interface SprintClosingContext extends SprintContext {
  /**
   * The issues KanbAI just attached to a sprint milestone, which the forge may not list yet, and
   * the cached reads of a repository, dropped after a write.
   */
  readonly taskReads: Pick<TaskReadService, 'attachedLately' | 'invalidate'>;
}

export interface SprintClosing {
  prepareClosing(): Promise<PrepareClosingResult>;
  /** The checks `close` makes on `request`, with the revised totals. Writes nothing. */
  validateClosing(request: SprintCloseRequest): Promise<ValidateClosingResult>;
  close(request: SprintCloseRequest): Promise<SprintCloseResult>;
}

interface Prepared {
  readonly sprint: Sprint;
  readonly warnings: readonly SprintWarning[];
  readonly milestones: ReadonlyMap<string, readonly ForgeMilestone[]>;
  readonly tasks: readonly SprintClosingTask[];
  readonly timeInputs: readonly SprintTimeInput[];
}

export function createSprintClosing(context: SprintClosingContext): SprintClosing {
  const { clientOf, limit } = context;

  const prepare = async (): Promise<Prepared | null> => {
    const read = await context.readAllSprints();
    const sprint = read.sprints.find((candidate) => candidate.state !== 'closed');
    if (sprint === undefined) return null;
    const title = sprintMilestoneTitle(sprint.number, sprint.team);
    const perRepo = await Promise.all(
      sprint.repos.map(async ({ repo }) => {
        const client = clientOf(repo);
        const listed = await client.listIssuesByMilestone(repo.path, title);
        const hinted = context.taskReads.attachedLately(repo, {
          sprint: sprint.number,
          team: sprint.team,
        });
        const issues = await withLateIssues(
          client,
          repo.path,
          listed,
          hinted,
          limit,
          (issue) => issue.milestone === title,
        );
        return readSprintTimeInputs(client, repo, issues, limit);
      }),
    );
    const timeInputs = perRepo.flat();
    return {
      sprint,
      warnings: read.warnings,
      milestones: read.milestones,
      tasks: timeInputs.map((input) =>
        closingTask(input, { sprint: sprint.number, team: sprint.team }),
      ),
      timeInputs,
    };
  };

  const prepareTime = async ({
    sprint,
    milestones,
    tasks,
    timeInputs: inputs,
  }: Prepared): Promise<SprintTimeTask[]> => {
    const confirmedHours = new Map(tasks.map((task) => [task.ref, task.closing?.trackedHours]));
    const confirmedTime = sprint.repos.flatMap(({ repo, state }) => {
      if (state !== 'closed') return [];
      const milestone = findSprintMilestone(milestones, repo, sprint.number, sprint.team);
      if (milestone === undefined) return [];
      const time = parseMilestoneDescription(milestone.description).time;
      return time?.kind === 'time' && inSprint(time, sprint.number, sprint.team)
        ? [{ repo, tasks: time.tasks }]
        : [];
    });
    const timeIn = (repo: RepoRef) => confirmedTime.find((item) => sameRepo(item.repo, repo));
    const liveTime = await computeSprintTime(
      sprint.number,
      sprint.team,
      inputs.filter(
        ({ ref }) => timeIn(ref.repo) === undefined && confirmedHours.get(ref) === undefined,
      ),
      sprintStartOf(inputs, sprint.number, sprint.team, sprint.startedOn, context.timeZone),
      { clientOf, limit, now: context.now(), timeZone: context.timeZone },
    );
    const liveByRef = new Map(liveTime.map((item) => [item.ref, item]));
    return inputs.map(({ ref, issue }) => {
      const live = liveByRef.get(ref);
      if (live !== undefined) return live;
      const saved = timeIn(ref.repo)?.tasks.find((item) => item.issue === ref.number);
      const facts = deriveTask(issue, []);
      return {
        ref,
        title: issue.title,
        type: saved === undefined ? facts.type : saved.type,
        assignee: saved === undefined ? (facts.assignee?.login ?? null) : saved.assignee,
        trackedHours: confirmedHours.get(ref) ?? saved?.trackedHours ?? 0,
      };
    });
  };

  /** A warning per repository whose next sprint label GitHub has under another case. */
  const labelWarnings = async (prepared: Prepared): Promise<SprintWarning[]> => {
    const { sprint } = prepared;
    const label = nextSprintLabel(sprint.team);
    const found = await Promise.all(
      sprint.repos.map(async ({ repo }) => ({
        repo,
        existing: await nextSprintLabelConflict(clientOf(repo), repo.path, sprint.team),
      })),
    );
    return found.flatMap(({ repo, existing }) =>
      existing === null
        ? []
        : [
            {
              code: 'next-sprint-label-conflict' as const,
              repo,
              label,
              existing,
              message: `${describeRepo(repo)} has the label "${existing}" instead of "${label}": the closing cannot queue its unfinished tasks for the next sprint. Rename the label on the forge first.`,
            },
          ],
    );
  };

  /**
   * Writes the closing in one repository: the closing comments still missing, the carry-over of
   * the Remaining SP and to the next sprint, then the milestone summary, due date and closed state.
   */
  const closeInRepo = async (
    entry: MutableRepoCloseProgress,
    prepared: Prepared,
    entryOf: ReadonlyMap<SprintClosingTask, SprintClosingEntry>,
    hoursByRef: ReadonlyMap<TaskRef, number>,
    timeTasks: readonly SprintTimeTask[],
    closedOn: string,
  ): Promise<void> => {
    const { sprint } = prepared;
    const { repo } = entry;
    const client = clientOf(repo);
    const tasks = prepared.tasks.filter((task) => sameRepo(task.ref.repo, repo));
    const rows: MilestoneSummaryRow[] = [];
    let labelReady: Promise<boolean> | undefined;
    const nextLabelReady = (): Promise<boolean> =>
      (labelReady ??= ensureNextSprintLabel(client, repo.path, sprint.team).then(
        () => true,
        (error: unknown) => {
          if (error instanceof LabelCaseConflictError) return false;
          throw error;
        },
      ));
    for (const task of tasks) {
      let values: SprintClosingValues;
      if (task.closing !== null) {
        values = task.closing;
      } else {
        const given = entryOf.get(task);
        if (given === undefined) continue; // Unreachable: checked by `close`.
        const record = closingRecord(
          { sprint: sprint.number, team: sprint.team },
          task,
          given,
          hoursByRef.get(task.ref) ?? 0,
        );
        await client.createComment(repo.path, task.ref.number, formatClosingComment(record));
        entry.commented.push(task.ref.number);
        values = record;
      }
      const issue = unfinished(values) ? await client.getIssue(repo.path, task.ref.number) : null;
      if (issue?.state === 'open') {
        if (
          await carryRemaining(
            client,
            repo.path,
            sprint.number,
            sprint.team,
            task,
            issue,
            values,
            () => {
              // Left there when a later write of the carry-over fails.
              if (!entry.partlyReestimated.includes(task.ref.number)) {
                entry.partlyReestimated.push(task.ref.number);
              }
            },
          )
        ) {
          entry.partlyReestimated = entry.partlyReestimated.filter(
            (number) => number !== task.ref.number,
          );
          entry.reestimated.push(task.ref.number);
        }
        if (await queueForNextSprint(client, repo.path, sprint.team, issue, nextLabelReady)) {
          entry.carriedOver.push(task.ref.number);
        }
      }
      rows.push({
        issue: task.ref.number,
        title: task.title,
        planned: values.statusAtStart !== 'not-planned',
        ...closingValuesOf(values),
      });
    }
    const milestone = findSprintMilestone(prepared.milestones, repo, sprint.number, sprint.team);
    const description = formatMilestoneDescription({
      startedOn:
        (milestone === undefined
          ? undefined
          : (parseMilestoneDescription(milestone.description).startedOn ?? milestone.startDate)) ??
        sprint.startedOn,
      closedOn,
      summary: { sprint: sprint.number, team: sprint.team, rows },
      time: {
        sprint: sprint.number,
        team: sprint.team,
        tasks: timeTasks
          .filter((task) => sameRepo(task.ref.repo, repo))
          .map((task) => ({
            issue: task.ref.number,
            type: task.type,
            assignee: task.assignee,
            trackedHours: hoursByRef.get(task.ref) ?? 0,
          }))
          .filter((task) => task.trackedHours > 0),
      },
    });
    await client.updateMilestone(repo.path, sprint.name, {
      description,
      dueDate: closedOn,
      state: 'closed',
    });
    entry.milestoneClosed = true;
    entry.complete = true;
  };

  return {
    async prepareClosing() {
      const prepared = await prepare();
      if (prepared === null) return noActiveSprint();
      return {
        ok: true,
        sprint: prepared.sprint.number,
        team: prepared.sprint.team,
        startedOn: prepared.sprint.startedOn,
        tasks: prepared.tasks,
        time: { tasks: await prepareTime(prepared) },
        warnings: [...prepared.warnings, ...(await labelWarnings(prepared))],
      };
    },

    async validateClosing(request) {
      const prepared = await prepare();
      if (prepared === null) return noActiveSprint();
      const checked = checkRequest(prepared, request);
      if (!checked.ok) return checked;
      const { checks, hoursChecks } = checked;
      return {
        ok: true,
        sprint: prepared.sprint.number,
        checks,
        hoursChecks,
        canClose:
          checks.every((check) => check.violations.length === 0) &&
          hoursChecks.every((check) => check.violations.length === 0),
      };
    },

    async close(request) {
      const prepared = await prepare();
      if (prepared === null) return noActiveSprint();
      const { sprint } = prepared;
      const checked = checkRequest(prepared, request);
      if (!checked.ok) return checked;
      const { checks, hoursChecks } = checked;
      const refused = closeRefusal(checks, hoursChecks);
      if (refused !== null) return refused;

      const timeTasks = await prepareTime(prepared);
      const hoursByRef = closingHours(prepared.tasks, hoursChecks, timeTasks);
      const entryOf = entriesByTask(prepared.tasks, checks);
      const closedOn = closingDate(prepared) ?? context.today();

      const progress: MutableRepoCloseProgress[] = sprint.repos.map(({ repo }) => ({
        repo,
        commented: [],
        reestimated: [],
        partlyReestimated: [],
        carriedOver: [],
        milestoneClosed: false,
        complete: false,
      }));
      for (const entry of progress) {
        try {
          await closeInRepo(entry, prepared, entryOf, hoursByRef, timeTasks, closedOn);
        } catch (error) {
          for (const item of progress) context.taskReads.invalidate(item.repo);
          if (!progress.some(wroteIn)) throw error;
          throw new SprintCloseIncompleteError(
            sprint.number,
            progress.map(copyProgress),
            entry.repo,
            error,
          );
        }
        context.taskReads.invalidate(entry.repo);
      }
      return {
        ok: true,
        sprint: sprint.number,
        closedOn,
        repos: progress.map(copyProgress),
      };
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Helpers

/** `RepoCloseProgress`, filled while the closing writes. */
interface MutableRepoCloseProgress {
  repo: RepoRef;
  commented: number[];
  reestimated: number[];
  partlyReestimated: number[];
  carriedOver: number[];
  milestoneClosed: boolean;
  complete: boolean;
}

/**
 * The checks of `request` against the prepared sprint: refused when the entries were made for
 * another sprint, else the checks of the entries and of the hours.
 */
function checkRequest(
  prepared: Prepared,
  request: SprintCloseRequest,
):
  | { readonly ok: true; readonly checks: ClosingCheck[]; readonly hoursChecks: HoursCheck[] }
  | SprintMismatchRefusal {
  const mismatch = sprintMismatch(prepared.sprint.number, request.sprint);
  if (mismatch !== null) return mismatch;
  return {
    ok: true,
    checks: checkEntries(prepared.tasks, request.entries, request.acceptCorruptedRecords === true),
    hoursChecks: checkHours(prepared.tasks, request.hours ?? []),
  };
}

function copyProgress(item: MutableRepoCloseProgress): RepoCloseProgress {
  return {
    ...item,
    commented: [...item.commented],
    reestimated: [...item.reestimated],
    partlyReestimated: [...item.partlyReestimated],
    carriedOver: [...item.carriedOver],
  };
}

/**
 * The hours the closing writes for each task: those of a closing comment already posted, else
 * those the user entered, else the tracked ones.
 */
function closingHours(
  tasks: readonly SprintClosingTask[],
  hoursChecks: readonly HoursCheck[],
  timeTasks: readonly SprintTimeTask[],
): Map<TaskRef, number> {
  const hoursOverrides = new Map(hoursChecks.map((check) => [check.ref, roundHours(check.hours)]));
  const savedHours = new Map(tasks.map((task) => [task.ref, task.closing?.trackedHours]));
  return new Map(
    timeTasks.map((task) => [
      task.ref,
      savedHours.get(task.ref) ?? hoursOverrides.get(task.ref) ?? task.trackedHours,
    ]),
  );
}

/** The entry the user gave for each task, as `checkEntries` read it. */
function entriesByTask(
  tasks: readonly SprintClosingTask[],
  checks: readonly ClosingCheck[],
): Map<SprintClosingTask, SprintClosingEntry> {
  const entryOf = new Map<SprintClosingTask, SprintClosingEntry>();
  for (const check of checks) {
    const task = tasks.find((candidate) => candidate.ref === check.ref);
    if (task !== undefined && check.entry !== null) entryOf.set(task, check.entry);
  }
  return entryOf;
}

/**
 * The date the first milestone of the sprint was closed on, undefined when none is: a closing
 * resumed on a later day keeps it.
 */
function closingDate({ sprint, milestones }: Prepared): string | undefined {
  return sprint.repos
    .flatMap(({ repo }) => {
      const milestone = findSprintMilestone(milestones, repo, sprint.number, sprint.team);
      if (milestone?.state !== 'closed') return [];
      const date = parseMilestoneDescription(milestone.description).closedOn;
      return date === undefined ? [] : [date];
    })
    .sort()[0];
}

/** A task of the sprint as the closing form shows it. Keeps the `ref` of its time input. */
function closingTask(
  { ref, issue, comments }: SprintTimeInput,
  sprint: SprintId,
): SprintClosingTask {
  const facts = deriveTask(issue, []);
  const records = sprintRecordsOf(comments, sprint.sprint, sprint.team);
  const values = startValuesOf(records, facts.estimate);
  return {
    ref,
    title: issue.title,
    webUrl: issue.webUrl,
    assignee: facts.assignee?.login ?? null,
    status: facts.status,
    estimate: facts.estimate,
    estimateAtStart: values.estimateAtStart,
    plannedSp: values.plannedSp,
    planned: values.planned,
    statusAtStart: values.statusAtStart,
    closing: records.closing,
    corruptedRecords: records.startCorrupted,
  };
}

function noActiveSprint(): NoActiveSprintRefusal {
  return refusal('no-active-sprint', 'There is no active sprint to close.', {});
}
