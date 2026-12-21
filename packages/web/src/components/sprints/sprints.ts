import type { InferRequestType, InferResponseType } from 'hono/client';
import type { LocationQuery } from 'vue-router';
import type { ApiClient } from '../../api.js';
import { repoHostPath, type RepoRef } from '../repositories/repositories.js';
import { STATUS_LABELS, STATUS_TONES, TASK_STATUSES, type TaskStatus } from '../task/task.js';
import type { PillTone } from '../ui/pill.js';

type SprintEndpoint = ApiClient['api']['sprints'][':number{[1-9][0-9]*}'];

/** Body of `GET /api/sprints`. */
export type SprintListBody = InferResponseType<ApiClient['api']['sprints']['$get'], 200>;
export type Sprint = SprintListBody['sprints'][number];
export type SprintState = Sprint['state'];
export type SprintWarning = SprintListBody['warnings'][number];
export type SprintRepoWarning = SprintListBody['repoWarnings'][number];

/** Body of `GET /api/sprints/:number/report`. */
export type ReportBody = InferResponseType<SprintEndpoint['report']['$get'], 200>;
export type ReportRow = ReportBody['rows'][number];
export type RelevantComment = ReportRow['comments'][number];
export type SprintTaskStatus = ReportRow['statusAtStart'];

/** A column of `GET /api/sprints/:number/report/confluence`, to sort the exported rows on. */
export type ExportColumn = NonNullable<
  InferRequestType<SprintEndpoint['report']['confluence']['$get']>['query']['sort']
>;

/** Body of `GET /api/sprints/:number/consistency`. */
export type ConsistencyBody = InferResponseType<SprintEndpoint['consistency']['$get'], 200>;

/** The endpoints of one sprint in the typed client. */
export function sprintEndpoint(api: ApiClient): SprintEndpoint {
  return api.api.sprints[':number{[1-9][0-9]*}'];
}

/** The sprint number of a `/reports/:number` route, null when it is not a positive integer. */
export function sprintNumberOf(param: string | string[] | undefined): number | null {
  const text = Array.isArray(param) ? param[0] : param;
  if (text === undefined || !/^[1-9]\d*$/.test(text)) return null;
  const number = Number(text);
  return Number.isSafeInteger(number) ? number : null;
}

export const SPRINT_STATES: Readonly<Record<SprintState, { label: string; tone: PillTone }>> = {
  active: { label: 'Active', tone: 'accent' },
  closed: { label: 'Closed', tone: 'neutral' },
  mixed: { label: 'Mixed', tone: 'warning' },
};

/** `2026-11-02 → 2026-11-16`, `2026-11-02 → ongoing` while not closed. */
export function sprintDates(sprint: {
  readonly state: SprintState;
  readonly startedOn: string | null;
  readonly closedOn: string | null;
}): string {
  const end = sprint.closedOn ?? (sprint.state === 'closed' ? '-' : 'ongoing');
  return `${sprint.startedOn ?? '-'} → ${end}`;
}

export function statusLabel(status: SprintTaskStatus | null): string {
  return status === null ? '-' : STATUS_LABELS[status];
}

/**
 * The assignee of a report row as shown: the login, `Unassigned` when there is none, `-` when the
 * issue could not be read (nobody knows who has it).
 */
export function assigneeLabel(row: Pick<ReportRow, 'assignee' | 'webUrl'>): string {
  return row.webUrl === null ? '-' : (row.assignee ?? 'Unassigned');
}

/**
 * Sort key of the assignee: the unreadable issues first, then the unassigned tasks, then the
 * logins, so that `Unassigned` stays at one end. The export of `@kanbai/core` sorts the same way.
 */
export function assigneeSortKey(row: Pick<ReportRow, 'assignee' | 'webUrl'>): string {
  if (row.webUrl === null) return '0';
  // The space keeps the rank apart from a login that starts with a digit (numeric compare).
  return row.assignee === null ? '1' : `2 ${row.assignee}`;
}

export function statusTone(status: SprintTaskStatus | null): PillTone {
  return status === null || status === 'not-planned' ? 'neutral' : STATUS_TONES[status];
}

/** The tints given in turn to the projects and types of a report. */
const VALUE_TONES: readonly PillTone[] = ['violet', 'aqua', 'orange', 'magenta', 'yellow', 'blue'];

/**
 * A tone for each distinct value, so that rows of the same project (or type) share a color and
 * two values differ while there are no more of them than tints. Values take the tints in
 * alphabetical order, so the colors do not depend on the order of the rows.
 */
