import { refuse, resolveRepoFilter, type RepoRef, type TaskRef } from '@kanbai/core';
import { InvalidRepoUrlError, parseRepoUrl } from '@kanbai/forges';
import { UsageError } from './errors.js';

/** `<repo>#<number>`, where `<repo>` is a repository path, prefixed with its host when needed. */
const TASK_REF = /^(.+)#(\d+)$/;

/**
 * Finds the followed repository a command names: its path (`acme/api`), its host and path
 * (`github.com/acme/api`), or a repository URL, resolved by `resolveRepoFilter` like the API
 * filters. Refused with `not-followed` when no followed repository matches; a usage error when the
 * input is empty or the path alone matches several (the host must then be given).
 */
export function resolveRepo(input: string, followed: readonly RepoRef[]): RepoRef {
  const result = resolveRepoFilter(looksLikeUrl(input) ? urlToHostPath(input) : input, followed);
  if (result.ok) return result.repo;
  switch (result.code) {
    case 'not-followed':
      return refuse({
        ...result,
        message: `${input.trim()} is not followed. Follow it first: kanbai repo add <url>.`,
        details: { repo: input.trim() },
      });
    case 'ambiguous-repo':
      throw new UsageError(
        result.code,
        `${input.trim()} names several followed repositories: ${result.details.candidates.join(', ')}. Prefix it with its host.`,
        result.details,
      );
    case 'invalid-repo':
      throw new UsageError(result.code, result.message);
  }
}

/** Parses a task reference (`acme/api#12`, `gitlab.example.com/group/web#7`) and resolves its repository. */
export function resolveTaskRef(input: string, followed: readonly RepoRef[]): TaskRef {
  const match = TASK_REF.exec(input.trim());
  const number = match === null ? NaN : Number(match[2]);
  if (match?.[1] === undefined || !Number.isSafeInteger(number) || number < 1) {
    throw new UsageError(
      'invalid-ref',
      `Not a task reference: "${input}". Expected <repo-path>#<number>, e.g. acme/api#12.`,
    );
  }
  return { repo: resolveRepo(match[1], followed), number };
}

function looksLikeUrl(input: string): boolean {
  return input.includes('://') || input.includes('@');
}

function urlToHostPath(input: string): string {
  const { host, path } = repoLocation(input, 'invalid-repo');
  return `${host}/${path}`;
}

/** The host and path of a repository URL; a usage error with `code` when it cannot be read. */
export function repoLocation(input: string, code: string): { host: string; path: string } {
  try {
    return parseRepoUrl(input);
  } catch (error) {
    if (error instanceof InvalidRepoUrlError) throw new UsageError(code, error.message);
    throw error;
  }
}
