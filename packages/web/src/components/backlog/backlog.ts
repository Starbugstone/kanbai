import type { InferRequestType, InferResponseType } from 'hono/client';
import type { LocationQuery, LocationQueryRaw } from 'vue-router';
import type { ApiClient } from '../../api.js';
import { repoHostPath, type FollowedRepository } from '../repositories/repositories.js';
import { STATUS_LABELS } from '../task/task.js';
import type { PillTone } from '../ui/pill.js';

type BacklogBody = InferResponseType<ApiClient['api']['backlog']['$get'], 200>;
type BacklogQuery = InferRequestType<ApiClient['api']['backlog']['$get']>['query'];

/** A task of `GET /api/backlog`. */
export type BacklogItem = BacklogBody['items'][number];
/** A repository the backlog could not read, or read with a problem. */
export type BacklogWarning = BacklogBody['warnings'][number];
export type Priority = BacklogItem['priority'];
export type Status = BacklogItem['status'];

export const PRIORITIES: readonly { value: Priority; label: string; tone: PillTone }[] = [
  { value: 'critical', label: 'Critical', tone: 'danger' },
  { value: 'high', label: 'High', tone: 'orange' },
  { value: 'normal', label: 'Normal', tone: 'yellow' },
  { value: 'low', label: 'Low', tone: 'aqua' },
];

/** Statuses of the backlog. Done and abandoned tasks are closed, so never in it. */
const BACKLOG_STATUSES: readonly { value: Status; label: string }[] = [
  { value: 'todo', label: STATUS_LABELS.todo },
  { value: 'in-progress', label: STATUS_LABELS['in-progress'] },
];

export function priorityOf(priority: Priority): { label: string; tone: PillTone } {
  return PRIORITIES.find((item) => item.value === priority) ?? { label: priority, tone: 'neutral' };
}

/** What the colored band on the left of a backlog row says. */
export interface RowState {
  readonly state: 'blocked' | 'attention' | 'in-progress' | 'ready' | 'none';
  /** Every state that applies, for the tooltip and screen readers: `Blocked · In progress`. */
  readonly label: string;
}

/** Left status stripe color class for each `RowState['state']` (backlog row and Kanban card). */
export const ROW_STRIPES: Record<RowState['state'], string> = {
  blocked: 'bg-danger',
  attention: 'bg-warning',
  'in-progress': 'bg-accent',
  ready: 'bg-success',
  none: 'bg-transparent',
};

/**
 * The band of a backlog row: red when blocked, else yellow when it needs attention (an anomaly,
 * or To do and not Ready for work: no type…), else blue when in progress, else green
 * when Ready. The label lists every state that applies, with the anomalies and the reasons it is
 * not Ready, since the band shows only one.
 */
export function rowState(
  item: Pick<BacklogItem, 'blocked' | 'anomalies' | 'status' | 'ready' | 'readyReasons'>,
): RowState {
  const parts: string[] = [];
  if (item.blocked) parts.push('Blocked');
  // Blocked, a missing Definition of Done and the team anomalies are said already.
  const said = new Set([
    'blocked',
    'missing-dod',
    'missing-team',
    'multiple-teams',
    'unknown-team',
  ]);
  const notReady = item.ready ? [] : item.readyReasons.filter((reason) => !said.has(reason.code));
  const attention = [...item.anomalies, ...notReady].map((entry) => entry.message);
  if (attention.length > 0) parts.push(`Needs attention: ${attention.join(' ')}`);
  if (item.status === 'in-progress') parts.push('In progress');
  if (item.ready) parts.push('Ready for work');
  const state = item.blocked
    ? 'blocked'
    : item.anomalies.length > 0 || (!item.ready && item.status === 'todo')
      ? 'attention'
      : item.status === 'in-progress'
        ? 'in-progress'
        : item.ready
          ? 'ready'
          : 'none';
  return { state, label: parts.length === 0 ? STATUS_LABELS[item.status] : parts.join(' · ') };
}

/** Order of the backlog list, as `GET /api/backlog` takes it in `sort`. */
export type BacklogSort = NonNullable<BacklogQuery['sort']>;

