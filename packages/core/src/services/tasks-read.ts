import { rulesTeams, type RepoRules } from '../config/repo-rules.js';
import { userTeam, type UserConfigStore } from '../config/user-config.js';
import { backlogComparator, compareBacklog, type BacklogSort } from '../domain/backlog.js';
import { parseIssueBody, type Criterion } from '../domain/issue-body.js';
import type { SprintId } from '../domain/sprint-records.js';
import { isOtherTeam } from '../domain/task.js';
import { isTracked, trackedIntervals, type TrackedInterval } from '../domain/time-tracking.js';
import type { IssueSnapshot, RepoRef, TaskRef } from '../domain/types.js';
import { ForgeNotFoundError } from '../forge/errors.js';
import type {
  ForgeChangeRequest,
  ForgeClient,
  ForgeComment,
  ForgeMilestone,
  RepoBacklogBundle,
  RepoSprintBoardBundle,
} from '../forge/forge-client.js';
import { matches, toItem, type BacklogFilters, type BacklogItem } from './backlog-items.js';
import { createReadinessSync } from './readiness-sync.js';
import {
  REPO_RULES_FILE,
  type InvalidRulesRefusal,
  type MissingRulesRefusal,
  type RepoNotFoundRefusal,
} from './repo-rules-read.js';
import type {
  ForgeProvider,
  GetRulesResult,
  RepoRulesSource,
  RepositoryService,
} from './repositories.js';
import {
  createLimiter,
  ignoreRejection,
  DEFAULT_READ_CONCURRENCY,
  batchValue,
  describeRepo,
  errorMessage,
  readStatusEvents,
  groupByHost,
  refFormatter,
  repoKey,
  refusal,
  type Read,
  type Refusal,
  type RepoWarning,
  withLateIssues,
} from './common.js';
import { sprintRecordsOf } from './sprint-history.js';
import {
  createRepoCaches,
  memo,
  memoIn,
  type RefFormatter,
  type RepoCache,
  type TaskSources,
} from './task-read-cache.js';
import {
  activeSprintNumber,
  isSprintOfOtherTeam,
  otherOpenSprint,
  sprintMilestoneTitle,
} from './sprint-model.js';
import {
  blockHistory,
  sprintHistory,
  toTaskComment,
  type BlockCycle,
  type TaskComment,
  type TaskSprintHistory,
} from './task-history.js';

const byNumber = (a: IssueSnapshot, b: IssueSnapshot): number => a.number - b.number;

export interface BacklogResult {
  /** Open tasks of every readable followed repository, in the order asked (backlog order by default). */
  readonly items: readonly BacklogItem[];
  readonly warnings: readonly RepoWarning[];
}

/** A task of a sprint, as the Kanban shows it: open or closed. */
export interface SprintTaskItem extends BacklogItem {
  /**
   * The task has a start comment of the sprint and no added comment. False for a task added
   * during the sprint, or attached to the milestone on the forge (Not planned).
   */
  readonly planned: boolean;
}

export interface SprintTasksResult {
  readonly sprint: number;
  /** Team of the sprint: the user's, null when they have none. */
  readonly team: string | null;
  /** Tasks of the `Sprint <N>` milestone of every readable followed repository, in backlog order. */
  readonly items: readonly SprintTaskItem[];
  readonly warnings: readonly RepoWarning[];
}

export interface AvailableForAgentsResult {
  /** The active sprint, null when there is none (then `items` is empty). */
  readonly sprint: number | null;
  /** Team of the sprint: the user's, null when they have none. */
  readonly team: string | null;
  /** To do, unassigned, not blocked tasks of the active sprint, in backlog order. */
  readonly items: readonly BacklogItem[];
  readonly warnings: readonly RepoWarning[];
}

/** Everything KanbAI shows about one task. */
export interface TaskDetail extends BacklogItem {
  readonly authorLogin: string;
  readonly description: string;
  /**
   * Where the browser opens the files the description and comments link as `/uploads/…` (GitLab:
   * `https://<host>/-/project/<id>`), null on GitHub. See `IssueSnapshot.uploadsUrl`.
   */
  readonly uploadsUrl: string | null;
  readonly definitionOfDone: {
    /** Content of the section, null when the body has none. */
    readonly text: string | null;
    readonly criteria: readonly Criterion[];
  };
  /** Comments, oldest first. */
  readonly comments: readonly TaskComment[];
  /** Block cycles, oldest first. */
  readonly blockHistory: readonly BlockCycle[];
  /** One entry per sprint the task was part of, lowest sprint first. */
  readonly sprintHistory: readonly TaskSprintHistory[];
  /**
   * Pull/merge requests linked to the issue, open or merged: those that close it, then those that
   * only mention it. A hint only.
   */
  readonly linkedChangeRequests: readonly ForgeChangeRequest[];
  /**
   * Time tracking, derived from the label, state and native status events. The status events come
   * with the task bundle, else from `ForgeClient.listStatusEvents`.
   */
  readonly timeTracking: TaskTimeTracking;
}

