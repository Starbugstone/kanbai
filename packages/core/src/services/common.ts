import type { IssueSnapshot, RepoRef } from '../domain/types.js';
import { ForgeError, ForgeNotFoundError, type ForgeErrorContext } from '../forge/errors.js';
import type { ForgeClient, ForgeStatusEvent, RepoBatchItem } from '../forge/forge-client.js';

// Helpers shared by the services. This module imports no service: every service may import it.

/** A business refusal, returned instead of thrown so that the server and the CLI can map it. */
export interface Refusal<Code extends string, Details> {
  readonly ok: false;
  readonly code: Code;
  /** English, actionable, shown as is to the user. */
  readonly message: string;
  readonly details: Details;
}

export function refusal<const Code extends string, const Details>(
  code: Code,
  message: string,
  details: Details,
): Refusal<Code, Details> {
  return { ok: false, code, message, details };
}

/**
 * A business refusal of a service (`{ ok: false, code, message, details }`), thrown so that a
 * single handler reports it: the server answers 404, 409 or 422, the CLI exits 1.
 */
export class RefusalError extends Error {
  override readonly name = 'RefusalError';
  readonly refusal: Refusal<string, unknown>;

  constructor(refusal: Refusal<string, unknown>) {
    super(refusal.message);
    this.refusal = refusal;
  }
}

/** Throws the refusal as a `RefusalError`. */
export function refuse(refusal: Refusal<string, unknown>): never {
  throw new RefusalError(refusal);
}

/** The success of a service result. A refusal is thrown, for the error handler to report it. */
export function unwrap<Success extends { readonly ok: true }>(
  result: Success | Refusal<string, unknown>,
): Success {
  if (!result.ok) refuse(result);
  return result;
}

/** The success of a service result without its `ok` field: a response body, a JSON output. */
export function successBody<Success extends { readonly ok: true }>(
  result: Success | Refusal<string, unknown>,
): Omit<Success, 'ok'> {
  const { ok, ...body } = unwrap(result);
  void ok;
  return body;
}

/** The tasks of `checks` that have violations, with their codes: `acme/api#12 (a, b); acme/web#3 (c)`. */
export function violationList(
  checks: readonly {
    readonly ref: { readonly repo: RepoRef; readonly number: number };
    readonly violations: readonly { readonly code: string }[];
  }[],
): string {
  return checks
    .map(
      (check) =>
        `${check.ref.repo.path}#${String(check.ref.number)} (${check.violations.map((violation) => violation.code).join(', ')})`,
    )
    .join('; ');
}

/** Trims surrounding whitespace and slashes from a repository path. */
export function normalizeRepoPath(path: string): string {
  return path.trim().replace(/^\/+|\/+$/g, '');
}

/**
 * Key of a repository, the same for every spelling of it: forges compare hosts and repository
 * paths case-insensitively.
 */
export function repoKey(repo: RepoRef): string {
  const host = repo.host.trim().toLowerCase();
  const path = normalizeRepoPath(repo.path).toLowerCase();
  return `${repo.forge}:${host}/${path}`;
}

/** Context for a `ForgeError` wrapping `cause` during an operation on `repo`. */
export function forgeErrorContext(cause: unknown, repo: RepoRef): ForgeErrorContext {
  return cause instanceof ForgeError
    ? { forge: cause.forge, host: cause.host, status: cause.status, cause }
    : { forge: repo.forge, host: repo.host, status: null, cause };
}

/** The repositories by forge host, so that a batched read reads each host once. */
export function groupByHost(repos: readonly RepoRef[]): [RepoRef, ...RepoRef[]][] {
  const byHost = new Map<string, [RepoRef, ...RepoRef[]]>();
  for (const repo of repos) {
    const key = `${repo.forge}:${repo.host.toLowerCase()}`;
    const list = byHost.get(key);
    if (list === undefined) byHost.set(key, [repo]);
    else list.push(repo);
  }
  return [...byHost.values()];
}

/**
 * The value of `repo` in a batched read, null when the read failed for it or as a whole: the
 * caller then reads the repository with the fine-grained methods.
 */
export function batchValue<T>(
  batch: Promise<ReadonlyMap<string, RepoBatchItem<T>>>,
  repo: RepoRef,
): Promise<T | null> {
  return batch.then(
    (items) => {
      const item = items.get(repo.path);
      return item?.ok === true ? item.value : null;
    },
    () => null,
  );
}

/** Whether two references name the same repository: hosts and paths compare case-insensitively. */
export function sameRepo(a: RepoRef, b: RepoRef): boolean {
  return repoKey(a) === repoKey(b);
}

/** `<host>/<path>`, how messages name a repository. */
export function describeRepo(repo: RepoRef): string {
  return `${repo.host}/${repo.path}`;
}

/** The message of a thrown value. */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Formats references among `repos`: `<path>#<n>`, with `<host>/` in front when two of them share
 * the path. A `change-request` reference uses `!` on GitLab (merge requests).
 */
