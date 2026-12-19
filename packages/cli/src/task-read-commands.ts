import { Option, type Command } from 'commander';
import {
  BACKLOG_SORTS,
  BACKLOG_STATUSES,
  PRIORITIES,
  sprintName,
  type BacklogSort,
} from '@kanbai/core';
import type { CommandContext, JsonOption } from './command-context.js';
import { addKanbanFilterOptions, collect, taskFilters, type TaskFilterOptions } from './filters.js';
import { exclusiveNegation } from './negation.js';
import type { AvailableTasksOutput, BacklogOutput, ReviewsOutput } from './output.js';
import { finishHint, formatItems, formatReviews, formatTask } from './text.js';

/** `kanbai list`, `backlog`, `get` and `reviews`: read tasks and pull/merge requests. */
export function registerTaskReadCommands(program: Command, context: CommandContext): void {
  const { command, emit, emitTask, getServices, onTask } = context;

  command(
    program,
    'list',
    'list the tasks an agent may take: active sprint, To do, unassigned, not blocked',
  ).action(async (options: JsonOption) => {
    const svc = await getServices();
    const result = await svc.taskReads.listAvailableForAgents();
    const output: AvailableTasksOutput = { ...result, finish: finishHint() };
    const header =
      result.sprint === null
        ? 'No active sprint: no task is available.\n'
        : `${sprintName(result.sprint, result.team)}: tasks To do, unassigned and not blocked.\n`;
    const body = result.sprint === null ? '' : formatItems(result.items);
    emit(
      options,
      output,
      `${header}${body}\nStart one with: kanbai start <ref>\n${finishHint()}\n`,
      result.warnings,
    );
  });

  const backlogCommand = addKanbanFilterOptions(
    command(
      program,
      'backlog',
      'list the backlog: every open task, in backlog order, with the filters and sorts of the web UI',
    ),
  )
    .option('--priority <priority>', `${PRIORITIES.join(', ')} (repeatable)`, collect)
    .option('--status <status>', `${BACKLOG_STATUSES.join(', ')} (repeatable)`, collect)
    .option('--ready', 'only Ready for work tasks')
    .option('--no-ready', 'only tasks not Ready for work')
    .option('--blocked', 'only blocked tasks')
    .option('--no-blocked', 'only tasks not blocked')
    .option('--needs-attention', 'only tasks with an anomaly')
    .addOption(
      new Option(
        '--sort <order>',
        'priority (backlog order), newest or oldest (creation date), recently-updated or least-recently-updated',
      )
        .choices(BACKLOG_SORTS)
        .default('priority'),
    )
    .addHelpText(
      'after',
      `
Values of one filter combine with "or" (--priority high,critical, or repeated), filters with
"and". Without a filter, every open task of every followed repository. Ties of a date sort are
in backlog order.`,
    )
    .action(async (options: JsonOption & TaskFilterOptions & { readonly sort: BacklogSort }) => {
      const svc = await getServices();
      const filters = await taskFilters(options, svc);
      const result = await svc.taskReads.listBacklog(filters, options.sort);
      const output: BacklogOutput = { items: result.items, warnings: result.warnings };
      emit(options, output, formatItems(result.items), result.warnings);
    });
  exclusiveNegation(backlogCommand, 'ready');
  exclusiveNegation(backlogCommand, 'blocked');

  command(
    program,
    'get <ref>',
    'show a task: status, labels, description, Definition of Done, comments',
  ).action(async (input: string, options: JsonOption) => {
    const result = await onTask(input, (svc, ref) => svc.taskReads.getTask(ref));
    emitTask(options, result, formatTask(result.task));
  });

  command(
    program,
    'reviews',
    'list the open pull/merge requests waiting for your approval: not drafts, not yours, not approved by you',
  )
    .option('--hide-approved', 'leave out the ones the forge says have the approvals to be merged')
    .addHelpText(
      'after',
      `
"approved" is what the forge says: on GitHub, a branch rule's required reviews are met (without
a rule, never); on GitLab, the approval rules are met (Premium, Ultimate), or at least one user
approved when no rule requires approvals (Free).`,
    )
    .action(async (options: JsonOption & { hideApproved?: boolean }) => {
      const svc = await getServices();
      const result = await svc.reviews.listPendingReviews({
        hideApproved: options.hideApproved === true,
      });
      const output: ReviewsOutput = { items: result.items, warnings: result.warnings };
      emit(options, output, formatReviews(result.items), result.warnings);
    });
}
