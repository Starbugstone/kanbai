import {
  formatStoryPoints,
  HOUR_MS,
  statusDisplayName,
  trackedMs,
  type BacklogItem,
  type FollowedRepository,
  type ForgeUser,
  type PendingReview,
  type RepoRef,
  type RepoWarning,
  type StoryPoints,
  type TaskDetail,
} from '@kanbai/core';

/*
 * Text output, for humans. Agents should use `--json`: this format may change.
 */

/** How a task worked on in a branch is finished: by a pull/merge request, not by a command. */
export function finishHint(number?: number): string {
  const closes = number === undefined ? 'Closes #<number>' : `Closes #${String(number)}`;
  return `To finish a task, open a pull/merge request whose description contains "${closes}". Merging it closes the issue, which makes the task Done.`;
}

/** `host/path`: the repository as the commands accept it, unlike the display name of the core. */
export function repoHostPath(repo: RepoRef): string {
  return `${repo.host}/${repo.path}`;
}

export function formatWarnings(warnings: readonly RepoWarning[]): string {
  return warnings
    .map((warning) => `warning: ${repoHostPath(warning.repo)}: ${warning.message}\n`)
    .join('');
}

export function formatRepoList(repos: readonly FollowedRepository[]): string {
  if (repos.length === 0) {
    return 'No repository followed. Follow one with: kanbai repo add <url>\n';
  }
  return repos
    .map(({ repo, rules }) => {
      const state =
        rules.status === 'ok'
          ? `ok (types: ${Object.keys(rules.rules.types).join(', ')}${
              rules.rules.teams === undefined ? '' : `; teams: ${rules.rules.teams.join(', ')}`
            })`
          : rules.status === 'missing-rules'
            ? 'missing .kanbai.yaml'
            : rules.status === 'invalid-rules'
              ? `invalid .kanbai.yaml: ${rules.errors.join('; ')}`
              : `unreachable: ${rules.message}`;
      return `${repoHostPath(repo)}  ${repo.forge}  ${state}\n`;
    })
    .join('');
}

/** Formats story points for text output (`3 SP`), or `-` when unset. */
export function formatSp(value: StoryPoints | null): string {
  return value === null ? '-' : `${formatStoryPoints(value)} SP`;
}

/** One line per task: reference, status, flags, type, priority, estimate, assignee, title. */
export function formatItems(items: readonly BacklogItem[]): string {
  if (items.length === 0) return 'No tasks.\n';
  const rows = items.map((item) => [
    item.ref,
    statusDisplayName(item.status),
    flags(item),
    item.type ?? '-',
    item.priority,
    formatSp(item.estimate),
    item.assignee === null ? '-' : `@${item.assignee.login}`,
    item.title,
  ]);
  return table(rows);
}

/** Pull/merge requests to review: reference, approvals, author, title, then the link. */
export function formatReviews(items: readonly PendingReview[]): string {
  if (items.length === 0) return 'No pull/merge requests waiting for your approval.\n';
  const rows = items.map((item) => [
    item.ref,
    item.approved
      ? 'approved'
      : `${String(item.approvedBy.length)} approval${item.approvedBy.length === 1 ? '' : 's'}`,
    `@${item.author}`,
    `${item.title}  ${item.url}`,
  ]);
  return table(rows);
}

/** Rows of cells, columns padded to their widest cell; the last column is not padded. */
export function table(rows: readonly (readonly string[])[]): string {
  const widths = rows.reduce<number[]>(
    (max, row) => row.map((cell, column) => Math.max(max[column] ?? 0, cell.length)),
    [],
  );
  return rows
    .map(
      (row) =>
        row
          .map((cell, column) =>
            column === row.length - 1 ? cell : cell.padEnd(widths[column] ?? 0),
          )
          .join('  ')
          .trimEnd() + '\n',
    )
    .join('');
}

/** Hours as `3h 05m`, `45m` or `0m`, rounded to the minute. */
export function formatDuration(hours: number): string {
  const minutes = Math.round(hours * 60);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${String(m)}m`;
  return `${String(h)}h ${String(m).padStart(2, '0')}m`;
}

/** `@login  Name`, one user per line. */
export function formatUsers(users: readonly ForgeUser[]): string {
  if (users.length === 0) return 'No user can be assigned.\n';
  return table(users.map((user) => [`@${user.login}`, user.name ?? '']));
}

function flags(item: BacklogItem): string {
  const list = [
    item.ready ? 'ready' : null,
    item.blocked ? 'blocked' : null,
    item.paused ? 'paused' : null,
    item.anomalies.length > 0 ? 'needs-attention' : null,
  ].filter((flag) => flag !== null);
  return list.length === 0 ? '-' : list.join(',');
}

/** Title, status, labels, description, Definition of Done as a checklist, comments. */
export function formatTask(task: TaskDetail): string {
  const lines: string[] = [];
  lines.push(`${task.ref} · ${task.title}`, task.url, '');
  const state = [task.paused ? 'paused' : null, task.blocked ? 'blocked' : null].filter(
    (flag) => flag !== null,
  );
  lines.push(
    `Status: ${statusDisplayName(task.status)}${state.length === 0 ? '' : ` (${state.join(', ')})`}`,
  );
  const labels = [
    `type: ${task.type ?? '-'}`,
    ...(task.team === null ? [] : [`team: ${task.team}`]),
    `priority: ${task.priority}`,
    `estimate: ${formatSp(task.estimate)}`,
    ...(task.blocked ? ['blocked'] : []),
    ...(task.ready ? ['ready'] : []),
  ];
  lines.push(`Labels: ${labels.join(', ')}`);
  lines.push(`Assignee: ${task.assignee === null ? '-' : `@${task.assignee.login}`}`);
  lines.push(`Milestone: ${task.milestone ?? '-'}`);
  const tracked = trackedMs(task.timeTracking.intervals, null, new Date().toISOString());
  lines.push(
    `Time tracked: ${formatDuration(tracked / HOUR_MS)}${task.timeTracking.running ? ' (running)' : ''}`,
  );
  lines.push(
    task.ready
      ? 'Ready for work: yes'
      : `Ready for work: no (${task.readyReasons.map((reason) => reason.message).join(' ')})`,
  );
  for (const anomaly of task.anomalies) {
    lines.push(`Needs attention: ${anomaly.message}`);
  }
  for (const request of task.linkedChangeRequests) {
    const kind = task.repo.forge === 'gitlab' ? 'Merge request' : 'Pull request';
    const state = request.merged ? 'merged' : 'open';
    const link = request.closes ? 'closes the task' : 'mentions the task';
    lines.push(`${kind}: ${request.url} (${state}, ${link})`);
  }

  lines.push('', '## Description', '', task.description.trim() === '' ? '-' : task.description);
  lines.push('', '## Definition of Done', '');
  if (task.definitionOfDone.criteria.length > 0) {
    for (const criterion of task.definitionOfDone.criteria) {
      lines.push(`- [${criterion.checked ? 'x' : ' '}] ${criterion.text}`);
    }
  } else {
    lines.push(task.definitionOfDone.text ?? '- (missing)');
  }

  lines.push('', `## Comments (${String(task.comments.length)})`);
  for (const comment of task.comments) {
    lines.push('', `@${comment.author} on ${comment.createdAt.slice(0, 10)}:`, comment.body);
  }
  return lines.join('\n') + '\n';
}