export function refFormatter(
  repos: readonly RepoRef[],
  kind: 'issue' | 'change-request' = 'issue',
): (repo: RepoRef, number: number) => string {
  const counts = new Map<string, number>();
  for (const repo of repos) {
    const path = repo.path.toLowerCase();
    counts.set(path, (counts.get(path) ?? 0) + 1);
  }
  return (repo, number) => {
    const sign = kind === 'change-request' && repo.forge === 'gitlab' ? '!' : '#';
    const where =
      (counts.get(repo.path.toLowerCase()) ?? 0) > 1 ? `${repo.host}/${repo.path}` : repo.path;
    return `${where}${sign}${String(number)}`;
  };
}

/** Default number of tasks whose readiness is computed at the same time, to respect rate limits. */
export const DEFAULT_READ_CONCURRENCY = 16;

/**
 * Marks the rejection of a promise whose result is taken later, or never, as handled: a read
 * started ahead of time (its caller reports its failure) or one nobody waits for.
 */
export function ignoreRejection(promise: Promise<unknown>): void {
  promise.catch(() => undefined);
}

/** Runs `task` within a limit of tasks running at the same time (`createLimiter`). */
export type Limiter = <T>(task: () => Promise<T>) => Promise<T>;

/** Runs at most `concurrency` tasks at the same time, in call order. */
export function createLimiter(concurrency: number): Limiter {
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new RangeError(`Invalid concurrency: ${String(concurrency)}.`);
  }
  let running = 0;
  const queue: (() => void)[] = [];
  const next = () => {
    running -= 1;
    queue.shift()?.();
  };
  return (task) =>
    new Promise((resolve, reject) => {
      const run = () => {
        running += 1;
        task().then(resolve, reject).finally(next);
      };
      if (running < concurrency) run();
      else queue.push(run);
    });
}

/** A value read, with the warnings to show about its repositories. */
export interface Read<T> {
  readonly value: T;
  readonly warnings: readonly RepoWarning[];
}

/** A repository the backlog could not read, or read with a problem to show. */
export interface RepoWarning {
  readonly repo: RepoRef;
  readonly code:
    | 'repo-not-found'
    | 'missing-rules'
    | 'invalid-rules'
    | 'unreachable'
    | 'label-provisioning-failed'
    /** The repository declares teams, but not the team of the user: every team's task is hidden. */
    | 'team-not-declared'
    /** The `ready` label of a task could not be brought in line. */
    | 'readiness-sync-failed'
    /**
     * A task that still has `status:in-progress` in a repository with native statuses could not be
     * moved to an In progress status (`migrateInProgressLabel`): it stays In progress by its label.
     */
    | 'status-migration-failed'
    /**
     * The milestones could not be listed: a task in a sprint of another team is shown as if that
     * sprint were closed (the sprint start checks again).
     */
    | 'other-sprints-unreadable'
    /**
     * The sprint start could not create the milestone of a repository without selected task (an
     * archived repository, read-only access): the start went through without it.
     */
    | 'sprint-milestone-not-created';
  /** English, shown as is to the user. */
  readonly message: string;
}

/**
 * Warnings without the repeat of an unreachable repository, which both the sprint read and the
 * task read report. Other warnings are kept: `readiness-sync-failed` names one task each.
 */
export function uniqueRepoWarnings(warnings: readonly RepoWarning[]): RepoWarning[] {
  const unreachable = new Set<string>();
  return warnings.filter((warning) => {
    if (warning.code !== 'unreachable') return true;
    const key = repoKey(warning.repo);
    if (unreachable.has(key)) return false;
    unreachable.add(key);
    return true;
  });
}

/**
 * The issues the forge lists, plus those KanbAI wrote lately (`hinted`) that it does not list
 * yet, read one by one (`getIssue` is up to date at once) and kept while they still `belong`
 * (in the milestone, open…). Sorted by number.
 */
export async function withLateIssues(
  client: ForgeClient,
  repoPath: string,
  listed: readonly IssueSnapshot[],
  hinted: Iterable<number>,
  limit: Limiter,
  belongs: (issue: IssueSnapshot) => boolean,
): Promise<IssueSnapshot[]> {
  const known = new Set(listed.map((issue) => issue.number));
  const late = await Promise.all(
    [...hinted]
      .filter((number) => !known.has(number))
      .map((number) =>
        limit(() => client.getIssue(repoPath, number)).catch((error: unknown) => {
          // Deleted or moved to another repository since: it does not belong.
          if (error instanceof ForgeNotFoundError) return null;
          throw error;
        }),
      ),
  );
  return [
    ...listed,
    ...late.filter((issue): issue is IssueSnapshot => issue !== null && belongs(issue)),
  ].sort((a, b) => a.number - b.number);
}

/**
 * The native status events of an issue, for its time tracking: read only when the issue has a
 * native status (a repository without them has no such history), none otherwise.
 */
export async function readStatusEvents(
  client: ForgeClient,
  path: string,
  issue: Pick<IssueSnapshot, 'number' | 'status'>,
): Promise<ForgeStatusEvent[]> {
  if (issue.status === undefined || issue.status === null) return [];
  if (client.listStatusEvents === undefined) return [];
  return client.listStatusEvents(path, issue.number);
}
