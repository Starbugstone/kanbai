import {
  inSprint,
  parseMilestoneDescription,
  parseSprintName,
  sprintName,
  type MilestoneSummaryRow,
} from '../domain/sprint-records.js';
import type { RepoRef } from '../domain/types.js';
import type { ForgeClient, ForgeMilestone } from '../forge/forge-client.js';
import { describeRepo, refusal, type Limiter, type Refusal, type RepoWarning } from './common.js';

// The sprint model shared by the sprint services and the task reads: sprint types, milestone
// titles, the active sprint rule and the wiring of the sprint service parts. This module imports
// no service but `common`.

/** State of a sprint across repositories: every milestone open, every one closed, or both. */
export type SprintState = 'active' | 'closed' | 'mixed';

/** The `Sprint <N>` milestone of one repository. Dates are `YYYY-MM-DD`, null when unknown. */
export interface SprintRepo {
  readonly repo: RepoRef;
  readonly state: 'open' | 'closed';
  /** From the milestone description, else the GitLab start date. */
  readonly startedOn: string | null;
  /** From the milestone description, else the due date of a closed milestone. */
  readonly closedOn: string | null;
}

/**
 * A sprint: the milestones of sprint N of the user's team (`Sprint <N> · <team>`, `Sprint <N>`
 * without team) of every followed repository that has one.
 */
export interface Sprint {
  readonly number: number;
  /** Team of the sprint: the user's, null when they have none. */
  readonly team: string | null;
  /** Sprint name, the title of its milestones: `Sprint 12 · api`, `Sprint 12` without team. */
  readonly name: string;
  readonly state: SprintState;
  /** Repositories in configuration order. */
  readonly repos: readonly SprintRepo[];
  /** Earliest start date of its milestones, null when none is known. */
  readonly startedOn: string | null;
  /** Latest closing date, null unless every milestone is closed and one date is known. */
  readonly closedOn: string | null;
}

/** Something about the sprints KanbAI warns about, without refusing to show them. */
export type SprintWarning =
  | {
      /** Several sprint numbers have open milestones. The highest one is the active sprint. */
      readonly code: 'multiple-open';
      readonly sprints: readonly number[];
      readonly message: string;
    }
  | {
      /** The milestones of one sprint disagree: some open, some closed. */
      readonly code: 'mixed-state';
      readonly sprint: number;
      readonly open: readonly RepoRef[];
      readonly closed: readonly RepoRef[];
      readonly message: string;
    }
  | {
      /**
       * GitHub has the next sprint label of a repository only under another case (`Next-Sprint`):
       * the closing cannot queue its unfinished tasks. Only `prepareClosing` reports it.
       */
      readonly code: 'next-sprint-label-conflict';
      readonly repo: RepoRef;
      readonly label: string;
      readonly existing: string;
      readonly message: string;
    }
  | {
      /**
       * The user has no team, and the followed repositories only have sprints of teams
       * (`Sprint 4 · api`): those are not the user's sprints, so none is shown.
       */
      readonly code: 'team-not-set';
      /** The teams of those sprints, sorted. */
      readonly teams: readonly string[];
      readonly message: string;
    };

/** What the sprint service reads about the sprints, as the closing and the reports need it. */
export interface ClosingSprintsRead {
  /** Team of the user, whose sprints these are. */
  readonly team: string | null;
  readonly sprints: readonly Sprint[];
  readonly warnings: readonly SprintWarning[];
  readonly repoWarnings: readonly RepoWarning[];
  /** The followed repositories, in the order of the configuration. */
  readonly repos: readonly RepoRef[];
  /** Milestones by `repoKey`, for every repository that could be read. */
  readonly milestones: ReadonlyMap<string, readonly ForgeMilestone[]>;
}

/** The wiring the sprint service gives its parts (closing, reports, time, start). */
export interface SprintContext {
  /** Reads the sprints, reporting unreadable repositories as warnings. */
  readonly readSprints: () => Promise<ClosingSprintsRead>;
  /** Reads the sprints; throws when a repository cannot be read. */
  readonly readAllSprints: () => Promise<ClosingSprintsRead>;
  /** The client of a followed repository. */
  readonly clientOf: (repo: RepoRef) => ForgeClient;
  readonly limit: Limiter;
  /** Current time, ISO 8601: the end of the time tracked in the sprint. */
  readonly now: () => string;
  /** Today, in the time zone of the dates KanbAI writes. */
  readonly today: () => string;
  /** IANA time zone of the working hours, the system one when left out. */
  readonly timeZone?: string | undefined;
}

export type SprintNotFoundRefusal = Refusal<'sprint-not-found', { readonly sprint: number }>;

