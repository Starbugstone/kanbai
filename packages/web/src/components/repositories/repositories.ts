import type { InferResponseType } from 'hono/client';
import { z } from 'zod';
import type { ApiClient } from '../../api.js';

/** A followed repository of `GET /api/repos`, with the state of its rules. */
export type FollowedRepository = InferResponseType<
  ApiClient['api']['repos']['$get'],
  200
>['repos'][number];

export type RepoRef = FollowedRepository['repo'];

type SprintTeamsBody = InferResponseType<ApiClient['api']['team']['sprint-teams']['$get'], 200>;
/** A team of `GET /api/team/sprint-teams`, found in the sprints of repositories without `teams`. */
export type SprintTeam = SprintTeamsBody['teams'][number];
/** A repository of `GET /api/team/sprint-teams` whose sprints could not be read. */
export type SprintTeamsWarning = SprintTeamsBody['warnings'][number];
export type ForgeKind = RepoRef['forge'];

/** A `RepoRef` read from error details. */
export const repoRefSchema = z.object({
  forge: z.enum(['github', 'gitlab']),
  host: z.string(),
  path: z.string(),
});

/** What the follow form tells once a repository is followed. */
export interface FollowedResult {
  readonly repo: RepoRef;
  readonly alreadyFollowed: boolean;
  readonly labelsCreated: number;
  /**
   * Labels KanbAI needs that the repository has only under another case (GitHub): they were not
   * created, and the user should rename them.
   */
  readonly caseConflicts: readonly { readonly expected: string; readonly existing: string }[];
}

/** Hosts whose forge kind KanbAI knows; any other host needs the kind given explicitly. */
export const PUBLIC_HOSTS: Readonly<Record<string, ForgeKind>> = {
  'github.com': 'github',
  'gitlab.com': 'gitlab',
};

export const FORGE_NAMES: Readonly<Record<ForgeKind, string>> = {
  github: 'GitHub',
  gitlab: 'GitLab',
};

/** `host/path`, the way the screens name a repository and filter on it. */
export function repoHostPath(repo: { readonly host: string; readonly path: string }): string {
  return `${repo.host}/${repo.path}`;
}

/** `host/path` in lower case: one key per repository, however its host or path is written. */
export function repoKey(repo: { readonly host: string; readonly path: string }): string {
  return repoHostPath(repo).toLowerCase();
}

/** Web page of the repository on its forge. */
export function repoUrl(repo: RepoRef): string {
  return `https://${repo.host}/${repo.path}`;
}

const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;
/** `git@host:path` (scp-like SSH syntax, no scheme). */
const SCP_LIKE = /^[^@/\s]+@([^:/\s]+):/;

/**
 * The host of what the user typed in the follow form, lower-cased, read the way the server reads
 * it (`https://host/…`, `git@host:…`, `ssh://git@host:22/…`, `host/…`). Null while the input does
 * not name a host yet. Only decides whether the forge select is shown: the server parses the URL.
 */
export function hostOf(input: string): string | null {
  const trimmed = input.trim();
  if (trimmed === '') return null;
  let host: string;
  const scp = SCHEME.test(trimmed) ? null : SCP_LIKE.exec(trimmed);
  if (scp) {
    host = scp[1] ?? '';
  } else {
    let url: URL;
    try {
      url = new URL(SCHEME.test(trimmed) ? trimmed : `https://${trimmed}`);
    } catch {
      return null;
    }
    // The port of an SSH URL is the SSH port, not the port of the web host.
    host = url.protocol === 'http:' || url.protocol === 'https:' ? url.host : url.hostname;
  }
  host = host.toLowerCase();
  const looksLikeHost = host.includes('.') || host.includes(':') || host === 'localhost';
  return looksLikeHost ? host : null;
}

/** One error of an invalid `.kanbai.yaml`, split into the YAML path of the value and the problem. */
export interface RulesError {
  /** `types.bugfix.storyPoints`, `(root)`; null when the error names no path (a YAML syntax error). */
  readonly path: string | null;
  readonly message: string;
}

/** Splits the errors of an invalid `.kanbai.yaml` (`types.bugfix.storyPoints: expected required or optional`). */
export function splitRulesErrors(errors: readonly string[]): RulesError[] {
  return errors.map((error) => {
    const match = /^(\(root\)|[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*): (.+)$/s.exec(error);
    return match
      ? { path: match[1] ?? null, message: match[2] ?? '' }
      : { path: null, message: error };
  });
}
