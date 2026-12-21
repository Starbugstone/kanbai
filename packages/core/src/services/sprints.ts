import { requiresStoryPoints, rulesForType, rulesTeams } from '../config/repo-rules.js';
import { userTeam, type UserConfigStore } from '../config/user-config.js';
import { nextSprintLabel } from '../domain/labels.js';
import {
  formatAddedComment,
  formatRemovedComment,
  parseMilestoneDescription,
  parseSprintName,
  sprintName,
} from '../domain/sprint-records.js';
import { deriveTask, isOtherTeam } from '../domain/task.js';
import { localDate } from '../domain/time-tracking.js';
import type { IssueSnapshot, RepoRef, TaskRef } from '../domain/types.js';
import { ForgeError, ForgeNotFoundError } from '../forge/errors.js';
import type { ForgeClient, ForgeMilestone } from '../forge/forge-client.js';
import { ensureNextSprintLabel } from './labels.js';
import { readReadiness } from './readiness.js';
import { createSprintReports, type SprintReports } from './reports.js';
import {
  createLimiter,
  DEFAULT_READ_CONCURRENCY,
  describeRepo,
  errorMessage,
  forgeErrorContext,
  refusal,
  repoKey,
  sameRepo,
  uniqueRepoWarnings,
  type Refusal,
  type RepoWarning,
} from './common.js';
import { createSprintClosing, type SprintClosing } from './sprint-closing.js';
import { createSprintConsistency, type SprintConsistency } from './sprint-consistency.js';
import { findSprintMilestone } from './sprint-history.js';
import {
  createSprintStart,
  type CapacitySource,
  type SprintStartPreview,
  type SprintStartPreviewRequest,
  type SprintStartRequest,
  type SprintStartResult,
} from './sprint-start.js';
import {
  ensureMilestone,
  hasSprintComment,
  leaveNextSprintQueue,
  type InspectedTask,
  type ReadTask,
  type Unavailable,
} from './sprint-tasks.js';
import { createSprintTeams, type SprintTeams } from './sprint-teams.js';
import { createSprintTimeReports, type SprintTimeReports } from './sprint-time.js';
import type { ForgeProvider, RepositoryService } from './repositories.js';
import {
  activeSprintOf,
  otherOpenSprint,
  parseSprintMilestoneTitle,
  sprintMilestoneTitle,
  type ClosingSprintsRead,
  type Sprint,
  type SprintContext,
  type SprintRepo,
  type SprintState,
  type SprintWarning,
} from './sprint-model.js';
import type { BacklogFilters } from './backlog-items.js';
import type { GetTaskResult, SprintTaskItem, TaskDetail, TaskReadService } from './tasks-read.js';
import type { CreateTaskRequest, CreateTaskResult, TaskWriteService } from './tasks-write.js';

// ---------------------------------------------------------------------------------------------
// Sprint discovery

export interface ListSprintsResult {
  /** Highest number first. */
  readonly sprints: readonly Sprint[];
  readonly warnings: readonly SprintWarning[];
  /** Repositories whose milestones could not be read. Their sprints are missing. */
  readonly repoWarnings: readonly RepoWarning[];
}

// ---------------------------------------------------------------------------------------------
// Mid-sprint addition

export type AddToSprintRefusal =
  | Refusal<'no-active-sprint', Record<string, never>>
  | Refusal<'task-unavailable', { readonly task: TaskRef }>
  | Refusal<'other-team', { readonly task: TaskRef; readonly team: string }>
  | Refusal<'in-other-sprint', { readonly task: TaskRef; readonly sprint: string }>
  | Refusal<'missing-story-points', { readonly task: TaskRef }>
  | Refusal<'already-in-sprint', { readonly task: TaskRef; readonly sprint: number }>
  | Refusal<'sprint-milestone-closed', { readonly repo: RepoRef; readonly sprint: number }>;

export type AddToSprintResult =
  | {
      readonly ok: true;
      readonly sprint: number;
      readonly team: string | null;
      /** The `Sprint <N>` milestone did not exist in the task repository and was created. */
      readonly milestoneCreated: boolean;
      /**
       * The task had been in the sprint (a start or added comment) and was taken out: it is put
       * back with the state it had, Planned or Not planned, and no added comment.
       */
      readonly restored: boolean;
      /** The task as `TaskReadService.getTask` reads it right after the write. */
      readonly task: TaskDetail;
      readonly warnings: readonly RepoWarning[];
    }
  | AddToSprintRefusal;

// ---------------------------------------------------------------------------------------------
// Removal from the active sprint, next sprint

