import { InvalidArgumentError, type Command } from 'commander';
import {
  BACKLOG_STATUSES,
  PRIORITIES,
  repoKey,
  type BacklogFilters,
  type ForgeProvider,
  type HostAssignee,
  type RepoRef,
} from '@kanbai/core';
import { UsageError } from './errors.js';
import { resolveRepo } from './refs.js';
import { repoName } from './text.js';

/*
 * Task filters of `kanbai backlog` and `kanbai sprint show`, the filters of the backlog screen and
 * of the Kanban of the web UI.
 */

/** Repeatable option, comma-separated values allowed: `--type a --type b,c`. */
export function collect(value: string, previous: string[] | undefined): string[] {
  const values = value
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '');
  if (values.length === 0) {
    // An empty filter would match every task: `--repo "$REPO"` with REPO unset must not.
    throw new InvalidArgumentError('A value is required.');
  }
  return [...(previous ?? []), ...values];
}

/** The filter options a command was given. Each command declares only some of them. */
export interface TaskFilterOptions {
  readonly repo?: string[];
  readonly type?: string[];
  readonly untyped?: boolean;
  readonly priority?: string[];
  readonly status?: string[];
  readonly assignee?: string[];
  readonly unassigned?: boolean;
  readonly ready?: boolean;
  readonly blocked?: boolean;
  readonly needsAttention?: boolean;
}

/** `--repo`, `--type`, `--untyped`, `--assignee`, `--unassigned`: the filters of the Kanban. */
export function addKanbanFilterOptions(command: Command): Command {
  return command
    .option('--repo <repo>', 'repository path, host/path or URL (repeatable)', collect)
    .option('--type <key>', 'type key (repeatable)', collect)
    .option('--untyped', 'tasks without a type, besides the --type ones')
    .option('--assignee <login>', 'assignee login, @me for you (repeatable)', collect)
    .option('--unassigned', 'tasks assigned to nobody, besides the --assignee ones');
}

/** What `taskFilters` reads: the followed repositories, and the forges for `@me`. */
export interface TaskFilterContext {
  readonly followed: readonly RepoRef[];
  readonly forgeProvider: ForgeProvider;
}

/**
 * The service filters of the options given. `--untyped` and `--unassigned` add "none" to the
 * values of their filter, like the "No type" and "Unassigned" choices of the web UI. Repositories
 * are resolved like every other repository argument, so a typo or an unfollowed repository is
 * refused instead of filtering everything out. `--assignee @me` is the current user, as with
 * `gh` and `glab`.
 */
export async function taskFilters(
  options: TaskFilterOptions,
  context: TaskFilterContext,
): Promise<BacklogFilters> {
  const { followed } = context;
  const filters: {
    -readonly [K in keyof BacklogFilters]: BacklogFilters[K];
  } = {};
  const scope =
    options.repo === undefined
      ? followed
      : options.repo.map((input) => resolveRepo(input, followed));
  if (options.repo !== undefined) filters.repo = scope.map(repoName);
  const types = [...(options.type ?? []), ...(options.untyped === true ? [null] : [])];
  if (types.length > 0) filters.type = types;
  if (options.priority !== undefined) {
    filters.priority = oneOf(options.priority, PRIORITIES, '--priority');
  }
  if (options.status !== undefined) {
    filters.status = oneOf(options.status, BACKLOG_STATUSES, '--status');
  }
  const assignees = [
    ...(await assigneeLogins(options.assignee ?? [], scope, context, options.unassigned === true)),
    ...(options.unassigned === true ? [null] : []),
  ];
  if (assignees.length > 0) filters.assignee = assignees;
  if (options.ready !== undefined) filters.ready = [options.ready];
  if (options.blocked !== undefined) filters.blocked = [options.blocked];
  if (options.needsAttention === true) filters.anomaliesOnly = true;
  return filters;
}

/**
 * The logins of `--assignee`: a leading `@` dropped, `@me` the current user of each host of the
 * repositories in scope (`repos`, the `--repo` ones or every followed one), matched on the
 * repositories of that host only: the same login on another host is someone else. A host whose
 * user cannot be read is skipped: its repositories are reported as warnings by the read itself. When
 * `@me` gives no login at all and nothing else is asked, the first forge error is thrown, since
 * an empty filter would list every task.
 */
async function assigneeLogins(
  values: readonly string[],
  repos: readonly RepoRef[],
  context: TaskFilterContext,
  othersAsked: boolean,
): Promise<(string | HostAssignee)[]> {
  const isMe = (value: string): boolean => value.toLowerCase() === '@me';
  const logins = values.filter((value) => !isMe(value)).map((value) => value.replace(/^@/, ''));
  if (!values.some(isMe)) return logins;
  const hosts = new Map<string, RepoRef>();
  for (const repo of repos) hosts.set(repoKey({ ...repo, path: '' }), repo);
  const users = await Promise.allSettled(
    [...hosts.values()].map((repo) =>
      context.forgeProvider(repo.forge, repo.host).getCurrentUser(),
    ),
  );
  const me = [...hosts.values()].flatMap((repo, index): HostAssignee[] => {
    const user = users[index];
    return user?.status === 'fulfilled' ? [{ host: repo.host, login: user.value.login }] : [];
  });
  const failure = users.find((user) => user.status === 'rejected');
  if (me.length === 0 && logins.length === 0 && !othersAsked && failure !== undefined) {
    throw failure.reason;
  }
  return [...new Set(logins), ...me];
}

function oneOf<T extends string>(
  values: readonly string[],
  allowed: readonly T[],
  option: string,
): T[] {
  const isAllowed = (value: string): value is T => (allowed as readonly string[]).includes(value);
  return values.map((value) => {
    if (!isAllowed(value)) {
      throw new UsageError(
        'usage',
        `${option} must be one of ${allowed.join(', ')}, not "${value}".`,
      );
    }
    return value;
  });
}
