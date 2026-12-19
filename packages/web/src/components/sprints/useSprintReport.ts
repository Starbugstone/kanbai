import { computed, onMounted, ref, shallowRef } from 'vue';
import { useRoute } from 'vue-router';
import { ApiError } from '../../api.js';
import { useApi } from '../../composables/useApi.js';
import { useLatestRequest } from '../../composables/useLatestRequest.js';
import { useQueryState } from '../../composables/useQueryState.js';
import { repoHostPath } from '../repositories/repositories.js';
import {
  reportFiltersFromQuery,
  reportFiltersToQuery,
  sprintEndpoint,
  sprintNumberOf,
  type ReportBody,
  type ReportFilters,
  type Sprint,
  type SprintListBody,
} from './sprints.js';

/**
 * State of the screens of one sprint (`/reports/:number`, `/reports/:number/report`): the meeting
 * report of the sprint and the sprint list, for the repositories of the sprint. With `filtered`
 * (the sprint screen), the report takes the filters of the URL query and is read again when they
 * change; without (the meeting report), it is always whole.
 */
export function useSprintReport({ filtered = true }: { filtered?: boolean } = {}) {
  const route = useRoute();
  const reportApi = useApi();
  const listApi = useApi();

  const number = computed(() => sprintNumberOf(route.params['number']));
  const report = shallowRef<ReportBody | null>(null);
  const list = shallowRef<SprintListBody | null>(null);
  /** Why the latest report read failed. A stale request never sets it. */
  const loadError = shallowRef<ApiError | null>(null);
  /** Types and assignees seen in the sprint, so that filtering on one keeps the others. */
  const knownTypes = ref<readonly string[]>([]);
  const knownAssignees = ref<readonly string[]>([]);

  const filters = useQueryState<ReportFilters>({
    read: (query) => (filtered ? reportFiltersFromQuery(query) : {}),
    write: reportFiltersToQuery,
    // Without filters, the report does not follow the URL query.
    onChange: filtered ? () => void loadReport() : undefined,
  });

  const sprint = computed<Sprint | null>(
    () => list.value?.sprints.find((candidate) => candidate.number === number.value) ?? null,
  );
  const repos = computed(() => (sprint.value?.repos ?? []).map(({ repo }) => repoHostPath(repo)));

  /** A newer read (filters changed meanwhile) wins. */
  const reportReads = useLatestRequest();

  async function loadReport(): Promise<void> {
    const isLatest = reportReads.begin();
    const current = number.value;
    if (current === null) {
      // The route takes digits only; a number too large to be exact cannot name a sprint.
      loadError.value = new ApiError(0, 'invalid-sprint', 'This sprint number is too large.');
      return;
    }
    let body: ReportBody;
    try {
      body = await reportApi.send((api) =>
        sprintEndpoint(api).report.$get({
          param: { number: String(current) },
          query: reportFiltersToQuery(filters.value),
        }),
      );
    } catch (error) {
      if (isLatest()) {
        loadError.value = ApiError.from(error);
        report.value = null;
      }
      return;
    }
    if (!isLatest()) return;
    loadError.value = null;
    report.value = body;
    knownTypes.value = merge(
      knownTypes.value,
      body.rows.map((row) => row.type),
    );
    knownAssignees.value = merge(
      knownAssignees.value,
      body.rows.map((row) => row.assignee),
    );
  }

  async function loadList(): Promise<void> {
    const body = await listApi.call((api) => api.api.sprints.$get({ query: {} }));
    if (body !== undefined) list.value = body;
  }

  onMounted(() => {
    void loadList();
    void loadReport();
  });

  return {
    number,
    report,
    sprint,
    repos,
    filters,
    knownTypes,
    knownAssignees,
    loadError,
    loading: reportApi.loading,
  };
}

function merge(known: readonly string[], values: readonly (string | null)[]): readonly string[] {
  const next = new Set(known);
  for (const value of values) if (value !== null) next.add(value);
  return [...next].sort((a, b) => a.localeCompare(b));
}
