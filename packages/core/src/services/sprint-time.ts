/**
 * Time tracked during a sprint: per task, per user, and per repository and type. While the sprint
 * is open it is computed from the issue history; the closing writes the hours of each task, as
 * confirmed or corrected, in the time section of each milestone, which the report reads back.
 * The hours each person really worked are never stored: the web report asks for them and spreads
 * them itself. See `docs/forge-conventions.md`, "Time tracking".
 */
import {
  inSprint,
  parseMilestoneDescription,
  parseSprintComment,
  type MilestoneTimeTask,
} from '../domain/sprint-records.js';
import { deriveTask } from '../domain/task.js';
import {
  hoursOf,
  roundHours,
  trackedIntervals,
  trackedMs,
  workdayStart,
} from '../domain/time-tracking.js';
import type { IssueSnapshot, RepoRef, TaskRef } from '../domain/types.js';
import type {
  ForgeClient,
  ForgeComment,
  ForgeMilestone,
  ForgeStatusEvent,
} from '../forge/forge-client.js';
import {
  describeRepo,
  errorMessage,
  readStatusEvents,
  sameRepo,
  type Limiter,
  type RepoWarning,
} from './common.js';
import { findSprintMilestone } from './sprint-history.js';
import {
  findSprint,
  sprintMilestoneTitle,
  type SprintContext,
  type SprintNotFoundRefusal,
  type SprintState,
} from './sprint-model.js';

// ---------------------------------------------------------------------------------------------
// Types

/** Hours tracked on one task during a sprint. */
export interface SprintTimeTask {
  readonly ref: TaskRef;
  /** Null when the issue is gone, or for a closed sprint (the time section has no title). */
  readonly title: string | null;
  readonly type: string | null;
  /** Login of the assignee, null when there is none. The time counts for them. */
  readonly assignee: string | null;
  /** Working hours. */
  readonly trackedHours: number;
}

/** Hours of one user during a sprint. */
export interface SprintTimeUser {
  /** Null for the tasks without assignee. */
  readonly login: string | null;
  readonly trackedHours: number;
}

/** Hours of one repository and type during a sprint. */
export interface SprintTimeGroup {
  readonly repo: RepoRef;
  readonly type: string | null;
  readonly trackedHours: number;
}

/** Something about the time of a sprint KanbAI warns about, without refusing to show it. */
export interface TimeReportWarning {
  /** A closed milestone has no time section (closed before time tracking), or an unreadable one. */
  readonly code: 'missing-time' | 'corrupted-time';
  readonly repo: RepoRef;
  readonly message: string;
}

export type TimeReportResult =
  | {
      readonly ok: true;
      readonly sprint: number;
      readonly team: string | null;
      readonly state: SprintState;
      /** `closing`: read from the milestones of a closed sprint. `live`: computed now. */
      readonly source: 'closing' | 'live';
      /** Most tracked first, the tasks without assignee last. */
      readonly users: readonly SprintTimeUser[];
      /** In configuration order of the repositories, then by type (no type last). */
      readonly groups: readonly SprintTimeGroup[];
      /** In configuration order of the repositories, then by issue number. */
      readonly tasks: readonly SprintTimeTask[];
      readonly warnings: readonly TimeReportWarning[];
      readonly repoWarnings: readonly RepoWarning[];
    }
  | SprintNotFoundRefusal;

// ---------------------------------------------------------------------------------------------
// Computation

/** One task of a sprint, with what is needed to compute its time. */
export interface SprintTimeInput {
  readonly ref: TaskRef;
  readonly issue: IssueSnapshot;
  readonly comments: readonly ForgeComment[];
  /**
   * Its native status events, read with its comments: on GitLab both come from the same notes,
   * which the client keeps only a short while. Read with the label events when left out.
   */
  readonly statusEvents?: readonly ForgeStatusEvent[];
}

/**
 * The comments and native status events of each issue of `repo`, read together under `limit`:
 * what `computeSprintTime` and `sprintStartOf` need, in the order of `issues`.
 */
export function readSprintTimeInputs(
  client: ForgeClient,
  repo: RepoRef,
  issues: readonly IssueSnapshot[],
  limit: Limiter,
): Promise<SprintTimeInput[]> {
  return Promise.all(
    issues.map((issue) =>
      limit(async () => {
        const [comments, statusEvents] = await Promise.all([
          client.listComments(repo.path, issue.number),
          readStatusEvents(client, repo.path, issue),
        ]);
        return { ref: { repo, number: issue.number }, issue, comments, statusEvents };
      }),
    ),
  );
}

/**
 * Start of the sprint: the earliest start comment of the sprint on its tasks, else the earliest
 * added comment. Fall back to the milestone date when no task has either.
 */
