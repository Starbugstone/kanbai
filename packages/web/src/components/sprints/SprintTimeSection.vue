<script setup lang="ts">
import type { InferResponseType } from 'hono/client';
import { computed, reactive, shallowRef, watch } from 'vue';
import { ApiError, type ApiClient } from '../../api.js';
import { useApi } from '../../composables/useApi.js';
import { useLatestRequest } from '../../composables/useLatestRequest.js';
import { useRepoNames } from '../../composables/useRepoNames.js';
import {
  formatDuration,
  formatHoursOrDash,
  parseHoursInput,
  spreadWorkedHours,
} from '../task/time.js';
import ErrorBanner from '../ui/ErrorBanner.vue';
import WarningList from '../ui/WarningList.vue';
import { repoNamer, sprintEndpoint } from './sprints.js';

type TimeReport = InferResponseType<ReturnType<typeof sprintEndpoint>['time']['$get'], 200>;
type Repo = TimeReport['groups'][number]['repo'];

/**
 * Time of a sprint (`GET /api/sprints/:number/time`), with working hours per person and per
 * repository and type. Once the sprint is
 * closed, the user types the hours each person really worked; the page spreads them over that
 * person's tasks (each task gets its hours × worked / the person's hours) and sums the shares per
 * repository and type. Those hours are never saved. An open sprint shows the hours up to now.
 */
const props = defineProps<{ number: number | null }>();

const timeApi = useApi();
const { nameOf } = useRepoNames();
const report = shallowRef<TimeReport | null>(null);
const loadError = shallowRef<ApiError | null>(null);
/** Hours worked typed per person, by lower-cased login. Kept in the page only. */
const worked = reactive(new Map<string, string>());
/** Only the read of the current sprint number applies. */
const timeReads = useLatestRequest();

async function load(number: number): Promise<void> {
  const isLatest = timeReads.begin();
  try {
    const body = await timeApi.send((api: ApiClient) =>
      sprintEndpoint(api).time.$get({ param: { number: String(number) } }),
    );
    if (!isLatest()) return;
    report.value = body;
    loadError.value = null;
  } catch (failure) {
    if (!isLatest()) return;
    report.value = null;
    loadError.value = ApiError.from(failure);
  }
}

watch(
  () => props.number,
  (number) => {
    timeReads.invalidate();
    report.value = null;
    loadError.value = null;
    worked.clear();
    if (number !== null) void load(number);
  },
  { immediate: true },
);

const closed = computed(() => report.value?.source === 'closing');
const users = computed(() => report.value?.users ?? []);

function workedText(login: string): string {
  return worked.get(login.toLowerCase()) ?? '';
}

function setWorked(login: string, text: string): void {
  worked.set(login.toLowerCase(), text);
}

function workedInvalid(login: string): boolean {
  const hours = parseHoursInput(workedText(login));
  return hours !== null && (Number.isNaN(hours) || hours < 0);
}

/** The hours worked typed and valid, by lower-cased login. */
const workedHours = computed(() => {
  const map = new Map<string, number>();
  for (const [login, text] of worked) {
    const hours = parseHoursInput(text);
    if (hours !== null && !Number.isNaN(hours) && hours >= 0) map.set(login, hours);
  }
  return map;
});

const groups = computed(() =>
  spreadWorkedHours(
    (report.value?.tasks ?? []).map((task) => ({
      repo: task.ref.repo,
      type: task.type,
      assignee: task.assignee,
      trackedHours: task.trackedHours,
    })),
    workedHours.value,
  ),
);

/** The path of a repository, with its host when two share it, like the report table. */
const repoName = computed(() => {
  const name = repoNamer(
    groups.value.map((group) => ({ ref: { repo: group.repo } })),
    nameOf,
  );
  return (repo: Repo) => name({ ref: { repo } });
});

const totals = computed(() => ({
  tracked: groups.value.reduce((sum, group) => sum + group.trackedHours, 0),
  effective: groups.value.reduce<number | null>(
    (sum, group) => (group.effectiveHours === null ? sum : (sum ?? 0) + group.effectiveHours),
    null,
  ),
}));

const numberCell = 'px-2 py-2 text-right whitespace-nowrap tabular-nums';
const headCell = 'px-2 py-2 font-semibold';
const inputClass =
  'min-h-8 w-21 rounded-control border border-border-strong bg-surface px-2 text-right text-[13px] text-text tabular-nums aria-invalid:border-danger';
</script>