/** The time tracked on a task, in every sprint and outside sprints. */
export interface TaskTimeTracking {
  /** Tracked now: open, In progress and not paused. */
  readonly running: boolean;
  /**
   * Tracked periods, oldest first; the last one has `to: null` while running. The total is
   * computed by the reader (`trackedMs`), so that a running period counts up to now.
   */
  readonly intervals: readonly TrackedInterval[];
}

/** The repository of the task is not followed. */
export type TaskRepoNotFollowedRefusal = Refusal<'not-followed', { readonly repo: RepoRef }>;

/** The repository has no issue with that number (or it is a pull/merge request). */
export type TaskNotFoundRefusal = Refusal<'task-not-found', { readonly task: TaskRef }>;

export type GetTaskResult =
  | { readonly ok: true; readonly task: TaskDetail; readonly warnings: readonly RepoWarning[] }
  | TaskRepoNotFollowedRefusal
  | TaskNotFoundRefusal
  | RepoNotFoundRefusal
  | MissingRulesRefusal
  | InvalidRulesRefusal;

export interface TaskReadServiceOptions {
  readonly config: UserConfigStore;
  readonly forgeProvider: ForgeProvider;
  /** Rules of the followed repositories, cached by the repository service. */
  readonly repositories: Pick<RepositoryService, 'getRules' | 'rulesRefused' | 'refresh'> &
    Partial<Pick<RepositoryService, 'needsLabelProvisioning' | 'registerRead'>>;
  /** Tasks whose readiness is computed at the same time. Default `DEFAULT_READ_CONCURRENCY`. */
  readonly concurrency?: number;
}

/**
 * Reads of the backlog and of task details, for the UI and the CLI. Every task it returns had
 * its readiness synchronized (`readReadiness`, then `writeReadiness`), so the `ready` label is
 * kept in line here.
 * Forge reads are cached in memory per repository until `invalidate` or `refreshAll`.
 */
export interface TaskReadService {
  /**
   * Open issues of every followed repository whose rules are valid, filtered, in the order of
   * `sort` (backlog order, `priority`, by default), without the tasks of other teams
   * (`isOtherTeam`). Repositories that cannot be read are reported in `warnings`, never thrown.
   */
  listBacklog(filters?: BacklogFilters, sort?: BacklogSort): Promise<BacklogResult>;
  /** Tasks of the active sprint that are To do, unassigned and not blocked. */
  listAvailableForAgents(): Promise<AvailableForAgentsResult>;
  /**
   * Tasks of the milestones of sprint N of the user's team, open and closed, filtered, in backlog
   * order, each with whether it was planned. Repositories that cannot be read are reported in
   * `warnings`.
   */
  listSprintTasks(sprint: number, filters?: BacklogFilters): Promise<SprintTasksResult>;
  /**
   * Everything about one task, open or closed. Business refusals are returned; other forge
   * errors are thrown.
   */
  getTask(ref: TaskRef): Promise<GetTaskResult>;
  /** Milestones of `repo`, cached per repository until `invalidate(repo)` or `refreshAll()`. */
  listMilestones(repo: RepoRef): Promise<readonly ForgeMilestone[]>;
  /**
   * Starts the sprint board bundle read of every followed repository, when the forge has one:
   * rules, labels, milestones, and the issues and comments of open milestones are then read
   * together, instead of one after the other. Resolves once the reads that need cached milestones
   * to start are done; the others are shared by the reads that follow.
   */
  primeSprintBoard?(): Promise<void>;
  /**
   * Starts reading the milestones of `repos` not read yet, several repositories of a host in one
   * request when the forge can, for the `listMilestones` calls that follow.
   */
  primeMilestones?(repos: readonly RepoRef[]): void;
  /** Forgets what was read from a repository: the next read goes to the forge. */
  invalidate(repo: RepoRef): void;
  /**
   * Tells that KanbAI just attached these issues to the milestone of `sprint`. The forge may
   * list a milestone's issues a few seconds after they were attached (GitHub does): until it
   * lists them, or for `ATTACHED_HINT_MS` at most, the sprint reads fetch them one by one
   * (`getIssue` is up to date at once) and keep those still in the milestone.
   */
  noteAttached(repo: RepoRef, sprint: SprintId, numbers: readonly number[]): void;
  /**
   * The issues noted by `noteAttached` for the milestone of `sprint` that the forge may not list
   * yet. Reads of the sprint milestone read them one by one too.
   */
  attachedLately(repo: RepoRef, sprint: SprintId): readonly number[];
  /**
   * Tells that KanbAI just created this issue. The forge may list a new issue a moment after
   * creating it: until it lists it, or for `CREATED_HINT_MS` at most, the backlog reads fetch it
   * by number (`getIssue` is up to date at once) and keep it while it is open, so that it shows
   * at its place in every order and filter of `listBacklog`.
   */
  noteCreated(repo: RepoRef, number: number): void;
  /** Forgets everything read, the repository rules included. */
  refreshAll(): void;
}

type RulesRead =
  | { readonly ok: true; readonly rules: RepoRules; readonly warnings: readonly RepoWarning[] }
  | Exclude<GetRulesResult, { ok: true }>;

