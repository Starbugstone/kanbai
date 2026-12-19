/**
 * Sprint consistency: the check that both copies of the history of a sprint, the closing comments
 * and the milestone summaries, still agree. See `docs/forge-conventions.md`, "Sprints".
 */
import {
  inSprint,
  parseMilestoneDescription,
  type MilestoneSummaryRow,
  type SprintClosingRecord,
  type SprintId,
} from '../domain/sprint-records.js';
import { SP_TOLERANCE } from '../domain/story-points.js';
import type { IssueSnapshot, RepoRef, StoryPoints, TaskRef } from '../domain/types.js';
import { ForgeNotFoundError } from '../forge/errors.js';
import { describeRepo, errorMessage, type RepoWarning } from './common.js';
import { findSprintMilestone, sprintRecordsOf } from './sprint-history.js';
import {
  findSprint,
  type ClosingSprintsRead,
  type Sprint,
  type SprintContext,
  type SprintNotFoundRefusal,
} from './sprint-model.js';

// ---------------------------------------------------------------------------------------------
// Types

/** A disagreement between the closing comments and the milestone summaries of a sprint. */
export type SprintMismatch =
  | {
      /** The milestone is closed but its description has no summary. */
      readonly code: 'missing-summary';
      readonly repo: RepoRef;
      readonly message: string;
    }
  | {
      /** The summary header is intact but its table cannot be read. */
      readonly code: 'corrupted-summary';
      readonly repo: RepoRef;
      readonly message: string;
    }
  | {
      /** The summary has a row for the task but the task has no closing comment. */
      readonly code: 'missing-comment';
      readonly task: TaskRef;
      readonly row: MilestoneSummaryRow;
      readonly message: string;
    }
  | {
      /** The closing comment header is intact but its content cannot be read. */
      readonly code: 'corrupted-comment';
      readonly task: TaskRef;
      readonly message: string;
    }
  | {
      /** The task has a closing comment but no row in the summary. */
      readonly code: 'missing-row';
      readonly task: TaskRef;
      readonly comment: SprintClosingRecord;
      readonly message: string;
    }
  | {
      readonly code: 'differing-values';
      readonly task: TaskRef;
      /** Fields of `SprintClosingValues` (and `planned`) that differ. */
      readonly fields: readonly string[];
      readonly comment: SprintClosingRecord;
      readonly row: MilestoneSummaryRow;
      readonly message: string;
    };

export type SprintMismatchCode = SprintMismatch['code'];

export type CheckConsistencyResult =
  | {
      readonly ok: true;
      readonly sprint: number;
      /** Team of the sprint: the user's, null when they have none. */
      readonly team: string | null;
      readonly mismatches: readonly SprintMismatch[];
      /** Repositories that could not be read. Their mismatches are missing. */
      readonly repoWarnings: readonly RepoWarning[];
    }
  | SprintNotFoundRefusal;

// ---------------------------------------------------------------------------------------------
// Service part

export type SprintConsistencyContext = Pick<SprintContext, 'readSprints' | 'clientOf' | 'limit'>;

export interface SprintConsistency {
  /** Compares, per repository, the closing comments of sprint `sprint` with its milestone summary. */
  checkConsistency(sprint: number): Promise<CheckConsistencyResult>;
}

