import type { InferResponseType } from 'hono/client';
import type { LocationQuery } from 'vue-router';
import type { ApiClient } from '../../api.js';
import {
  emptyFilters,
  filtersFromQuery,
  filtersToQuery,
  type BacklogFilters,
  type Status,
} from '../backlog/backlog.js';

type ActiveSprintBody = InferResponseType<ApiClient['api']['sprints']['active']['$get'], 200>;

/** `GET /api/sprints/active`: the active sprint (null when none), its tasks and warnings. */
export type ActiveSprint = ActiveSprintBody;
/** A task of the active sprint: a backlog item plus whether it was planned. */
export type KanbanItem = ActiveSprintBody['tasks'][number];
/** Multiple open sprints, or milestones of the active sprint that disagree. */
export type SprintWarning = ActiveSprintBody['sprintWarnings'][number];

export type ColumnKey = 'todo' | 'in-progress' | 'done';

/** The three columns. Abandoned tasks are closed, so they go to Done with an Abandoned badge. */
export const COLUMNS: readonly { key: ColumnKey; title: string }[] = [
  { key: 'todo', title: 'To do' },
  { key: 'in-progress', title: 'In progress' },
  { key: 'done', title: 'Done' },
];

export function columnOf(status: Status): ColumnKey {
  return status === 'abandoned' ? 'done' : status;
}

/** The items of each column, in the order given (the backlog order). */
export function byColumn(items: readonly KanbanItem[]): Record<ColumnKey, KanbanItem[]> {
  const columns: Record<ColumnKey, KanbanItem[]> = { todo: [], 'in-progress': [], done: [] };
  for (const item of items) columns[columnOf(item.status)].push(item);
  return columns;
}

/** The filters the Kanban offers: repository, type, assignee. Its columns are the statuses. */
export const KANBAN_FILTER_KEYS = ['repo', 'type', 'assignee'] as const;

/** The Kanban filters of a URL query. Other backlog filters, a status among them, are dropped. */
export function kanbanFiltersFromQuery(query: LocationQuery): BacklogFilters {
  const read = filtersFromQuery(query);
  const filters = emptyFilters();
  for (const key of KANBAN_FILTER_KEYS) filters[key] = read[key];
  return filters;
}

/** The URL query of the Kanban filters, without the empty ones. */
export function kanbanFiltersToQuery(filters: BacklogFilters): Record<string, string[]> {
  const kept = emptyFilters();
  for (const key of KANBAN_FILTER_KEYS) kept[key] = [...filters[key]];
  return filtersToQuery(kept);
}