/** The sorts of the backlog. `priority` is the backlog order, the default. */
export const BACKLOG_SORTS: readonly { value: BacklogSort; label: string }[] = [
  { value: 'priority', label: 'Priority' },
  { value: 'newest', label: 'Newest first' },
  { value: 'oldest', label: 'Oldest first' },
  { value: 'recently-updated', label: 'Recently updated' },
  { value: 'least-recently-updated', label: 'Least recently updated' },
];

export const DEFAULT_SORT: BacklogSort = 'priority';

/** The sort of a URL query: `?sort=newest`; the default for a missing or unknown value. */
export function sortFromQuery(query: LocationQuery): BacklogSort {
  const raw = query.sort;
  const value = Array.isArray(raw) ? raw.at(-1) : raw;
  return BACKLOG_SORTS.find((sort) => sort.value === value)?.value ?? DEFAULT_SORT;
}

/** The URL query of a sort: empty for the default one, so that the backlog URL stays short. */
export function sortToQuery(sort: BacklogSort): LocationQueryRaw {
  return sort === DEFAULT_SORT ? {} : { sort };
}

/**
 * Whether the backlog shows the tasks of the active sprint. They are hidden by default: the
 * backlog is about what is not in the sprint under way.
 */
export type SprintTasks = 'hidden' | 'shown';

/** The sprint tasks choice of a URL query: `?sprintTasks=shown`, else hidden. */
export function sprintTasksFromQuery(query: LocationQuery): SprintTasks {
  const raw = query.sprintTasks;
  const value = Array.isArray(raw) ? raw.at(-1) : raw;
  return value === 'shown' ? 'shown' : 'hidden';
}

/** The URL query of the sprint tasks choice: empty for the default, hidden. */
export function sprintTasksToQuery(sprintTasks: SprintTasks): LocationQueryRaw {
  return sprintTasks === 'shown' ? { sprintTasks } : {};
}

/** Display names of the repositories, by `repoHostPath`: the name set on the Repositories screen. */
export function repoNames(
  repos: readonly { readonly repo: { host: string; path: string }; readonly name: string | null }[],
): Map<string, string> {
  return new Map(
    repos.flatMap((item) =>
      item.name === null ? [] : [[repoHostPath(item.repo), item.name] as const],
    ),
  );
}

/**
 * Backlog filters, as kept in the URL query and sent to `GET /api/backlog`, with the same names
 * and values. An empty value of `type` and `assignee` stands for "no type" and "unassigned".
 */
export interface BacklogFilters {
  repo: string[];
  type: string[];
  priority: Priority[];
  status: Status[];
  assignee: string[];
  ready: ('true' | 'false')[];
  blocked: ('true' | 'false')[];
}

export type FilterKey = keyof BacklogFilters;

/** A value of a filter drop-down. */
export interface FilterChoice {
  readonly value: string;
  readonly label: string;
}

/** One drop-down of the filters bar. */
export interface FilterGroup {
  readonly key: FilterKey;
  readonly title: string;
  readonly choices: readonly FilterChoice[];
}

const FILTER_KEYS: readonly FilterKey[] = [
  'repo',
  'type',
  'priority',
  'status',
  'assignee',
  'ready',
  'blocked',
];

/** Values a filter accepts, when it is a closed list; free text otherwise. */
const ALLOWED: Partial<Record<FilterKey, readonly string[]>> = {
  priority: PRIORITIES.map((item) => item.value),
  status: BACKLOG_STATUSES.map((item) => item.value),
  ready: ['true', 'false'],
  blocked: ['true', 'false'],
};

/** Filters where an empty value has a meaning ("no type", "unassigned"). */
const EMPTY_MEANS_NONE: readonly FilterKey[] = ['type', 'assignee'];

export function emptyFilters(): BacklogFilters {
  return {
    repo: [],
    type: [],
    priority: [],
    status: [],
    assignee: [],
    ready: [],
    blocked: [],
  };
}

/**
 * The filters of a URL query. A value a closed filter does not know, and an empty repository, are
 * dropped, so a hand-edited URL never makes the API refuse the whole request. `?assignee` (no
 * `=`) reads as `assignee=`.
 */
export function filtersFromQuery(query: LocationQuery): BacklogFilters {
  const filters = emptyFilters();
  for (const key of FILTER_KEYS) {
    const raw = query[key];
    const values = (raw === undefined ? [] : Array.isArray(raw) ? raw : [raw]).map(
      (value) => value ?? '',
    );
    const allowed = ALLOWED[key];
    const kept =
      allowed !== undefined
        ? values.filter((value) => allowed.includes(value))
        : EMPTY_MEANS_NONE.includes(key)
          ? values
          : values.filter((value) => value !== '');
    (filters[key] as string[]) = [...new Set(kept)];
  }
  return filters;
}

