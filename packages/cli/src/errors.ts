import { CommanderError } from 'commander';
import type { Refusal } from '@kanbai/core';
import { RefusalError, describeError, redactSecrets } from '@kanbai/forges';
import type { CliErrorOutput } from './output.js';

/** Exit codes of every command. */
export const EXIT_CODES = {
  success: 0,
  /** A business refusal: the forge state or the rules do not allow it. */
  refusal: 1,
  /** The command line is wrong: unknown option, missing argument, bad reference, unreadable file. */
  usage: 2,
  /** The forge failed, refused the token, or something unexpected happened. */
  forge: 3,
} as const;

export type ExitCode = (typeof EXIT_CODES)[keyof typeof EXIT_CODES];

/** The command line cannot be carried out as written. Exit code 2. */
export class UsageError extends Error {
  override readonly name = 'UsageError';

  constructor(
    readonly code: string,
    message: string,
    readonly details: unknown = null,
  ) {
    super(message);
  }
}

/**
 * A failure with its own exit code, outside the services: the poker room that does not answer
 * (exit 3), for example.
 */
export class CliError extends Error {
  override readonly name = 'CliError';

  constructor(
    readonly exitCode: ExitCode,
    readonly code: string,
    message: string,
    readonly details: unknown = null,
  ) {
    super(message);
  }
}

/** Throws a service refusal, answered with exit code 1. */
export function refuse(refusal: Refusal<string, unknown>): never {
  throw new RefusalError(refusal);
}

export interface CliFailure {
  readonly exitCode: ExitCode;
  readonly output: CliErrorOutput;
}

/** Maps anything a command throws to its exit code and the error document. */
export function describeFailure(error: unknown): CliFailure {
  if (error instanceof UsageError) {
    return failure(EXIT_CODES.usage, error.code, error.message, error.details);
  }
  if (error instanceof CliError) {
    return failure(error.exitCode, error.code, error.message, error.details);
  }
  if (error instanceof CommanderError) {
    return failure(EXIT_CODES.usage, 'usage', error.message.replace(/^error: /, ''), null);
  }
  const described = describeError(error);
  if (described === null) {
    const message = error instanceof Error ? error.message : String(error);
    return failure(
      EXIT_CODES.forge,
      'internal-error',
      `Unexpected error: ${redactSecrets(message)}`,
      null,
    );
  }
  const { category, code, message, details } = described;
  const exitCode =
    category === 'forge'
      ? EXIT_CODES.forge
      : category === 'config'
        ? EXIT_CODES.usage
        : // Business refusals of the services, and label case conflicts.
          EXIT_CODES.refusal;
  return failure(exitCode, code, message, details);
}

function failure(exitCode: ExitCode, code: string, message: string, details: unknown): CliFailure {
  return { exitCode, output: { error: { code, message, details } } };
}