/** How long issues KanbAI attached to a sprint are read one by one while the forge does not list them. */
export const ATTACHED_HINT_MS = 5 * 60 * 1000;

/** How long issues KanbAI created are read one by one while the forge does not list them. */
export const CREATED_HINT_MS = 5 * 60 * 1000;

export function createTaskReadService(options: TaskReadServiceOptions): TaskReadService {
  const { config, forgeProvider, repositories } = options;
  const limit = createLimiter(options.concurrency ?? DEFAULT_READ_CONCURRENCY);
  const caches = createRepoCaches();
  const { cacheOf, forgetEarlyReads } = caches;
  // Last label provisioning error of each repository, reported until it succeeds or `refreshAll`.
  // `getRules` reports it only on the read that ran provisioning.
  const provisioningErrors = new Map<string, string>();
  const sync = createReadinessSync(limit);

  const clientOf = (repo: RepoRef): ForgeClient => forgeProvider(repo.forge, repo.host);

  /**
   * Starts `read` before the rules of `repo` are known, unless they were refused last time: a
   * broken repository costs no read in vain until its rules are read without refusal.
   */
  const readEarly = (repo: RepoRef, read: () => Promise<unknown>): void => {
    if (!repositories.rulesRefused(repo)) ignoreRejection(read());
  };

  /** The rules of `repo`. A refusal or a failure forgets the reads started before them. */
  const readRules = async (repo: RepoRef): Promise<RulesRead> => {
    const read = await repositories.getRules(repo).catch((error: unknown) => {
      forgetEarlyReads(repo);
      throw error;
    });
    if (!read.ok) {
      forgetEarlyReads(repo);
      return read;
    }
    const key = repoKey(repo);
    if (read.labelProvisioningError !== undefined) {
      provisioningErrors.set(key, read.labelProvisioningError);
    } else if (read.labels !== undefined) {
      provisioningErrors.delete(key);
    }
    const error = provisioningErrors.get(key);
    const warnings: RepoWarning[] =
      error === undefined
        ? []
        : [
            {
              repo,
              code: 'label-provisioning-failed',
              message: `The KanbAI labels of ${describeRepo(repo)} could not be created: ${error}`,
            },
          ];
    return { ok: true, rules: read.rules, warnings };
  };

  /** Issues KanbAI just created, by repository: number → until when it is read by number. */
  const created = new Map<string, Map<number, number>>();

  /** The numbers created in `repo` lately, the expired hints dropped. */
  const createdIn = (repo: RepoRef): Map<number, number> => {
    const hints = created.get(repoKey(repo)) ?? new Map<number, number>();
    const now = Date.now();
    for (const [number, until] of hints) if (now > until) hints.delete(number);
    return hints;
  };

  /**
   * Merges open issues returned by the forge with recently created issues (`noteCreated`) that
   * the forge may not list yet.
   */
  const mergeLateOpenIssues = async (
    client: ForgeClient,
    repo: RepoRef,
    listed: readonly IssueSnapshot[],
  ): Promise<IssueSnapshot[]> => {
    const hints = createdIn(repo);
    const hinted = [...hints.keys()];
    const issues = await withLateIssues(
      client,
      repo.path,
      listed,
      hinted,
      limit,
      (issue) => issue.state === 'open',
    );
    const kept = new Set(issues.map((issue) => issue.number));
    for (const number of hinted) if (!kept.has(number)) hints.delete(number);
    for (const issue of listed) hints.delete(issue.number);
    return issues;
  };

  /**
   * The open issues of `repo`: those the forge lists, plus those KanbAI created lately that it
   * does not list yet, read by number and kept while open. A listed, closed or deleted one is no
   * longer hinted.
   */
  const openIssues = async (client: ForgeClient, repo: RepoRef): Promise<IssueSnapshot[]> => {
    const listed = await client.listOpenIssues(repo.path);
    return mergeLateOpenIssues(client, repo, listed);
  };

  /** The open issues of `repo`, cached; `read` reads them when they are not. */
  const loadOpenIssues = (
    repo: RepoRef,
    read = () => openIssues(clientOf(repo), repo),
  ): Promise<IssueSnapshot[]> => {
    const cache = cacheOf(repo);
    return memo(
      () => cache.openIssues,
      (promise) => (cache.openIssues = promise),
      read,
    );
  };

  /** The milestones of `repo`, cached; `read` reads them when they are not. */
  const loadMilestones = (
    repo: RepoRef,
    read: () => Promise<readonly ForgeMilestone[]> = () => clientOf(repo).listMilestones(repo.path),
  ): Promise<readonly ForgeMilestone[]> => {
    const cache = cacheOf(repo);
    return memo(
      () => cache.milestones,
      (promise) => (cache.milestones = promise),
      read,
    );
  };

  /**
   * Hands the repository and rules file of a bundle to the repository service, which reads them
   * over REST when the bundle failed (`null`).
   */
  const registerBundleRules = (
    repo: RepoRef,
    bundle: Promise<RepoRulesSource | null>,
    includeLabels: boolean,
  ): void => {
    const rules = bundle.then((read) =>
      read === null
        ? null
        : {
            repository: read.repository,
            file: read.file,
            ...(read.labels === undefined ? {} : { labels: read.labels }),
          },
    );
    ignoreRejection(rules);
    repositories.registerRead?.(repo, rules, includeLabels);
  };

  /**
   * Seeds the milestones of `repo` with `read`, started only when they are neither cached nor being
   * read. A failed read is not cached, and its rejection is handled here.
   */
  const seedMilestones = (repo: RepoRef, read: () => Promise<readonly ForgeMilestone[]>): void => {
    ignoreRejection(loadMilestones(repo, read));
  };

  /**
   * Seeds the caches of `repo` with its backlog bundle (null when it failed): rules and labels,
   * milestones and open issues. What the bundle could not give is read with the fine-grained
   * methods, as without bundle.
   */
  const attachBacklogBundle = (
    repo: RepoRef,
    bundle: Promise<RepoBacklogBundle | null>,
    includeLabels: boolean,
  ): void => {
    const client = clientOf(repo);
    registerBundleRules(repo, bundle, includeLabels);
    seedMilestones(repo, () =>
      bundle.then((read) => read?.milestones ?? client.listMilestones(repo.path)),
    );
    ignoreRejection(
      loadOpenIssues(repo, () =>
        bundle.then((read) =>
          read === null
            ? openIssues(client, repo)
            : mergeLateOpenIssues(client, repo, read.openIssues),
        ),
      ),
    );
  };

  /**
   * Caches the sprint issues of a sprint board bundle, with the comments it read: those KanbAI
   * attached lately and the forge does not list yet are added, as `loadSprintIssues` does. An open
   * milestone of `milestones` the bundle left out is not asked to a bundle again.
   * `cache` is the cache of `repo` when the bundle read started: when `invalidate` or `refreshAll`
   * dropped it in between, the answer, older than the write that dropped it, fills nothing.
   */
  const storeSprintIssues = async (
    repo: RepoRef,
    cache: RepoCache,
    milestones: RepoSprintBoardBundle['milestones'],
    milestoneIssues: RepoSprintBoardBundle['milestoneIssues'],
  ): Promise<void> => {
    const client = clientOf(repo);
    for (const milestone of milestones) {
      if (milestone.state === 'open' && !(milestone.title in milestoneIssues)) {
        cache.unbundledSprints.add(milestone.title);
      }
    }
    await Promise.all(
      Object.entries(milestoneIssues).map(async ([title, entries]) => {
        const listed = entries.map((entry) => entry.issue);
        const hinted = attachedTo(repo, title);
        for (const issue of listed) hinted.delete(issue.number);
        const issues =
          hinted.size === 0
            ? listed
            : await withLateIssues(
                client,
                repo.path,
                listed,
                hinted,
                limit,
                (issue) => issue.milestone === title,
              );
        cache.sprintIssues.set(title, Promise.resolve(issues));
        const comments = new Map<number, readonly ForgeComment[]>();
        for (const entry of entries) {
          if (entry.comments !== null) comments.set(entry.issue.number, entry.comments);
        }
        cache.sprintComments.set(title, comments);
      }),
    );
  };

  /**
   * Seeds the caches of `repo` with its sprint board bundle (null when it failed): rules and
   * labels, milestones, and the issues and comments of its open milestones, cached before the
   * milestones are given so that the sprint read that follows finds them.
   */
  const attachSprintBoardBundle = (
    repo: RepoRef,
    bundle: Promise<RepoSprintBoardBundle | null>,
    includeLabels: boolean,
  ): void => {
    const cache = cacheOf(repo);
    registerBundleRules(repo, bundle, includeLabels);
    seedMilestones(repo, () =>
      bundle.then(async (read) => {
        if (read === null) return clientOf(repo).listMilestones(repo.path);
        await storeSprintIssues(repo, cache, read.milestones, read.milestoneIssues);
        return read.milestones;
      }),
    );
  };

  const loadBacklog = (repo: RepoRef, rules: RepoRules, refs: RefFormatter) => {
    const cache = cacheOf(repo, refs);
    return memo(
      () => cache.backlog,
      (promise) => (cache.backlog = promise),
      async () => {
        const client = clientOf(repo);
        // The forge lists in no particular order: by number, warnings come in a stable order.
        const issues = [...(await loadOpenIssues(repo))].sort(byNumber);
        const reads = await Promise.all(
          issues.map(async (issue) => {
            const ref = refs(repo, issue.number);
            const readiness = await sync(client, repo, ref, issue, rules);
            return { item: toItem(repo, ref, issue, rules, readiness.value), readiness };
          }),
        );
        return {
          value: reads.map((read) => read.item),
          warnings: reads.flatMap((read) => read.readiness.warnings),
        };
      },
    );
  };

  /** Issues KanbAI just attached to a sprint milestone, by repository and milestone title. */
  const attached = new Map<string, Map<string, { numbers: Set<number>; until: number }>>();

  /** The numbers attached to the sprint milestone `sprint` lately, the expired hints dropped. */
  const attachedTo = (repo: RepoRef, sprint: string): Set<number> => {
    const hint = attached.get(repoKey(repo))?.get(sprint);
    if (hint === undefined) return new Set();
    if (Date.now() > hint.until) {
      attached.get(repoKey(repo))?.delete(sprint);
      return new Set();
    }
    return hint.numbers;
  };

  /**
   * The issues of the sprint milestone `title`, those the forge lists and those KanbAI attached
   * lately (`noteAttached`), without the repository rules: read while the rules are.
   */
  const loadSprintIssues = (repo: RepoRef, title: string) => {
    const { sprintIssues } = cacheOf(repo);
    return memoIn(sprintIssues, title, async () => {
      const hinted = attachedTo(repo, title);
      // A repository without the milestone has no task in the sprint: no issue read when the
      // milestones are known. Unknown, they are not waited for: listing the issues of a missing
      // milestone answers none, and is as quick as reading the milestones first.
      const milestones = await cacheOf(repo).milestones?.catch(() => undefined);
      if (
        hinted.size === 0 &&
        milestones !== undefined &&
        !milestones.some((milestone) => milestone.title === title)
      ) {
        return [];
      }
      const client = clientOf(repo);
      const listed = await client.listIssuesByMilestone(repo.path, title).catch((error) => {
        if (hinted.size > 0 && error instanceof ForgeNotFoundError) return [];
        throw error;
      });
      // The issues the forge does not list yet: read one by one, kept while in the milestone.
      for (const issue of listed) hinted.delete(issue.number);
      return withLateIssues(
        client,
        repo.path,
        listed,
        hinted,
        limit,
        (issue) => issue.milestone === title,
      );
    });
  };

  const loadSprintTasks = (
    repo: RepoRef,
    rules: RepoRules,
    refs: RefFormatter,
    sprint: number,
    team: string | null,
  ) => {
    const { sprints } = cacheOf(repo, refs);
    const title = sprintMilestoneTitle(sprint, team);
    return memoIn(sprints, title, async (): Promise<Read<readonly SprintTaskItem[]>> => {
      const client = clientOf(repo);
      const issues = await loadSprintIssues(repo, title);
      const preloadedComments = cacheOf(repo).sprintComments.get(title);
      const reads = await Promise.all(
        issues.map(async (issue) => {
          const ref = refs(repo, issue.number);
          const cachedComments = preloadedComments?.get(issue.number);
          const [readiness, comments] = await Promise.all([
            sync(client, repo, ref, issue, rules),
            cachedComments !== undefined
              ? Promise.resolve(cachedComments)
              : limit(() => client.listComments(repo.path, issue.number)),
          ]);
          const base = toItem(repo, ref, issue, rules, readiness.value);
          const item: SprintTaskItem = {
            ...base,
            nextSprint: base.nextSprintTeams.includes(team),
            planned: sprintRecordsOf(comments, sprint, team).planned,
          };
          return { item, readiness };
        }),
      );
      return {
        value: reads.map((read) => read.item),
        warnings: reads.flatMap((read) => read.readiness.warnings),
      };
    });
  };

  /**
   * Backlog items of every followed repository, without the tasks of other teams, unfiltered and
   * unsorted.
   */
  const readAll = async (): Promise<{
    /** Repositories whose backlog was read. */
    repos: readonly RepoRef[];
    /** Team of the user, null when they have none. */
    team: string | null;
    items: BacklogItem[];
    warnings: RepoWarning[];
  }> => {
    const current = await config.read();
    const { repos } = current;
    const team = userTeam(current);
    const refs = refFormatter(repos);
    // The rules, labels, milestones and open issues of every repository of a host in one bundle
    // read, when the forge has one, ahead of the reads below that then share it.
    const backlogRepos = repos.filter(
      (repo) => !repositories.rulesRefused(repo) && cacheOf(repo).openIssues === undefined,
    );
    for (const hostRepos of groupByHost(backlogRepos)) {
      const client = clientOf(hostRepos[0]);
      if (client.readMultiRepoBacklog === undefined) continue;
      const needsLabels = (repo: RepoRef) => repositories.needsLabelProvisioning?.(repo) ?? false;
      const batch = client.readMultiRepoBacklog(
        hostRepos.map((repo) => repo.path),
        {
          rulesFile: REPO_RULES_FILE,
          includeLabels: hostRepos.some(needsLabels),
          includeMilestones: hostRepos.some((repo) => cacheOf(repo).milestones === undefined),
        },
      );
      for (const repo of hostRepos) {
        attachBacklogBundle(repo, batchValue(batch, repo), needsLabels(repo));
      }
    }
    const results = await Promise.all(
      repos.map(async (repo) => {
        try {
          readEarly(repo, () => loadOpenIssues(repo));
          const rules = await readRules(repo);
          if (!rules.ok) {
            return { repo: null, items: [], warnings: [refusalWarning(repo, rules)] };
          }
          const backlog = await loadBacklog(repo, rules.rules, refs);
          const teams = rulesTeams(rules.rules);
          const visible = backlog.value.filter((item) => !isOtherTeam(item.team, teams, team));
          const sprints = await withOtherSprints(repo, visible, team);
          return {
            repo,
            items: sprints.value,
            warnings: [
              ...rules.warnings,
              ...teamWarnings(repo, teams, team),
              ...backlog.warnings,
              ...sprints.warnings,
            ],
          };
        } catch (error) {
          return { repo: null, items: [], warnings: [unreachableWarning(repo, error)] };
        }
      }),
    );
    return {
      repos: results.flatMap((result) => (result.repo === null ? [] : [result.repo])),
      team,
      items: results.flatMap((result) => result.items),
      warnings: results.flatMap((result) => result.warnings),
    };
  };

  /**
   * The items with their `otherSprint` and `nextSprint`, which depend on the user's team. The milestones are read
   * only when an item is in a sprint of another team; when they cannot be read, none is taken as
   * open (the sprint start checks again) and an `other-sprints-unreadable` warning says so.
   */
  const withOtherSprints = async <T extends BacklogItem>(
    repo: RepoRef,
    items: readonly T[],
    team: string | null,
  ): Promise<Read<T[]>> => {
    const warnings: RepoWarning[] = [];
    const milestones = items.some((item) => isSprintOfOtherTeam(item.milestone, team))
      ? await loadMilestones(repo).catch((error: unknown) => {
          warnings.push(otherSprintsWarning(repo, error));
          return undefined;
        })
      : undefined;
    return {
      value: items.map((item) => ({
        ...item,
        otherSprint: otherOpenSprint(item.milestone, milestones, team),
        nextSprint: item.nextSprintTeams.includes(team),
      })),
      warnings,
    };
  };

  const defaultActiveSprint = async (
    repos: readonly RepoRef[],
    team: string | null,
    warnings: RepoWarning[],
  ): Promise<number | null> => {
    const milestones = await Promise.all(
      repos.map(async (repo) => {
        try {
          return await loadMilestones(repo);
        } catch (error) {
          warnings.push(unreachableWarning(repo, error));
          return [];
        }
      }),
    );
    return activeSprintNumber(milestones.flat(), team);
  };

  /**
   * Every forge read of a task detail at the same time, without the repository rules: read while
   * the rules are. A missing issue fails as the issue read does, whatever the other reads answer.
   */
  const loadTaskSources = (repo: RepoRef, number: number) => {
    const cache = cacheOf(repo);
    const { taskSources } = cache;
    return memoIn(taskSources, number, async (): Promise<TaskSources> => {
      const client = clientOf(repo);
      if (client.readTaskBundle !== undefined) {
        const includeLabels = repositories.needsLabelProvisioning?.(repo) ?? false;
        const bundle = client.readTaskBundle(repo.path, number, {
          rulesFile: REPO_RULES_FILE,
          includeLabels,
        });
        ignoreRejection(bundle);
        // Concurrent rules, labels and milestones reads share the bundle; when it fails, they
        // read over REST, so that a failed part never passes for a missing repository.
        registerBundleRules(repo, bundle, includeLabels);
        seedMilestones(repo, () =>
          bundle.then(
            (read) => read.milestones,
            () => client.listMilestones(repo.path),
          ),
        );
        const read = await bundle.catch(() => null);
        if (read !== null) {
          if (read.issue === null) {
            throw new ForgeNotFoundError(`${describeRepo(repo)} has no issue #${String(number)}.`, {
              forge: repo.forge,
              host: repo.host,
              status: 404,
            });
          }
          const statusEvents =
            read.statusEvents ?? (await readStatusEvents(client, repo.path, read.issue));
          return { ...read, issue: read.issue, statusEvents };
        }
      }
      const issue = client.getIssue(repo.path, number);
      const others = Promise.all([
        client.listComments(repo.path, number),
        client.listLabelEvents(repo.path, number),
        client.listStateEvents(repo.path, number),
        loadMilestones(repo),
        client.getLinkedChangeRequests(repo.path, number),
      ]);
      // A missing issue fails as its own read does: the others' failure is then nobody's.
      ignoreRejection(others);
      const read = await issue;
      const [comments, labelEvents, stateEvents, milestones, linkedChangeRequests] = await others;
      const statusEvents = await readStatusEvents(client, repo.path, read);
      return {
        issue: read,
        comments,
        labelEvents,
        stateEvents,
        statusEvents,
        milestones,
        linkedChangeRequests,
      };
    });
  };

  const loadTask = (
    repo: RepoRef,
    refs: RefFormatter,
    number: number,
    rules: RepoRules,
  ): Promise<Read<TaskDetail>> => {
    const { tasks } = cacheOf(repo, refs);
    const ref = refs(repo, number);
    const client = clientOf(repo);
    const read = async (): Promise<Read<TaskDetail>> => {
      const {
        issue,
        comments,
        labelEvents,
        stateEvents,
        statusEvents,
        milestones,
        linkedChangeRequests,
      } = await loadTaskSources(repo, number);
      const { value: readiness, warnings } = await sync(client, repo, ref, issue, rules);
      const item = toItem(repo, ref, issue, rules, readiness);
      const body = parseIssueBody(issue.body);
      const taskComments = comments.map(toTaskComment);
      const task: TaskDetail = {
        ...item,
        authorLogin: issue.authorLogin,
        description: body.description,
        uploadsUrl: issue.uploadsUrl,
        definitionOfDone: { text: body.definitionOfDone, criteria: body.criteria },
        comments: taskComments,
        blockHistory: blockHistory(labelEvents, taskComments, item.blocked),
        sprintHistory: sprintHistory(taskComments, issue.milestone, milestones),
        linkedChangeRequests,
        timeTracking: {
          running: isTracked(issue),
          intervals: trackedIntervals({ issue, labelEvents, stateEvents, statusEvents }),
        },
      };
      return { value: task, warnings };
    };
    return memoIn(tasks, number, read);
  };

  return {
    async listBacklog(filters = {}, sort = 'priority') {
      const { team, items, warnings } = await readAll();
      return {
        items: items.filter(matches(filters, team)).sort(backlogComparator(sort)),
        warnings,
      };
    },

    async listAvailableForAgents() {
      const { repos, team, items, warnings } = await readAll();
      const sprint = await defaultActiveSprint(repos, team, warnings);
      if (sprint === null) return { sprint, team, items: [], warnings };
      const milestone = sprintMilestoneTitle(sprint, team);
      return {
        sprint,
        team,
        items: items
          .filter(
            (item) =>
              item.milestone === milestone &&
              item.status === 'todo' &&
              item.assignee === null &&
              !item.blocked,
          )
          .sort(compareBacklog),
        warnings,
      };
    },

    async listSprintTasks(sprint, filters = {}) {
      const current = await config.read();
      const { repos } = current;
      const team = userTeam(current);
      const refs = refFormatter(repos);
      const results = await Promise.all(
        repos.map(async (repo) => {
          try {
            readEarly(repo, () => loadSprintIssues(repo, sprintMilestoneTitle(sprint, team)));
            const rules = await readRules(repo);
            if (!rules.ok) return { items: [], warnings: [refusalWarning(repo, rules)] };
            const read = await loadSprintTasks(repo, rules.rules, refs, sprint, team);
            return { items: read.value, warnings: [...rules.warnings, ...read.warnings] };
          } catch (error) {
            return { items: [], warnings: [unreachableWarning(repo, error)] };
          }
        }),
      );
      return {
        sprint,
        team,
        items: results
          .flatMap((result) => result.items)
          .filter(matches(filters, team))
          .sort(compareBacklog),
        warnings: results.flatMap((result) => result.warnings),
      };
    },

    async getTask(task) {
      const current = await config.read();
      const { repos } = current;
      const repo = repos.find((candidate) => repoKey(candidate) === repoKey(task.repo));
      if (repo === undefined) {
        return refusal('not-followed', `${describeRepo(task.repo)} is not followed.`, {
          repo: task.repo,
        });
      }
      readEarly(repo, () => loadTaskSources(repo, task.number));
      const rules = await readRules(repo);
      if (!rules.ok) return rules;
      try {
        const detail = await loadTask(repo, refFormatter(repos), task.number, rules.rules);
        const sprints = await withOtherSprints(repo, [detail.value], userTeam(current));
        return {
          ok: true,
          task: sprints.value[0] ?? detail.value,
          warnings: [...rules.warnings, ...detail.warnings, ...sprints.warnings],
        };
      } catch (error) {
        if (error instanceof ForgeNotFoundError) {
          return {
            ok: false,
            code: 'task-not-found',
            message: `${describeRepo(repo)} has no issue #${String(task.number)}.`,
            details: { task: { repo, number: task.number } },
          };
        }
        throw error;
      }
    },

    listMilestones(repo) {
      return loadMilestones(repo);
    },

    primeMilestones(repos) {
      const uncached = repos.filter((repo) => cacheOf(repo).milestones === undefined);
      for (const hostRepos of groupByHost(uncached)) {
        const client = clientOf(hostRepos[0]);
        // One repository reads its milestones in one request anyway.
        if (hostRepos.length <= 1 || client.listMultiRepoMilestones === undefined) continue;
        const batch = client.listMultiRepoMilestones(hostRepos.map((repo) => repo.path));
        for (const repo of hostRepos) {
          seedMilestones(repo, () =>
            batchValue(batch, repo).then((read) => read ?? client.listMilestones(repo.path)),
          );
        }
      }
    },

    async primeSprintBoard() {
      const current = await config.read();
      const { repos } = current;
      const team = userTeam(current);
      const cold: RepoRef[] = [];
      const warm: RepoRef[] = [];
      for (const repo of repos) {
        if (repositories.rulesRefused(repo)) continue;
        if (cacheOf(repo).milestones === undefined) cold.push(repo);
        else warm.push(repo);
      }
      const needsLabels = (repo: RepoRef) => repositories.needsLabelProvisioning?.(repo) ?? false;
      const readBoards = (hostRepos: readonly [RepoRef, ...RepoRef[]], includeLabels: boolean) =>
        clientOf(hostRepos[0]).readMultiRepoSprintBoard?.(
          hostRepos.map((repo) => repo.path),
          { rulesFile: REPO_RULES_FILE, includeLabels, team },
        );

      // Started before any wait, so that the rules and milestone reads of the screen share them.
      for (const hostRepos of groupByHost(cold)) {
        const batch = readBoards(hostRepos, hostRepos.some(needsLabels));
        if (batch === undefined) continue;
        for (const repo of hostRepos) {
          attachSprintBoardBundle(repo, batchValue(batch, repo), needsLabels(repo));
        }
      }

      // Milestones already read (the backlog was open before): only the issues of the active sprint
      // are missing, in the repositories that list its milestone, unless cached or answered
      // without them by a bundle already.
      const known = await Promise.all(
        warm.map(async (repo) => ({
          repo,
          milestones: (await cacheOf(repo).milestones?.catch(() => undefined)) ?? [],
        })),
      );
      const active = activeSprintNumber(
        known.flatMap((read) => read.milestones),
        team,
      );
      if (active === null) return;
      const title = sprintMilestoneTitle(active, team);
      const missingRepos = known.flatMap(({ repo, milestones }) => {
        const cache = cacheOf(repo);
        return milestones.some((milestone) => milestone.title === title) &&
          !cache.sprintIssues.has(title) &&
          !cache.unbundledSprints.has(title)
          ? [repo]
          : [];
      });
      const reads: Promise<void>[] = [];
      for (const hostRepos of groupByHost(missingRepos)) {
        const client = clientOf(hostRepos[0]);
        const paths = hostRepos.map((repo) => repo.path);
        if (client.readMultiRepoMilestoneIssues !== undefined) {
          // The milestones are known: only the issues are read (on GitLab, one step instead of two).
          const batch = client.readMultiRepoMilestoneIssues(paths, title);
          for (const repo of hostRepos) {
            const cache = cacheOf(repo);
            reads.push(
              batch.then(async (items) => {
                const item = items.get(repo.path);
                // A failure leaves the issues to `listSprintTasks`, which reads them over REST.
                if (item === undefined || !item.ok) return;
                // Too many issues for the bundle: read over REST once, not asked again.
                if (item.value === null) cache.unbundledSprints.add(title);
                else await storeSprintIssues(repo, cache, [], { [title]: item.value });
              }),
            );
          }
          continue;
        }
        const batch = readBoards(hostRepos, false);
        if (batch === undefined) continue;
        for (const repo of hostRepos) {
          const cache = cacheOf(repo);
          reads.push(
            batchValue(batch, repo).then(async (read) => {
              if (read === null) return;
              // A sprint the bundle left out, or did not even list (deleted since), is read by the
              // screen over REST, which caches it: it is not asked to a bundle again.
              await storeSprintIssues(repo, cache, read.milestones, read.milestoneIssues);
            }),
          );
        }
      }
      // A failed read leaves the issues to `listSprintTasks`, which reads them over REST.
      await Promise.all(reads.map((read) => read.catch(() => undefined)));
    },

    invalidate(repo) {
      caches.invalidate(repo);
    },

    noteAttached(repo, sprint, numbers) {
      if (numbers.length === 0) return;
      const title = sprintMilestoneTitle(sprint.sprint, sprint.team);
      const byRepo =
        attached.get(repoKey(repo)) ?? new Map<string, { numbers: Set<number>; until: number }>();
      const current = attachedTo(repo, title);
      byRepo.set(title, {
        numbers: new Set([...current, ...numbers]),
        until: Date.now() + ATTACHED_HINT_MS,
      });
      attached.set(repoKey(repo), byRepo);
    },

    attachedLately(repo, sprint) {
      return [...attachedTo(repo, sprintMilestoneTitle(sprint.sprint, sprint.team))];
    },

    noteCreated(repo, number) {
      const hints = createdIn(repo);
      hints.set(number, Date.now() + CREATED_HINT_MS);
      created.set(repoKey(repo), hints);
    },

    refreshAll() {
      caches.clear();
      provisioningErrors.clear();
      repositories.refresh();
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Helpers

/** The `team-not-declared` warning, when the repository declares teams but not the user's. */
function teamWarnings(
  repo: RepoRef,
  teams: readonly string[] | null,
  team: string | null,
): RepoWarning[] {
  if (team === null || teams === null || teams.includes(team)) return [];
  return [
    {
      repo,
      code: 'team-not-declared',
      message: `${describeRepo(repo)} declares the teams ${teams.join(', ')} in .kanbai.yaml, but not your team ${team}: the tasks of its teams are hidden.`,
    },
  ];
}

function refusalWarning(
  repo: RepoRef,
  refusal: Exclude<GetRulesResult, { ok: true }>,
): RepoWarning {
  return { repo, code: refusal.code, message: refusal.message };
}

function otherSprintsWarning(repo: RepoRef, error: unknown): RepoWarning {
  return {
    repo,
    code: 'other-sprints-unreadable',
    message: `The milestones of ${describeRepo(repo)} could not be read: a task in a sprint of another team may be shown as available (${errorMessage(error)}).`,
  };
}

function unreachableWarning(repo: RepoRef, error: unknown): RepoWarning {
  return {
    repo,
    code: 'unreachable',
    message: `${describeRepo(repo)} could not be read: ${errorMessage(error)}`,
  };
}
