import { refuse, resolveRepoFilter, unwrap, type RepoRef } from '@kanbai/core';
import { normalizeHost, type Services } from '@kanbai/forges';
import { z } from 'zod';

/**
 * The followed repository at `host` and `path`, as the configuration spells it. Hosts and paths
 * compare case-insensitively. Refused with `not-followed` (409) when no followed repository
 * matches: the forge kind of a repository is only known once it is followed.
 */
export async function followedRepo(
  services: Services,
  host: string,
  path: string,
): Promise<RepoRef> {
  const wantedHost = normalizeHost(host);
  const wantedPath = trimSlashes(path);
  const { repos } = await services.config.read();
  const repo = repos.find(
    (candidate) =>
      normalizeHost(candidate.host) === wantedHost &&
      trimSlashes(candidate.path).toLowerCase() === wantedPath.toLowerCase(),
  );
  if (repo === undefined) {
    return refuse({
      ok: false,
      code: 'not-followed',
      message: `${wantedHost}/${wantedPath} is not followed. Follow it first.`,
      details: { repo: { host: wantedHost, path: wantedPath } },
    });
  }
  return repo;
}

/**
 * The followed repositories that the `repo` filter values of a query name (`acme/api`, or
 * `github.com/acme/api` when two followed repositories share the path), resolved like the CLI
 * `--repo`: refused with `not-followed` (409) when one names no followed repository, so a typo
 * never answers an empty list, and with `ambiguous-repo` (422) when a path needs its host.
 */
export async function filterRepos(
  services: Services,
  values: readonly string[],
): Promise<RepoRef[]> {
  if (values.length === 0) return [];
  const { repos } = await services.config.read();
  return values.map((value) => unwrap(resolveRepoFilter(value, repos)).repo);
}

function trimSlashes(path: string): string {
  return path.trim().replace(/^\/+|\/+$/g, '');
}

/**
 * A task in a URL: `/<host>/<repository path>/<issue number>`. The repository path keeps its
 * slashes, so nested GitLab groups need no encoding (`/gitlab.example.com/group/sub/web/7`). The
 * issue number is the last segment before the action, so a repository segment named like an
 * action (`acme/start`) is never read as one.
 */
export const TASK = '/:host/:path{.+}/:number{[1-9][0-9]*}';

/** A repository in a URL or a body: its host and its path. */
export const repoHostPath = z.strictObject({ host: z.string().min(1), path: z.string().min(1) });

/** A positive integer in a URL parameter or query string, the number of an issue or of a sprint (`what`). */
export function positiveNumberParam(what: 'issue' | 'sprint') {
  const article = what === 'issue' ? 'an' : 'a';
  return z
    .string()
    .regex(/^[1-9]\d*$/, `Expected ${article} ${what} number (1, 2, …).`)
    .transform(Number)
    .refine(Number.isSafeInteger, `The ${what} number is too large.`);
}

/** Params of `TASK`. */
export const taskParam = z.strictObject({
  ...repoHostPath.shape,
  number: positiveNumberParam('issue'),
});

/** An empty value stands for "none": `?assignee=` matches the unassigned tasks. */
export const orNone = z.string().transform((value) => (value === '' ? null : value));

/** A boolean query flag (`?flag=true` or `?flag=false`). */
export const booleanFlag = z.enum(['true', 'false']).transform((value) => value === 'true');

/** An optional boolean query flag that defaults to `false` when omitted. */
export const optionalBooleanFlag = booleanFlag.optional().transform((value) => value ?? false);
