import { Option, type Command } from 'commander';
import {
  PRIORITIES,
  sprintName,
  statusDisplayName,
  successBody,
  unwrap,
  type Priority,
  type Refusal,
  type TaskDetail,
  type TaskEdit,
  type TaskRef,
  type TaskWritten,
} from '@kanbai/core';
import type { CommandContext, JsonOption } from './command-context.js';
import { UsageError } from './errors.js';
import { parseDodFile, readTextFile, readUploadFile } from './inputs.js';
import { exclusiveNegation } from './negation.js';
import type { AttachOutput, SprintAddOutput, StartOutput } from './output.js';
import { resolveRepo } from './refs.js';
import type { CliServices } from './services.js';
import { finishHint } from './text.js';

interface CreateOptions extends JsonOption {
  readonly repo: string;
  readonly title: string;
  readonly type: string;
  readonly team?: string;
  readonly priority?: Priority;
  readonly storyPoints?: string;
  readonly description?: string;
  readonly descriptionFile?: string;
  readonly dod?: string[];
  readonly dodFile?: string;
  readonly activeSprint?: boolean;
  readonly assignee?: string;
}

interface EditOptions extends JsonOption {
  readonly title?: string;
  readonly description?: string;
  readonly descriptionFile?: string;
  readonly dod?: string[];
  readonly dodFile?: string;
  readonly type?: string;
  readonly team?: string;
  readonly priority?: Priority;
  /** False with `--no-story-points`. */
  readonly storyPoints?: string | false;
}