export function createSprintConsistency(context: SprintConsistencyContext): SprintConsistency {
  const { clientOf, limit } = context;

  /**
   * The closing comments of `numbers` in `repo`, in the same order. A deleted issue has none.
   * Throws when the comments of an issue cannot be read.
   */
  const readClosings = (
    repo: RepoRef,
    numbers: readonly number[],
    sprint: SprintId,
  ): Promise<FoundClosing[]> => {
    const client = clientOf(repo);
    return Promise.all(
      numbers.map((issue) =>
        limit(async () => {
          try {
            const records = sprintRecordsOf(
              await client.listComments(repo.path, issue),
              sprint.sprint,
              sprint.team,
            );
            return { closing: records.closing, corrupted: records.closingCorrupted };
          } catch (error) {
            if (error instanceof ForgeNotFoundError) {
              return { closing: null, corrupted: false };
            }
            throw error;
          }
        }),
      ),
    );
  };

  /**
   * The mismatches between the milestone summary of `sprint` in `repo` and the closing comments
   * of its issues. A read that fails is pushed to `repoWarnings`, with the mismatches found so far.
   */
  const repoMismatches = async (
    read: ClosingSprintsRead,
    sprint: Sprint,
    repo: RepoRef,
    repoWarnings: RepoWarning[],
  ): Promise<SprintMismatch[]> => {
    const { number, team } = sprint;
    const title = sprint.name;
    const milestone = findSprintMilestone(read.milestones, repo, number, team);
    if (milestone === undefined) return [];
    const summary = parseMilestoneDescription(milestone.description).summary;
    if (summary === undefined || !inSprint(summary, number, team)) {
      // An open milestone without summary is a sprint that is not closed yet.
      if (milestone.state === 'open') return [];
      return [
        {
          code: 'missing-summary',
          repo,
          message: `The ${title} milestone of ${describeRepo(repo)} is closed but has no KanbAI summary.`,
        },
      ];
    }
    const mismatches: SprintMismatch[] = [];
    if (summary.kind === 'corrupted') {
      mismatches.push({
        code: 'corrupted-summary',
        repo,
        message: `The summary in the ${title} milestone of ${describeRepo(repo)} was edited and cannot be read.`,
      });
    }
    let issues: readonly IssueSnapshot[];
    try {
      issues = await clientOf(repo).listIssuesByMilestone(repo.path, title);
    } catch (error) {
      repoWarnings.push({
        repo,
        code: 'unreachable',
        message: `The issues of the ${title} milestone of ${describeRepo(repo)} could not be read: ${errorMessage(error)}`,
      });
      return mismatches;
    }
    const rows = summary.kind === 'summary' ? summary.rows : null;
    const numbers = [
      ...new Set([...(rows ?? []).map((row) => row.issue), ...issues.map((issue) => issue.number)]),
    ].sort((a, b) => a - b);
    let found: FoundClosing[];
    try {
      found = await readClosings(repo, numbers, { sprint: number, team });
    } catch (error) {
      repoWarnings.push({
        repo,
        code: 'unreachable',
        message: `The comments of the ${title} issues of ${describeRepo(repo)} could not be read: ${errorMessage(error)}`,
      });
      return mismatches;
    }
    numbers.forEach((issue, index) => {
      const mismatch = closingMismatch(
        { repo, number: issue },
        found[index] ?? { closing: null, corrupted: false },
        rows,
        title,
      );
      if (mismatch !== null) mismatches.push(mismatch);
    });
    return mismatches;
  };

  return {
    async checkConsistency(number) {
      const read = await context.readSprints();
      const found = findSprint(read, number);
      if (!found.ok) return found;
      const { sprint } = found;
      const repoWarnings = [...read.repoWarnings];
      const perRepo = await Promise.all(
        sprint.repos.map(({ repo }) => repoMismatches(read, sprint, repo, repoWarnings)),
      );
      return {
        ok: true,
        sprint: number,
        team: sprint.team,
        mismatches: perRepo.flat(),
        repoWarnings,
      };
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Helpers

/** What `checkConsistency` found in the comments of one issue. */
interface FoundClosing {
  readonly closing: SprintClosingRecord | null;
  /** A closing comment is there but was edited and cannot be read. */
  readonly corrupted: boolean;
}

/**
 * How the closing comment of `task` disagrees with its row of the milestone summary, null when
 * they agree. `rows` is null for a corrupted summary, reported once on its own.
 */
function closingMismatch(
  task: TaskRef,
  { closing, corrupted }: FoundClosing,
  rows: readonly MilestoneSummaryRow[] | null,
  title: string,
): SprintMismatch | null {
  const name = `${task.repo.path}#${String(task.number)}`;
  const row = rows?.find((candidate) => candidate.issue === task.number);
  if (closing === null) {
    if (corrupted) {
      return {
        code: 'corrupted-comment',
        task,
        message: `The ${title} closing comment of ${name} was edited and cannot be read.`,
      };
    }
    if (row !== undefined) {
      return {
        code: 'missing-comment',
        task,
        row,
        message: `${name} is in the ${title} summary but has no closing comment.`,
      };
    }
    return null;
  }
  if (row === undefined) {
    // A corrupted summary has no rows to compare with: it is reported once on its own.
    if (rows === null) return null;
    return {
      code: 'missing-row',
      task,
      comment: closing,
      message: `${name} has a ${title} closing comment but no row in the milestone summary.`,
    };
  }
  const fields = differingFields(closing, row);
  if (fields.length === 0) return null;
  return {
    code: 'differing-values',
    task,
    fields,
    comment: closing,
    row,
    message: `The ${title} closing comment of ${name} and the milestone summary disagree on ${fields.join(', ')}.`,
  };
}

const SP_FIELDS = [
  'estimatedSpAtStart',
  'plannedSp',
  'doneSp',
  'remainingSp',
  'revisedTotal',
] as const;

function differingFields(comment: SprintClosingRecord, row: MilestoneSummaryRow): string[] {
  const fields: string[] = [];
  if (comment.statusAtStart !== row.statusAtStart) fields.push('statusAtStart');
  if (comment.statusAtEnd !== row.statusAtEnd) fields.push('statusAtEnd');
  for (const field of SP_FIELDS) {
    if (!sameSp(comment[field], row[field])) fields.push(field);
  }
  if ((comment.statusAtStart !== 'not-planned') !== row.planned) fields.push('planned');
  return fields;
}

function sameSp(a: StoryPoints | null, b: StoryPoints | null): boolean {
  if (a === null || b === null) return a === b;
  return Math.abs(a - b) <= SP_TOLERANCE;
}
