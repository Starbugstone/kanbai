import { parseIssueBody } from './issue-body.js';
import { isNativeInProgress, marksInProgress } from './native-status.js';
import {
  ABANDONED_LABEL,
  BLOCKED_LABEL,
  isStoryPointsLabel,
  PAUSED_LABEL,
  parsePriorityLabel,
  parseStoryPointsLabel,
  parseNextSprintLabel,
  parseTeamLabel,
  parseTypeLabel,
  priorityLabel,
} from './labels.js';
import {
  DEFAULT_PRIORITY,
  PRIORITIES,
  type ForgeUser,
  type IssueSnapshot,
  type Priority,
  type Status,
  type StoryPoints,
} from './types.js';

/** Whether two forge logins name the same user: logins are case-insensitive on GitHub and GitLab. */
export function sameLogin(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/** Codes of the anomalies that flag a task as "needs attention". */
export type AnomalyCode =
  | 'missing-type'
  | 'multiple-types'
  | 'unknown-type'
  | 'missing-team'
  | 'multiple-teams'
  | 'unknown-team'
  | 'multiple-priorities'
  | 'multiple-story-points'
  | 'invalid-story-points'
  | 'multiple-assignees'
  | 'missing-dod';

export interface Anomaly {
  readonly code: AnomalyCode;
  /** English explanation, shown in the UI and the CLI. */
  readonly message: string;
}

/** What KanbAI derives from an issue snapshot. */
export interface TaskFacts {
  readonly status: Status;
  readonly blocked: boolean;
  /**
   * In progress with time tracking paused (`paused`). Always false in any other status: the
   * label means nothing there.
   */
  readonly paused: boolean;
  /** Key of the single `type:*` label, kept even when the type is unknown. Null when there is none or several. */
  readonly type: string | null;
  /**
   * Key of the single `team:*` label, kept even when the team is unknown. Null when there is none
   * or several, and always in a repository that declares no team.
   */
  readonly team: string | null;
  /** Priority of the `priority:*` label: `normal` when missing, the most urgent one when several. */
  readonly priority: Priority;
  /** Story points of the single `sp:*` label. Null when there is none, several, or it is invalid. */
  readonly estimate: StoryPoints | null;
  /** First assignee, null when there is none. */
  readonly assignee: ForgeUser | null;
  readonly milestone: string | null;
  /**
   * Teams whose next sprint the task is queued for, from its `next-sprint` labels: null for
   * `next-sprint` (the sprints without team), the key for `next-sprint:<team>`.
   */
  readonly nextSprintTeams: readonly (string | null)[];
  readonly anomalies: readonly Anomaly[];
}

/**
 * Status of an issue: closed + `abandoned` or a native status in the Canceled category →
 * abandoned, closed → done, open and marked In progress (`marksInProgress`) → in-progress,
 * open → todo.
 */
export function deriveStatus(snapshot: Pick<IssueSnapshot, 'state' | 'labels' | 'status'>): Status {
  if (snapshot.state === 'closed') {
    return snapshot.labels.includes(ABANDONED_LABEL) || snapshot.status?.category === 'canceled'
      ? 'abandoned'
      : 'done';
  }
  return marksInProgress(snapshot.labels, isNativeInProgress(snapshot.status))
    ? 'in-progress'
    : 'todo';
}

const quoted = (labels: readonly string[]): string =>
  labels.map((label) => `"${label}"`).join(', ');

const SINGLE_KEY_LABELS = {
  type: {
    parse: parseTypeLabel,
    missing: 'missing-type',
    multiple: 'multiple-types',
    unknown: 'unknown-type',
    verb: 'defined',
  },
  team: {
    parse: parseTeamLabel,
    missing: 'missing-team',
    multiple: 'multiple-teams',
    unknown: 'unknown-team',
    verb: 'declared',
  },
} as const;

function deriveSingleKeyLabel(
  labels: readonly string[],
  kind: keyof typeof SINGLE_KEY_LABELS,
  known: readonly string[],
): { readonly value: string | null; readonly anomalies: Anomaly[] } {
  const spec = SINGLE_KEY_LABELS[kind];
  const anomalies: Anomaly[] = [];
  const matched = labels.filter((label) => spec.parse(label) !== null);
  const keys = matched.flatMap((label) => spec.parse(label) ?? []);
  if (keys.length === 0) {
    anomalies.push({ code: spec.missing, message: `The issue has no ${kind}:* label.` });
  } else if (keys.length > 1) {
    anomalies.push({
      code: spec.multiple,
      message: `The issue has several ${kind} labels: ${quoted(matched)}.`,
    });
  }
  for (const key of keys) {
    if (!known.includes(key)) {
      anomalies.push({
        code: spec.unknown,
        message: `The ${kind} "${key}" is not ${spec.verb} in .kanbai.yaml.`,
      });
    }
  }
  return { value: keys.length === 1 ? (keys[0] ?? null) : null, anomalies };
}

/**
 * Derives the task facts of an issue. `knownTypes` are the type keys of the repository's
 * `.kanbai.yaml`, `knownTeams` its team keys, null when it declares no team (team labels are then
 * ignored). Never throws: whatever the forge returns is shown, with anomalies.
 */
export function deriveTask(
  snapshot: IssueSnapshot,
  knownTypes: readonly string[],
  knownTeams: readonly string[] | null = null,
): TaskFacts {
  const labels = [...new Set(snapshot.labels)];
  const typeResult = deriveSingleKeyLabel(labels, 'type', knownTypes);
  const teamResult = knownTeams === null ? null : deriveSingleKeyLabel(labels, 'team', knownTeams);
  const type = typeResult.value;
  const team = teamResult?.value ?? null;
  const anomalies: Anomaly[] = [...typeResult.anomalies, ...(teamResult?.anomalies ?? [])];

  const priorities = PRIORITIES.filter((priority) =>
    labels.some((label) => parsePriorityLabel(label) === priority),
  );
  if (priorities.length > 1) {
    anomalies.push({
      code: 'multiple-priorities',
      message: `The issue has several priority labels: ${quoted(priorities.map(priorityLabel))}.`,
    });
  }
  const priority = priorities[0] ?? DEFAULT_PRIORITY;

  const storyPointsLabels = labels.filter(isStoryPointsLabel);
  if (storyPointsLabels.length > 1) {
    anomalies.push({
      code: 'multiple-story-points',
      message: `The issue has several story points labels: ${quoted(storyPointsLabels)}.`,
    });
  }
  const invalidStoryPoints = storyPointsLabels.filter(
    (label) => parseStoryPointsLabel(label) === null,
  );
  if (invalidStoryPoints.length > 0) {
    anomalies.push({
      code: 'invalid-story-points',
      message: `Invalid story points labels: ${quoted(invalidStoryPoints)}. Write them in the canonical format, such as "sp:0.5" or "sp:3".`,
    });
  }
  const [firstStoryPoints] = storyPointsLabels;
  const estimate =
    storyPointsLabels.length === 1 && firstStoryPoints !== undefined
      ? parseStoryPointsLabel(firstStoryPoints)
      : null;

  const [firstAssignee] = snapshot.assignees;
  if (snapshot.assignees.length > 1 && firstAssignee !== undefined) {
    anomalies.push({
      code: 'multiple-assignees',
      message: `The issue has ${String(snapshot.assignees.length)} assignees. KanbAI uses the first one, ${firstAssignee.login}.`,
    });
  }

  if (parseIssueBody(snapshot.body).definitionOfDone === null) {
    anomalies.push({
      code: 'missing-dod',
      message: 'The issue body has no "## Definition of Done" section.',
    });
  }

  const status = deriveStatus(snapshot);
  return {
    status,
    blocked: labels.includes(BLOCKED_LABEL),
    paused: status === 'in-progress' && labels.includes(PAUSED_LABEL),
    type,
    team,
    priority,
    estimate,
    assignee: firstAssignee ?? null,
    milestone: snapshot.milestone,
    nextSprintTeams: labels.flatMap((label) => {
      const team = parseNextSprintLabel(label);
      return team === undefined ? [] : [team];
    }),
    anomalies,
  };
}

/**
 * Whether a task belongs to another team than the user's, which hides it from the user's backlog
 * and keeps it out of their sprints: the user has a team, the repository declares teams, and the
 * single team label of the task names another team the repository declares. A task without team,
 * with several or with an unknown one is never another team's: KanbAI cannot attribute it.
 */
export function isOtherTeam(
  taskTeam: string | null,
  repoTeams: readonly string[] | null,
  userTeam: string | null,
): boolean {
  return (
    userTeam !== null &&
    repoTeams !== null &&
    taskTeam !== null &&
    taskTeam !== userTeam &&
    repoTeams.includes(taskTeam)
  );
}
