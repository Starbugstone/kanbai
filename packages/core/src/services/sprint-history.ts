/**
 * The one reading of the sprint comments of a task: every service that needs the start, added,
 * removed, closing or unreadable sprint comments of a task, or whether it was Planned, goes through
 * `sprintRecordsOf` or `sprintRecordsByName`, so the Kanban, the task sprint history, the closing
 * and the reports apply the same rules. Internal: not exported from the package.
 */
import {
  inSprint,
  parseSprintComment,
  isClosingComment,
  sprintName,
  type CorruptedSprintRecord,
  type SprintAddedRecord,
  type SprintClosingRecord,
  type SprintClosingValues,
  type SprintId,
  type SprintRemovedRecord,
  type SprintStartRecord,
} from '../domain/sprint-records.js';
import type { SprintTaskStatus } from '../domain/status.js';
import type { RepoRef, StoryPoints } from '../domain/types.js';
import type { ForgeComment, ForgeMilestone } from '../forge/forge-client.js';
import { repoKey } from './common.js';
import { sprintMilestoneTitle } from './sprint-model.js';

/** What the sprint comments of a task say about one sprint. */
export interface TaskSprintRecords extends SprintId {
  /** The last readable start comment. */
  readonly start: SprintStartRecord | null;
  /** The last readable added comment. */
  readonly added: SprintAddedRecord | null;
  /**
   * The last readable removed comment when no start, added or closing comment came after it: the
   * task was taken out of the sprint.
   */
  readonly removed: SprintRemovedRecord | null;
  /** The last readable closing comment. */
  readonly closing: SprintClosingRecord | null;
  /** When the last readable closing comment was posted. */
  readonly closingAt: string | null;
  /** Every sprint comment of the sprint that cannot be read, in comment order. */
  readonly corrupted: readonly CorruptedSprintRecord[];
  /** A start or added comment of the sprint cannot be read. */
  readonly startCorrupted: boolean;
  /**
   * A closing comment of the sprint cannot be read and no readable one replaces it. An unreadable
   * closing comment loses no start value: the closing writes a new one.
   */
  readonly closingCorrupted: boolean;
  /**
   * The one definition of Planned: a start comment, no added comment and no unreadable start or
   * added comment. A task attached on the forge without any of them is Not planned. A removal
   * changes nothing: a task put back in the sprint keeps the state it had.
   */
  readonly planned: boolean;
}

interface Collected {
  id: SprintId;
  start: SprintStartRecord | null;
  added: SprintAddedRecord | null;
  removed: SprintRemovedRecord | null;
  closing: SprintClosingRecord | null;
  closingAt: string | null;
  corrupted: CorruptedSprintRecord[];
}

function collected(id: SprintId): Collected {
  return {
    id: { sprint: id.sprint, team: id.team },
    start: null,
    added: null,
    removed: null,
    closing: null,
    closingAt: null,
    corrupted: [],
  };
}

function finish(found: Collected): TaskSprintRecords {
  const startCorrupted = found.corrupted.some((record) => !isClosingComment(record.raw));
  const closingCorrupted =
    found.closing === null && found.corrupted.some((record) => isClosingComment(record.raw));
  return {
    sprint: found.id.sprint,
    team: found.id.team,
    start: found.start,
    added: found.added,
    removed: found.removed,
    closing: found.closing,
    closingAt: found.closingAt,
    corrupted: found.corrupted,
    startCorrupted,
    closingCorrupted,
    planned: found.start !== null && found.added === null && !startCorrupted,
  };
}

function collect(
  comments: readonly Pick<ForgeComment, 'body' | 'createdAt'>[],
  entry: (id: SprintId) => Collected | undefined,
): void {
  for (const comment of comments) {
    const record = parseSprintComment(comment.body);
    if (record === null) continue;
    const found = entry(record);
    if (found === undefined) continue;
    switch (record.kind) {
      case 'start':
        found.start = record;
        found.removed = null;
        break;
      case 'added':
        found.added = record;
        found.removed = null;
        break;
      case 'removed':
        found.removed = record;
        break;
      case 'closing':
        // The closing records the tasks still in the sprint: one removed earlier was put back.
        found.closing = record;
        found.closingAt = comment.createdAt;
        found.removed = null;
        break;
      case 'corrupted':
        found.corrupted.push(record);
        break;
    }
  }
}

