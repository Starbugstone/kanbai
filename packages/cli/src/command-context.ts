import type { Command } from 'commander';
import type { Refusal, RepoRef, RepoWarning, TaskRef, TaskWritten } from '@kanbai/core';
import type { Services } from '@kanbai/forges';
import { refuse } from './errors.js';
import type { TaskOutput } from './output.js';
import { resolveTaskRef } from './refs.js';
import type { ServeRuntime } from './serve.js';
import { createServicesFromEnv, type CliServices } from './services.js';
import { formatWarnings } from './text.js';

/** Where a CLI run reads and writes. `bin.ts` passes the process; tests pass their own. */
export interface CliRuntime {
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  /** `KANBAI_FORGE`, `KANBAI_FAKE_SEED`, `KANBAI_CONFIG`, `KANBAI_TOKEN_<HOST>`. */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Directory `--*-file` paths are relative to. */
  readonly cwd: string;
  /** Default: `createServicesFromEnv(env)`, built on the first command that needs them. */
  readonly services?: () => Promise<CliServices>;
  /** `kanbai serve`. Default: `createServicesFromEnv(env)`. */
  readonly serverServices?: () => Promise<Services>;
  /** `kanbai serve`: web app directory, browser, started server. */
  readonly serve?: ServeRuntime;
  /** `kanbai poker …`: how the poker room is reached. Default: the global `fetch`. */
  readonly fetch?: typeof fetch;
  /** `kanbai poker wait`: pauses between two asks, and the clock of its timeout. */
  readonly sleep?: (ms: number) => Promise<void>;
  readonly now?: () => number;
}

export interface JsonOption {
  readonly json?: boolean;
}

/** A service result: a success, or a refusal answered with exit code 1. */
type ServiceResult = { readonly ok: true } | Refusal<string, unknown>;

/** What every command group shares. */
export interface CommandContext {
  readonly runtime: CliRuntime;
  /** Built on the first command that needs them. */
  readonly getServices: () => Promise<CliServices>;
  /** The followed repositories, from the configuration. */
  readonly followed: (svc: CliServices) => Promise<readonly RepoRef[]>;
  /** Prints the JSON document with `--json`, else the text, and the warnings on stderr. */
  readonly emit: (
    options: JsonOption,
    value: unknown,
    text: string,
    warnings?: readonly RepoWarning[],
  ) => void;
  /** Prints a written task: `TaskOutput` with `--json`, else the text. */
  readonly emitTask: (options: JsonOption, written: TaskWritten, text: string) => void;
  /**
   * Resolves `<ref>` against the followed repositories, runs the service call on it and returns
   * its success; a refusal is thrown (exit code 1).
   */
  readonly onTask: <R extends ServiceResult>(
    input: string,
    call: (svc: CliServices, ref: TaskRef) => Promise<R>,
  ) => Promise<Extract<R, { ok: true }>>;
  /** A subcommand with `--json`. */
  readonly command: (parent: Command, nameAndArgs: string, description: string) => Command;
}

export function createCommandContext(runtime: CliRuntime): CommandContext {
  let services: Promise<CliServices> | undefined;
  const getServices = (): Promise<CliServices> =>
    (services ??= (runtime.services ?? (() => createServicesFromEnv(runtime.env)))());
  const followed = async (svc: CliServices) => (await svc.config.read()).repos;

  const emit: CommandContext['emit'] = (options, value, text, warnings = []) => {
    if (options.json === true) {
      runtime.stdout(`${JSON.stringify(value, null, 2)}\n`);
      return;
    }
    runtime.stdout(text);
    if (warnings.length > 0) runtime.stderr(formatWarnings(warnings));
  };

  const emitTask: CommandContext['emitTask'] = (options, written, text) => {
    const output: TaskOutput = { task: written.task, warnings: written.warnings };
    emit(options, output, text, written.warnings);
  };

  const onTask = async <R extends ServiceResult>(
    input: string,
    call: (svc: CliServices, ref: TaskRef) => Promise<R>,
  ): Promise<Extract<R, { ok: true }>> => {
    const svc = await getServices();
    const result = await call(svc, resolveTaskRef(input, await followed(svc)));
    if (!result.ok) refuse(result);
    return result as Extract<R, { ok: true }>;
  };

  const command: CommandContext['command'] = (parent, nameAndArgs, description) =>
    parent.command(nameAndArgs).description(description).option('--json', 'print JSON');

  return { runtime, getServices, followed, emit, emitTask, onTask, command };
}
