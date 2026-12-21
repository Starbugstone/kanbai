import { DEFAULT_REPO_RULES_YAML, parseRepoRules, type RepoRules } from '../config/repo-rules.js';
import type { ForgeKind, RepoRef } from '../domain/types.js';
import { ForgeNotFoundError } from '../forge/errors.js';
import type { ForgeClient } from '../forge/forge-client.js';
import { describeRepo, refusal, type Refusal } from './common.js';

/** Name of the repository rules file, at the root of the default branch. */
export const REPO_RULES_FILE = '.kanbai.yaml';

/** The repository does not exist, or the user cannot see it. */
export type RepoNotFoundRefusal = Refusal<'repo-not-found', { readonly repo: RepoRef }>;

/** The repository has no `.kanbai.yaml` on its default branch. */
export type MissingRulesRefusal = Refusal<
  'missing-rules',
  {
    readonly repo: RepoRef;
    readonly file: typeof REPO_RULES_FILE;
    readonly defaultBranch: string;
    /** Content to commit, `DEFAULT_REPO_RULES_YAML`. */
    readonly defaultRules: string;
  }
>;

/** The repository's `.kanbai.yaml` is invalid. */
export type InvalidRulesRefusal = Refusal<
  'invalid-rules',
  {
    readonly repo: RepoRef;
    readonly file: typeof REPO_RULES_FILE;
    readonly errors: readonly string[];
    /** A valid file to start from, `DEFAULT_REPO_RULES_YAML`. */
    readonly defaultRules: string;
  }
>;

/** State of the rules of a followed repository, as `list` read them. */
export type RulesStatus =
  | { readonly status: 'ok'; readonly rules: RepoRules }
  /**
   * No `.kanbai.yaml`: `defaultRules` (`DEFAULT_REPO_RULES_YAML`) is the file to commit at the
   * root of `defaultBranch`.
   */
  | {
      readonly status: 'missing-rules';
      readonly file: typeof REPO_RULES_FILE;
      readonly defaultBranch: string;
      readonly defaultRules: string;
    }
  | { readonly status: 'invalid-rules'; readonly errors: readonly string[] }
  /** The repository or its rules could not be read: not found, authentication, network. */
  | { readonly status: 'unreachable'; readonly message: string };

export type ReadRulesResult =
  | { readonly ok: true; readonly repo: RepoRef; readonly rules: RepoRules }
  | RepoNotFoundRefusal
  | MissingRulesRefusal
  | InvalidRulesRefusal;

/**
 * Reads the repository and its `.kanbai.yaml`, both at the same time; the file again at the path
 * the forge gave when it differs (a repository renamed on the forge). Forge errors other than
 * "not found" are thrown; the error of the repository read wins over the one of the file.
 */
export async function readRepoRules(
  client: ForgeClient,
  requested: RepoRef,
): Promise<ReadRulesResult> {
  let defaultBranch: string;
  let repo: RepoRef;
  let text: string | null;
  try {
    const [found, file] = await Promise.allSettled([
      client.getRepository(requested.path),
      client.readFile(requested.path, REPO_RULES_FILE),
    ]);
    if (found.status === 'rejected') throw found.reason;
    repo = { ...requested, path: found.value.path };
    defaultBranch = found.value.defaultBranch;
    if (found.value.path !== requested.path) {
      text = await client.readFile(found.value.path, REPO_RULES_FILE);
    } else if (file.status === 'rejected') {
      throw file.reason;
    } else {
      text = file.value;
    }
  } catch (error) {
    if (error instanceof ForgeNotFoundError) {
      return refusal(
        'repo-not-found',
        `${describeRepo(requested)} does not exist, or your ${forgeName(requested.forge)} account cannot see it.`,
        { repo: requested },
      );
    }
    throw error;
  }

  return parseRulesFromRead(repo, defaultBranch, text);
}

export function parseRulesFromRead(
  repo: RepoRef,
  defaultBranch: string,
  text: string | null,
): ReadRulesResult {
  if (text === null) {
    return refusal(
      'missing-rules',
      `${describeRepo(repo)} has no ${REPO_RULES_FILE}. Commit this file at the root of its default branch (${defaultBranch}), then follow it again.`,
      { repo, file: REPO_RULES_FILE, defaultBranch, defaultRules: DEFAULT_REPO_RULES_YAML },
    );
  }
  const parsed = parseRepoRules(text);
  if (!parsed.ok) {
    return refusal(
      'invalid-rules',
      `The ${REPO_RULES_FILE} of ${describeRepo(repo)} is invalid. Fix it on the default branch (${defaultBranch}), then try again.`,
      { repo, file: REPO_RULES_FILE, errors: parsed.errors, defaultRules: DEFAULT_REPO_RULES_YAML },
    );
  }
  return { ok: true, repo, rules: parsed.rules };
}

export function rulesStatus(read: ReadRulesResult): RulesStatus {
  if (read.ok) {
    return { status: 'ok', rules: read.rules };
  }
  switch (read.code) {
    case 'missing-rules': {
      const { file, defaultBranch, defaultRules } = read.details;
      return { status: 'missing-rules', file, defaultBranch, defaultRules };
    }
    case 'invalid-rules':
      return { status: 'invalid-rules', errors: read.details.errors };
    case 'repo-not-found':
      return { status: 'unreachable', message: read.message };
  }
}

export function forgeName(forge: ForgeKind): string {
  return forge === 'github' ? 'GitHub' : 'GitLab';
}
