/**
 * Generated sprint comments, milestone descriptions and task event comments.
 *
 * These texts are the only storage of sprint history, so their format is a contract: KanbAI
 * writes them and parses them back. See `docs/forge-conventions.md`, "Generated comments".
 */
import { TEAM_KEY_PATTERN } from '../config/repo-rules.js';
import { parseStatusDisplayName, statusDisplayName, type SprintTaskStatus } from './status.js';
import { formatStoryPoints, parseStoryPoints } from './story-points.js';
import { formatHours, parseHours } from './time-tracking.js';
import type { Status, StoryPoints } from './types.js';

/** Written for an empty value in a generated table. */
export const EMPTY_CELL = '-';

const TEAM = '[a-z0-9]+(?:-[a-z0-9]+)*';
const SPRINT_NAME = new RegExp(`^Sprint ([1-9]\\d*)(?: · (${TEAM}))?$`);

/** A sprint: its number and the team it belongs to, null for a sprint without team. */
export interface SprintId {
  readonly sprint: number;
  readonly team: string | null;
}

/**
 * Name of a sprint: `Sprint 12`, or `Sprint 12 · api` for team `api`. It is the title of its
 * milestones and starts the headers of its generated comments. Throws a `RangeError` on an invalid
 * number or team key.
 */
export function sprintName(sprint: number, team: string | null): string {
  if (!Number.isSafeInteger(sprint) || sprint < 1) {
    throw new RangeError(`Sprint number must be a positive integer, got ${String(sprint)}.`);
  }
  if (team !== null && !TEAM_KEY_PATTERN.test(team)) {
    throw new RangeError(`Invalid team key "${team}": expected lowercase kebab-case.`);
  }
  return team === null ? `Sprint ${String(sprint)}` : `Sprint ${String(sprint)} · ${team}`;
}

/** Number and team of a sprint name (`Sprint 12 · api`). Null for any other text. */
export function parseSprintName(text: string): SprintId | null {
  const match = SPRINT_NAME.exec(text);
  const sprint = match === null ? NaN : Number(match[1]);
  if (match === null || !Number.isSafeInteger(sprint)) return null;
  return { sprint, team: match[2] ?? null };
}

/** Whether a record of sprint `record` belongs to sprint `sprint` of `team`. */
export function inSprint(record: SprintId, sprint: number, team: string | null): boolean {
  return record.sprint === sprint && record.team === team;
}

/** A record before formatting: the team defaults to none. */
type RecordInput<T> = Omit<T, 'kind' | 'team'> & { readonly team?: string | null };

/** Start comment: posted on each task when the sprint starts. */
export interface SprintStartRecord extends SprintId {
  readonly kind: 'start';
  readonly statusAtStart: Status;
  readonly estimatedSp: StoryPoints | null;
  readonly plannedSp: StoryPoints | null;
}

/** Added comment: posted on a task added to the active sprint, which makes it Not planned. */
export interface SprintAddedRecord extends SprintId {
  readonly kind: 'added';
  readonly statusAtEntry: Status;
  readonly estimatedSp: StoryPoints | null;
}

/**
 * Removed comment: posted on a task taken out of the active sprint (its milestone removed). A
 * later start or added comment of the same sprint puts it back.
 */
export interface SprintRemovedRecord extends SprintId {
  readonly kind: 'removed';
  readonly statusAtRemoval: Status;
}

/** Values entered for a task at sprint closing, shared by the closing comment and the summary. */
export interface SprintClosingValues {
  /** `not-planned` for a task added during the sprint. */
  readonly statusAtStart: SprintTaskStatus;
  readonly statusAtEnd: Status;
  readonly estimatedSpAtStart: StoryPoints | null;
  readonly plannedSp: StoryPoints | null;
  readonly doneSp: StoryPoints;
  readonly remainingSp: StoryPoints;
  readonly revisedTotal: StoryPoints;
}

/** Closing comment: posted on each task of the sprint when it closes. */
export interface SprintClosingRecord extends SprintClosingValues, SprintId {
  readonly kind: 'closing';
  /** Confirmed task hours. Older closing records omit this field. */
  readonly trackedHours?: number;
  /** Closing comment, null when there is none. */
  readonly comment: string | null;
}

