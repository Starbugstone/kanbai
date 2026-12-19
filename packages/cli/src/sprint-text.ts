import {
  STATUSES,
  formatStoryPoints,
  sprintName,
  statusDisplayName,
  type RepoRef,
  type StoryPoints,
  type TaskRef,
} from '@kanbai/core';
import type {
  SprintCapacityOutput,
  SprintCheckOutput,
  SprintListOutput,
  SprintReportOutput,
  SprintShowOutput,
  SprintTimeOutput,
} from './output.js';
import { formatDuration, formatItems, repoHostPath, table } from './text.js';

/*
 * Text output of `kanbai sprint …`, for humans. Agents should use `--json`: this format may change.
 */

/** `<host>/<path>#<number>`: a reference every command resolves, whatever else is followed. */
export function fullRef(ref: TaskRef): string {
  return `${repoHostPath(ref.repo)}#${String(ref.number)}`;
}

function sp(value: StoryPoints | null): string {
  return value === null ? '-' : `${formatStoryPoints(value)} SP`;
}

function repos(list: readonly { readonly repo: RepoRef }[]): string {
  return list.map(({ repo }) => repoHostPath(repo)).join(', ');
}

export function formatSprintList(output: SprintListOutput): string {
  if (output.sprints.length === 0) {
    return 'No sprint yet. Sprints are started in the web UI (kanbai serve).\n';
  }
  return table(
    output.sprints.map((sprint) => [
      sprint.name,
      sprint.state,
      `started ${sprint.startedOn ?? '-'}`,
      sprint.state === 'closed' ? `closed ${sprint.closedOn ?? '-'}` : '',
      repos(sprint.repos),
    ]),
  );
}

/** The tasks of a sprint, one section per status, like the columns of the Kanban board. */
export function formatSprintBoard(output: SprintShowOutput): string {
  const { sprint } = output;
  if (sprint === null) {
    return 'No active sprint. Sprints are started in the web UI (kanbai serve).\n';
  }
  const lines = [`${sprint.name} (${sprint.state}, started ${sprint.startedOn ?? '-'})`];
  for (const status of STATUSES) {
    const tasks = output.tasks.filter((task) => task.status === status);
    if (tasks.length === 0) continue;
    const notPlanned = tasks.filter((task) => !task.planned).map((task) => task.ref);
    lines.push('', `## ${statusDisplayName(status)} (${String(tasks.length)})`, '');
    lines.push(formatItems(tasks).trimEnd());
    if (notPlanned.length > 0) lines.push(`Not planned: ${notPlanned.join(', ')}`);
  }
  if (output.tasks.length === 0) lines.push('', 'No tasks.');
  return lines.join('\n') + '\n';
}

function capacityLine(capacity: SprintCapacityOutput): string {
  if (capacity.sprints.length === 0) return 'Capacity: no closed sprint yet.';
  const values = capacity.sprints.map(
    (sprint) => `sprint ${String(sprint.sprint)}: ${sp(sprint.plannedDoneSp)}`,
  );
  const average =
    capacity.sprints.reduce((sum, sprint) => sum + sprint.plannedDoneSp, 0) /
    capacity.sprints.length;
  return `Capacity: ${values.join(', ')} (average ${sp(Math.round(average * 100) / 100)}).`;
}

export function formatCapacity(capacity: SprintCapacityOutput): string {
  if (capacity.sprints.length === 0) return 'No closed sprint yet.\n';
  const rows = capacity.sprints.map((sprint) => [
    `Sprint ${String(sprint.sprint)}`,
    `closed ${sprint.closedOn ?? '-'}`,
    `planned Done ${sp(sprint.plannedDoneSp)}`,
    `Not planned Done ${sp(sprint.notPlannedDoneSp)}`,
  ]);
  return table(rows) + capacityLine(capacity) + '\n';
}

export function formatTime(report: SprintTimeOutput): string {
  const lines = [
    `${sprintName(report.sprint, report.team)} (${report.state}) · ${
      report.source === 'closing' ? 'hours written at closing' : 'working hours tracked up to now'
    }`,
  ];
  if (report.users.length === 0) {
    lines.push('No time tracked.');
    return lines.join('\n') + '\n';
  }
  lines.push('', 'By user:');
  lines.push(
    table(
      report.users.map((user) => [
        user.login === null ? 'unassigned' : `@${user.login}`,
        formatDuration(user.trackedHours),
      ]),
    ).trimEnd(),
  );
  lines.push('', 'By repository and type:');
  lines.push(
    table(
      report.groups.map((group) => [
        repoHostPath(group.repo),
        group.type ?? '(no type)',
        formatDuration(group.trackedHours),
      ]),
    ).trimEnd(),
  );
  return lines.join('\n') + '\n';
}

export function formatReport(report: SprintReportOutput): string {
  const lines = [
    `${sprintName(report.sprint, report.team)} (${report.state}, started ${report.startedOn ?? '-'}${
      report.closedOn === null ? '' : `, closed ${report.closedOn}`
    })`,
  ];
  if (report.rows.length === 0) {
    lines.push('No tasks.');
    return lines.join('\n') + '\n';
  }
  for (const row of report.rows) {
    const end = row.statusAtEnd === null ? '…' : statusDisplayName(row.statusAtEnd);
    lines.push(
      '',
      `${fullRef(row.ref)} · ${row.title}`,
      `  ${row.planned ? 'Planned' : 'Not planned'} · ${statusDisplayName(row.statusAtStart)} → ${end} (expected ${statusDisplayName(row.expectedStatus)})`,
      `  Estimate at start ${sp(row.estimatedSpAtStart)} · planned ${sp(row.plannedSp)} · done ${sp(row.doneSp)} · remaining ${sp(row.remainingSp)} · revised ${sp(row.revisedTotal)}`,
      `  Type ${row.type ?? '-'} · ${row.assignee === null ? 'unassigned' : `@${row.assignee}`}`,
    );
    for (const comment of row.comments) {
      lines.push(`  ${comment.kind}: ${comment.text.trim().replace(/\s*\n\s*/g, ' ')}`);
    }
  }
  return lines.join('\n') + '\n';
}

export function formatCheck(output: SprintCheckOutput): string {
  if (output.mismatches.length === 0) {
    return `${sprintName(output.sprint, output.team)}: the closing comments match the milestone summaries.\n`;
  }
  return (
    [
      `${sprintName(output.sprint, output.team)}: ${String(output.mismatches.length)} ${output.mismatches.length === 1 ? 'mismatch' : 'mismatches'}.`,
      ...output.mismatches.map((mismatch) => `  - ${mismatch.message}`),
    ].join('\n') + '\n'
  );
}
