import { DEFAULT_REPO_RULES_YAML, type RepoRules } from '../config/repo-rules.js';
import type { UserConfigStore } from '../config/user-config.js';
import type { IssueSnapshot, RepoRef, TaskRef } from '../domain/types.js';
import { ForgeNotFoundError, ForgeUnknownAssigneeError } from '../forge/errors.js';
import type { ForgeClient } from '../forge/forge-client.js';
import { describeRepo, refusal, sameRepo, type Refusal, type RepoWarning } from './common.js';
import { REPO_RULES_FILE, type RepoNotFoundRefusal } from './repo-rules-read.js';
import type { ForgeProvider, RepositoryService } from './repositories.js';
import type { TaskDetail, TaskNotFoundRefusal, TaskReadService } from './tasks-read.js';

/*
 * What every service that writes tasks shares: finding the followed repository and the issue,
 * and reading the task back after the write.
 */

/** The repository is not in the followed list. */
export type UnknownRepoRefusal = Refusal<'unknown-repo', { readonly repo: RepoRef }>;

/** The repository's `.kanbai.yaml` is missing or invalid: KanbAI cannot check the task. */
export type TaskRulesRefusal = Refusal<
  'invalid-rules',
  {
    readonly repo: RepoRef;
    readonly file: typeof REPO_RULES_FILE;
    readonly errors: readonly string[];
    readonly defaultRules: string;
  }
>;

/** Refusals every write on an existing task can return. */
export type TaskAccessRefusal =
  UnknownRepoRefusal | TaskRulesRefusal | RepoNotFoundRefusal | TaskNotFoundRefusal;

/** The task as `TaskReadService.getTask` reads it right after the write. */
export interface TaskWritten {
  readonly ok: true;
  readonly task: TaskDetail;
  readonly warnings: readonly RepoWarning[];
}

export type TaskWriteResult<R> = TaskWritten | R;

export interface TaskAccessOptions {
  readonly config: UserConfigStore;
  readonly repositories: RepositoryService;
  readonly forgeProvider: ForgeProvider;
  /**
   * After each write, the repository's cached reads are dropped (`invalidate`), then the task
   * is read again (`getTask`), which brings Ready for work in line on the forge.
   */
  readonly taskReads: Pick<TaskReadService, 'getTask' | 'invalidate'>;
}

export interface RepoAccess {
  readonly ok: true;
  /** The followed repository, spelled as in the configuration. */
  readonly repo: RepoRef;
  readonly client: ForgeClient;
  readonly rules: RepoRules;
}

export interface TaskAccess extends RepoAccess {
  readonly ref: TaskRef;
  readonly issue: IssueSnapshot;
}

export interface TaskAccessor {
  /** The followed repository and its valid rules. */
  readonly openRepo: (
    requested: RepoRef,
  ) => Promise<RepoAccess | UnknownRepoRefusal | TaskRulesRefusal | RepoNotFoundRefusal>;
  /** The followed repository, its valid rules and the issue as the forge has it now. */
  readonly openTask: (requested: TaskRef) => Promise<TaskAccess | TaskAccessRefusal>;
  /** Drops the repository's cached reads, then reads the task again, readiness synced. */
  readonly afterWrite: (access: RepoAccess, number: number) => Promise<TaskWritten>;
  /**
   * Runs the forge writes of a task in order, then `afterWrite`. When one of them throws, the
   * repository's cached reads are dropped before the error goes on: the issue may be half
   * written (a label removed, its replacement refused), and the next reads must show what the
   * forge has. The reads stay only when the first write fails with an error that says nothing
   * was written (`ForgeUnknownAssigneeError`).
   */
  readonly writeTask: (
    access: RepoAccess,
    number: number,
    writes: readonly (() => Promise<unknown>)[],
  ) => Promise<TaskWritten>;
}

export function createTaskAccessor(options: TaskAccessOptions): TaskAccessor {
  const { config, repositories, forgeProvider, taskReads } = options;

  const openRepo: TaskAccessor['openRepo'] = async (requested) => {
    const { repos } = await config.read();
    const repo = repos.find((followed) => sameRepo(followed, requested));
    if (repo === undefined) {
      return refusal(
        'unknown-repo',
        `${describeRepo(requested)} is not followed. Follow it first.`,
        { repo: requested },
      );
    }
    const read = await repositories.getRules(repo);
    if (!read.ok) {
      if (read.code === 'repo-not-found') return read;
      return refusal('invalid-rules', `${read.message} KanbAI checks tasks against these rules.`, {
        repo,
        file: REPO_RULES_FILE,
        errors: read.code === 'invalid-rules' ? read.details.errors : [],
        defaultRules: DEFAULT_REPO_RULES_YAML,
      });
    }
    return { ok: true, repo, client: forgeProvider(repo.forge, repo.host), rules: read.rules };
  };

  const afterWrite: TaskAccessor['afterWrite'] = async (access, number) => {
    taskReads.invalidate(access.repo);
    const read = await taskReads.getTask({ repo: access.repo, number });
    if (!read.ok) {
      // The repository and the issue were just checked and written: only a concurrent change
      // (the repository unfollowed, its rules broken, the issue deleted) gets here.
      throw new Error(
        `${access.repo.path}#${String(number)} was written, but reading it back failed: ${read.message}`,
      );
    }
    return read;
  };

  return {
    openRepo,
    afterWrite,

    async writeTask(access, number, writes) {
      for (const [index, write] of writes.entries()) {
        try {
          await write();
        } catch (error) {
          const nothingWritten = index === 0 && error instanceof ForgeUnknownAssigneeError;
          if (!nothingWritten) taskReads.invalidate(access.repo);
          throw error;
        }
      }
      return afterWrite(access, number);
    },

    async openTask(requested) {
      const access = await openRepo(requested.repo);
      if (!access.ok) return access;
      const ref: TaskRef = { repo: access.repo, number: requested.number };
      try {
        const issue = await access.client.getIssue(access.repo.path, requested.number);
        return { ...access, ref, issue };
      } catch (error) {
        if (error instanceof ForgeNotFoundError) {
          return refusal(
            'task-not-found',
            `${access.repo.path}#${String(requested.number)} is not an issue of ${describeRepo(access.repo)}, or your account cannot see it.`,
            { task: ref },
          );
        }
        throw error;
      }
    },
  };
}

/**
 * Runs a write that sets an assignee. A login the forge cannot assign (`ForgeUnknownAssigneeError`,
 * nothing written) becomes the `invalid-assignee` refusal; any other error is thrown again.
 */
export async function refusingUnknownAssignee<T>(
  repo: RepoRef,
  write: () => Promise<T>,
): Promise<T | Refusal<'invalid-assignee', { readonly value: string }>> {
  try {
    return await write();
  } catch (error) {
    if (!(error instanceof ForgeUnknownAssigneeError)) throw error;
    return refusal(
      'invalid-assignee',
      `${error.login} cannot be assigned to the tasks of ${describeRepo(repo)}: the forge has no such user.`,
      { value: error.login },
    );
  }
}
