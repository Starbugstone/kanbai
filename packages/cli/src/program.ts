import { Command, CommanderError } from 'commander';
import { readAgentGuide } from './agent-guide.js';
import { createCommandContext, type CliRuntime, type JsonOption } from './command-context.js';
import { EXIT_CODES, UsageError, describeFailure, type ExitCode } from './errors.js';
import type { CliErrorOutput, HelpOutput, ServeOutput } from './output.js';
import { registerPokerCommands } from './poker-commands.js';
import { registerRepoCommands, registerTeamCommand } from './repo-commands.js';
import { DEFAULT_PORT, parsePort, pokerFromEnv, serve } from './serve.js';
import { createServicesFromEnv } from './services.js';
import { registerSprintCommands } from './sprint-commands.js';
import { registerTaskCommands } from './task-commands.js';
import { registerTaskReadCommands } from './task-read-commands.js';
import { finishHint } from './text.js';
import { updateNotice } from './update-check.js';
import { readVersion } from './version.js';

export type { CliRuntime } from './command-context.js';

const HELP_FOOTER = `
Tasks are referenced as <repo-path>#<number> (acme/api#12, group/sub/web#7), prefixed with
<host>/ only when two followed repositories share the path.

Every command reads and writes GitHub or GitLab directly, with the gh / glab login: no server
and no web UI is needed. kanbai serve starts the web UI for those who want it.

${finishHint()}

Every command takes --json: stdout is then one JSON document, and errors go to stderr as
{"error":{"code":"...","message":"...","details":...}}.

Exit codes: 0 success, 1 business refusal, 2 usage error, 3 forge, authentication or
unexpected error.

AI agents: kanbai help agents prints the workflow to follow (the agent guide).

Environment: KANBAI_CONFIG (configuration file), KANBAI_TOKEN_<HOST> (token override),
KANBAI_FORGE=fake with KANBAI_FAKE_SEED=<file> (in-memory fake forge, for tests and demos),
KANBAI_POKER_URL (team link for poker commands, room address for serve),
POKER_HOST_KEY (serve and the poker server: signs facilitator launches).
`;

/**
 * Runs one `kanbai` command line (arguments after the program name) and returns its exit code.
 * Never throws: failures are printed on stderr, as JSON with `--json`.
 */
export async function runCli(
  argv: readonly string[],
  runtime: CliRuntime,
  version?: string,
): Promise<ExitCode> {
  const mode: JsonMode = { json: false };
  const program = createProgram(runtime, version, mode);
  const line = scanCommandLine(program, argv);
  // Until the action runs, errors come from parsing: guess from the command line.
  mode.json = line.json;
  // `--help --json` prints HelpOutput, as `kanbai help <command> --json` does.
  const args = line.json && line.help ? ['help', ...line.path, '--json'] : [...argv];
  // Once parsed, the action command's own --json decides.
  program.hook('preAction', (_program, action) => {
    mode.json = action.opts<JsonOption>().json === true;
  });
  try {
    await program.parseAsync(args, { from: 'user' });
    return EXIT_CODES.success;
  } catch (error) {
    if (error instanceof CommanderError && error.exitCode === 0) {
      return EXIT_CODES.success;
    }
    const failure = describeFailure(error);
    if (mode.json) {
      runtime.stderr(`${JSON.stringify(failure.output)}
`);
    } else if (!(error instanceof CommanderError)) {
      // Commander already printed its own errors.
      runtime.stderr(formatFailure(failure.output));
    }
    return failure.exitCode;
  }
}

/** Whether errors are printed as JSON. Read when commander writes an error, so it can change. */
interface JsonMode {
  json: boolean;
}

interface CommandLine {
  /** `--json` is an option of the command line. */
  readonly json: boolean;
  /** `--help` or `-h` is an option of the command line. */
  readonly help: boolean;
  /** Names of the subcommands it reaches (`['repo', 'add']`), empty for the program. */
  readonly path: readonly string[];
}

/**
 * Reads `argv` the way commander parses it: a token taken as the value of an option
 * (`--body --json`) or after `--` is not an option. For what happens before the action.
 */
function scanCommandLine(program: Command, argv: readonly string[]): CommandLine {
  let command = program;
  let options = [...program.options];
  let json = false;
  let help = false;
  const path: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index] ?? '';
    if (token === '--') break;
    if (token === '--json') json = true;
    if (token === '--help' || token === '-h') help = true;
    if (token.startsWith('-')) {
      // `--name=value` and `-xvalue` carry their value; `--name value` takes the next token.
      const option = options.find(
        (candidate) => candidate.long === token || candidate.short === token,
      );
      if (option?.required === true) index += 1;
      continue;
    }
    const sub = command.commands.find(
      (candidate) => candidate.name() === token || candidate.aliases().includes(token),
    );
    if (sub !== undefined) {
      command = sub;
      options = [...options, ...sub.options];
      path.push(sub.name());
    }
  }
  return { json, help, path };
}

/** The version of the package, or `unknown` when its package.json cannot be read (a copied bundle). */
function packageVersion(): string {
  try {
    return readVersion();
  } catch {
    return 'unknown';
  }
}

