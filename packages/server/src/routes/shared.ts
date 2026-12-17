import { resolveRepoFilter, type Refusal, type RepoRef } from '@kanbai/core';
import { normalizeHost } from '@kanbai/forges';
import { z } from 'zod';
import { refuse } from '../errors.js';
import type { Services } from '@kanbai/forges';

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

/** The success of a service result. A refusal is thrown, for the error handler to answer it. */
export function unwrap<Success extends { readonly ok: true }>(
  result: Success | Refusal<string, unknown>,
): Success {
  if (!result.ok) refuse(result);
  return result;
}

function trimSlashes(path: string): string {
  return path.trim().replace(/^\/+|\/+$/g, '');
}

/** The success of a service result without its `ok` field, as a response body. */
export function successBody<Success extends { readonly ok: true }>(
  result: Success | Refusal<string, unknown>,
): Omit<Success, 'ok'> {
  const { ok, ...body } = unwrap(result);
  void ok;
  return body;
}

/**
 * A task in a URL: `/<host>/<repository path>/<issue number>`. The repository path keeps its
 * slashes, so nested GitLab groups need no encoding (`/gitlab.example.com/group/sub/web/7`). The
 * issue number is the last segment before the action, so a repository segment named like an
 * action (`acme/start`) is never read as one.
 */
export const TASK = '/:host/:path{.+}/:number{[1-9][0-9]*}';

/** Params of `TASK`. */
export const taskParam = z.strictObject({
  host: z.string().min(1),
  path: z.string().min(1),
  number: z
    .string()
    .regex(/^[1-9]\d*$/)
    .transform(Number)
    .refine(Number.isSafeInteger, 'The issue number is too large.'),
});