/** A sprint comment or summary whose KanbAI header is intact but whose content cannot be read. */
export interface CorruptedSprintRecord extends SprintId {
  readonly kind: 'corrupted';
  /** The whole text, CRLF normalized to LF. */
  readonly raw: string;
}

export type SprintRecord =
  SprintStartRecord | SprintAddedRecord | SprintRemovedRecord | SprintClosingRecord;

/** One task in a milestone summary. */
export interface MilestoneSummaryRow extends SprintClosingValues {
  /** Issue number in the milestone repository. */
  readonly issue: number;
  readonly title: string;
  /** False for a Not planned task. */
  readonly planned: boolean;
}

/** Summary written in the milestone description at sprint closing, a copy of the closing comments. */
export interface MilestoneSummary extends SprintId {
  readonly kind: 'summary';
  readonly rows: readonly MilestoneSummaryRow[];
}

/** Hours tracked on one task of the milestone. */
export interface MilestoneTimeTask {
  /** Issue number in the milestone repository. */
  readonly issue: number;
  /** Type key at closing, null when the task had none. */
  readonly type: string | null;
  /** Login of the assignee at closing, null when there was none. */
  readonly assignee: string | null;
  /** Working hours tracked during the sprint, as confirmed or corrected at closing. */
  readonly trackedHours: number;
}

/** Time section written in the milestone description at sprint closing. */
export interface MilestoneTime extends SprintId {
  readonly kind: 'time';
  /** The tasks of this repository with time during the sprint. */
  readonly tasks: readonly MilestoneTimeTask[];
}

/** Content of a milestone description. Dates are `YYYY-MM-DD`. */
export interface MilestoneDescription {
  readonly startedOn: string | null;
  readonly closedOn?: string;
  readonly summary?: RecordInput<MilestoneSummary>;
  readonly time?: RecordInput<MilestoneTime>;
}

/** What `parseMilestoneDescription` reads back. Every part is absent when it cannot be found. */
export interface ParsedMilestoneDescription {
  readonly startedOn?: string;
  readonly closedOn?: string;
  readonly summary?: MilestoneSummary | CorruptedSprintRecord;
  readonly time?: MilestoneTime | CorruptedSprintRecord;
}

/** Comments posted on a task outside sprints, read back for the task history. */
export type TaskEventRecord =
  | { readonly kind: 'blocked'; readonly reason: string | null }
  | { readonly kind: 'unblocked' }
  | { readonly kind: 'abandoned'; readonly reason: string | null }
  | {
      readonly kind: 'estimate-carried-over';
      readonly sprint: number;
      readonly team: string | null;
      /** The new estimate: the Remaining SP of the closing. */
      readonly estimate: StoryPoints;
      /** The estimate before, null when there was none. */
      readonly previous: StoryPoints | null;
    };

// ---------------------------------------------------------------------------------------------
// Headers and columns

const SPRINT_HEADER_KINDS = ['start', 'added', 'removed', 'closing', 'summary', 'time'] as const;
type SprintHeaderKind = (typeof SPRINT_HEADER_KINDS)[number];
const SPRINT_HEADER_SUFFIX = '** (generated by KanbAI, do not edit)';
const SPRINT_HEADER = new RegExp(
  `^\\*\\*KanbAI · Sprint ([1-9]\\d*)(?: · (${TEAM}))? · (${SPRINT_HEADER_KINDS.join('|')})\\*\\* \\(generated by KanbAI, do not edit\\)$`,
);
const EVENT_HEADER =
  /^\*\*KanbAI · (Blocked|Unblocked|Abandoned|Estimate carried over)\*\* \(generated by KanbAI\)$/;
const COMMENT_PREFIX = 'Comment:';
const HOURS_PREFIX = 'Hours:';

const START_COLUMNS = ['Status at start', 'Estimated SP', 'Planned SP'] as const;
const ADDED_COLUMNS = ['Status at entry', 'Estimated SP'] as const;
const REMOVED_COLUMNS = ['Status at removal'] as const;
const CLOSING_COLUMNS = [
  'Status at start',
  'Status at end',
  'Estimated SP at start',
  'Planned SP',
  'Done SP',
  'Remaining SP',
  'Revised total',
] as const;
const SUMMARY_COLUMNS = ['Issue', 'Title', 'Planned', ...CLOSING_COLUMNS] as const;
const TIME_COLUMNS = ['Issue', 'Type', 'Assignee', 'Hours'] as const;