/** The URL query of the filters, without the empty ones. */
export function filtersToQuery(filters: BacklogFilters): Record<string, string[]> {
  const query: Record<string, string[]> = {};
  for (const key of FILTER_KEYS) {
    if (filters[key].length > 0) query[key] = [...filters[key]];
  }
  return query;
}

/**
 * Whether the Ready and Blocked filters are exactly Not ready and Not blocked: the Needs attention
 * button of the backlog is then on. Not the yellow band of a row (`rowState`), which also marks
 * Ready tasks with an anomaly.
 */
export function isNotReadyNotBlocked(filters: Pick<BacklogFilters, 'ready' | 'blocked'>): boolean {
  return (
    filters.ready.length === 1 &&
    filters.ready[0] === 'false' &&
    filters.blocked.length === 1 &&
    filters.blocked[0] === 'false'
  );
}

/**
 * The Needs attention button: sets Ready and Blocked to Not ready and Not blocked, or clears both
 * when they are exactly that. The other filters stay.
 */
export function toggleNotReadyNotBlocked(filters: BacklogFilters): BacklogFilters {
  return isNotReadyNotBlocked(filters)
    ? { ...filters, ready: [], blocked: [] }
    : { ...filters, ready: ['false'], blocked: ['false'] };
}

export function hasFilters(filters: BacklogFilters): boolean {
  return FILTER_KEYS.some((key) => filters[key].length > 0);
}

/** Type keys of each followed repository with valid rules, by `repoHostPath`. */
export function typesByRepo(repos: readonly FollowedRepository[]): Map<string, string[]> {
  return new Map(
    repos.flatMap((item) =>
      item.rules.status === 'ok'
        ? [[repoHostPath(item.repo), Object.keys(item.rules.rules.types)]]
        : [],
    ),
  );
}

/**
 * The drop-downs of the backlog filters: the followed repositories, their types (plus
 * `extraTypes`, those seen on tasks), priorities, statuses, the assignees seen so far
 * (`login` → label), Ready and Blocked.
 */
export function backlogFilterGroups(
  repos: readonly FollowedRepository[],
  knownAssignees: ReadonlyMap<string, string>,
  extraTypes: Iterable<string> = [],
): FilterGroup[] {
  const types = [...new Set([...extraTypes, ...[...typesByRepo(repos).values()].flat()])].sort();
  const assignees = [...knownAssignees.entries()].sort(([a], [b]) => a.localeCompare(b));
  return [
    {
      key: 'repo',
      title: 'Repository',
      choices: repos.map((item) => ({
        value: repoHostPath(item.repo),
        label: item.name ?? repoHostPath(item.repo),
      })),
    },
    {
      key: 'type',
      title: 'Type',
      choices: [
        ...types.map((type) => ({ value: type, label: type })),
        { value: '', label: 'No type' },
      ],
    },
    { key: 'priority', title: 'Priority', choices: PRIORITIES },
    { key: 'status', title: 'Status', choices: BACKLOG_STATUSES },
    {
      key: 'assignee',
      title: 'Assignee',
      choices: [
        { value: '', label: 'Unassigned' },
        ...assignees.map(([login, label]) => ({ value: login, label })),
      ],
    },
    {
      key: 'ready',
      title: 'Ready',
      choices: [
        { value: 'true', label: 'Ready' },
        { value: 'false', label: 'Not ready' },
      ],
    },
    {
      key: 'blocked',
      title: 'Blocked',
      choices: [
        { value: 'true', label: 'Blocked' },
        { value: 'false', label: 'Not blocked' },
      ],
    },
  ];
}

/** Adds the assignees of `items` to `known` (`login` → `Name (login)`), in a new map. */
export function withAssignees(
  known: ReadonlyMap<string, string>,
  items: readonly Pick<BacklogItem, 'assignee'>[],
): Map<string, string> {
  const assignees = new Map(known);
  for (const item of items) {
    if (item.assignee !== null) {
      const { login, name } = item.assignee;
      assignees.set(login, name === null ? login : `${name} (${login})`);
    }
  }
  return assignees;
}