export function sprintStartOf(
  tasks: readonly Pick<SprintTimeInput, 'comments'>[],
  sprint: number,
  team: string | null,
  startedOn: string | null,
  timeZone?: string,
): string | null {
  let start: number | null = null;
  let added: number | null = null;
  for (const task of tasks) {
    for (const comment of task.comments) {
      const record = parseSprintComment(comment.body);
      if (record === null || !inSprint(record, sprint, team)) continue;
      const at = Date.parse(comment.createdAt);
      if (record.kind === 'start' && (start === null || at < start)) start = at;
      if (record.kind === 'added' && (added === null || at < added)) added = at;
    }
  }
  const earliest = start ?? added;
  if (earliest !== null) return new Date(earliest).toISOString();
  return startedOn === null ? null : workdayStart(startedOn, timeZone);
}

/**
 * Time a task counts in the sprint from: the sprint start, or the closing comment of an earlier
 * sprint posted on the task after it, so that no time counts in two sprints.
 */
function taskTimeFrom(
  comments: readonly ForgeComment[],
  sprint: number,
  team: string | null,
  sprintStart: string | null,
): string | null {
  let from = sprintStart === null ? null : Date.parse(sprintStart);
  for (const comment of comments) {
    const record = parseSprintComment(comment.body);
    if (record?.kind !== 'closing' || inSprint(record, sprint, team)) continue;
    const at = Date.parse(comment.createdAt);
    if (from === null || at > from) from = at;
  }
  return from === null ? null : new Date(from).toISOString();
}

/**
 * Hours tracked on each task of the sprint, from `sprintStart` (`sprintStartOf` on every task of
 * the sprint), or the last closing of another sprint on the task, up to `now`. Reads the label
 * and state events of each task.
 */
export async function computeSprintTime(
  sprint: number,
  team: string | null,
  tasks: readonly SprintTimeInput[],
  sprintStart: string | null,
  read: {
    readonly clientOf: (repo: RepoRef) => ForgeClient;
    readonly limit: Limiter;
    readonly now: string;
    /** IANA time zone of the working hours, the system one when left out. */
    readonly timeZone?: string | undefined;
  },
): Promise<SprintTimeTask[]> {
  const { clientOf, limit, now, timeZone } = read;
  return Promise.all(
    tasks.map((task) =>
      limit(async (): Promise<SprintTimeTask> => {
        const client = clientOf(task.ref.repo);
        const [labelEvents, stateEvents, statusEvents] = await Promise.all([
          client.listLabelEvents(task.ref.repo.path, task.ref.number),
          client.listStateEvents(task.ref.repo.path, task.ref.number),
          task.statusEvents ?? readStatusEvents(client, task.ref.repo.path, task.issue),
        ]);
        const intervals = trackedIntervals({
          issue: task.issue,
          labelEvents,
          stateEvents,
          statusEvents,
        });
        const from = taskTimeFrom(task.comments, sprint, team, sprintStart);
        const facts = deriveTask(task.issue, []);
        return {
          ref: task.ref,
          title: task.issue.title,
          type: facts.type,
          assignee: facts.assignee?.login ?? null,
          trackedHours: hoursOf(trackedMs(intervals, from, now, timeZone)),
        };
      }),
    ),
  );
}

/** Tracked hours per assignee, most tracked first, the tasks without assignee last. */
function usersOf(
  tasks: readonly Pick<SprintTimeTask, 'assignee' | 'trackedHours'>[],
): SprintTimeUser[] {
  const byLogin = new Map<string, { login: string | null; trackedHours: number }>();
  for (const task of tasks) {
    if (!(task.trackedHours > 0)) continue;
    const key = loginKey(task.assignee);
    const entry = byLogin.get(key) ?? { login: task.assignee, trackedHours: 0 };
    entry.trackedHours += task.trackedHours;
    byLogin.set(key, entry);
  }
  return [...byLogin.values()]
    .map((user) => ({ login: user.login, trackedHours: roundHours(user.trackedHours) }))
    .sort(
      (a, b) =>
        Number(a.login === null) - Number(b.login === null) ||
        b.trackedHours - a.trackedHours ||
        (a.login ?? '').localeCompare(b.login ?? ''),
    );
}

/** Case-insensitive key of a login, as the forges compare them; `''` for no assignee. */
function loginKey(login: string | null): string {
  return login === null ? '' : login.toLowerCase();
}

/** Tracked hours per repository and type, in the order of `repos`, then by type (none last). */
function groupsOf(tasks: readonly SprintTimeTask[], repos: readonly RepoRef[]): SprintTimeGroup[] {
  const groups: { repo: RepoRef; type: string | null; tracked: number }[] = [];
  for (const task of tasks) {
    if (!(task.trackedHours > 0)) continue;
    let group = groups.find(
      (candidate) => sameRepo(candidate.repo, task.ref.repo) && candidate.type === task.type,
    );
    if (group === undefined) {
      group = { repo: task.ref.repo, type: task.type, tracked: 0 };
      groups.push(group);
    }
    group.tracked += task.trackedHours;
  }
  const repoIndex = (repo: RepoRef): number => {
    const index = repos.findIndex((candidate) => sameRepo(candidate, repo));
    return index === -1 ? repos.length : index;
  };
  return groups
    .sort(
      (a, b) =>
        repoIndex(a.repo) - repoIndex(b.repo) ||
        Number(a.type === null) - Number(b.type === null) ||
        (a.type ?? '').localeCompare(b.type ?? ''),
    )
    .map((group) => ({
      repo: group.repo,
      type: group.type,
      trackedHours: roundHours(group.tracked),
    }));
}