export type RemoveFromSprintRefusal =
  | Refusal<'no-active-sprint', Record<string, never>>
  | Refusal<'task-unavailable', { readonly task: TaskRef }>
  | Refusal<'not-in-sprint', { readonly task: TaskRef; readonly sprint: number }>
  | Refusal<'sprint-milestone-closed', { readonly repo: RepoRef; readonly sprint: number }>;

export type RemoveFromSprintResult =
  | {
      readonly ok: true;
      readonly sprint: number;
      readonly team: string | null;
      /** The task as `TaskReadService.getTask` reads it right after the write. */
      readonly task: TaskDetail;
      readonly warnings: readonly RepoWarning[];
    }
  | RemoveFromSprintRefusal;

export type QueueForNextSprintRefusal =
  | Refusal<'task-unavailable', { readonly task: TaskRef }>
  | Refusal<'task-closed', { readonly task: TaskRef }>
  | Refusal<'other-team', { readonly task: TaskRef; readonly team: string }>
  | Refusal<'in-other-sprint', { readonly task: TaskRef; readonly sprint: string }>
  | Refusal<'already-in-sprint', { readonly task: TaskRef; readonly sprint: number }>
  | Refusal<'already-in-next-sprint', { readonly task: TaskRef }>;

export type UnqueueFromNextSprintRefusal =
  | Refusal<'task-unavailable', { readonly task: TaskRef }>
  | Refusal<'not-in-next-sprint', { readonly task: TaskRef }>;

export type NextSprintResult =
  | {
      readonly ok: true;
      readonly team: string | null;
      /** The next sprint label written or removed (`next-sprint`, `next-sprint:<team>`). */
      readonly label: string;
      /** The task as `TaskReadService.getTask` reads it right after the write. */
      readonly task: TaskDetail;
      readonly warnings: readonly RepoWarning[];
    }
  | QueueForNextSprintRefusal
  | UnqueueFromNextSprintRefusal;

/** Refusals of `createInActiveSprint`, checked before the issue is created. */
export type CreateInSprintRefusal =
  | Refusal<'no-active-sprint', Record<string, never>>
  | Refusal<'other-team', { readonly team: string }>
  | Refusal<'missing-story-points', { readonly type: string }>
  | Refusal<'sprint-milestone-closed', { readonly repo: RepoRef; readonly sprint: number }>;

export type CreateInSprintResult =
  | Extract<AddToSprintResult, { readonly ok: true }>
  | CreateInSprintRefusal
  | Exclude<CreateTaskResult, { readonly ok: true }>;

/**
 * The last step `createInActiveSprint` went through: the issue was created (it is in the backlog),
 * attached to the milestone of the sprint (in the sprint, Not planned, without its added comment),
 * or added with its comment (in the sprint; only reading it back failed).
 */
export type SprintAddStep = 'created' | 'attached' | 'added';

/**
 * The task was created, but `createInActiveSprint` stopped before returning it. Nothing is rolled
 * back: KanbAI does not delete the issue. `step` tells how far it went; the request must not be
 * sent again, since it would create a second issue.
 */
export class SprintAddAfterCreateError extends ForgeError {
  override readonly name: string = 'SprintAddAfterCreateError';
  readonly task: TaskRef;
  readonly sprint: number;
  readonly step: SprintAddStep;

  constructor(
    task: TaskRef,
    sprintTitle: string,
    sprint: number,
    step: SprintAddStep,
    cause: unknown,
  ) {
    const reason = errorMessage(cause);
    const name = `${task.repo.path}#${String(task.number)}`;
    const messages: Record<SprintAddStep, string> = {
      created:
        `${name} was created, but adding it to ${sprintTitle} failed (${reason}). ` +
        'The task is in the backlog: attach it to the milestone on the forge, or add it to the sprint again.',
      attached:
        `${name} was created and attached to ${sprintTitle}, but its added comment could not be posted (${reason}). ` +
        'The task is in the sprint, Not planned.',
      added:
        `${name} was created and added to ${sprintTitle}, but reading it back failed (${reason}). ` +
        'The task is in the sprint, Not planned.',
    };
    super(messages[step], forgeErrorContext(cause, task.repo));
    this.task = task;
    this.sprint = sprint;
    this.step = step;
  }
}

/** A sprint and its tasks, as the Kanban of the web UI and `kanbai sprint show` show it. */
export interface SprintBoard {
  readonly ok: true;
  /** Null when no sprint is active (and none was asked for). */
  readonly sprint: Sprint | null;
  /** Tasks of the sprint in every readable followed repository, in backlog order. */
  readonly tasks: readonly SprintTaskItem[];
  /** The sprint milestones disagree (`ListSprintsResult.warnings`). */
  readonly sprintWarnings: readonly SprintWarning[];
  /** Repositories that could not be read: their milestones or tasks are missing. */
  readonly warnings: readonly RepoWarning[];
}