export function valueTones(values: readonly string[]): (value: string) => PillTone {
  const distinct = [...new Set(values)].sort((a, b) => a.localeCompare(b));
  const tones = new Map<string, PillTone>(
    distinct.map((value, index) => [value, VALUE_TONES[index % VALUE_TONES.length] ?? 'neutral']),
  );
  return (value) => tones.get(value) ?? 'neutral';
}

export const COMMENT_KINDS: Readonly<Record<RelevantComment['kind'], string>> = {
  blocked: 'Blocked',
  closing: 'Closing',
  abandoned: 'Abandoned',
};

/** `group/web#12`, the short reference shown to the user: `path#number`. */
export function shortRef(ref: {
  readonly repo: { readonly path: string };
  readonly number: number;
}): string {
  return `${ref.repo.path}#${String(ref.number)}`;
}

/**
 * `github.com/group/web#12`: unique key of a report row, and the reference its task link uses, so
 * that two followed repositories sharing a path never make the task screen refuse it.
 */
export function rowKey(row: Pick<ReportRow, 'ref'>): string {
  return `${row.ref.repo.host}/${shortRef(row.ref)}`;
}

type RepoRow = { readonly ref: { readonly repo: Pick<RepoRef, 'host' | 'path'> } };

/**
 * How the rows name their repository: its display name (`nameOf`), else the path, or
 * `host/path` for a path that two repositories of the rows share.
 */
export function repoNamer(
  rows: readonly RepoRow[],
  nameOf: (repo: Pick<RepoRef, 'host' | 'path'>) => string | null = () => null,
): (row: RepoRow) => string {
  const hosts = new Map<string, Set<string>>();
  for (const { ref } of rows) {
    const set = hosts.get(ref.repo.path) ?? new Set<string>();
    set.add(ref.repo.host);
    hosts.set(ref.repo.path, set);
  }
  return ({ ref }) =>
    nameOf(ref.repo) ??
    ((hosts.get(ref.repo.path)?.size ?? 0) > 1 ? repoHostPath(ref.repo) : ref.repo.path);
}

// ---------------------------------------------------------------------------------------------
// Filters

/**
 * Filters of the sprint screens, as kept in the URL query and sent to
 * `GET /api/sprints/:number/report`, with the same names and values. Each takes one value;
 * `undefined` keeps every task. An empty `type` or `assignee` stands for "no type" and
 * "unassigned".
 */
export interface ReportFilters {
  repo?: string;
  type?: string;
  assignee?: string;
  status?: TaskStatus;
}

export type ReportFilterKey = keyof ReportFilters;

const REPORT_FILTER_KEYS: readonly ReportFilterKey[] = ['repo', 'type', 'assignee', 'status'];

export const REPORT_STATUSES: readonly TaskStatus[] = TASK_STATUSES;

function single(value: LocationQuery[string] | undefined): string | undefined {
  const first = Array.isArray(value) ? value[0] : value;
  // `?type` (no `=`) reads as `type=`.
  return first === undefined ? undefined : (first ?? '');
}

/**
 * The filters of a URL query. An unknown status and an empty repository are dropped, so a
 * hand-edited URL never makes the API refuse the whole request.
 */
export function reportFiltersFromQuery(query: LocationQuery): ReportFilters {
  const filters: ReportFilters = {};
  const repo = single(query['repo']);
  if (repo !== undefined && repo.trim() !== '') filters.repo = repo;
  const type = single(query['type']);
  if (type !== undefined) filters.type = type;
  const assignee = single(query['assignee']);
  if (assignee !== undefined) filters.assignee = assignee;
  const status = REPORT_STATUSES.find((candidate) => candidate === single(query['status']));
  if (status !== undefined) filters.status = status;
  return filters;
}

/** The URL query of the filters, and the query of `GET /api/sprints/:number/report`. */
export function reportFiltersToQuery(filters: ReportFilters): Record<string, string> {
  const query: Record<string, string> = {};
  for (const key of REPORT_FILTER_KEYS) {
    const value = filters[key];
    if (value !== undefined) query[key] = value;
  }
  return query;
}

export function hasReportFilters(filters: ReportFilters): boolean {
  return REPORT_FILTER_KEYS.some((key) => filters[key] !== undefined);
}

/** The warnings, each message once: the report and the consistency check repeat some. */
export function uniqueByMessage<T extends { readonly message: string }>(
  warnings: readonly T[],
): T[] {
  const seen = new Set<string>();
  return warnings.filter((warning) => {
    if (seen.has(warning.message)) return false;
    seen.add(warning.message);
    return true;
  });
}