function sprintHeader(
  record: { readonly sprint: number; readonly team?: string | null },
  kind: SprintHeaderKind,
): string {
  return `**KanbAI · ${sprintName(record.sprint, record.team ?? null)} · ${kind}${SPRINT_HEADER_SUFFIX}`;
}

/** Number, team and kind of a sprint header line, null when it is not one. */
function readSprintHeader(line: string): (SprintId & { readonly kind: SprintHeaderKind }) | null {
  const match = SPRINT_HEADER.exec(line);
  const sprint = match === null ? NaN : Number(match[1]);
  const kind = SPRINT_HEADER_KINDS.find((candidate) => candidate === match?.[3]);
  if (match === null || !Number.isSafeInteger(sprint) || kind === undefined) return null;
  return { sprint, team: match[2] ?? null, kind };
}

function eventHeader(
  name: 'Blocked' | 'Unblocked' | 'Abandoned' | 'Estimate carried over',
): string {
  return `**KanbAI · ${name}** (generated by KanbAI)`;
}

// ---------------------------------------------------------------------------------------------
// Cells

function spCell(value: StoryPoints | null): string {
  return value === null ? EMPTY_CELL : formatStoryPoints(value);
}

function statusCell(status: SprintTaskStatus): string {
  return statusDisplayName(status);
}

/** Escapes a free text cell: backslashes and pipes, line breaks become spaces. */
function textCell(text: string): string {
  return text.replace(/\r\n|\r|\n/g, ' ').replace(/[\\|]/g, (char) => `\\${char}`);
}

function closingCells(values: SprintClosingValues): string[] {
  return [
    statusCell(values.statusAtStart),
    statusCell(values.statusAtEnd),
    spCell(values.estimatedSpAtStart),
    spCell(values.plannedSp),
    spCell(values.doneSp),
    spCell(values.remainingSp),
    spCell(values.revisedTotal),
  ];
}

function table(columns: readonly string[], rows: readonly (readonly string[])[]): string {
  const line = (cells: readonly string[]): string => `| ${cells.join(' | ')} |`;
  return [line(columns), `|${columns.map(() => '---').join('|')}|`, ...rows.map(line)].join('\n');
}

/** Thrown inside the parsers when a cell or a row cannot be read; turned into `corrupted`. */
class CorruptedContent extends Error {}

function readOptionalSp(cell: string): StoryPoints | null {
  if (cell === EMPTY_CELL) return null;
  return readSp(cell);
}

function readSp(cell: string): StoryPoints {
  const value = parseStoryPoints(cell);
  if (value === null) throw new CorruptedContent(`Invalid story points: ${cell}`);
  return value;
}

function readSprintStatus(cell: string): SprintTaskStatus {
  const status = parseStatusDisplayName(cell);
  if (status === null) throw new CorruptedContent(`Invalid status: ${cell}`);
  return status;
}

/** A task status: `Not planned` is only allowed in "Status at start". */
function readStatus(cell: string): Status {
  const status = readSprintStatus(cell);
  if (status === 'not-planned') throw new CorruptedContent('Not planned is not a task status');
  return status;
}

function readClosingValues(cells: readonly string[]): SprintClosingValues {
  const [statusAtStart, statusAtEnd, estimated, planned, done, remaining, revised] = cells;
  return {
    statusAtStart: readSprintStatus(statusAtStart ?? ''),
    statusAtEnd: readStatus(statusAtEnd ?? ''),
    estimatedSpAtStart: readOptionalSp(estimated ?? ''),
    plannedSp: readOptionalSp(planned ?? ''),
    doneSp: readSp(done ?? ''),
    remainingSp: readSp(remaining ?? ''),
    revisedTotal: readSp(revised ?? ''),
  };
}

// ---------------------------------------------------------------------------------------------
// Tables

/**
 * Cells of a Markdown table row, trimmed and unescaped (`\|` and `\\`). Null when the line is not
 * a row: it must start and end with an unescaped pipe.
 */
