/** Backlog items: a task as the backlog and the sprint board list it, and the backlog filters. Pure. */
import { requiresStoryPoints, rulesTeams, type RepoRules } from '../config/repo-rules.js';
import { deriveTask, sameLogin, type Anomaly } from '../domain/task.js';
import type {
  ForgeUser,
  IssueSnapshot,
  Priority,
  RepoRef,
  Status,
  StoryPoints,
} from '../domain/types.js';
import { normalizeRepoPath } from './common.js';
import type { Readiness, ReadyBlocker } from './readiness.js';
import { sprintMilestoneTitle } from './sprint-model.js';

/** A task as the backlog lists it. */
export interface BacklogItem {
  /**
   * CLI reference, `<repo-path>#<number>`, prefixed with `<host>/` when two followed
   * repositories share the path.
   */
  readonly ref: string;
  readonly repo: RepoRef;
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly status: Status;
  readonly blocked: boolean;
  /** In progress with its time tracking paused. */
  readonly paused: boolean;
  readonly type: string | null;
  /** Team key of the single `team:*` label, null when none or several, or the repository declares no team. */
  readonly team: string | null;
  readonly priority: Priority;
  readonly estimate: StoryPoints | null;
  readonly assignee: ForgeUser | null;
  readonly milestone: string | null;
  /**
   * Name of the open sprint of another team the task is attached to (`otherOpenSprint`), null
   * when it is in none: it cannot enter a sprint of the user's team (`in-other-sprint`).
   */
  readonly otherSprint: string | null;
  /**
   * Teams whose next sprint the task is queued for (`next-sprint` labels): null for the sprints
   * without team, else the team key.
   */
  readonly nextSprintTeams: readonly (string | null)[];
  /** The task is queued for the next sprint of the user's team (`next-sprint` label). */
  readonly nextSprint: boolean;
  /**
   * The task has no estimate and its type requires story points (`requiresStoryPoints`): it
   * cannot enter a sprint (`missing-story-points`).
   */
  readonly missingStoryPoints: boolean;
  /** Ready for work. The `ready` label was brought in line with it. */
  readonly ready: boolean;
  /** Why the task is not Ready, empty when it is. */
  readonly readyReasons: readonly ReadyBlocker[];
  readonly anomalies: readonly Anomaly[];
}

/** A login on one host (`github.com`, case-insensitive). */
export interface HostAssignee {
  readonly host: string;
  readonly login: string;
}

/**
 * Backlog filters. Each one is multi-valued (a task matches when it matches one of the values)
 * and they combine (a task must match every filter given). A filter left out, or empty, matches
 * every task.
 */
export interface BacklogFilters {
  /** Repository path (`acme/api`) or host and path (`github.com/acme/api`), case-insensitive. */
  readonly repo?: readonly string[];
  /** Type key (`bugfix`), null for tasks without a single type. */
  readonly type?: readonly (string | null)[];
  readonly priority?: readonly Priority[];
  readonly status?: readonly Status[];
  /**
   * Assignee login, null for unassigned tasks, or a login on one host only (`@me`, whose login
   * differs from host to host): it matches the tasks of the repositories of that host.
   */
  readonly assignee?: readonly (string | null | HostAssignee)[];
  readonly ready?: readonly boolean[];
  readonly blocked?: readonly boolean[];
  /** Milestone title, null for tasks without milestone. */
  readonly milestone?: readonly (string | null)[];
  /** Sprint number: matches the tasks of the milestone of sprint N of the user's team. */
  readonly sprint?: readonly number[];
  /** Only the tasks with at least one anomaly. */
  readonly anomaliesOnly?: boolean;
}

/** The backlog item of an issue, read with the rules of its repository. */
export function toItem(
  repo: RepoRef,
  ref: string,
  issue: IssueSnapshot,
  rules: RepoRules,
  readiness: Readiness,
): BacklogItem {
  const facts = deriveTask(issue, Object.keys(rules.types), rulesTeams(rules));
  return {
    ref,
    repo,
    number: issue.number,
    title: issue.title,
    url: issue.webUrl,
    createdAt: issue.createdAt,
    updatedAt: issue.updatedAt,
    status: facts.status,
    blocked: facts.blocked,
    paused: facts.paused,
    type: facts.type,
    team: facts.team,
    priority: facts.priority,
    estimate: facts.estimate,
    assignee: facts.assignee,
    milestone: facts.milestone,
    otherSprint: null,
    nextSprintTeams: facts.nextSprintTeams,
    nextSprint: false,
    missingStoryPoints: facts.estimate === null && requiresStoryPoints(rules, facts.type),
    ready: readiness.ready,
    readyReasons: readiness.reasons,
    anomalies: facts.anomalies,
  };
}

/** Whether an item passes the backlog filters. `team` is the user's: sprint filters name its sprints. */
export function matches(
  filters: BacklogFilters,
  team: string | null,
): (item: BacklogItem) => boolean {
  const oneOf = <T>(values: readonly T[] | undefined, value: T): boolean =>
    values === undefined || values.length === 0 || values.includes(value);
  const repos = filters.repo?.map((repo) => normalizeRepoPath(repo).toLowerCase());
  const sprints = filters.sprint?.map((sprint) => sprintMilestoneTitle(sprint, team));
  return (item) =>
    (repos === undefined ||
      repos.length === 0 ||
      repos.includes(item.repo.path.toLowerCase()) ||
      repos.includes(`${item.repo.host}/${item.repo.path}`.toLowerCase())) &&
    oneOf(filters.type, item.type) &&
    oneOf(filters.priority, item.priority) &&
    oneOf(filters.status, item.status) &&
    (filters.assignee === undefined ||
      filters.assignee.length === 0 ||
      filters.assignee.some((value) => assigneeMatches(value, item))) &&
    oneOf(filters.ready, item.ready) &&
    oneOf(filters.blocked, item.blocked) &&
    oneOf(filters.milestone, item.milestone) &&
    (sprints === undefined || sprints.length === 0 || sprints.includes(item.milestone ?? '')) &&
    (filters.anomaliesOnly !== true || item.anomalies.length > 0);
}

function assigneeMatches(value: string | null | HostAssignee, item: BacklogItem): boolean {
  const login = item.assignee?.login ?? null;
  if (value === null || login === null) return value === login;
  // Logins are case-insensitive on GitHub and GitLab.
  if (typeof value === 'string') return sameLogin(value, login);
  return value.host.toLowerCase() === item.repo.host.toLowerCase() && sameLogin(value.login, login);
}
