import type { RepoRef } from '../domain/types.js';
import { normalizeRepoPath, type Refusal } from './common.js';

/** A repository filter that names no repository: empty, or only slashes and spaces. */
export type InvalidRepoFilterRefusal = Refusal<'invalid-repo', null>;
/** A repository filter that matches no followed repository. `repo` is the filter as given. */
export type RepoFilterNotFollowedRefusal = Refusal<'not-followed', { readonly repo: string }>;
/** A repository path shared by several followed repositories: the host must be given. */
export type AmbiguousRepoRefusal = Refusal<
  'ambiguous-repo',
  { readonly candidates: readonly string[] }
>;

export type RepoFilterRefusal =
  InvalidRepoFilterRefusal | RepoFilterNotFollowedRefusal | AmbiguousRepoRefusal;

export type RepoFilterResult = { readonly ok: true; readonly repo: RepoRef } | RepoFilterRefusal;

/**
 * The followed repository a filter names: its path (`acme/api`) or its host and path
 * (`github.com/acme/api`). Hosts and paths compare case-insensitively; leading and trailing
 * slashes are ignored. The host and path spelling wins over a path that happens to look the same.
 * Refused with `not-followed` when no followed repository matches, so a typo never filters every
 * task out, and with `ambiguous-repo` when the path alone matches several (the host must then be
 * given). Used by the API routes and the CLI alike.
 */
export function resolveRepoFilter(input: string, followed: readonly RepoRef[]): RepoFilterResult {
  const given = input.trim();
  const wanted = normalizeRepoPath(given).toLowerCase();
  if (wanted === '') {
    return {
      ok: false,
      code: 'invalid-repo',
      message: 'The repository is empty. Give its path, e.g. acme/api.',
      details: null,
    };
  }
  const byHost = followed.filter(
    (repo) => normalizeRepoPath(`${repo.host}/${repo.path}`).toLowerCase() === wanted,
  );
  const matches =
    byHost.length > 0
      ? byHost
      : followed.filter((repo) => normalizeRepoPath(repo.path).toLowerCase() === wanted);
  const [first, ...others] = matches;
  if (first === undefined) {
    return {
      ok: false,
      code: 'not-followed',
      message: `${given} is not followed. Follow it first.`,
      details: { repo: given },
    };
  }
  if (others.length > 0) {
    const candidates = matches.map((repo) => `${repo.host}/${repo.path}`);
    return {
      ok: false,
      code: 'ambiguous-repo',
      message: `${given} names several followed repositories: ${candidates.join(', ')}. Prefix it with its host.`,
      details: { candidates },
    };
  }
  return { ok: true, repo: first };
}
