/**
 * Numbers read back from the sprint history: the capacity of the last closed sprints, the
 * capacity warning of a sprint start, the expected status of a task and the meeting report. See
 * `docs/forge-conventions.md`, "Capacity, expected status, meeting report".
 */
import {
  inSprint,
  parseMilestoneDescription,
  parseTaskEventComment,
  type MilestoneSummaryRow,
  type SprintClosingValues,
} from '../domain/sprint-records.js';
import type { SprintTaskStatus } from '../domain/status.js';
import { SP_TOLERANCE } from '../domain/story-points.js';
import { deriveTask, sameLogin } from '../domain/task.js';
import { localDate } from '../domain/time-tracking.js';
import type { IssueSnapshot, RepoRef, Status, StoryPoints, TaskRef } from '../domain/types.js';
import { ForgeNotFoundError } from '../forge/errors.js';
import type { ForgeComment } from '../forge/forge-client.js';
import { describeRepo, errorMessage, sameRepo, type RepoWarning } from './common.js';
import {
  closingValuesOf,
  findSprintMilestone,
  sprintRecordsOf,
  startValuesOf,
  type TaskSprintRecords,
} from './sprint-history.js';
import {
  findSprint,
  sprintMilestoneTitle,
  type ClosingSprintsRead,
  type SprintContext,
  type SprintNotFoundRefusal,
  type Sprint,
  type SprintRepo,
  type SprintState,
  type SprintWarning,
} from './sprint-model.js';

/** Closed sprints the capacity history covers. */
export const CAPACITY_HISTORY_LENGTH = 4;

/** Relative deviation from the average capacity above which starting a sprint needs a confirmation. */
export const CAPACITY_DEVIATION_THRESHOLD = 0.1;

// ---------------------------------------------------------------------------------------------
// Pure rules

/** Capacity of one closed sprint, summed across every followed repository. */
export interface CapacitySprint {
  readonly sprint: number;
  /** Closing date of the sprint, null when unknown. */
  readonly closedOn: string | null;
  /** Sum of the Done SP of the planned tasks. This is the capacity. */
  readonly plannedDoneSp: StoryPoints;
  /** Sum of the Done SP of the Not planned tasks, shown apart. */
  readonly notPlannedDoneSp: StoryPoints;
}

/** Average capacity and how far the planned total is from it. */
export interface CapacityWarning {
  /** Mean of the `plannedDoneSp` of the history. */
  readonly average: StoryPoints;
  /** `abs(planned - average) / average`, above `CAPACITY_DEVIATION_THRESHOLD`. */
  readonly deviation: number;
}

/**
 * Whether `planned` story points deviate from the average capacity of `history` by strictly
 * more than 10 %. Null when the history is empty, when its average is 0, or when the deviation
 * is 10 % or less (with a tolerance of 1e-9, so that float noise never warns). Pure.
 */
export function capacityWarning(
  planned: StoryPoints,
  history: readonly Pick<CapacitySprint, 'plannedDoneSp'>[],
): CapacityWarning | null {
  if (history.length === 0) return null;
  const average = history.reduce((sum, sprint) => sum + sprint.plannedDoneSp, 0) / history.length;
  if (Math.abs(average) <= SP_TOLERANCE) return null;
  const deviation = Math.abs(planned - average) / average;
  return deviation > CAPACITY_DEVIATION_THRESHOLD + SP_TOLERANCE ? { average, deviation } : null;
}

/** What the expected status of a task is computed from. */
export interface ExpectedStatusInput {
  /** False for a Not planned task. */
  readonly planned: boolean;
  /** Null when empty. */
  readonly plannedSp: StoryPoints | null;
  /** Null when empty. */
  readonly estimateAtStart: StoryPoints | null;
}

/** Status a task was expected to reach by the end of the sprint. */
export type ExpectedStatus = Extract<SprintTaskStatus, 'not-planned' | 'in-progress' | 'done'>;

/**
 * Expected status of a task at the end of the sprint: `not-planned` for a Not planned task;
 * `in-progress` when the planned SP are below the estimate at start (tolerance 1e-9) or when both
 * are empty; `done` otherwise, including when only one of them is empty. A block never changes
 * it. Pure.
 */
