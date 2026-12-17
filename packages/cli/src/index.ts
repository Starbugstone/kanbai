import { readFileSync } from 'node:fs';
import { z } from 'zod';

/** Version of the `kanbai` package, read from its package.json (one level above src/ and dist/). */
export function readVersion(): string {
  const manifest: unknown = JSON.parse(
    readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
  );
  return z.object({ version: z.string() }).parse(manifest).version;
}

export { readAgentGuide } from './agent-guide.js';
export { EXIT_CODES, UsageError, type ExitCode } from './errors.js';
export { parseDodFile } from './inputs.js';
export type {
  AttachOutput,
  AvailableTasksOutput,
  BacklogOutput,
  CliErrorOutput,
  HelpOutput,
  PokerJoinOutput,
  PokerLeaveOutput,
  PokerSeatView,
  PokerStateOutput,
  PokerTaskOutput,
  PokerVoteOutput,
  RepoAddOutput,
  RepoListOutput,
  RepoRemoveOutput,
  RepoRenameOutput,
  RepoUsersOutput,
  ReviewsOutput,
  ServeOutput,
  SprintAddOutput,
  SprintCapacityOutput,
  SprintCheckOutput,
  SprintTimeOutput,
  SprintListOutput,
  SprintQueueOutput,
  SprintRemoveOutput,
  SprintReportOutput,
  SprintShowOutput,
  StartOutput,
  TaskOutput,
  TeamOutput,
} from './output.js';
export { createProgram, runCli, type CliRuntime } from './program.js';
export { resolveRepo, resolveTaskRef } from './refs.js';
export {
  DEFAULT_PORT,
  defaultWebDir,
  openBrowser,
  parsePort,
  serve,
  type ServeOptions,
  type ServeRuntime,
} from './serve.js';
export { createServicesFromEnv, type CliServices } from './services.js';