/** `kanbai create`, `start`, `comment`, `edit`, … : every command that writes a task. */
export function registerTaskCommands(program: Command, context: CommandContext): void {
  const { command, emit, emitTask, getServices, followed, onTask, runtime } = context;

  /** `<name> <ref>`: one service call on the task, then one line about it. */
  const taskCommand = (
    nameAndArgs: string,
    description: string,
    call: (svc: CliServices, ref: TaskRef) => Promise<TaskWritten | Refusal<string, unknown>>,
    text: (task: TaskDetail) => string,
  ): void => {
    command(program, nameAndArgs, description).action(
      async (input: string, options: JsonOption) => {
        const result = await onTask(input, call);
        emitTask(options, result, text(result.task));
      },
    );
  };

  command(program, 'create', 'create a task')
    .requiredOption('--repo <repo>', 'repository path or host/path')
    .requiredOption('--title <title>', 'title')
    .requiredOption('--type <key>', 'type key from the .kanbai.yaml')
    .option(
      '--team <key>',
      'team key from the .kanbai.yaml of a shared repository (default: your team when declared there)',
    )
    .addOption(new Option('--priority <priority>', 'priority (default normal)').choices(PRIORITIES))
    .option('--story-points <n>', 'estimate')
    .option('--assignee <login>', 'assign the new task to this user, @me for you')
    .option('--description <markdown>', 'description')
    .addOption(
      new Option('--description-file <path>', 'description, from a file').conflicts('description'),
    )
    .option('--dod <criterion>', 'Definition of Done criterion (repeatable)', append)
    .addOption(
      new Option(
        '--dod-file <path>',
        'Definition of Done: one criterion per line, or a Markdown checklist',
      ).conflicts('dod'),
    )
    .option(
      '--active-sprint',
      'add the new task to the active sprint, as Not planned, without the Ready check',
    )
    .action(async (options: CreateOptions) => {
      // Optional: without a Definition of Done, the task is not Ready until it gets one.
      const definitionOfDone = (await readDefinitionOfDone(options, runtime.cwd)) ?? [];
      const description = await readDescription(options, runtime.cwd);
      const storyPoints =
        options.storyPoints === undefined ? undefined : parseNumber(options.storyPoints);

      const svc = await getServices();
      const target = resolveRepo(options.repo, await followed(svc));
      let assignee = options.assignee?.replace(/^@/, '');
      // `@me` is the current user of the repository's host, as with `gh` and `glab`.
      if (options.assignee?.toLowerCase() === '@me') {
        assignee = (await svc.forgeProvider(target.forge, target.host).getCurrentUser()).login;
      }
      const request = {
        repo: target,
        title: options.title,
        type: options.type,
        definitionOfDone,
        ...(options.priority === undefined ? {} : { priority: options.priority }),
        ...(description === undefined ? {} : { description }),
        ...(storyPoints === undefined ? {} : { storyPoints }),
        ...(options.team === undefined ? {} : { team: options.team }),
        ...(assignee === undefined ? {} : { assignee }),
      };
      if (options.activeSprint === true) {
        const added: SprintAddOutput = successBody(await svc.sprints.createInActiveSprint(request));
        emit(
          options,
          added,
          `Created ${added.task.ref} · ${added.task.title} in ${sprintName(added.sprint, added.team)} (Not planned)\n${added.task.url}\n`,
          added.warnings,
        );
        return;
      }
      const result = unwrap(await svc.taskWrites.createTask(request));
      emitTask(
        options,
        result,
        `Created ${result.task.ref} · ${result.task.title}\n${result.task.url}\n`,
      );
    });

  command(program, 'start <ref>', 'move a task to In progress and assign it to you')
    .option('--take-over', 'take the task from the person assigned to it')
    .option('--keep-assignee', 'start it and leave it assigned to the person assigned to it')
    .action(
      async (
        input: string,
        options: JsonOption & { takeOver?: boolean; keepAssignee?: boolean },
      ) => {
        const takeOver = options.takeOver === true;
        const keepAssignee = options.keepAssignee === true;
        if (takeOver && keepAssignee) {
          throw new UsageError('usage', 'Give --take-over or --keep-assignee, not both.');
        }
        const result = await onTask(input, (svc, ref) =>
          svc.taskWorkflow.start(ref, { takeOver, keepAssignee }),
        );
        const { task } = result;
        const output: StartOutput = {
          task,
          warnings: result.warnings,
          finish: finishHint(task.number),
        };
        const assignee = task.assignee === null ? '' : `, assigned to @${task.assignee.login}`;
        emit(
          options,
          output,
          `Started ${task.ref} · ${task.title} (In progress${assignee}).\n${finishHint(task.number)}\n`,
          result.warnings,
        );
      },
    );

  command(program, 'comment <ref>', 'comment on a task')
    .option('--body <markdown>', 'comment')
    .addOption(new Option('--body-file <path>', 'comment, from a file').conflicts('body'))
    .action(async (input: string, options: JsonOption & { body?: string; bodyFile?: string }) => {
      let body: string;
      if (options.bodyFile !== undefined) {
        body = await readTextFile(options.bodyFile, runtime.cwd, '--body-file');
      } else if (options.body !== undefined) {
        body = options.body;
      } else {
        throw new UsageError(
          'usage',
          'A comment is required: --body <markdown> or --body-file <path>.',
        );
      }
      const result = await onTask(input, (svc, ref) => svc.taskWorkflow.comment(ref, body));
      emitTask(options, result, `Commented on ${result.task.ref}.\n`);
    });

  command(
    program,
    'attach <ref> <file>',
    'upload a file to the forge and link it in the description (GitLab)',
  ).action(async (input: string, path: string, options: JsonOption) => {
    const file = await readUploadFile(path, runtime.cwd, '<file>');
    const result = await onTask(input, (svc, ref) => svc.taskWrites.attachFile(ref, file));
    const output: AttachOutput = {
      task: result.task,
      warnings: result.warnings,
      file: result.file,
    };
    emit(
      options,
      output,
      `Attached ${result.file.name} to ${result.task.ref}.\n${result.file.url}\n`,
      result.warnings,
    );
  });

  command(program, 'block <ref>', 'block a task, with the reason')
    .requiredOption('--reason <text>', 'why the task is blocked')
    .action(async (input: string, options: JsonOption & { reason: string }) => {
      const result = await onTask(input, (svc, ref) => svc.taskWorkflow.block(ref, options.reason));
      emitTask(options, result, `Blocked ${result.task.ref}: ${options.reason.trim()}\n`);
    });

  taskCommand(
    'unblock <ref>',
    'unblock a task',
    (svc, ref) => svc.taskWorkflow.unblock(ref),
    (task) => `Unblocked ${task.ref}.\n`,
  );

  taskCommand(
    'pause <ref>',
    'pause the time tracking of a task in progress',
    (svc, ref) => svc.taskWorkflow.pause(ref),
    (task) => `Paused ${task.ref}: its time is no longer tracked.\n`,
  );

  taskCommand(
    'resume <ref>',
    'resume the time tracking of a paused task',
    (svc, ref) => svc.taskWorkflow.resume(ref),
    (task) => `Resumed ${task.ref}: its time is tracked again.\n`,
  );

  const editCommand = command(
    program,
    'edit <ref>',
    'change the title, description, Definition of Done, type, team, priority or estimate of a task',
  )
    .option('--title <title>', 'new title')
    .option('--description <markdown>', 'new description')
    .addOption(
      new Option('--description-file <path>', 'new description, from a file').conflicts(
        'description',
      ),
    )
    .option(
      '--dod <criterion>',
      'Definition of Done criterion (repeatable): replaces every criterion',
      append,
    )
    .addOption(
      new Option(
        '--dod-file <path>',
        'Definition of Done: one criterion per line, or a Markdown checklist',
      ).conflicts('dod'),
    )
    .option('--type <key>', 'type key from the .kanbai.yaml')
    .option('--team <key>', 'team key from the .kanbai.yaml of a shared repository')
    .addOption(new Option('--priority <priority>', 'priority').choices(PRIORITIES))
    .option('--story-points <n>', 'estimate')
    .option('--no-story-points', 'remove the estimate')
    .action(async (input: string, options: EditOptions) => {
      const edit = await readEdit(options, runtime.cwd);
      // One forge write per part: a refusal stops there, and names the parts already written.
      const result = await onTask(input, (svc, ref) => svc.taskWrites.editTask(ref, edit));
      emitTask(options, result, `Updated ${result.task.ref}: ${result.changed.join(', ')}.\n`);
    });
  exclusiveNegation(editCommand, 'story-points');

  taskCommand(
    'todo <ref>',
    'move a task back to To do',
    (svc, ref) => svc.taskWorkflow.moveToTodo(ref),
    (task) => `Moved ${task.ref} to To do.\n`,
  );

  taskCommand(
    'done <ref>',
    'mark a task Done by closing its issue, for a task finished without a pull request',
    (svc, ref) => svc.taskWorkflow.markDone(ref),
    (task) => `Marked ${task.ref} Done.\n`,
  );

  taskCommand(
    'reopen <ref>',
    'reopen a Done or Abandoned task',
    (svc, ref) => svc.taskWorkflow.reopen(ref),
    (task) => `Reopened ${task.ref} (${statusDisplayName(task.status)}).\n`,
  );

  command(program, 'abandon <ref>', 'abandon a task, with the reason: its issue is closed')
    .requiredOption('--reason <text>', 'why the task is abandoned')
    .action(async (input: string, options: JsonOption & { reason: string }) => {
      const result = await onTask(input, (svc, ref) =>
        svc.taskWorkflow.abandon(ref, options.reason),
      );
      emitTask(options, result, `Abandoned ${result.task.ref}: ${options.reason.trim()}\n`);
    });

  command(
    program,
    'assign <ref> [login]',
    'assign a task to a user, to you with --me, or to nobody with --none',
  )
    .option('--me', 'assign it to you')
    .option('--none', 'remove every assignee')
    .action(
      async (
        input: string,
        login: string | undefined,
        options: JsonOption & { me?: boolean; none?: boolean },
      ) => {
        const given = [login !== undefined, options.me === true, options.none === true];
        if (given.filter(Boolean).length !== 1) {
          throw new UsageError('usage', 'Give exactly one of <login>, --me or --none.');
        }
        const result = await onTask(input, (svc, ref) =>
          options.me === true
            ? svc.taskWorkflow.assignMe(ref)
            : svc.taskWorkflow.assign(ref, login === undefined ? null : login.replace(/^@/, '')),
        );
        const { task } = result;
        emitTask(
          options,
          result,
          task.assignee === null
            ? `Unassigned ${task.ref}.\n`
            : `Assigned ${task.ref} to @${task.assignee.login}.\n`,
        );
      },
    );
}