/** Where a task stands with the active sprint (`SprintService.taskSprint`). */
export type TaskSprintResult =
  | {
      readonly ok: true;
      /** The active sprint, null when none. */
      readonly activeSprint: Sprint | null;
      /** The task is attached to the milestone of the active sprint: work can start on it. */
      readonly inActiveSprint: boolean;
      /** Repositories whose milestones could not be read. */
      readonly warnings: readonly RepoWarning[];
    }
  | Exclude<GetTaskResult, { readonly ok: true }>;

export type SprintBoardResult =
  SprintBoard | Refusal<'sprint-not-found', { readonly sprint: number }>;

// ---------------------------------------------------------------------------------------------
// Service

export interface SprintServiceOptions {
  readonly config: UserConfigStore;
  readonly repositories: Pick<RepositoryService, 'getRules'>;
  readonly forgeProvider: ForgeProvider;
  /** After each write, the repository's cached reads are dropped and the task is read again. */
  readonly taskReads: Pick<
    TaskReadService,
    | 'getTask'
    | 'invalidate'
    | 'noteAttached'
    | 'attachedLately'
    | 'listSprintTasks'
    | 'listMilestones'
  > &
    Partial<Pick<TaskReadService, 'primeSprintBoard' | 'primeMilestones'>>;
  /** Creates the task of `createInActiveSprint`. Without it, that method throws. */
  readonly taskWrites?: Pick<TaskWriteService, 'createTask'>;
  /** Default: the closing comments of the forge (`SprintService.capacityHistory`). */
  readonly capacity?: CapacitySource;
  /** Current time, ISO 8601. Default: the system clock. */
  readonly now?: () => string;
  /** IANA time zone of the dates KanbAI writes. The system time zone when left out. */
  readonly timeZone?: string;
}

/**
 * Sprints: discovery from the `Sprint <N>` milestones of the followed repositories, the start of
 * a sprint, the addition of a task to the active sprint, the closing (`SprintClosing`), the check
 * of a closed sprint (`SprintConsistency`), the capacity history and meeting report
 * (`SprintReports`), and the teams found in the sprints of repositories without `teams`
 * (`SprintTeams`).
 * Business refusals are returned, forge errors thrown. Every write re-reads the tasks from the
 * forge first: a preview is never trusted.
 */
export interface SprintService
  extends SprintClosing, SprintConsistency, SprintReports, SprintTimeReports, SprintTeams {
  /** Every sprint of the followed repositories, grouped by number. */
  listSprints(): Promise<ListSprintsResult>;
  /**
   * The highest sprint with at least one open milestone, null when there is none. Throws when
   * the milestones of a followed repository cannot be read.
   */
  getActiveSprint(): Promise<Sprint | null>;
  /**
   * Sprint `sprint`, by default the active one, with its tasks filtered by `filters`. Unreadable
   * repositories are warnings, never an error: the board shows what can be read. Refuses with
   * `sprint-not-found` when no followed repository has sprint `sprint`.
   */
  sprintBoard(sprint?: number, filters?: BacklogFilters): Promise<SprintBoardResult>;
  /**
   * The active sprint, and whether the task is in it. Unreadable repositories are warnings: the
   * active sprint is the one the readable repositories show.
   */
  taskSprint(ref: TaskRef): Promise<TaskSprintResult>;
  /**
   * Highest `Sprint <N>` found, open or closed, plus 1. Throws when the milestones of a followed
   * repository cannot be read, since the number could then be taken.
   */
  nextSprintNumber(): Promise<number>;
  /** Checks a sprint start without writing anything. */
  previewStart(request: SprintStartPreviewRequest): Promise<SprintStartPreview>;
  /**
   * Starts the sprint: in each repository of the selection, creates the `Sprint <N>` milestone
   * (`Started on <date>.`, GitLab start date), assigns the issues and posts their start comments.
   * Throws `SprintStartIncompleteError` when a forge write fails half way.
   */
  start(request: SprintStartRequest): Promise<SprintStartResult>;
  /**
   * Adds a task to the active sprint: creates the milestone in its repository when missing,
   * assigns the issue and posts the added comment. The task is Not planned. A task that was in
   * the sprint and was taken out is put back without comment, with the state it had. Ready for work is not
   * checked: a task can always join the sprint under way; the story points its type requires, the
   * team and the sprint are.
   */
  addToActiveSprint(ref: TaskRef): Promise<AddToSprintResult>;
  /**
   * Creates a task (`TaskWriteService.createTask`) and adds it to the active sprint, as Not
   * planned, with the added comment. As for `addToActiveSprint`, Ready for work is not
   * checked; the story points its type requires, the team and the sprint are, before anything is
   * written. Throws `SprintAddAfterCreateError` when the task was created but could not be added.
   */
  createInActiveSprint(request: CreateTaskRequest): Promise<CreateInSprintResult>;
  /**
   * Takes a task out of the active sprint: removes the milestone from the issue, then posts the
   * removed comment. The closing no longer sees it; its sprint history shows it removed.
   */
  removeFromActiveSprint(ref: TaskRef): Promise<RemoveFromSprintResult>;
  /**
   * Queues an open task for the next sprint of the user's team: adds the `next-sprint` label
   * (`next-sprint:<team>` with a team), created when the repository lacks it. The sprint start
   * preselects these tasks and takes the label off the tasks it starts.
   */
  addToNextSprint(ref: TaskRef): Promise<NextSprintResult>;
  /** Takes a task out of the next sprint: removes its next sprint label. */
  removeFromNextSprint(ref: TaskRef): Promise<NextSprintResult>;
}