/**
 * The sprint comments of `sprint` of `team` among the comments of a task, in posting order. When a
 * kind appears several times, the last one wins.
 */
export function sprintRecordsOf(
  comments: readonly Pick<ForgeComment, 'body' | 'createdAt'>[],
  sprint: number,
  team: string | null,
): TaskSprintRecords {
  const found = collected({ sprint, team });
  collect(comments, (id) => (inSprint(id, sprint, team) ? found : undefined));
  return finish(found);
}

/**
 * The sprint comments of every sprint they mention, by sprint name (`sprintName`), sorted by
 * sprint number then team. `also` adds sprints without any comment (the sprint milestone the
 * issue is attached to).
 */
export function sprintRecordsByName(
  comments: readonly Pick<ForgeComment, 'body' | 'createdAt'>[],
  also: readonly SprintId[] = [],
): Map<string, TaskSprintRecords> {
  const entries = new Map<string, Collected>();
  const entry = (id: SprintId): Collected => {
    const name = sprintName(id.sprint, id.team);
    let found = entries.get(name);
    if (found === undefined) {
      found = collected(id);
      entries.set(name, found);
    }
    return found;
  };
  for (const id of also) entry(id);
  collect(comments, entry);
  return new Map(
    [...entries]
      .sort(
        ([, a], [, b]) =>
          a.id.sprint - b.id.sprint || (a.id.team ?? '').localeCompare(b.id.team ?? ''),
      )
      .map(([name, found]) => [name, finish(found)]),
  );
}

/** Start values of a task in a sprint, as the closing writes them. */
export interface SprintStartValues {
  /** A start comment, no added comment, and no unreadable start or added comment. */
  readonly planned: boolean;
  /** `not-planned` for a Not planned task. */
  readonly statusAtStart: SprintTaskStatus;
  /**
   * The start comment's; for a Not planned task the added comment's, else the start comment's, and
   * the current estimate only without any of them. A recorded "no estimate" stays null.
   */
  readonly estimateAtStart: StoryPoints | null;
  /** The start comment's, null for a Not planned task. */
  readonly plannedSp: StoryPoints | null;
}

/**
 * Start values from the sprint records of a task, as the closing writes them. An unreadable start
 * or added comment makes the task Not planned, whatever else it has.
 */
export function startValuesOf(
  records: Pick<TaskSprintRecords, 'start' | 'added' | 'planned'>,
  currentEstimate: StoryPoints | null,
): SprintStartValues {
  const { start, added } = records;
  if (records.planned && start !== null) {
    return {
      planned: true,
      statusAtStart: start.statusAtStart,
      estimateAtStart: start.estimatedSp,
      plannedSp: start.plannedSp,
    };
  }
  return {
    planned: false,
    statusAtStart: 'not-planned',
    estimateAtStart:
      added !== null ? added.estimatedSp : start !== null ? start.estimatedSp : currentEstimate,
    plannedSp: null,
  };
}

/** The closing values of a record or summary row, without its other fields. */
export function closingValuesOf(values: SprintClosingValues): SprintClosingValues {
  return {
    statusAtStart: values.statusAtStart,
    statusAtEnd: values.statusAtEnd,
    estimatedSpAtStart: values.estimatedSpAtStart,
    plannedSp: values.plannedSp,
    doneSp: values.doneSp,
    remainingSp: values.remainingSp,
    revisedTotal: values.revisedTotal,
  };
}

/** The milestone of sprint N of `team` in `repo`, in milestones read by `repoKey`. */
export function findSprintMilestone(
  milestones: ReadonlyMap<string, readonly ForgeMilestone[]>,
  repo: RepoRef,
  sprint: number,
  team: string | null,
): ForgeMilestone | undefined {
  const title = sprintMilestoneTitle(sprint, team);
  return milestones.get(repoKey(repo))?.find((milestone) => milestone.title === title);
}