<template>
  <section
    class="flex flex-col gap-3 rounded-card border border-border bg-surface p-4"
    aria-labelledby="report-time-title"
    data-testid="report-time"
  >
    <div class="flex flex-wrap items-baseline gap-2">
      <h3 id="report-time-title" class="m-0 text-[13px] font-semibold text-text">Time</h3>
      <span v-if="report" class="text-xs text-text-muted" data-testid="report-time-source">{{
        closed
          ? 'Working hours as confirmed when the sprint closed. Enter the hours each person worked to see the breakdown by repository and type. The inputs stay on this page.'
          : 'Working hours tracked up to now.'
      }}</span>
    </div>

    <ErrorBanner v-if="loadError" :error="loadError" title="The time cannot be read." />
    <WarningList
      v-if="report"
      title="Some time values are missing."
      :warnings="report.warnings"
      data-testid="report-time-warnings"
    />

    <p v-if="report === null && timeApi.loading.value" class="m-0 text-[13px] text-text-muted">
      Loading…
    </p>
    <p
      v-else-if="report !== null && users.length === 0"
      class="m-0 text-[13px] text-text-muted"
      data-testid="report-time-empty"
    >
      No time tracked in this sprint.
    </p>
    <div v-else-if="report !== null" class="flex flex-wrap items-start gap-6">
      <div class="overflow-x-auto">
        <table class="border-collapse text-[13px]" data-testid="report-time-users">
          <caption class="pb-1 text-left text-xs font-semibold text-text-secondary">
            Per person
          </caption>
          <thead>
            <tr class="border-b border-border text-left text-xs text-text-muted">
              <th scope="col" :class="headCell">User</th>
              <th scope="col" :class="[headCell, 'text-right']">Hours</th>
              <th v-if="closed" scope="col" :class="[headCell, 'text-right']">Worked</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="user in users"
              :key="user.login ?? '-'"
              class="border-b border-border last:border-b-0"
              data-testid="report-time-user"
              :data-login="user.login ?? ''"
            >
              <td class="px-2 py-2 whitespace-nowrap">
                <template v-if="user.login">@{{ user.login }}</template>
                <span v-else class="text-text-muted">Unassigned</span>
              </td>
              <td :class="numberCell">{{ formatDuration(user.trackedHours) }}</td>
              <td v-if="closed" :class="numberCell">
                <input
                  v-if="user.login"
                  :value="workedText(user.login)"
                  type="text"
                  inputmode="decimal"
                  placeholder="h"
                  :class="inputClass"
                  :aria-label="`Hours ${user.login} worked during the sprint`"
                  :aria-invalid="workedInvalid(user.login) ? 'true' : undefined"
                  data-testid="report-time-worked"
                  @input="setWorked(user.login, ($event.target as HTMLInputElement).value)"
                />
                <span v-else class="text-text-muted">-</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div class="overflow-x-auto">
        <table class="border-collapse text-[13px]" data-testid="report-time-groups">
          <caption class="pb-1 text-left text-xs font-semibold text-text-secondary">
            Per repository and type
          </caption>
          <thead>
            <tr class="border-b border-border text-left text-xs text-text-muted">
              <th scope="col" :class="headCell">Repository</th>
              <th scope="col" :class="headCell">Type</th>
              <th scope="col" :class="[headCell, 'text-right']">Hours</th>
              <th v-if="closed" scope="col" :class="[headCell, 'text-right']">Effective</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="group in groups"
              :key="group.key"
              class="border-b border-border last:border-b-0"
              data-testid="report-time-group"
            >
              <td class="px-2 py-2 whitespace-nowrap text-text-secondary">
                {{ repoName(group.repo as Repo) }}
              </td>
              <td class="px-2 py-2 whitespace-nowrap">{{ group.type ?? '-' }}</td>
              <td :class="numberCell">{{ formatDuration(group.trackedHours) }}</td>
              <td v-if="closed" :class="numberCell" data-testid="report-time-effective">
                {{ formatHoursOrDash(group.effectiveHours) }}
              </td>
            </tr>
          </tbody>
          <tfoot>
            <tr
              class="border-t border-border-strong text-xs font-semibold"
              data-testid="report-time-total"
            >
              <td class="px-2 py-2" colspan="2">Total</td>
              <td :class="numberCell">{{ formatDuration(totals.tracked) }}</td>
              <td v-if="closed" :class="numberCell">{{ formatHoursOrDash(totals.effective) }}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  </section>
</template>