function splitRow(line: string): string[] | null {
  const text = line.trim();
  if (text.length < 2 || !text.startsWith('|')) return null;
  const cells: string[] = [];
  let current = '';
  for (let i = 1; i < text.length; i++) {
    const char = text[i];
    const next = text[i + 1];
    if (char === '\\' && (next === '|' || next === '\\')) {
      current += next;
      i++;
    } else if (char === '|') {
      cells.push(current.trim());
      current = '';
    } else {
      current += char;
    }
  }
  return current === '' ? cells : null;
}

const SEPARATOR_CELL = /^:?-+:?$/;

/**
 * Reads a table at the start of `lines` (after blank lines): the header row with exactly
 * `columns`, the separator row, then the data rows up to the first line that is not a row.
 * Returns the data rows and the lines after the table.
 */
function readTable(
  lines: readonly string[],
  columns: readonly string[],
): { rows: string[][]; rest: string[] } {
  let index = skipBlank(lines, 0);
  const header = splitRow(lines[index] ?? '');
  if (header === null || !sameCells(header, columns)) {
    throw new CorruptedContent('Missing or edited table header');
  }
  const separator = splitRow(lines[index + 1] ?? '');
  if (
    separator === null ||
    separator.length !== columns.length ||
    !separator.every((cell) => SEPARATOR_CELL.test(cell))
  ) {
    throw new CorruptedContent('Missing table separator');
  }
  index += 2;
  const rows: string[][] = [];
  for (; index < lines.length; index++) {
    const line = lines[index] ?? '';
    if (!line.trim().startsWith('|')) break;
    const cells = splitRow(line);
    if (cells === null || cells.length !== columns.length) {
      throw new CorruptedContent('Invalid table row');
    }
    rows.push(cells);
  }
  return { rows, rest: lines.slice(index) };
}

function sameCells(cells: readonly string[], expected: readonly string[]): boolean {
  return cells.length === expected.length && cells.every((cell, i) => cell === expected[i]);
}

function skipBlank(lines: readonly string[], from: number): number {
  let index = from;
  while (index < lines.length && (lines[index] ?? '').trim() === '') index++;
  return index;
}