export function expectedStatus(input: ExpectedStatusInput): ExpectedStatus {
  if (!input.planned) return 'not-planned';
  const { plannedSp, estimateAtStart } = input;
  if (plannedSp === null && estimateAtStart === null) return 'in-progress';
  if (
    plannedSp !== null &&
    estimateAtStart !== null &&
    plannedSp < estimateAtStart - SP_TOLERANCE
  ) {
    return 'in-progress';
  }
  return 'done';
}

// ---------------------------------------------------------------------------------------------
// Types

/** Something about the sprint history KanbAI warns about, without refusing to show it. */
export type ReportWarning =
  | {
      /**
       * The closing comment of a task is missing or cannot be read: its values come from the
       * milestone summary.
       */
      readonly code: 'summary-fallback';
      readonly sprint: number;
      readonly task: TaskRef;
      readonly reason: 'missing-comment' | 'corrupted-comment';
      readonly message: string;
    }
  | {
      /** A task of a closed milestone has neither a readable closing comment nor a summary row. */
      readonly code: 'missing-closing';
      readonly sprint: number;
      readonly task: TaskRef;
      readonly message: string;
    }
  | {
      /** A start or added comment of the task cannot be read: it shows as Not planned. */
      readonly code: 'corrupted-records';
      readonly sprint: number;
      readonly task: TaskRef;
      readonly message: string;
    }
  | {
      /** A closed milestone has no KanbAI summary, or one that cannot be read. */
      readonly code: 'missing-summary' | 'corrupted-summary';
      readonly sprint: number;
      readonly repo: RepoRef;
      readonly message: string;
    };

export type ReportWarningCode = ReportWarning['code'];

export interface CapacityHistory {
  /** The last closed sprints, at most `CAPACITY_HISTORY_LENGTH`, most recent first. */
  readonly sprints: readonly CapacitySprint[];
  readonly warnings: readonly ReportWarning[];
}

/** A comment of the meeting report. */
export interface RelevantComment {
  /** Block reason posted during the sprint, closing comment, or abandon reason. */
  readonly kind: 'blocked' | 'closing' | 'abandoned';
  readonly text: string;
  /** Time of the forge comment, null when the text comes from somewhere else. */
  readonly createdAt: string | null;
}

/** One task of the meeting report. Never the Definition of Done. */
export interface MeetingReportRow {
  readonly ref: TaskRef;
  readonly title: string;
  /** Null when the issue could not be read (it left the milestone and is gone). */
  readonly webUrl: string | null;
  readonly type: string | null;
  /** Login of the assignee, null when there is none. */
  readonly assignee: string | null;
  readonly planned: boolean;
  readonly statusAtStart: SprintTaskStatus;
  /** Null while the sprint is not closed for the task. */
  readonly statusAtEnd: Status | null;
  readonly expectedStatus: ExpectedStatus;
  readonly estimatedSpAtStart: StoryPoints | null;
  readonly plannedSp: StoryPoints | null;
  /** Null while the sprint is not closed for the task. */
  readonly doneSp: StoryPoints | null;
  readonly remainingSp: StoryPoints | null;
  readonly revisedTotal: StoryPoints | null;
  /** Oldest first: block reasons, then the abandon reason, then the closing comment. */
  readonly comments: readonly RelevantComment[];
}

/** Filters of the meeting report. A filter left out keeps every row. */
export interface MeetingReportFilters {
  readonly repo?: RepoRef;
  /** Type key; null keeps the tasks without type. */
  readonly type?: string | null;
  /** Login; null keeps the unassigned tasks. */
  readonly assignee?: string | null;
  /**
   * Status at end. For a task whose sprint is not closed yet, compared with its current status,
   * which is what the closing will write.
   */
  readonly statusAtEnd?: Status;
}