/** `--dod-file` parsed, else the `--dod` values; undefined when neither is given. */
async function readDefinitionOfDone(
  options: { readonly dod?: string[]; readonly dodFile?: string },
  cwd: string,
): Promise<string[] | undefined> {
  if (options.dodFile === undefined) return options.dod;
  return parseDodFile(await readTextFile(options.dodFile, cwd, '--dod-file'));
}

/** `--description-file` read, else `--description`. */
async function readDescription(
  options: { readonly description?: string; readonly descriptionFile?: string },
  cwd: string,
): Promise<string | undefined> {
  if (options.descriptionFile === undefined) return options.description;
  return readTextFile(options.descriptionFile, cwd, '--description-file');
}

/** The `TaskEdit` of `kanbai edit`, a usage error when it changes nothing. */
async function readEdit(options: EditOptions, cwd: string): Promise<TaskEdit> {
  const definitionOfDone = await readDefinitionOfDone(options, cwd);
  const description = await readDescription(options, cwd);
  const content = {
    ...(options.title === undefined ? {} : { title: options.title }),
    ...(description === undefined ? {} : { description }),
    ...(definitionOfDone === undefined ? {} : { definitionOfDone }),
  };
  const storyPoints =
    options.storyPoints === undefined
      ? undefined
      : options.storyPoints === false
        ? null
        : parseNumber(options.storyPoints);
  const edit: TaskEdit = {
    ...(Object.keys(content).length === 0 ? {} : { content }),
    ...(options.type === undefined ? {} : { type: options.type }),
    ...(options.team === undefined ? {} : { team: options.team }),
    ...(options.priority === undefined ? {} : { priority: options.priority }),
    ...(storyPoints === undefined ? {} : { storyPoints }),
  };
  if (Object.keys(edit).length === 0) {
    throw new UsageError(
      'usage',
      'Nothing to change: give --title, --description, --dod, --type, --team, --priority or --story-points.',
    );
  }
  return edit;
}

/** Repeatable option, values kept as given (a criterion may contain commas). */
function append(value: string, previous: string[] | undefined): string[] {
  return [...(previous ?? []), value];
}

/** A plain decimal number (`3`, `0.5`, `-1`): `Number` alone would take `Infinity` or `0x10`. */
function parseNumber(text: string): number {
  if (!/^-?\d+(?:\.\d+)?$/.test(text.trim())) {
    throw new UsageError('usage', `--story-points must be a number, not "${text}".`);
  }
  return Number(text);
}