/**
 * Builds the `kanbai` program. Errors are thrown out of `parseAsync` (commander's included,
 * through `exitOverride`); `runCli` maps them to exit codes.
 */ export function createProgram(
  runtime: CliRuntime,
  version = packageVersion(),
  mode: JsonMode = { json: false },
): Command {
  const context = createCommandContext(runtime);
  const { command, emit } = context;

  const program = new Command('kanbai')
    .description('KanbAI command line: sprints and Kanban on top of GitHub and GitLab issues.')
    .version(version, '-v, --version', 'print the version')
    .exitOverride()
    // Replaced by the `help [topic...]` command below, which also knows `help agents`.
    .helpCommand(false)
    .configureOutput({
      writeOut: runtime.stdout,
      // With --json, stderr carries one JSON document only: the error `runCli` writes.
      writeErr: (text) => {
        if (!mode.json) runtime.stderr(text);
      },
      outputError: (text, write) => {
        if (!mode.json) write(text);
      },
    })
    .addHelpText('after', HELP_FOOTER);

  // The order of registration is the order of `kanbai --help`.
  registerRepoCommands(program, context);
  registerTeamCommand(program, context);
  registerTaskReadCommands(program, context);
  registerTaskCommands(program, context);
  registerSprintCommands(program, context);
  registerPokerCommands(program, context);

  // --- Web UI ---------------------------------------------------------------------------------

  command(program, 'serve', 'start the web UI on 127.0.0.1 and open it in the browser')
    .option('--port <port>', 'port, 0 for any free one', parsePort, DEFAULT_PORT)
    .option('--no-open', 'do not open the browser')
    .addHelpText(
      'after',
      `
Reads the same variables as the other commands to reach the forges. With both KANBAI_POKER_URL
(the address of the Scrum poker room) and POKER_HOST_KEY (the key the room was started with), the
sidebar links Scrum poker and opens it as facilitator. With only one of them, it shows no link and
reports a warning on stderr or in the warnings array with --json.`,
    )
    .action(async (options: JsonOption & { port: number; open: boolean }) => {
      const services = await (
        runtime.serverServices ?? (() => createServicesFromEnv(runtime.env))
      )();
      const { poker, warning } = await pokerFromEnv(runtime.env);
      const server = await serve(
        services,
        { ...options, ...(poker === undefined ? {} : { poker }) },
        runtime.serve ?? {},
      );
      if (warning !== undefined && !options.json) runtime.stderr(`warning: ${warning}\n`);
      const output: ServeOutput = {
        url: server.url,
        port: server.port,
        forge: services.mode,
        ...(warning === undefined ? {} : { warnings: [warning] }),
      };
      const fake = services.mode === 'fake' ? ' (fake forge)' : '';
      emit(
        options,
        output,
        `KanbAI is running on ${server.url}${fake}
Press Ctrl+C to stop.
`,
      );
      // Not on the fake forge (tests, demos: no network), nor with --json, whose stderr carries
      // only an error document. The notice is a hint: any failure drops it.
      if (services.mode === 'real' && options.json !== true) {
        void updateNotice(version, runtime.serve?.fetch, server.closing)
          .then((notice) =>
            notice !== null && !server.closing.aborted ? runtime.stderr(notice) : undefined,
          )
          .catch(() => undefined);
      }
    });

  // --- Help ---------------------------------------------------------------------------------

  command(
    program,
    'help [topic...]',
    'show the help of a command, or with "agents" the guide for AI agents',
  ).action(async (topic: string[], options: JsonOption) => {
    if (topic.length === 1 && topic[0] === 'agents') {
      const guide = await readAgentGuide();
      const output: HelpOutput = { topic: 'agents', text: guide };
      emit(options, output, guide);
      return;
    }
    let target = program;
    for (const name of topic) {
      const next = target.commands.find((candidate) => candidate.name() === name);
      if (next === undefined) {
        throw new UsageError(
          'usage',
          `Unknown help topic "${topic.join(' ')}". Run kanbai --help, or kanbai help agents.`,
        );
      }
      target = next;
    }
    if (options.json !== true) {
      target.outputHelp();
      return;
    }
    // outputHelp, unlike helpInformation, adds the text of addHelpText (the program's footer):
    // capture what it writes, so the JSON text is the same as `--help`.
    const configuration = target.configureOutput();
    let text = '';
    target.configureOutput({ ...configuration, writeOut: (chunk) => (text += chunk) });
    try {
      target.outputHelp();
    } finally {
      target.configureOutput(configuration);
    }
    const output: HelpOutput = { topic: topic.length === 0 ? null : topic.join(' '), text };
    emit(options, output, text);
  });

  return program;
}

/** Text of a failure: the message, and what a missing or invalid .kanbai.yaml needs. */
function formatFailure(output: CliErrorOutput): string {
  const { code, message, details } = output.error;
  const lines = [`error: ${message}`];
  if (code === 'invalid-rules' && hasField(details, 'errors') && Array.isArray(details.errors)) {
    lines.push(...details.errors.map((error) => `  - ${String(error)}`));
  }
  if (
    (code === 'missing-rules' || code === 'invalid-rules') &&
    hasField(details, 'defaultRules') &&
    typeof details.defaultRules === 'string'
  ) {
    const file = hasField(details, 'file') ? String(details.file) : '.kanbai.yaml';
    lines.push('', `Default ${file}:`, '', details.defaultRules.trimEnd());
  }
  return lines.join('\n') + '\n';
}

function hasField<K extends string>(value: unknown, key: K): value is Record<K, unknown> {
  return typeof value === 'object' && value !== null && key in value;
}