// ---------------------------------------------------------------------------------------------
// Service part

export type SprintTimeContext = Pick<
  SprintContext,
  'readSprints' | 'clientOf' | 'limit' | 'now' | 'timeZone'
>;

export interface SprintTimeReports {
  /**
   * Time of sprint `sprint`: per user, per task, and per repository and type. A closed sprint
   * is read from the time sections of its milestones; an open one is computed from the issue
   * history up to now.
   */
  timeReport(sprint: number): Promise<TimeReportResult>;
}

export function createSprintTimeReports(context: SprintTimeContext): SprintTimeReports {
  const { clientOf, limit } = context;

  /** Computed from the issues attached to the milestones now. */
  const live = async (
    repos: readonly RepoRef[],
    sprint: number,
    team: string | null,
    startedOn: string | null,
    repoWarnings: RepoWarning[],
  ): Promise<SprintTimeTask[]> => {
    const title = sprintMilestoneTitle(sprint, team);
    const inputs = await Promise.all(
      repos.map(async (repo): Promise<SprintTimeInput[]> => {
        const client = clientOf(repo);
        try {
          const issues = await client.listIssuesByMilestone(repo.path, title);
          return await readSprintTimeInputs(client, repo, issues, limit);
        } catch (error) {
          repoWarnings.push(unreachable(repo, title, error));
          return [];
        }
      }),
    );
    const sprintStart = sprintStartOf(inputs.flat(), sprint, team, startedOn, context.timeZone);
    const perRepo = await Promise.all(
      inputs.map(async (repoInputs, index) => {
        try {
          return await computeSprintTime(sprint, team, repoInputs, sprintStart, {
            clientOf,
            limit,
            now: context.now(),
            timeZone: context.timeZone,
          });
        } catch (error) {
          const repo = repos[index];
          if (repo !== undefined) repoWarnings.push(unreachable(repo, title, error));
          return [];
        }
      }),
    );
    return perRepo.flat();
  };

  return {
    async timeReport(number) {
      const read = await context.readSprints();
      const found = findSprint(read, number);
      if (!found.ok) return found;
      const { sprint } = found;
      const { team } = sprint;
      const repos = sprint.repos.map(({ repo }) => repo);
      const repoWarnings = [...read.repoWarnings];
      const warnings: TimeReportWarning[] = [];
      const ordered = (tasks: SprintTimeTask[]): SprintTimeTask[] =>
        tasks.sort(
          (a, b) =>
            repos.findIndex((repo) => sameRepo(repo, a.ref.repo)) -
              repos.findIndex((repo) => sameRepo(repo, b.ref.repo)) || a.ref.number - b.ref.number,
        );

      /** The time section of each milestone of the closed sprint. */
      const closedTasks = (): SprintTimeTask[] => {
        const tasks: SprintTimeTask[] = [];
        for (const { repo } of sprint.repos) {
          const milestone: ForgeMilestone | undefined = findSprintMilestone(
            read.milestones,
            repo,
            number,
            team,
          );
          if (milestone === undefined) continue;
          const time = parseMilestoneDescription(milestone.description).time;
          if (time === undefined || !inSprint(time, number, team)) {
            warnings.push({
              code: 'missing-time',
              repo,
              message: `The ${sprint.name} milestone of ${describeRepo(repo)} has no KanbAI time section: it was closed without time tracking.`,
            });
            continue;
          }
          if (time.kind === 'corrupted') {
            warnings.push({
              code: 'corrupted-time',
              repo,
              message: `The time section in the ${sprint.name} milestone of ${describeRepo(repo)} was edited and cannot be read.`,
            });
            continue;
          }
          tasks.push(...time.tasks.map((task) => closedTask(repo, task)));
        }
        return tasks;
      };

      const closed = sprint.state === 'closed';
      const tasks = ordered(
        closed ? closedTasks() : await live(repos, number, team, sprint.startedOn, repoWarnings),
      );
      return {
        ok: true,
        sprint: number,
        team,
        state: sprint.state,
        source: closed ? 'closing' : 'live',
        users: usersOf(tasks),
        groups: groupsOf(tasks, repos),
        // Live, only the tasks tracked so far; closed, every task the time section lists.
        tasks: closed ? tasks : tasks.filter((task) => task.trackedHours > 0),
        warnings,
        repoWarnings,
      };
    },
  };
}

function closedTask(repo: RepoRef, task: MilestoneTimeTask): SprintTimeTask {
  return {
    ref: { repo, number: task.issue },
    title: null,
    type: task.type,
    assignee: task.assignee,
    trackedHours: task.trackedHours,
  };
}

function unreachable(repo: RepoRef, title: string, error: unknown): RepoWarning {
  return {
    repo,
    code: 'unreachable',
    message: `The ${title} issues of ${describeRepo(repo)} could not be read: ${errorMessage(error)}`,
  };
}
