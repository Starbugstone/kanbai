import type { IssueSnapshot, RepoRef } from '../domain/types.js';
import type {
  ForgeChangeRequest,
  ForgeComment,
  ForgeLabelEvent,
  ForgeMilestone,
  ForgeStateEvent,
  ForgeStatusEvent,
} from '../forge/forge-client.js';
import type { BacklogItem } from './backlog-items.js';
import { repoKey, type Read, type refFormatter } from './common.js';
import type { SprintTaskItem, TaskDetail } from './tasks-read.js';

export type RefFormatter = ReturnType<typeof refFormatter>;

/** What the task read service keeps of a repository until it is invalidated. */
export interface RepoCache {
  /**
   * Reference of issue 0 under the followed repositories the task reads were made with: the
   * references they hold are stale once another followed repository shares the path, or no longer.
   */
  refStyle: string | undefined;
  backlog: Promise<Read<readonly BacklogItem[]>> | undefined;
  /** Open issues as the forge gives them, read before the rules are known (`loadOpenIssues`). */
  openIssues: Promise<IssueSnapshot[]> | undefined;
  milestones: Promise<readonly ForgeMilestone[]> | undefined;
  readonly tasks: Map<number, Promise<Read<TaskDetail>>>;
  /** What a task detail reads from the forge, by issue number, read before the rules are known. */
  readonly taskSources: Map<number, Promise<TaskSources>>;
  /** Tasks of a sprint milestone, by milestone title. */
  readonly sprints: Map<string, Promise<Read<readonly SprintTaskItem[]>>>;
  /** Issues of a sprint milestone as the forge gives them, by milestone title. */
  readonly sprintIssues: Map<string, Promise<IssueSnapshot[]>>;
  /**
   * Comments of issues already fetched together with a sprint milestone bundle, keyed by
   * milestone title → issue number. Saves per-issue `listComments` calls on Kanban loads.
   */
  readonly sprintComments: Map<string, ReadonlyMap<number, readonly ForgeComment[]>>;
  /**
   * Open milestones a sprint board bundle answered for without their issues (too many open
   * milestones, or issues, for the bundle): an open Kanban does not send the bundle again for
   * them. Their issues are read over REST when a screen shows them.
   */
  readonly unbundledSprints: Set<string>;
}

/** The forge reads of a task detail, which do not depend on the repository rules. */
export interface TaskSources {
  readonly issue: IssueSnapshot;
  readonly comments: readonly ForgeComment[];
  readonly labelEvents: readonly ForgeLabelEvent[];
  readonly stateEvents: readonly ForgeStateEvent[];
  readonly statusEvents: readonly ForgeStatusEvent[];
  readonly milestones: readonly ForgeMilestone[];
  readonly linkedChangeRequests: readonly ForgeChangeRequest[];
}

/** The caches of the repositories, by repository. */
export interface RepoCaches {
  /**
   * The cache of a repository. Given the reference formatter of the current followed
   * repositories, it first forgets the task reads made under another reference style (a
   * repository of the same path followed or unfollowed since), so that no stale reference is
   * shown.
   */
  readonly cacheOf: (repo: RepoRef, refs?: RefFormatter) => RepoCache;
  /**
   * Forgets the reads made before the rules of `repo` were known, once they turn out refused: when
   * the rules are fixed, the screens read the forge again instead of showing what was read then.
   */
  readonly forgetEarlyReads: (repo: RepoRef) => void;
  /** Drops the cache of `repo`. */
  readonly invalidate: (repo: RepoRef) => void;
  /** Drops every cache. */
  readonly clear: () => void;
}

export function createRepoCaches(): RepoCaches {
  const caches = new Map<string, RepoCache>();

  const cacheOf = (repo: RepoRef, refs?: RefFormatter): RepoCache => {
    const key = repoKey(repo);
    let cache = caches.get(key);
    if (cache === undefined) {
      cache = {
        refStyle: undefined,
        backlog: undefined,
        openIssues: undefined,
        milestones: undefined,
        tasks: new Map(),
        taskSources: new Map(),
        sprints: new Map(),
        sprintIssues: new Map(),
        sprintComments: new Map(),
        unbundledSprints: new Set(),
      };
      caches.set(key, cache);
    }
    if (refs !== undefined) {
      const style = refs(repo, 0);
      if (cache.refStyle !== undefined && cache.refStyle !== style) {
        cache.backlog = undefined;
        cache.tasks.clear();
        cache.sprints.clear();
      }
      cache.refStyle = style;
    }
    return cache;
  };

  return {
    cacheOf,
    forgetEarlyReads: (repo) => {
      const cache = cacheOf(repo);
      cache.openIssues = undefined;
      cache.milestones = undefined;
      cache.sprintIssues.clear();
      cache.sprintComments.clear();
      cache.unbundledSprints.clear();
      cache.taskSources.clear();
    },
    invalidate: (repo) => {
      caches.delete(repoKey(repo));
    },
    clear: () => {
      caches.clear();
    },
  };
}

/** Caches a read in a slot, shared by concurrent callers. A failed read is not cached. */
export function memo<T>(
  get: () => Promise<T> | undefined,
  set: (promise: Promise<T> | undefined) => unknown,
  read: () => Promise<T>,
): Promise<T> {
  const cached = get();
  if (cached !== undefined) return cached;
  const promise = read();
  set(promise);
  promise.catch(() => {
    if (get() === promise) set(undefined);
  });
  return promise;
}

/** `memo` for a read cached in `map` under `key`: a failed read is dropped from the map. */
export function memoIn<K, T>(map: Map<K, Promise<T>>, key: K, read: () => Promise<T>): Promise<T> {
  return memo(
    () => map.get(key),
    (promise) => (promise === undefined ? map.delete(key) : map.set(key, promise)),
    read,
  );
}