function normalizeNewlines(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

/** Header line and following lines of a generated text, null when it is empty. */
function splitHeader(text: string): { header: string; rest: string[] } | null {
  const lines = text.split('\n');
  const start = skipBlank(lines, 0);
  if (start >= lines.length) return null;
  return { header: (lines[start] ?? '').trim(), rest: lines.slice(start + 1) };
}

function freeText(lines: readonly string[]): string | null {
  const text = lines.join('\n').trim();
  return text === '' ? null : text;
}

// ---------------------------------------------------------------------------------------------
// Sprint comments

/** Start comment of a task, posted when the sprint starts. */
export function formatStartComment(record: RecordInput<SprintStartRecord>): string {
  const cells = [
    statusCell(record.statusAtStart),
    spCell(record.estimatedSp),
    spCell(record.plannedSp),
  ];
  return `${sprintHeader(record, 'start')}\n\n${table(START_COLUMNS, [cells])}`;
}

/** Added comment of a task, posted when it joins the active sprint. */
export function formatAddedComment(record: RecordInput<SprintAddedRecord>): string {
  const cells = [statusCell(record.statusAtEntry), spCell(record.estimatedSp)];
  return `${sprintHeader(record, 'added')}\n\n${table(ADDED_COLUMNS, [cells])}`;
}

/** Removed comment of a task, posted when it is taken out of the active sprint. */
export function formatRemovedComment(record: RecordInput<SprintRemovedRecord>): string {
  const cells = [statusCell(record.statusAtRemoval)];
  return `${sprintHeader(record, 'removed')}\n\n${table(REMOVED_COLUMNS, [cells])}`;
}

/** Closing comment of a task. The `Comment:` line is omitted when the comment is null or blank. */
export function formatClosingComment(record: RecordInput<SprintClosingRecord>): string {
  const tableText = `${sprintHeader(record, 'closing')}\n\n${table(CLOSING_COLUMNS, [closingCells(record)])}`;
  const text =
    record.trackedHours === undefined
      ? tableText
      : `${tableText}\n\n${HOURS_PREFIX} ${formatHours(record.trackedHours)}`;
  const comment = record.comment?.trim() ?? '';
  return comment === '' ? text : `${text}\n\n${COMMENT_PREFIX} ${normalizeNewlines(comment)}`;
}

/**
 * Reads a sprint comment back. Null when the text does not start with a KanbAI sprint comment
 * header (strict match, so human comments that mention a sprint are ignored). `corrupted` when
 * the header is intact but the table cannot be read. Tolerates CRLF and spaces around cells.
 */
export function parseSprintComment(body: string): SprintRecord | CorruptedSprintRecord | null {
  const raw = normalizeNewlines(body);
  const split = splitHeader(raw);
  const header = split === null ? null : readSprintHeader(split.header);
  if (split === null || header === null || header.kind === 'summary' || header.kind === 'time') {
    return null;
  }
  const { sprint, team, kind } = header;
  try {
    return readSprintComment({ sprint, team }, kind, split.rest);
  } catch (error) {
    if (error instanceof CorruptedContent) return { kind: 'corrupted', sprint, team, raw };
    throw error;
  }
}

function readSprintComment(
  { sprint, team }: SprintId,
  kind: SprintRecord['kind'],
  lines: readonly string[],
): SprintRecord {
  const columns =
    kind === 'start'
      ? START_COLUMNS
      : kind === 'added'
        ? ADDED_COLUMNS
        : kind === 'removed'
          ? REMOVED_COLUMNS
          : CLOSING_COLUMNS;
  const { rows, rest } = readTable(lines, columns);
  const [cells, ...extraRows] = rows;
  if (cells === undefined || extraRows.length > 0) {
    throw new CorruptedContent('Expected exactly one table row');
  }
  const afterTable = rest.slice(skipBlank(rest, 0));
  if (kind !== 'closing') {
    if (afterTable.length > 0) throw new CorruptedContent('Unexpected text after the table');
    if (kind === 'removed') {
      return { kind, sprint, team, statusAtRemoval: readStatus(cells[0] ?? '') };
    }
    return kind === 'start'
      ? {
          kind,
          sprint,
          team,
          statusAtStart: readStatus(cells[0] ?? ''),
          estimatedSp: readOptionalSp(cells[1] ?? ''),
          plannedSp: readOptionalSp(cells[2] ?? ''),
        }
      : {
          kind,
          sprint,
          team,
          statusAtEntry: readStatus(cells[0] ?? ''),
          estimatedSp: readOptionalSp(cells[1] ?? ''),
        };
  }
  let comment: string | null = null;
  const hoursLine = afterTable[0]?.trimStart();
  const trackedHours = hoursLine?.startsWith(HOURS_PREFIX)
    ? readHours(hoursLine.slice(HOURS_PREFIX.length).trim())
    : undefined;
  const [first, ...others] =
    trackedHours === undefined ? afterTable : afterTable.slice(skipBlank(afterTable, 1));
  if (first !== undefined) {
    const line = first.trimStart();
    if (!line.startsWith(COMMENT_PREFIX)) {
      throw new CorruptedContent('Unexpected text after the table');
    }
    comment = freeText([line.slice(COMMENT_PREFIX.length), ...others]);
  }
  return {
    kind,
    sprint,
    team,
    ...readClosingValues(cells),
    comment,
    ...(trackedHours === undefined ? {} : { trackedHours }),
  };
}

// ---------------------------------------------------------------------------------------------
// Milestone description

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Whether `text` is a real calendar date written `YYYY-MM-DD`. */
export function isCalendarDate(text: string): boolean {
  const match = DATE.exec(text);
  if (match === null) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

function checkDate(text: string, what: string): string {
  if (!isCalendarDate(text))
    throw new RangeError(`${what} must be a YYYY-MM-DD date, got ${text}.`);
  return text;
}

/**
 * Milestone description with any known dates, then the summary once the sprint is closed.
 */
export function formatMilestoneDescription(description: MilestoneDescription): string {
  let text =
    description.startedOn === null
      ? ''
      : `Started on ${checkDate(description.startedOn, 'Start date')}.`;
  if (description.closedOn !== undefined) {
    text += `${text === '' ? '' : ' '}Closed on ${checkDate(description.closedOn, 'Closing date')}.`;
  }
  const { summary } = description;
  if (summary !== undefined) {
    const rows = summary.rows.map((row) => {
      if (!Number.isSafeInteger(row.issue) || row.issue < 1) {
        throw new RangeError(`Issue number must be a positive integer, got ${String(row.issue)}.`);
      }
      return [
        `#${String(row.issue)}`,
        textCell(row.title),
        row.planned ? 'yes' : 'no',
        ...closingCells(row),
      ];
    });
    text += `\n\n${sprintHeader(summary, 'summary')}\n\n${table(SUMMARY_COLUMNS, rows)}`;
  }
  const { time } = description;
  if (time !== undefined) {
    const tasks = time.tasks.map((task) => {
      if (!Number.isSafeInteger(task.issue) || task.issue < 1) {
        throw new RangeError(`Issue number must be a positive integer, got ${String(task.issue)}.`);
      }
      return [
        `#${String(task.issue)}`,
        task.type === null ? EMPTY_CELL : textCell(task.type),
        task.assignee === null ? EMPTY_CELL : textCell(task.assignee),
        formatHours(task.trackedHours),
      ];
    });
    text += `\n\n${sprintHeader(time, 'time')}\n\n${table(TIME_COLUMNS, tasks)}`;
  }
  return text.trimStart();
}

const STARTED_ON = /(?:^|\s)Started on (\d{4}-\d{2}-\d{2})\./;
const CLOSED_ON = /(?:^|\s)Closed on (\d{4}-\d{2}-\d{2})\./;
const ISSUE_CELL = /^#([1-9]\d*)$/;

/**
 * Reads a milestone description back. Dates are read from prose outside tables, so human edits
 * around them are tolerated and task titles cannot supply dates. The summary is `corrupted` when
 * its header is intact but its table cannot be read.
 */
export function parseMilestoneDescription(text: string): ParsedMilestoneDescription {
  const raw = normalizeNewlines(text);
  const prose = raw
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('|'))
    .join('\n');
  const startedOn = STARTED_ON.exec(prose)?.[1];
  const closedOn = CLOSED_ON.exec(prose)?.[1];
  const summary = readSummary(raw);
  const time = readTime(raw);
  return {
    ...(startedOn !== undefined && isCalendarDate(startedOn) ? { startedOn } : {}),
    ...(closedOn !== undefined && isCalendarDate(closedOn) ? { closedOn } : {}),
    ...(summary === null ? {} : { summary }),
    ...(time === null ? {} : { time }),
  };
}

function readTime(raw: string): MilestoneTime | CorruptedSprintRecord | null {
  const lines = raw.split('\n');
  for (let index = 0; index < lines.length; index++) {
    const header = readSprintHeader((lines[index] ?? '').trim());
    if (header?.kind !== 'time') continue;
    const { sprint, team } = header;
    try {
      const tasks = readTable(lines.slice(index + 1), TIME_COLUMNS);
      return {
        kind: 'time',
        sprint,
        team,
        tasks: tasks.rows.map(([issue, type, assignee, tracked]) => ({
          issue: readIssueCell(issue ?? ''),
          type: type === EMPTY_CELL ? null : (type ?? ''),
          assignee: assignee === EMPTY_CELL ? null : (assignee ?? ''),
          trackedHours: readHours(tracked ?? ''),
        })),
      };
    } catch (error) {
      if (error instanceof CorruptedContent) return { kind: 'corrupted', sprint, team, raw };
      throw error;
    }
  }
  return null;
}

function readHours(cell: string): number {
  const value = parseHours(cell);
  if (value === null) throw new CorruptedContent(`Invalid hours: ${cell}`);
  return value;
}

function readIssueCell(cell: string): number {
  const match = ISSUE_CELL.exec(cell);
  const number = Number(match?.[1]);
  if (match === null || !Number.isSafeInteger(number)) {
    throw new CorruptedContent(`Invalid issue: ${cell}`);
  }
  return number;
}

function readSummary(raw: string): MilestoneSummary | CorruptedSprintRecord | null {
  const lines = raw.split('\n');
  for (let index = 0; index < lines.length; index++) {
    const header = readSprintHeader((lines[index] ?? '').trim());
    if (header?.kind !== 'summary') continue;
    const { sprint, team } = header;
    try {
      const { rows } = readTable(lines.slice(index + 1), SUMMARY_COLUMNS);
      return { kind: 'summary', sprint, team, rows: rows.map(readSummaryRow) };
    } catch (error) {
      if (error instanceof CorruptedContent) return { kind: 'corrupted', sprint, team, raw };
      throw error;
    }
  }
  return null;
}

function readSummaryRow(cells: readonly string[]): MilestoneSummaryRow {
  const [issue, title, planned, ...closing] = cells;
  const issueMatch = ISSUE_CELL.exec(issue ?? '');
  const number = Number(issueMatch?.[1]);
  if (issueMatch === null || !Number.isSafeInteger(number)) {
    throw new CorruptedContent(`Invalid issue: ${issue ?? ''}`);
  }
  if (planned !== 'yes' && planned !== 'no') {
    throw new CorruptedContent(`Invalid planned value: ${planned ?? ''}`);
  }
  return {
    issue: number,
    title: title ?? '',
    planned: planned === 'yes',
    ...readClosingValues(closing),
  };
}

// ---------------------------------------------------------------------------------------------
// Task event comments

function withReason(header: string, reason: string | null | undefined): string {
  const text = normalizeNewlines(reason ?? '').trim();
  return text === '' ? header : `${header}\n\n${text}`;
}

/** Comment posted when a task is blocked. The reason is omitted when null or blank. */
export function formatBlockedComment(reason?: string | null): string {
  return withReason(eventHeader('Blocked'), reason);
}

/** Comment posted when a task is unblocked. */
export function formatUnblockedComment(): string {
  return eventHeader('Unblocked');
}

/** Comment posted when a task is abandoned. The reason is omitted when null or blank. */
export function formatAbandonedComment(reason?: string | null): string {
  return withReason(eventHeader('Abandoned'), reason);
}

/**
 * Comment posted when the closing of a sprint makes the Remaining SP of a task its new estimate.
 * A resumed closing reads it back to know the carry-over has begun.
 */
export function formatEstimateCarriedOverComment(record: {
  readonly sprint: number;
  /** Team of the sprint, none when left out. */
  readonly team?: string | null;
  readonly estimate: StoryPoints;
  readonly previous: StoryPoints | null;
}): string {
  const estimate = formatStoryPoints(record.estimate);
  const previous = record.previous === null ? 'none' : formatStoryPoints(record.previous);
  return (
    `${eventHeader('Estimate carried over')}\n\n` +
    `${sprintName(record.sprint, record.team ?? null)} closed with ${estimate} remaining story points: ` +
    `the estimate is now ${estimate} (was ${previous}).`
  );
}

const CARRIED = new RegExp(
  `^Sprint (\\d+)(?: · (${TEAM}))? closed with \\S+ remaining story points: the estimate is now (\\S+) \\(was ([^)]+)\\)\\.`,
);
function readCarriedOver(text: string): TaskEventRecord | null {
  // Comments written while approvals existed go on with "Approvals are kept." and a
  // "Content changed before" line: both are ignored.
  const carried = CARRIED.exec(text);
  if (carried === null) return null;
  const estimate = parseStoryPoints(carried[3] ?? '');
  const previous = carried[4] === 'none' ? null : parseStoryPoints(carried[4] ?? '');
  if (estimate === null || (previous === null && carried[4] !== 'none')) return null;
  return {
    kind: 'estimate-carried-over',
    sprint: Number(carried[1]),
    team: carried[2] ?? null,
    estimate,
    previous,
  };
}

/**
 * Reads a blocked, unblocked, abandoned or estimate carried over comment back. Null for any other
 * comment, and for a carried over comment that cannot be read.
 */
export function parseTaskEventComment(body: string): TaskEventRecord | null {
  const split = splitHeader(normalizeNewlines(body));
  const match = split === null ? null : EVENT_HEADER.exec(split.header);
  if (split === null || match === null) return null;
  switch (match[1]) {
    case 'Blocked':
      return { kind: 'blocked', reason: freeText(split.rest) };
    case 'Abandoned':
      return { kind: 'abandoned', reason: freeText(split.rest) };
    case 'Unblocked':
      return { kind: 'unblocked' };
    default:
      return readCarriedOver(split.rest.join('\n').trim());
  }
}