export type MeetingReportResult =
  | {
      readonly ok: true;
      readonly sprint: number;
      /** Team of the sprint: the user's, null when they have none. */
      readonly team: string | null;
      readonly state: SprintState;
      readonly startedOn: string | null;
      readonly closedOn: string | null;
      /** In configuration order of the repositories, then by issue number. */
      readonly rows: readonly MeetingReportRow[];
      /** Story points totals of `rows`, the filters applied. */
      readonly totals: SprintTotals;
      readonly warnings: readonly ReportWarning[];
      readonly sprintWarnings: readonly SprintWarning[];
      /** Repositories that could not be read. Their rows are missing. */
      readonly repoWarnings: readonly RepoWarning[];
    }
  | SprintNotFoundRefusal;

/** Story points totals of a sprint, summed over its meeting report rows. */
export interface SprintTotals {
  /** Planned SP of the planned tasks. */
  readonly plannedSp: StoryPoints;
  /** Done SP of every task, null while no task has its closing values. */
  readonly doneSp: StoryPoints | null;
  /** The part of `doneSp` done on Not planned tasks. */
  readonly notPlannedDoneSp: StoryPoints;
}

/** A sprint of `listSprintsWithTotals`. */
export interface SprintWithTotals extends Sprint {
  /** Null when a repository of the sprint could not be read (see `repoWarnings`). */
  readonly totals: SprintTotals | null;
}

export interface SprintsWithTotalsResult {
  /** Highest number first, as `SprintService.listSprints` gives them. */
  readonly sprints: readonly SprintWithTotals[];
  readonly warnings: readonly SprintWarning[];
  /** Repositories that could not be read: their sprints or totals are missing. */
  readonly repoWarnings: readonly RepoWarning[];
}

/** Totals of meeting report rows, the float noise rounded away. */
export function sprintTotals(
  rows: readonly Pick<MeetingReportRow, 'planned' | 'plannedSp' | 'doneSp'>[],
): SprintTotals {
  let plannedSp = 0;
  let doneSp: number | null = null;
  let notPlannedDoneSp = 0;
  for (const row of rows) {
    if (row.planned && row.plannedSp !== null) plannedSp += row.plannedSp;
    if (row.doneSp !== null) {
      doneSp = (doneSp ?? 0) + row.doneSp;
      if (!row.planned) notPlannedDoneSp += row.doneSp;
    }
  }
  return {
    plannedSp: roundSp(plannedSp),
    doneSp: doneSp === null ? null : roundSp(doneSp),
    notPlannedDoneSp: roundSp(notPlannedDoneSp),
  };
}

// ---------------------------------------------------------------------------------------------
// Service part

export type SprintReportsContext = Pick<
  SprintContext,
  'readSprints' | 'readAllSprints' | 'clientOf' | 'limit' | 'timeZone'
>;

export interface SprintReports {
  /**
   * Capacity of the last 4 closed sprints (fewer when fewer exist), read from the closing
   * comments, falling back to the milestone summary with a warning. Throws on forge errors, since
   * a partial capacity would be wrong.
   */
  capacityHistory(): Promise<CapacityHistory>;
  /** The meeting report of sprint `sprint`, active or closed, with `filters` applied. */
  meetingReport(sprint: number, filters?: MeetingReportFilters): Promise<MeetingReportResult>;
  /**
   * Every sprint (`SprintService.listSprints`) with the story points totals of its meeting
   * report. Reads the sprint comments of every task of every sprint: the cost grows with the
   * history. Unreadable repositories are warnings.
   */
  listSprintsWithTotals(): Promise<SprintsWithTotalsResult>;
}

/** What the comments and the summary say about one task of one sprint. */
interface SprintTaskRead {
  readonly ref: TaskRef;
  /** Null when the issue is no longer attached to the milestone and was not fetched. */
  readonly issue: IssueSnapshot | null;
  readonly comments: readonly ForgeComment[];
  /** The sprint comments of the sprint. */
  readonly records: TaskSprintRecords;
  /** Closing values: the comment's, else the summary row's. */
  readonly closing: (SprintClosingValues & { readonly comment: string | null }) | null;
  readonly closingCommentAt: string | null;
  readonly row: MilestoneSummaryRow | null;
}

interface SprintRepoRead {
  readonly tasks: readonly SprintTaskRead[];
  readonly warnings: readonly ReportWarning[];
}

