import {
  ForgeAuthError,
  ForgeError,
  ForgeNotFoundError,
  ForgePermissionError,
  ForgeRateLimitError,
  LabelCaseConflictError,
  SprintAddAfterCreateError,
  SprintCloseIncompleteError,
  SprintStartIncompleteError,
  RefusalError,
  UserConfigError,
  type ForgeKind,
} from '@kanbai/core';
import { TokenError } from './auth/errors.js';

/*
 * What an error of the services means, for the CLI (exit codes) and the server (HTTP statuses)
 * alike: neither needs the other to report a failure.
 */

/**
 * `refusal`: the forge state or the rules do not allow it (a `RefusalError`, a label case
 * conflict). `forge`: the forge failed or refused the token. `config`: the user configuration
 * file is invalid.
 */
export type ErrorCategory = 'refusal' | 'forge' | 'config';

/** An error the services throw, as reported to the user. */
export interface DescribedError {
  readonly category: ErrorCategory;
  /** Stable, kebab-case. Business refusals keep the code of the service. */
  readonly code: string;
  /** English, actionable. Never contains a token. */
  readonly message: string;
  readonly details: unknown;
}

/** Command that logs the user in again on a forge host. */
export function loginCommand(forge: ForgeKind, host: string): string {
  return `${forge === 'github' ? 'gh' : 'glab'} auth login --hostname ${host}`;
}

/** What a known error means, or null for an unexpected one (a bug, a crash). */
export function describeError(error: unknown): DescribedError | null {
  if (error instanceof RefusalError) {
    const { code, message, details } = error.refusal;
    return { category: 'refusal', code, message, details };
  }
  if (error instanceof LabelCaseConflictError) {
    return {
      category: 'refusal',
      code: 'label-case-conflict',
      message: error.message,
      details: { expected: error.expected, existing: error.existing },
    };
  }
  if (error instanceof ForgeAuthError) {
    const { forge, host } = error;
    return forgeError('forge-auth', error.message, {
      forge,
      host,
      login: loginCommand(forge, host),
    });
  }
  if (error instanceof TokenError) {
    // No token could be read from `gh` / `glab`: the message names the command to run.
    // `login` only when logging in is the fix: not when the CLI is missing, too old or too slow.
    const { forge, host } = error;
    const login = error.code === 'not-logged-in' ? { login: loginCommand(forge, host) } : {};
    return forgeError('forge-auth', error.message, { forge, host, ...login, reason: error.code });
  }
  if (error instanceof ForgeRateLimitError) {
    const { forge, host, resetAt } = error;
    return forgeError('forge-rate-limit', error.message, { forge, host, resetAt });
  }
  if (error instanceof ForgePermissionError) {
    // Logging in again does not help: no `login` command.
    const { forge, host } = error;
    return forgeError('forge-forbidden', error.message, { forge, host });
  }
  if (error instanceof ForgeNotFoundError) {
    const { forge, host } = error;
    return forgeError('forge-not-found', error.message, { forge, host });
  }
  if (error instanceof SprintStartIncompleteError || error instanceof SprintCloseIncompleteError) {
    // What was written stays: the progress tells what to report, repository by repository.
    const start = error instanceof SprintStartIncompleteError;
    const { forge, host, status, sprint, progress } = error;
    return forgeError(
      start ? 'sprint-start-incomplete' : 'sprint-close-incomplete',
      error.message,
      {
        forge,
        host,
        status,
        sprint,
        progress,
      },
    );
  }
  if (error instanceof SprintAddAfterCreateError) {
    // The task exists: `task` names it, so that it is not created a second time.
    const { forge, host, status, sprint, task, step } = error;
    return forgeError('sprint-add-incomplete', error.message, {
      forge,
      host,
      status,
      sprint,
      task,
      step,
    });
  }
  if (error instanceof ForgeError) {
    // Forge error messages are written by the adapters, actionable and free of tokens.
    const { forge, host, status } = error;
    return forgeError('forge-error', error.message, { forge, host, status });
  }
  if (error instanceof UserConfigError) {
    return {
      category: 'config',
      code: 'invalid-config',
      message: error.message,
      details: { file: error.filePath },
    };
  }
  return null;
}

function forgeError(code: string, message: string, details: unknown): DescribedError {
  return { category: 'forge', code, message, details };
}

/**
 * Token formats of GitHub (`ghp_…`, `gho_…`, `ghu_…`, `ghs_…`, `ghr_…`, `github_pat_…`) and GitLab
 * (`glpat-…` and the other `gl…-` prefixes), and `Bearer <token>` / `token <token>` headers.
 */
const SECRET_PATTERNS: readonly RegExp[] = [
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bgl[a-z]{2,8}-[A-Za-z0-9_-]{16,}\b/g,
  /\b(Bearer|token)\s+[A-Za-z0-9._~+/=-]{16,}/gi,
];

/** Replaces anything that looks like a forge token with `[redacted]`. */
export function redactSecrets(text: string): string {
  return SECRET_PATTERNS.reduce(
    (redacted, pattern) =>
      redacted.replace(pattern, (match: string, prefix?: string) =>
        typeof prefix === 'string' ? `${prefix} [redacted]` : '[redacted]',
      ),
    text,
  );
}
