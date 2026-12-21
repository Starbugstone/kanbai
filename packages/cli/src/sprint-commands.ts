import { Option, type Command } from 'commander';
import {
  STATUSES,
  formatReportForConfluence,
  refuse,
  repoName,
  sprintName,
  successBody,
  type MeetingReportFilters,
  type Status,
} from '@kanbai/core';
import { UsageError } from './errors.js';
import { addKanbanFilterOptions, taskFilters, type TaskFilterOptions } from './filters.js';
import type {
  SprintAddOutput,
  SprintCheckOutput,
  SprintListOutput,
  SprintQueueOutput,
  SprintRemoveOutput,
  SprintReportOutput,
  SprintShowOutput,
  SprintTimeOutput,
} from './output.js';
import type { CommandContext, JsonOption } from './command-context.js';
import { resolveRepo } from './refs.js';
import type { CliServices } from './services.js';
import {
  formatCapacity,
  formatCheck,
  formatReport,
  formatSprintBoard,
  formatSprintList,
  formatTime,
} from './sprint-text.js';

/**
 * `kanbai sprint …`: read the sprints and add a task to the active one. Starting and closing a
 * sprint are left to the web UI on purpose: they are team decisions, not something to script.
 */
export function registerSprintCommands(program: Command, context: CommandContext): void {
  const { command, emit, getServices, followed, onTask, runtime } = context;

  const sprint = program
    .command('sprint')
    .description('list the sprints, add a task to the active one, report on them')
    .helpCommand(false);

  command(sprint, 'list', 'list the sprints, highest number first').action(
    async (options: JsonOption) => {
      const svc = await getServices();
      const output: SprintListOutput = await svc.sprints.listSprints();
      emit(options, output, formatSprintList(output), output.repoWarnings);
      if (options.json !== true) runtime.stderr(sprintWarnings(output.warnings));
    },
  );

  addKanbanFilterOptions(
    command(
      sprint,
      'show [number]',
      'show the tasks of the active sprint, or of sprint <number>, by status',
    ),
  ).action(async (number: string | undefined, options: JsonOption & TaskFilterOptions) => {
    const wanted = number === undefined ? undefined : parseSprintNumber(number);
    const svc = await getServices();
    // The filters of the Kanban of the web UI: repository, type, assignee.
    const filters = await taskFilters(options, svc);
    const board = await svc.sprints.sprintBoard(wanted, filters);
    if (!board.ok) refuse(sprintNotFound(wanted ?? 0));
    const shown: SprintShowOutput = successBody(board);
    emit(options, shown, formatSprintBoard(shown), shown.warnings);
    if (options.json !== true) runtime.stderr(sprintWarnings(shown.sprintWarnings));
  });

  command(sprint, 'add <ref>', 'add a task to the active sprint, as Not planned').action(
    async (input: string, options: JsonOption) => {
      const output: SprintAddOutput = successBody(
        await onTask(input, (svc, ref) => svc.sprints.addToActiveSprint(ref)),
      );
      const name = sprintName(output.sprint, output.team);
      emit(
        options,
        output,
        output.restored
          ? `Put ${output.task.ref} back in ${name}, with the state it had.\n`
          : `Added ${output.task.ref} to ${name} (Not planned).\n`,
        output.warnings,
      );
    },
  );

  command(sprint, 'remove <ref>', 'take a task out of the active sprint').action(
    async (input: string, options: JsonOption) => {
      const output: SprintRemoveOutput = successBody(
        await onTask(input, (svc, ref) => svc.sprints.removeFromActiveSprint(ref)),
      );
      emit(
        options,
        output,
        `Removed ${output.task.ref} from ${sprintName(output.sprint, output.team)}.\n`,
        output.warnings,
      );
    },
  );

  command(sprint, 'queue <ref>', 'queue a task for the next sprint').action(
    async (input: string, options: JsonOption) => {
      const output: SprintQueueOutput = successBody(
        await onTask(input, (svc, ref) => svc.sprints.addToNextSprint(ref)),
      );
      emit(
        options,
        output,
        `Queued ${output.task.ref} for the next sprint (label ${output.label}).\n`,
        output.warnings,
      );
    },
  );

  command(sprint, 'unqueue <ref>', 'take a task out of the next sprint').action(
    async (input: string, options: JsonOption) => {
      const output: SprintQueueOutput = successBody(
        await onTask(input, (svc, ref) => svc.sprints.removeFromNextSprint(ref)),
      );
      emit(options, output, `Took ${output.task.ref} out of the next sprint.\n`, output.warnings);
    },
  );

  interface ReportOptions extends JsonOption {
    readonly repo?: string;
    readonly type?: string;
    readonly assignee?: string;
    readonly unassigned?: boolean;
    readonly status?: Status;
    readonly format?: ReportFormat;
  }

  command(
    sprint,
    'report [number]',
    'meeting report of sprint <number>, by default the active or last sprint',
  )
    .option('--repo <repo>', 'only the tasks of this repository')
    .option('--type <key>', 'only the tasks of this type')
    .option('--assignee <login>', 'only the tasks assigned to this user')
    .addOption(
      new Option('--unassigned', 'only the tasks assigned to nobody').conflicts('assignee'),
    )
    .addOption(
      new Option('--status <status>', 'only the tasks with this status at end').choices(STATUSES),
    )
    .addOption(
      new Option(
        '--format <format>',
        'text, or confluence: an HTML table to paste in Confluence or send to its API',
      ).choices(REPORT_FORMATS),
    )
    .action(async (number: string | undefined, options: ReportOptions) => {
      // The JSON document is the same whatever the format: only the confluence table is text.
      if (options.format === 'confluence' && options.json === true) {
        throw new UsageError('usage', '--format confluence cannot be combined with --json.');
      }
      const wanted = number === undefined ? undefined : parseSprintNumber(number);
      const svc = await getServices();
      const repo =
        options.repo === undefined ? undefined : resolveRepo(options.repo, await followed(svc));
      const sprintNumber = wanted ?? (await latestSprint(svc));
      const filters: MeetingReportFilters = {
        ...(repo === undefined ? {} : { repo }),
        ...(options.type === undefined ? {} : { type: options.type }),
        ...(options.assignee === undefined ? {} : { assignee: options.assignee.replace(/^@/, '') }),
        ...(options.unassigned === true ? { assignee: null } : {}),
        ...(options.status === undefined ? {} : { statusAtEnd: options.status }),
      };
      const report: SprintReportOutput = successBody(
        await svc.sprints.meetingReport(sprintNumber, filters),
      );
      const text =
        options.format === 'confluence' ? await confluenceTable(svc, report) : formatReport(report);
      emit(options, report, text, report.repoWarnings);
      if (options.json !== true) {
        runtime.stderr(sprintWarnings([...report.sprintWarnings, ...report.warnings]));
      }
    });

  command(
    sprint,
    'time [number]',
    'time tracked in sprint <number> by user and by repository and type, by default the active or last sprint',
  ).action(async (number: string | undefined, options: JsonOption) => {
    const wanted = number === undefined ? undefined : parseSprintNumber(number);
    const svc = await getServices();
    const report: SprintTimeOutput = successBody(
      await svc.sprints.timeReport(wanted ?? (await latestSprint(svc))),
    );
    emit(options, report, formatTime(report), report.repoWarnings);
    if (options.json !== true) runtime.stderr(sprintWarnings(report.warnings));
  });

  command(
    sprint,
    'capacity',
    'Done SP of the last closed sprints, planned and Not planned apart',
  ).action(async (options: JsonOption) => {
    const svc = await getServices();
    const output = await svc.sprints.capacityHistory();
    emit(options, output, formatCapacity(output));
    if (options.json !== true) runtime.stderr(sprintWarnings(output.warnings));
  });

  command(
    sprint,
    'check <number>',
    'compare the closing comments of a closed sprint with its milestone summaries',
  ).action(async (number: string, options: JsonOption) => {
    const wanted = parseSprintNumber(number);
    const svc = await getServices();
    const output: SprintCheckOutput = successBody(await svc.sprints.checkConsistency(wanted));
    emit(options, output, formatCheck(output), output.repoWarnings);
  });
}