export function createSprintReports(context: SprintReportsContext): SprintReports {
  const { clientOf, limit } = context;

  /**
   * Reads the tasks of the `Sprint <N>` milestone of one repository: the issues attached to it
   * plus the issues of its summary rows. With `fetchMissing`, an issue of the summary that left
   * the milestone is fetched by number.
   */
  const readSprintRepo = async (
    milestones: ClosingSprintsRead['milestones'],
    { number: sprint, team }: Sprint,
    repo: RepoRef,
    fetchMissing: boolean,
  ): Promise<SprintRepoRead> => {
    const milestone = findSprintMilestone(milestones, repo, sprint, team);
    const client = clientOf(repo);
    const title = sprintMilestoneTitle(sprint, team);
    const warnings: ReportWarning[] = [];
    const closed = milestone?.state === 'closed';
    const summary =
      milestone === undefined
        ? undefined
        : parseMilestoneDescription(milestone.description).summary;
    let rows: readonly MilestoneSummaryRow[] = [];
    if (summary?.kind === 'summary' && inSprint(summary, sprint, team)) {
      rows = summary.rows;
    } else if (closed) {
      const corrupted = summary?.kind === 'corrupted' && inSprint(summary, sprint, team);
      warnings.push({
        code: corrupted ? 'corrupted-summary' : 'missing-summary',
        sprint,
        repo,
        message: corrupted
          ? `The summary in the ${title} milestone of ${describeRepo(repo)} was edited and cannot be read.`
          : `The ${title} milestone of ${describeRepo(repo)} is closed but has no KanbAI summary.`,
      });
    }

    const attached = await client.listIssuesByMilestone(repo.path, title);
    const issues = new Map<number, IssueSnapshot | null>(
      attached.map((issue) => [issue.number, issue]),
    );
    for (const row of rows) if (!issues.has(row.issue)) issues.set(row.issue, null);
    const numbers = [...issues.keys()].sort((a, b) => a - b);

    const tasks = await Promise.all(
      numbers.map((number) =>
        limit(async (): Promise<SprintTaskRead> => {
          let issue = issues.get(number) ?? null;
          if (issue === null && fetchMissing) {
            try {
              issue = await client.getIssue(repo.path, number);
            } catch (error) {
              if (!(error instanceof ForgeNotFoundError)) throw error;
            }
          }
          let comments: readonly ForgeComment[] = [];
          try {
            comments = await client.listComments(repo.path, number);
          } catch (error) {
            // A summary row whose issue is gone: the row is all there is.
            if (!(error instanceof ForgeNotFoundError)) throw error;
          }
          const ref: TaskRef = { repo, number };
          const name = `${repo.path}#${String(number)}`;
          const records = sprintRecordsOf(comments, sprint, team);
          const row = rows.find((candidate) => candidate.issue === number) ?? null;
          let closing: SprintTaskRead['closing'] =
            records.closing === null
              ? null
              : { ...closingValuesOf(records.closing), comment: records.closing.comment };
          if (closing === null && row !== null) {
            closing = { ...closingValuesOf(row), comment: null };
            if (closed || records.closingCorrupted) {
              warnings.push({
                code: 'summary-fallback',
                sprint,
                task: ref,
                reason: records.closingCorrupted ? 'corrupted-comment' : 'missing-comment',
                message: records.closingCorrupted
                  ? `The sprint ${String(sprint)} closing comment of ${name} was edited and cannot be read: its values come from the milestone summary.`
                  : `${name} has no sprint ${String(sprint)} closing comment: its values come from the milestone summary.`,
              });
            }
          } else if (closing === null && closed) {
            warnings.push({
              code: 'missing-closing',
              sprint,
              task: ref,
              message: `${name} is in the closed ${title} milestone but has no readable closing comment and no summary row.`,
            });
          }
          if (records.startCorrupted && closing === null) {
            warnings.push({
              code: 'corrupted-records',
              sprint,
              task: ref,
              message: `A sprint ${String(sprint)} comment of ${name} was edited and cannot be read: the task shows as Not planned.`,
            });
          }
          return {
            ref,
            issue,
            comments,
            records,
            closing,
            closingCommentAt: records.closingAt,
            row,
          };
        }),
      ),
    );
    return { tasks, warnings: sortWarnings(warnings) };
  };

  /**
   * The report rows of `sprint` in `repos`, one entry per repository. A repository that cannot be
   * read adds a warning to `repoWarnings` and gives `null`.
   */
  const readRows = (
    read: ClosingSprintsRead,
    sprint: Sprint,
    repos: readonly SprintRepo[],
    repoWarnings: RepoWarning[],
  ): Promise<({ rows: BuiltRow[]; warnings: readonly ReportWarning[] } | null)[]> => {
    const { name } = sprint;
    return Promise.all(
      repos.map(async (sprintRepo) => {
        const { repo } = sprintRepo;
        try {
          const repoRead = await readSprintRepo(read.milestones, sprint, repo, true);
          return {
            rows: repoRead.tasks.map((task) => reportRow(task, sprintRepo, context.timeZone)),
            warnings: repoRead.warnings,
          };
        } catch (error) {
          repoWarnings.push({
            repo,
            code: 'unreachable',
            message: `The ${name} issues of ${describeRepo(repo)} could not be read: ${errorMessage(error)}`,
          });
          return null;
        }
      }),
    );
  };

  return {
    async listSprintsWithTotals() {
      const read = await context.readSprints();
      const repoWarnings = [...read.repoWarnings];
      const sprints = await Promise.all(
        read.sprints.map(async (sprint): Promise<SprintWithTotals> => {
          const perRepo = await readRows(read, sprint, sprint.repos, repoWarnings);
          const rows: MeetingReportRow[] = [];
          for (const entry of perRepo) {
            if (entry === null) return { ...sprint, totals: null };
            rows.push(...entry.rows.map((built) => built.row));
          }
          return { ...sprint, totals: sprintTotals(rows) };
        }),
      );
      return { sprints, warnings: read.warnings, repoWarnings };
    },

    async capacityHistory() {
      const read = await context.readAllSprints();
      const closed = read.sprints
        .filter((sprint) => sprint.state === 'closed')
        .slice(0, CAPACITY_HISTORY_LENGTH);
      const perSprint = await Promise.all(
        closed.map(async (sprint) => {
          const repoReads = await Promise.all(
            sprint.repos.map(({ repo }) => readSprintRepo(read.milestones, sprint, repo, false)),
          );
          let plannedDoneSp = 0;
          let notPlannedDoneSp = 0;
          for (const task of repoReads.flatMap((repoRead) => repoRead.tasks)) {
            if (task.closing === null) continue;
            if (task.closing.statusAtStart === 'not-planned') {
              notPlannedDoneSp += task.closing.doneSp;
            } else {
              plannedDoneSp += task.closing.doneSp;
            }
          }
          const capacity: CapacitySprint = {
            sprint: sprint.number,
            closedOn: sprint.closedOn,
            plannedDoneSp: roundSp(plannedDoneSp),
            notPlannedDoneSp: roundSp(notPlannedDoneSp),
          };
          return { capacity, warnings: repoReads.flatMap((repoRead) => repoRead.warnings) };
        }),
      );
      return {
        sprints: perSprint.map((entry) => entry.capacity),
        warnings: perSprint.flatMap((entry) => entry.warnings),
      };
    },

    async meetingReport(number, filters = {}) {
      const read = await context.readSprints();
      const found = findSprint(read, number);
      if (!found.ok) return found;
      const { sprint } = found;
      const repoWarnings = [...read.repoWarnings];
      const repos = sprint.repos.filter(
        ({ repo }) => filters.repo === undefined || sameRepo(repo, filters.repo),
      );
      const perRepo = await readRows(read, sprint, repos, repoWarnings);
      const rows = perRepo
        .flatMap((entry) => entry?.rows ?? [])
        .filter((built) => matches(built, filters))
        .map((built) => built.row);
      return {
        ok: true,
        sprint: number,
        team: sprint.team,
        state: sprint.state,
        startedOn: sprint.startedOn,
        closedOn: sprint.closedOn,
        rows,
        totals: sprintTotals(rows),
        warnings: perRepo.flatMap((entry) => entry?.warnings ?? []),
        sprintWarnings: read.warnings.filter(
          (warning) => warning.code !== 'mixed-state' || warning.sprint === number,
        ),
        repoWarnings,
      };
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Helpers

interface BuiltRow {
  readonly row: MeetingReportRow;
  /** Status read from the forge now, for the status at end filter of an open sprint. */
  readonly currentStatus: Status | null;
}

function reportRow(
  task: SprintTaskRead,
  sprintRepo: SprintRepo,
  timeZone: string | undefined,
): BuiltRow {
  const facts = task.issue === null ? null : deriveTask(task.issue, []);
  const { closing } = task;

  // Start values: the closing record's when there is one, else what the closing would write.
  const fromComments = startValuesOf(task.records, facts?.estimate ?? null);
  const planned = closing === null ? fromComments.planned : closing.statusAtStart !== 'not-planned';
  const statusAtStart: SprintTaskStatus = closing?.statusAtStart ?? fromComments.statusAtStart;
  const estimatedSpAtStart =
    closing === null ? fromComments.estimateAtStart : closing.estimatedSpAtStart;
  const plannedSp = closing === null ? fromComments.plannedSp : closing.plannedSp;

  const currentStatus = facts?.status ?? null;
  const endStatus = closing?.statusAtEnd ?? currentStatus;
  const comments: RelevantComment[] = [];
  const from = sprintRepo.startedOn;
  const until = sprintRepo.closedOn;
  // The last abandon of the sprint wins; one without reason leaves no reason.
  let abandon: RelevantComment | null = null;
  for (const comment of task.comments) {
    const event = parseTaskEventComment(comment.body);
    if (event === null) continue;
    const day = localDate(comment.createdAt, timeZone);
    if ((from !== null && day < from) || (until !== null && day > until)) continue;
    if (event.kind === 'blocked' && event.reason !== null) {
      comments.push({ kind: 'blocked', text: event.reason, createdAt: comment.createdAt });
    } else if (event.kind === 'abandoned') {
      abandon =
        event.reason === null
          ? null
          : { kind: 'abandoned', text: event.reason, createdAt: comment.createdAt };
    }
  }
  if (abandon !== null && endStatus === 'abandoned') comments.push(abandon);
  if (closing !== null && closing.comment !== null) {
    comments.push({ kind: 'closing', text: closing.comment, createdAt: task.closingCommentAt });
  }

  return {
    currentStatus,
    row: {
      ref: task.ref,
      title: task.issue?.title ?? task.row?.title ?? '',
      webUrl: task.issue?.webUrl ?? null,
      type: facts?.type ?? null,
      assignee: facts?.assignee?.login ?? null,
      planned,
      statusAtStart,
      statusAtEnd: closing?.statusAtEnd ?? null,
      expectedStatus: expectedStatus({ planned, plannedSp, estimateAtStart: estimatedSpAtStart }),
      estimatedSpAtStart,
      plannedSp,
      doneSp: closing?.doneSp ?? null,
      remainingSp: closing?.remainingSp ?? null,
      revisedTotal: closing?.revisedTotal ?? null,
      comments,
    },
  };
}

function matches({ row, currentStatus }: BuiltRow, filters: MeetingReportFilters): boolean {
  if (filters.type !== undefined && row.type !== filters.type) return false;
  if (
    filters.assignee !== undefined &&
    (filters.assignee === null || row.assignee === null
      ? filters.assignee !== row.assignee
      : !sameLogin(filters.assignee, row.assignee))
  )
    return false;
  if (filters.statusAtEnd !== undefined) {
    const status = row.statusAtEnd ?? currentStatus;
    if (status !== filters.statusAtEnd) return false;
  }
  return true;
}

function sortWarnings(warnings: ReportWarning[]): ReportWarning[] {
  const order = (warning: ReportWarning): number => ('task' in warning ? warning.task.number : 0);
  return warnings.sort((a, b) => order(a) - order(b));
}

/** Rounds away float noise, so that `0.1 + 0.2` reads `0.3`. */
function roundSp(value: number): StoryPoints {
  return Math.round(value * 1e6) / 1e6;
}