interface SprintsRead extends ClosingSprintsRead {
  /** First error of a repository whose milestones could not be read. */
  readonly error: unknown;
}

export function createSprintService(options: SprintServiceOptions): SprintService {
  const { config, repositories, forgeProvider, taskReads } = options;
  const now = options.now ?? (() => new Date().toISOString());
  const today = (): string => localDate(now(), options.timeZone);
  const limit = createLimiter(DEFAULT_READ_CONCURRENCY);
  const clientOf = (repo: RepoRef): ForgeClient => forgeProvider(repo.forge, repo.host);

  /** `cached`: reuse the milestones the task reads keep (Kanban, sprint of a task). */
  const readSprints = async ({ cached = false } = {}): Promise<SprintsRead> => {
    const current = await config.read();
    const { repos } = current;
    const team = userTeam(current);
    if (cached) {
      taskReads.primeMilestones?.(repos);
    }
    const reads = await Promise.all(
      repos.map(async (repo) => {
        try {
          const milestones = cached
            ? await taskReads.listMilestones(repo)
            : await clientOf(repo).listMilestones(repo.path);
          return { repo, milestones, error: null };
        } catch (error) {
          return { repo, milestones: null, error };
        }
      }),
    );
    const byNumber = new Map<number, SprintRepo[]>();
    const milestones = new Map<string, readonly ForgeMilestone[]>();
    const repoWarnings: RepoWarning[] = [];
    const otherTeams = new Set<string>();
    let firstError: unknown = null;
    for (const read of reads) {
      if (read.milestones === null) {
        firstError ??= read.error;
        repoWarnings.push({
          repo: read.repo,
          code: 'unreachable',
          message: `The milestones of ${describeRepo(read.repo)} could not be read: ${errorMessage(read.error)}`,
        });
        continue;
      }
      milestones.set(repoKey(read.repo), read.milestones);
      for (const milestone of read.milestones) {
        const number = parseSprintMilestoneTitle(milestone.title, team);
        if (number === null) {
          const otherTeam = parseSprintName(milestone.title)?.team;
          if (otherTeam != null) otherTeams.add(otherTeam);
          continue;
        }
        const list = byNumber.get(number) ?? [];
        list.push(toSprintRepo(read.repo, milestone));
        byNumber.set(number, list);
      }
    }
    const sprints = [...byNumber]
      .sort(([a], [b]) => b - a)
      .map(([number, list]) => toSprint(number, team, list));
    return {
      team,
      sprints,
      warnings: [...sprintWarnings(sprints), ...teamNotSetWarnings(team, sprints, otherTeams)],
      repoWarnings,
      error: firstError,
      repos,
      milestones,
    };
  };

  /** `readSprints`, throwing when a repository could not be read. */
  const readAllSprints = async (): Promise<SprintsRead> => {
    const read = await readSprints();
    if (read.repoWarnings.length > 0) throw read.error;
    return read;
  };

  const context: SprintContext = {
    readSprints,
    readAllSprints,
    clientOf,
    limit,
    now,
    today,
    timeZone: options.timeZone,
  };
  const reports = createSprintReports(context);
  const capacity: CapacitySource = options.capacity ?? reports;

  /**
   * Reads a task from the forge (never from a cache), without its readiness: adding to the active
   * sprint does not check Ready.
   */
  const readTask = async (ref: TaskRef): Promise<ReadTask | Unavailable> => {
    const current = await config.read();
    const { repos } = current;
    const repo = repos.find((followed) => sameRepo(followed, ref.repo));
    const name = `${ref.repo.path}#${String(ref.number)}`;
    if (repo === undefined) {
      return { ok: false, message: `${describeRepo(ref.repo)} is not followed.` };
    }
    const rules = await repositories.getRules(repo);
    if (!rules.ok) return { ok: false, message: `${name}: ${rules.message}` };
    const client = clientOf(repo);
    let issue: IssueSnapshot;
    try {
      issue = await client.getIssue(repo.path, ref.number);
    } catch (error) {
      if (error instanceof ForgeNotFoundError) {
        return {
          ok: false,
          message: `${describeRepo(repo)} has no issue #${String(ref.number)}, or your account cannot see it.`,
        };
      }
      throw error;
    }
    const teams = rulesTeams(rules.rules);
    const facts = deriveTask(issue, Object.keys(rules.rules.types), teams);
    return {
      ok: true,
      repo,
      client,
      rules: rules.rules,
      issue,
      facts,
      otherTeam: isOtherTeam(facts.team, teams, userTeam(current)) ? facts.team : null,
    };
  };

  /** `readTask`, plus its readiness, for the start of a sprint. */
  const inspect = async (ref: TaskRef): Promise<InspectedTask | Unavailable> => {
    const read = await readTask(ref);
    if (!read.ok) return read;
    const readiness = readReadiness(read.issue, read.rules);
    return { ...read, ready: readiness.ready, reasons: readiness.reasons };
  };

  /**
   * Reads a task back after a sprint write. `done` says what was written (`added to Sprint 4`),
   * for the error thrown when the read fails.
   */
  const readBack = async (
    task: TaskRef,
    done: string,
  ): Promise<{ task: TaskDetail; warnings: readonly RepoWarning[] }> => {
    const read = await taskReads.getTask(task);
    if (!read.ok) {
      throw new Error(
        `${task.repo.path}#${String(task.number)} was ${done}, but reading it back failed: ${read.message}`,
      );
    }
    return { task: read.task, warnings: read.warnings };
  };

  /**
   * Adds a read task to the active sprint: creates the milestone of its repository when
   * missing, attaches the issue, posts the added comment (none when `restore`: the task was in
   * the sprint and keeps its comments), removes the next sprint label, then reads the task back.
   * `progress` records the writes that went through; the read cache is cleared even when one of
   * them fails.
   */
  const attach = async (
    inspected: ReadTask,
    active: Sprint,
    team: string | null,
    existing: readonly ForgeMilestone[],
    {
      progress = { attached: false, commented: false },
      restore = false,
    }: { progress?: { attached: boolean; commented: boolean }; restore?: boolean } = {},
  ): Promise<Extract<AddToSprintResult, { readonly ok: true }>> => {
    const { repo, client, issue, facts } = inspected;
    const sprint = active.number;
    const title = sprintMilestoneTitle(sprint, team);
    const ensured = await ensureMilestone(
      repo,
      client,
      existing,
      sprint,
      team,
      active.startedOn ?? today(),
    );
    try {
      if (issue.milestone !== title) {
        await client.updateIssue(repo.path, issue.number, { milestone: title });
      }
      progress.attached = true;
      if (!restore) {
        await client.createComment(
          repo.path,
          issue.number,
          formatAddedComment({
            sprint,
            team,
            statusAtEntry: facts.status,
            estimatedSp: facts.estimate,
          }),
        );
        progress.commented = true;
      }
      await leaveNextSprintQueue(client, repo, issue, facts, team);
    } finally {
      // Also after a failed write: what went through must show on the next read.
      taskReads.invalidate(repo);
      if (progress.attached) taskReads.noteAttached(repo, { sprint, team }, [issue.number]);
    }
    const read = await readBack({ repo, number: issue.number }, `added to ${title}`);
    return {
      ok: true,
      sprint,
      team,
      milestoneCreated: ensured.created,
      restored: restore,
      ...read,
    };
  };

  /** Queues or unqueues a task, then reads it back. */
  const nextSprintWritten = async (
    task: TaskRef,
    team: string | null,
    label: string,
    done: string,
  ): Promise<Extract<NextSprintResult, { readonly ok: true }>> => {
    taskReads.invalidate(task.repo);
    const read = await readBack(task, `${done} the next sprint`);
    return { ok: true, team, label, ...read };
  };

  const sprintStart = createSprintStart({ ...context, inspect, capacity, taskReads });
  const closing = createSprintClosing({ ...context, taskReads });
  const time = createSprintTimeReports(context);

  return {
    ...closing,
    ...createSprintConsistency(context),
    ...reports,
    ...time,
    ...createSprintTeams({ repositories, readSprints: () => readSprints({ cached: true }) }),

    async listSprints() {
      const { sprints, warnings, repoWarnings } = await readSprints();
      return { sprints, warnings, repoWarnings };
    },

    async getActiveSprint() {
      return activeSprintOf((await readAllSprints()).sprints);
    },

    async taskSprint(ref) {
      const [read, found] = await Promise.all([
        readSprints({ cached: true }),
        taskReads.getTask(ref),
      ]);
      if (!found.ok) return found;
      const activeSprint = activeSprintOf(read.sprints);
      return {
        ok: true,
        activeSprint,
        inActiveSprint: activeSprint !== null && found.task.milestone === activeSprint.name,
        warnings: read.repoWarnings,
      };
    },

    async sprintBoard(number, filters = {}) {
      if (number === undefined) {
        await taskReads.primeSprintBoard?.();
      }
      const read = await readSprints({ cached: true });
      const sprint =
        number === undefined
          ? activeSprintOf(read.sprints)
          : read.sprints.find((candidate) => candidate.number === number);
      if (sprint === undefined) {
        return refusal(
          'sprint-not-found',
          `Sprint ${String(number)} does not exist in the followed repositories.`,
          { sprint: number ?? 0 },
        );
      }
      const tasks =
        sprint === null ? null : await taskReads.listSprintTasks(sprint.number, filters);
      return {
        ok: true,
        sprint,
        tasks: tasks?.items ?? [],
        sprintWarnings: read.warnings,
        warnings: uniqueRepoWarnings([...read.repoWarnings, ...(tasks?.warnings ?? [])]),
      };
    },

    async nextSprintNumber() {
      return ((await readAllSprints()).sprints[0]?.number ?? 0) + 1;
    },

    ...sprintStart,

    async addToActiveSprint(ref) {
      const sprints = await readAllSprints();
      const active = activeSprintOf(sprints.sprints);
      if (active === null) {
        return refusal(
          'no-active-sprint',
          'There is no active sprint. Start a sprint to add tasks to it.',
          {},
        );
      }
      const inspected = await readTask(ref);
      if (!inspected.ok) return refusal('task-unavailable', inspected.message, { task: ref });
      const { repo, client, rules, issue, facts } = inspected;
      const task: TaskRef = { repo, number: issue.number };
      const name = `${repo.path}#${String(issue.number)}`;
      const sprint = active.number;
      const { team } = sprints;
      const title = sprintMilestoneTitle(sprint, team);

      const attached = issue.milestone === title;
      const wasInSprint = await hasSprintComment(client, repo, issue.number, sprint, team, [
        'start',
        'added',
      ]);
      if (attached && wasInSprint) {
        return refusal('already-in-sprint', `${name} is already in ${title}.`, {
          task,
          sprint,
        });
      }
      const notOurs = otherTeamRefusal(inspected, sprints);
      if (notOurs !== null) return notOurs;
      if (facts.estimate === null && requiresStoryPoints(rules, facts.type)) {
        return refusal(
          'missing-story-points',
          `${name} has no estimate, and its type requires story points. Estimate it first.`,
          { task },
        );
      }
      const closed = closedMilestoneRefusal(sprints, repo, sprint, 'add tasks to it');
      if (closed !== null) return closed;

      const existing = sprints.milestones.get(repoKey(repo)) ?? [];
      return attach(inspected, active, team, existing, { restore: wasInSprint });
    },
    async removeFromActiveSprint(ref) {
      const sprints = await readAllSprints();
      const active = activeSprintOf(sprints.sprints);
      if (active === null) {
        return refusal('no-active-sprint', 'There is no active sprint.', {});
      }
      const inspected = await readTask(ref);
      if (!inspected.ok) return refusal('task-unavailable', inspected.message, { task: ref });
      const { repo, client, issue, facts } = inspected;
      const task: TaskRef = { repo, number: issue.number };
      const name = `${repo.path}#${String(issue.number)}`;
      const sprint = active.number;
      const { team } = sprints;
      const title = sprintMilestoneTitle(sprint, team);
      if (issue.milestone !== title) {
        return refusal('not-in-sprint', `${name} is not in ${title}.`, { task, sprint });
      }
      const closed = closedMilestoneRefusal(sprints, repo, sprint, 'change its tasks');
      if (closed !== null) return closed;
      // The comment first: when detaching then fails, the task is still in the sprint, and
      // removing it again finishes the job.
      await client.createComment(
        repo.path,
        issue.number,
        formatRemovedComment({ sprint, team, statusAtRemoval: facts.status }),
      );
      await client.updateIssue(repo.path, issue.number, { milestone: null });
      taskReads.invalidate(repo);
      return { ok: true, sprint, team, ...(await readBack(task, `removed from ${title}`)) };
    },

    async addToNextSprint(ref) {
      const sprints = await readAllSprints();
      const inspected = await readTask(ref);
      if (!inspected.ok) return refusal('task-unavailable', inspected.message, { task: ref });
      const { repo, client, issue, facts } = inspected;
      const task: TaskRef = { repo, number: issue.number };
      const name = `${repo.path}#${String(issue.number)}`;
      const { team } = sprints;
      const label = nextSprintLabel(team);
      if (issue.state !== 'open') {
        return refusal('task-closed', `${name} is closed: reopen it to queue it.`, { task });
      }
      const notOurs = otherTeamRefusal(inspected, sprints);
      if (notOurs !== null) return notOurs;
      const active = activeSprintOf(sprints.sprints);
      if (active !== null && issue.milestone === sprintMilestoneTitle(active.number, team)) {
        return refusal(
          'already-in-sprint',
          `${name} is in ${active.name}, the active sprint. Its closing carries it over to the next sprint when it is not done.`,
          { task, sprint: active.number },
        );
      }
      if (facts.nextSprintTeams.includes(team)) {
        return refusal('already-in-next-sprint', `${name} is already in the next sprint.`, {
          task,
        });
      }
      await ensureNextSprintLabel(client, repo.path, team);
      await client.addLabels(repo.path, issue.number, [label]);
      return nextSprintWritten(task, team, label, 'queued for');
    },

    async removeFromNextSprint(ref) {
      const team = userTeam(await config.read());
      const inspected = await readTask(ref);
      if (!inspected.ok) return refusal('task-unavailable', inspected.message, { task: ref });
      const { repo, client, issue, facts } = inspected;
      const task: TaskRef = { repo, number: issue.number };
      const name = `${repo.path}#${String(issue.number)}`;
      const label = nextSprintLabel(team);
      if (!facts.nextSprintTeams.includes(team)) {
        return refusal('not-in-next-sprint', `${name} is not in the next sprint.`, { task });
      }
      await client.removeLabels(repo.path, issue.number, [label]);
      return nextSprintWritten(task, team, label, 'taken out of');
    },

    async createInActiveSprint(request) {
      if (options.taskWrites === undefined) {
        throw new Error('createInActiveSprint needs the task write service.');
      }
      const sprints = await readAllSprints();
      const active = activeSprintOf(sprints.sprints);
      if (active === null) {
        return refusal(
          'no-active-sprint',
          'There is no active sprint. Start a sprint to add tasks to it.',
          {},
        );
      }
      const sprint = active.number;
      const { team } = sprints;
      const title = sprintMilestoneTitle(sprint, team);
      // The checks that need the rules: `createTask` refuses an unfollowed repository, invalid
      // rules or an unknown type itself.
      const repo = (await config.read()).repos.find((followed) => sameRepo(followed, request.repo));
      if (repo !== undefined) {
        const rules = await repositories.getRules(repo);
        if (rules.ok) {
          const teams = rulesTeams(rules.rules);
          if (request.team !== undefined && isOtherTeam(request.team, teams, team)) {
            return refusal(
              'other-team',
              `The team ${request.team} is not ${team ?? 'yours'}: a task of another team cannot enter ${title}.`,
              { team: request.team },
            );
          }
          if (
            rulesForType(rules.rules, request.type) !== null &&
            request.storyPoints === undefined &&
            requiresStoryPoints(rules.rules, request.type)
          ) {
            return refusal(
              'missing-story-points',
              `The type ${request.type} requires story points to enter ${title}. Give an estimate.`,
              { type: request.type },
            );
          }
        }
        const closed = closedMilestoneRefusal(sprints, repo, sprint, 'add tasks to it');
        if (closed !== null) return closed;
      }

      const created = await options.taskWrites.createTask(request);
      if (!created.ok) return created;
      const ref: TaskRef = { repo: created.task.repo, number: created.task.number };
      const progress = { attached: false, commented: false };
      try {
        const inspected = await readTask(ref);
        if (!inspected.ok) throw new Error(inspected.message);
        return await attach(
          inspected,
          active,
          team,
          sprints.milestones.get(repoKey(inspected.repo)) ?? [],
          { progress },
        );
      } catch (error) {
        taskReads.invalidate(ref.repo);
        if (progress.attached) taskReads.noteAttached(ref.repo, { sprint, team }, [ref.number]);
        const step = progress.commented ? 'added' : progress.attached ? 'attached' : 'created';
        throw new SprintAddAfterCreateError(ref, title, sprint, step, error);
      }
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Helpers

/**
 * Why a task cannot join a sprint of the user's team: it sits in the open sprint of another team
 * (`in-other-sprint`), or belongs to another team (`other-team`). Null when it can.
 */
function otherTeamRefusal(
  inspected: ReadTask,
  sprints: Pick<SprintsRead, 'team' | 'milestones'>,
):
  | Refusal<'in-other-sprint', { readonly task: TaskRef; readonly sprint: string }>
  | Refusal<'other-team', { readonly task: TaskRef; readonly team: string }>
  | null {
  const { repo, issue } = inspected;
  const task: TaskRef = { repo, number: issue.number };
  const name = `${repo.path}#${String(issue.number)}`;
  const otherSprint = otherOpenSprint(
    issue.milestone,
    sprints.milestones.get(repoKey(repo)),
    sprints.team,
  );
  if (otherSprint !== null) {
    return refusal(
      'in-other-sprint',
      `${name} is in ${otherSprint}, a sprint of another team that is still open. Take it out of that sprint first.`,
      { task, sprint: otherSprint },
    );
  }
  if (inspected.otherTeam !== null) {
    return refusal(
      'other-team',
      `${name} belongs to the team ${inspected.otherTeam}, not to ${sprints.team ?? 'yours'}.`,
      { task, team: inspected.otherTeam },
    );
  }
  return null;
}

/**
 * The refusal of a write on the tasks of a sprint whose milestone is closed in `repo`. `action`
 * says what reopening it allows (`add tasks to it`). Null when the milestone is not closed.
 */
function closedMilestoneRefusal(
  sprints: Pick<SprintsRead, 'team' | 'milestones'>,
  repo: RepoRef,
  sprint: number,
  action: string,
): Refusal<'sprint-milestone-closed', { readonly repo: RepoRef; readonly sprint: number }> | null {
  const title = sprintMilestoneTitle(sprint, sprints.team);
  const milestone = findSprintMilestone(sprints.milestones, repo, sprint, sprints.team);
  if (milestone?.state !== 'closed') return null;
  return refusal(
    'sprint-milestone-closed',
    `The ${title} milestone of ${describeRepo(repo)} is closed. Reopen it on the forge to ${action}.`,
    { repo, sprint },
  );
}

function toSprintRepo(repo: RepoRef, milestone: ForgeMilestone): SprintRepo {
  const parsed = parseMilestoneDescription(milestone.description);
  return {
    repo,
    state: milestone.state,
    startedOn: parsed.startedOn ?? milestone.startDate ?? null,
    closedOn:
      parsed.closedOn ?? (milestone.state === 'closed' ? (milestone.dueDate ?? null) : null),
  };
}

function toSprint(number: number, team: string | null, repos: readonly SprintRepo[]): Sprint {
  const open = repos.filter((repo) => repo.state === 'open').length;
  const state: SprintState = open === repos.length ? 'active' : open === 0 ? 'closed' : 'mixed';
  const started = repos.flatMap((repo) => (repo.startedOn === null ? [] : [repo.startedOn])).sort();
  const closed = repos.flatMap((repo) => (repo.closedOn === null ? [] : [repo.closedOn])).sort();
  return {
    number,
    team,
    name: sprintName(number, team),
    state,
    repos,
    startedOn: started[0] ?? null,
    closedOn: state === 'closed' ? (closed.at(-1) ?? null) : null,
  };
}

function teamNotSetWarnings(
  team: string | null,
  sprints: readonly Sprint[],
  otherTeams: ReadonlySet<string>,
): SprintWarning[] {
  if (team !== null || sprints.length > 0 || otherTeams.size === 0) return [];
  const teams = [...otherTeams].sort();
  const named = teams.map((key) => `\`${key}\``).join(', ');
  return [
    {
      code: 'team-not-set',
      teams,
      message: `No team is set, and the followed repositories only have sprints of teams (${named}), so no sprint is shown. Pick your team on the Repositories screen or with \`kanbai team <key>\`.`,
    },
  ];
}

function sprintWarnings(sprints: readonly Sprint[]): SprintWarning[] {
  const warnings: SprintWarning[] = [];
  const open = sprints.filter((sprint) => sprint.state !== 'closed');
  const [active] = open;
  if (active !== undefined && open.length > 1) {
    warnings.push({
      code: 'multiple-open',
      sprints: open.map((sprint) => sprint.number),
      message: `${open.map((sprint) => sprint.name).join(', ')} all have open milestones. ${active.name} is the active one; close the others on the forge.`,
    });
  }
  for (const sprint of sprints) {
    if (sprint.state !== 'mixed') continue;
    const openRepos = sprint.repos.filter((repo) => repo.state === 'open').map((repo) => repo.repo);
    const closedRepos = sprint.repos
      .filter((repo) => repo.state === 'closed')
      .map((repo) => repo.repo);
    warnings.push({
      code: 'mixed-state',
      sprint: sprint.number,
      open: openRepos,
      closed: closedRepos,
      message: `The ${sprint.name} milestones disagree: open in ${openRepos.map(describeRepo).join(', ')}, closed in ${closedRepos.map(describeRepo).join(', ')}.`,
    });
  }
  return warnings;
}