/** Sprint `number` of a sprint read, else the `sprint-not-found` refusal. */
export function findSprint(
  read: Pick<ClosingSprintsRead, 'sprints' | 'team'>,
  number: number,
): { readonly ok: true; readonly sprint: Sprint } | SprintNotFoundRefusal {
  const sprint = read.sprints.find((candidate) => candidate.number === number);
  if (sprint !== undefined) return { ok: true, sprint };
  return refusal(
    'sprint-not-found',
    `No followed repository has a ${sprintMilestoneTitle(number, read.team)} milestone.`,
    { sprint: number },
  );
}

/** Title of the milestone of sprint `n` of `team`: its sprint name (`Sprint 12 · api`). */
export function sprintMilestoneTitle(sprint: number, team: string | null): string {
  return sprintName(sprint, team);
}

/** Result of reading the KanbAI summary embedded in a sprint milestone's description. */
export type MilestoneSummaryState =
  | { readonly kind: 'not-expected' }
  | { readonly kind: 'summary'; readonly rows: readonly MilestoneSummaryRow[] }
  | {
      readonly kind: 'corrupted';
      readonly warning: { readonly code: 'corrupted-summary'; readonly message: string };
    }
  | {
      readonly kind: 'missing';
      readonly warning: { readonly code: 'missing-summary'; readonly message: string };
    };

/**
 * Parses the milestone summary for sprint `sprint` of `team` in `repo`, matching the sprint
 * identity and formatting the standard `missing-summary` / `corrupted-summary` messages.
 * Returns `not-expected` when no milestone exists or it is still open with no summary for this
 * sprint.
 */
export function readMilestoneSummary(
  milestone: ForgeMilestone | undefined,
  repo: RepoRef,
  sprint: number,
  team: string | null,
): MilestoneSummaryState {
  if (milestone === undefined) return { kind: 'not-expected' };
  const title = sprintMilestoneTitle(sprint, team);
  const summary = parseMilestoneDescription(milestone.description).summary;
  if (summary?.kind === 'summary' && inSprint(summary, sprint, team)) {
    return { kind: 'summary', rows: summary.rows };
  }
  if (summary?.kind === 'corrupted' && inSprint(summary, sprint, team)) {
    return {
      kind: 'corrupted',
      warning: {
        code: 'corrupted-summary',
        message: `The summary in the ${title} milestone of ${describeRepo(repo)} was edited and cannot be read.`,
      },
    };
  }
  if (milestone.state !== 'closed') return { kind: 'not-expected' };
  return {
    kind: 'missing',
    warning: {
      code: 'missing-summary',
      message: `The ${title} milestone of ${describeRepo(repo)} is closed but has no KanbAI summary.`,
    },
  };
}

/**
 * Number of a sprint milestone title of `team` (`Sprint 12 · api` → 12 for team `api`,
 * `Sprint 12` → 12 without team). Null for any other title, the sprints of other teams included.
 */
export function parseSprintMilestoneTitle(title: string, team: string | null): number | null {
  const parsed = parseSprintName(title);
  return parsed !== null && parsed.team === team ? parsed.sprint : null;
}

/**
 * The name of the open sprint of another team (or without team, or of a team when the user has
 * none) that the milestone `title` belongs to, null otherwise: a sprint of the user's team must not
 * take a task out of someone else's sprint. `milestones` are those of the task's repository;
 * when they are unknown, a sprint is not taken as open.
 */
export function otherOpenSprint(
  title: string | null,
  milestones: readonly ForgeMilestone[] | undefined,
  team: string | null,
): string | null {
  if (title === null || !isSprintOfOtherTeam(title, team)) return null;
  const milestone = milestones?.find((candidate) => candidate.title === title);
  return milestone?.state === 'open' ? title : null;
}

/** Whether the milestone `title` is a sprint of another team than `team` (or without team). */
export function isSprintOfOtherTeam(title: string | null, team: string | null): boolean {
  const parsed = title === null ? null : parseSprintName(title);
  return parsed !== null && parsed.team !== team;
}

/**
 * The active sprint: the highest sprint with at least one open milestone, null when there is
 * none. The only definition of it; `activeSprintNumber` applies it to raw milestones.
 */
export function activeSprintOf<S extends Pick<Sprint, 'number' | 'state'>>(
  sprints: readonly S[],
): S | null {
  let active: S | null = null;
  for (const sprint of sprints) {
    if (sprint.state !== 'closed' && (active === null || sprint.number > active.number)) {
      active = sprint;
    }
  }
  return active;
}

/** The number of the active sprint of `team` (`activeSprintOf`) among sprint milestones. */
export function activeSprintNumber(
  milestones: Iterable<Pick<ForgeMilestone, 'title' | 'state'>>,
  team: string | null,
): number | null {
  const sprints: Pick<Sprint, 'number' | 'state'>[] = [];
  for (const milestone of milestones) {
    const number = parseSprintMilestoneTitle(milestone.title, team);
    if (number === null) continue;
    // One milestone stands for its sprint: an open one makes the sprint not closed.
    sprints.push({ number, state: milestone.state === 'open' ? 'active' : 'closed' });
  }
  return activeSprintOf(sprints)?.number ?? null;
}