const REPORT_FORMATS = ['text', 'confluence'] as const;
type ReportFormat = (typeof REPORT_FORMATS)[number];

/** The report rows as a Confluence table, the repositories under their display names. */
async function confluenceTable(svc: CliServices, report: SprintReportOutput): Promise<string> {
  const config = await svc.config.read();
  return formatReportForConfluence(report.rows, { nameOf: (repo) => repoName(config, repo) });
}

/** The highest sprint, open or closed: what `sprint report` shows without a number. */
async function latestSprint(svc: CliServices) {
  const { sprints } = await svc.sprints.listSprints();
  const [latest] = sprints;
  if (latest === undefined) {
    return refuse({
      ok: false,
      code: 'no-sprint',
      message: 'No sprint yet. Sprints are started in the web UI (kanbai serve).',
      details: {},
    });
  }
  return latest.number;
}

function sprintNotFound(sprint: number) {
  return {
    ok: false as const,
    code: 'sprint-not-found',
    message: `Sprint ${String(sprint)} does not exist. List the sprints with: kanbai sprint list`,
    details: { sprint },
  };
}

/** A sprint number argument: a positive integer. */
function parseSprintNumber(text: string): number {
  const value = Number(text);
  if (!/^\s*[1-9]\d*\s*$/.test(text) || !Number.isSafeInteger(value)) {
    throw new UsageError('usage', `A sprint number is a positive integer, not "${text}".`);
  }
  return value;
}

/** Sprint and report warnings, one `warning:` line each, for stderr in text mode. */
function sprintWarnings(warnings: readonly { readonly message: string }[]): string {
  return warnings.map((warning) => `warning: ${warning.message}\n`).join('');
}
