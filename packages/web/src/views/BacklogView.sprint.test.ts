import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h } from 'vue';
import { createMemoryHistory } from 'vue-router';
import { provideUnsavedChanges } from '../composables/useUnsavedChanges.js';
import { createAppRouter } from '../router.js';
import { fakeApi, type FakeRoutes } from '../testing/fake-api.js';
import BacklogView from './BacklogView.vue';

const API = { forge: 'github', host: 'github.com', path: 'acme/api' } as const;
const RULES = {
  version: 1,
  types: {
    bugfix: { storyPoints: 'required' },
    documentation: { storyPoints: 'optional' },
  },
};
const REPOS = { repos: [{ repo: API, rules: { status: 'ok', rules: RULES } }] };

function task(number: number, overrides: Record<string, unknown> = {}) {
  return {
    ref: `acme/api#${String(number)}`,
    repo: API,
    number,
    title: `Task ${String(number)}`,
    url: `https://github.com/acme/api/issues/${String(number)}`,
    createdAt: '2026-11-01T09:00:00Z',
    updatedAt: '2026-11-03T10:00:00Z',
    status: 'todo',
    blocked: false,
    paused: false,
    type: 'bugfix',
    priority: 'normal',
    estimate: 3,
    assignee: null,
    milestone: null,
    nextSprintTeams: [],
    nextSprint: false,
    missingStoryPoints: false,
    ready: true,
    readyReasons: [],
    anomalies: [],
    ...overrides,
  };
}

const ITEMS = [
  task(12, { title: 'Fix the login', estimate: 5 }),
  task(13, {
    title: 'Waiting for the vendor',
    ready: false,
    readyReasons: [{ code: 'blocked', message: 'The task is blocked.' }],
    blocked: true,
  }),
  // Ready, but its type requires story points and it has none.
  task(14, { title: 'No estimate', estimate: null, missingStoryPoints: true }),
  task(15, { title: 'Write the docs', type: 'documentation', estimate: null }),
];

const CAPACITY = {
  sprints: [
    { sprint: 4, closedOn: '2026-11-16', plannedDoneSp: 8, notPlannedDoneSp: 2 },
    { sprint: 3, closedOn: '2026-11-02', plannedDoneSp: 6, notPlannedDoneSp: 0 },
  ],
  warnings: [],
};

interface Selection {
  repo: { host: string; path: string };
  number: number;
  plannedSp: number | null;
}

type Violation = { code: string; message: string };

/** A preview answer computed from the request, as the server would for these rules. */
function previewOf(
  selections: Selection[],
  options: { violations?: (s: Selection) => Violation[]; warnings?: unknown[] } = {},
) {
  const checks = selections.map((selection) => {
    const item = ITEMS.find((candidate) => candidate.number === selection.number);
    const violations = options.violations?.(selection) ?? [];
    return {
      ref: { repo: API, number: selection.number },
      plannedSp: selection.plannedSp,
      task: item ?? null,
      violations,
    };
  });
  const total = selections.reduce((sum, selection) => sum + (selection.plannedSp ?? 0), 0);
  return {
    sprint: 5,
    selections: checks,
    totalPlannedSp: total,
    capacity: CAPACITY,
    warnings: options.warnings ?? [],
    errors: [],
    canStart: checks.every((check) => check.violations.length === 0),
  };
}

interface Options {
  sprints?: unknown[];
  /** Number of the active sprint, as the server names it. */
  activeSprint?: number;
  preview?: (selections: Selection[]) => unknown;
  routes?: FakeRoutes;
  /** Address the backlog opens at; planning by default. */
  path?: string;
  /** Backlog items, `ITEMS` by default. */
  items?: unknown[];
}

async function mountView(options: Options = {}) {
  const previews: Selection[][] = [];
  const starts: unknown[] = [];
  const api = fakeApi({
    'GET /api/sprints': () =>
      Response.json({
        sprints: options.sprints ?? [],
        activeSprint: options.activeSprint ?? null,
        warnings: [],
        repoWarnings: [],
      }),
    'GET /api/repos': () => Response.json(REPOS),
    'GET /api/capacity': () => Response.json(CAPACITY),
    'GET /api/backlog': () => Response.json({ items: options.items ?? ITEMS, warnings: [] }),
    'POST /api/sprints/preview': async (request) => {
      const body = (await request.json()) as { selections: Selection[] };
      previews.push(body.selections);
      return Response.json((options.preview ?? previewOf)(body.selections));
    },
    'POST /api/sprints': async (request) => {
      starts.push(await request.json());
      return Response.json(
        {
          sprint: 5,
          totalPlannedSp: 5,
          repos: [
            {
              repo: API,
              selected: [12],
              milestoneCreated: true,
              assigned: [12],
              commented: [12],
              complete: true,
            },
          ],
          warnings: [],
        },
        { status: 201 },
      );
    },
    ...options.routes,
  });
  currentApi = api;
  const router = createAppRouter(createMemoryHistory());
  await router.push(options.path ?? '/backlog?plan=1');
  const WithUnsavedChanges = defineComponent({
    setup() {
      provideUnsavedChanges();
      return () => h(BacklogView);
    },
  });
  const wrapper = mount(WithUnsavedChanges, {
    global: { plugins: [router], provide: api.provide },
    attachTo: document.body,
  });
  await settle(wrapper);
  return { wrapper, api, router, previews, starts };
}

type Wrapper = Awaited<ReturnType<typeof mountView>>['wrapper'];

/** The fake API of the mounted view. */
let currentApi: ReturnType<typeof fakeApi> | undefined;

/**
 * Waits until the screen has no read, preview or start on its way (`aria-busy`), without any
 * clock: the preview timers are fake and run here, and requests are awaited through the fake
 * API. A route that holds its answer keeps the screen busy, so `settle` waits for it.
 */
async function settle(wrapper: VueWrapper) {
  const busy = () =>
    wrapper.find('[data-testid="view-backlog"]').attributes('aria-busy') === 'true';
  for (let round = 0; round < 100; round += 1) {
    await flushPromises();
    if (vi.getTimerCount() > 0) {
      vi.runOnlyPendingTimers();
    } else if (!busy()) {
      return;
    } else if (currentApi !== undefined && currentApi.pending() > 0) {
      await currentApi.nextAnswer();
    } else {
      throw new Error('Busy with no timer and no request on its way.');
    }
  }
  throw new Error('Still busy after 100 rounds.');
}

/** Runs the preview timer, so that its request reaches the route, without waiting for the answer. */
async function sendPreview() {
  await flushPromises();
  vi.runOnlyPendingTimers();
  await flushPromises();
}

/** A promise released by the test, created before the request that waits for it. */
function gate() {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { opened, open };
}

const candidate = (wrapper: Wrapper, ref: string) =>
  wrapper.get(`[data-testid="backlog-row"][data-ref="${ref}"]`);
const checkbox = (wrapper: Wrapper, ref: string) =>
  candidate(wrapper, ref).get<HTMLInputElement>('[data-testid="row-select"]');
const selected = (wrapper: Wrapper, ref: string) =>
  wrapper.get(`[data-testid="selected-task"][data-ref="${ref}"]`);
const startButton = (wrapper: Wrapper) => wrapper.get('[data-testid="start-sprint"]');
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');

/** Ticks a task, then waits for its preview unless told not to (a preview kept pending). */
async function select(wrapper: Wrapper, ref: string, wait = true) {
  await checkbox(wrapper, ref).setValue(true);
  if (wait) await settle(wrapper);
  else await sendPreview();
}

/** Types in a planned SP field, then waits for the preview after the typing delay. */
async function typePlanned(wrapper: Wrapper, ref: string, value: string) {
  await selected(wrapper, ref).get('[data-testid="planned-input"]').setValue(value);
  await settle(wrapper);
}

const refusal = (status: number, code: string, message: string, details: unknown = {}) =>
  Response.json({ error: { code, message, details } }, { status });

describe('BacklogView sprint planning', () => {
  beforeEach(() => {
    // The preview timers (the typing delay) run in `settle` and `sendPreview`, never on a clock.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });

  afterEach(() => {
    vi.useRealTimers();
    currentApi = undefined;
    document.body.innerHTML = '';
  });

  it('disables the checkbox of tasks that are not Ready, with the blockers in the tooltip', async () => {
    const { wrapper } = await mountView();

    expect(
      wrapper.findAll('[data-testid="backlog-row"]').map((row) => row.attributes('data-ref')),
    ).toEqual(['acme/api#12', 'acme/api#13', 'acme/api#14', 'acme/api#15']);
    expect(checkbox(wrapper, 'acme/api#12').element.disabled).toBe(false);
    expect(checkbox(wrapper, 'acme/api#15').element.disabled).toBe(false);

    const notReady = candidate(wrapper, 'acme/api#13');
    expect(checkbox(wrapper, 'acme/api#13').element.disabled).toBe(true);
    expect(notReady.get('[data-testid="row-select-label"]').attributes('title')).toBe(
      'The task is blocked.',
    );
    expect(notReady.get('[data-testid="row-blockers"]').text()).toBe('The task is blocked.');
    // The reason is told on the row too, not only on hover.
    expect(notReady.get('[data-testid="row-select-reason"]').text()).toBe('Not ready');
    expect(
      candidate(wrapper, 'acme/api#12').find('[data-testid="row-select-reason"]').exists(),
    ).toBe(false);
    expect(notReady.get('[data-testid="row-select"]').attributes('aria-describedby')).toBe(
      notReady.get('[data-testid="row-blockers"]').attributes('id'),
    );
  });

  it("disables the checkbox of a task still in another team's open sprint", async () => {
    const { wrapper } = await mountView({
      routes: {
        'GET /api/backlog': () =>
          Response.json({
            items: [
              task(12, { title: 'Fix the login', estimate: 5, otherSprint: null }),
              task(16, { title: 'Busy elsewhere', estimate: 2, otherSprint: 'Sprint 3 · web' }),
            ],
            warnings: [],
          }),
      },
    });

    expect(checkbox(wrapper, 'acme/api#12').element.disabled).toBe(false);
    expect(checkbox(wrapper, 'acme/api#16').element.disabled).toBe(true);
    expect(
      candidate(wrapper, 'acme/api#16').get('[data-testid="row-select-label"]').attributes('title'),
    ).toBe('The task is in Sprint 3 · web, a sprint of another team that is still open.');
  });

  it('disables the checkbox of a task whose type requires story points and has none', async () => {
    const { wrapper } = await mountView();

    expect(checkbox(wrapper, 'acme/api#14').element.disabled).toBe(true);
    expect(
      candidate(wrapper, 'acme/api#14').get('[data-testid="row-select-label"]').attributes('title'),
    ).toBe('The task has no estimate, and its type requires story points.');
    // Ready, yet it cannot be planned: the row says so, not "Not ready".
    expect(candidate(wrapper, 'acme/api#14').get('[data-testid="row-select-reason"]').text()).toBe(
      'Cannot be planned',
    );
    // Optional story points: selectable without an estimate.
    expect(checkbox(wrapper, 'acme/api#15').element.disabled).toBe(false);
  });

  it('links each title to its task in a new tab, keeping the selection', async () => {
    const { wrapper, router } = await mountView();
    await select(wrapper, 'acme/api#12');

    const title = candidate(wrapper, 'acme/api#15').get('[data-testid="row-title"]');
    expect(title.text()).toBe('Write the docs');
    expect(title.attributes('href')).toBe('/tasks/acme/api%2315');
    expect(title.attributes('target')).toBe('_blank');
    const chosen = selected(wrapper, 'acme/api#12').get('[data-testid="selected-title"]');
    expect(chosen.text()).toBe('Fix the login');
    expect(chosen.attributes('href')).toBe('/tasks/acme/api%2312');
    expect(chosen.attributes('target')).toBe('_blank');

    // Following a link neither leaves the screen nor ticks the task of the row.
    await title.trigger('click');
    await chosen.trigger('click');
    await settle(wrapper);
    expect(router.currentRoute.value.fullPath).toBe('/backlog?plan=1');
    expect(checkbox(wrapper, 'acme/api#15').element.checked).toBe(false);
    expect(wrapper.findAll('[data-testid="selected-task"]')).toHaveLength(1);
  });

  it('offers the backlog filters, Ready included, and sends them', async () => {
    const urls: URL[] = [];
    const { wrapper } = await mountView({
      routes: {
        'GET /api/backlog': (request) => {
          urls.push(new URL(request.url));
          return Response.json({ items: ITEMS, warnings: [] });
        },
      },
    });

    const titles = wrapper
      .findAll('[data-testid^="filter-toggle-"]')
      .map((toggle) => toggle.attributes('data-testid'));
    expect(titles).toContain('filter-toggle-ready');
    await wrapper.get('[data-testid="filter-option-ready"][data-value="true"]').setValue(true);
    await settle(wrapper);

    expect(urls.at(-1)?.searchParams.getAll('ready')).toEqual(['true']);
  });

  it('prefills the planned SP with the estimate and previews the selection', async () => {
    const { wrapper, previews } = await mountView();

    await select(wrapper, 'acme/api#12');
    await select(wrapper, 'acme/api#15');

    const login = selected(wrapper, 'acme/api#12');
    expect(login.get<HTMLInputElement>('[data-testid="planned-input"]').element.value).toBe('5');
    expect(login.get('[data-testid="selected-estimate"]').text()).toBe('5');
    expect(
      selected(wrapper, 'acme/api#15').get<HTMLInputElement>('[data-testid="planned-input"]')
        .element.value,
    ).toBe('');
    expect(previews.at(-1)).toEqual([
      { repo: { host: 'github.com', path: 'acme/api' }, number: 12, plannedSp: 5 },
      { repo: { host: 'github.com', path: 'acme/api' }, number: 15, plannedSp: null },
    ]);
    expect(wrapper.get('[data-testid="planned-total"]').text()).toContain('5 SP');
    expect(wrapper.get('[data-testid="selection-panel"] h2').text()).toBe('Sprint 5');
    expect(startButton(wrapper).attributes('disabled')).toBeUndefined();

    await typePlanned(wrapper, 'acme/api#12', '3');
    expect(previews.at(-1)?.[0]?.plannedSp).toBe(3);
    expect(wrapper.get('[data-testid="planned-total"]').text()).toContain('3 SP');
  });

  it('rounds the local planned SP total canonically when summing decimal values', async () => {
    const items = [
      task(12, { title: 'Fix the login', estimate: 1 }),
      task(15, { title: 'Write the docs', type: 'documentation', estimate: null }),
      task(16, { title: 'Add examples', type: 'documentation', estimate: null }),
    ];
    const { wrapper } = await mountView({ items });

    await select(wrapper, 'acme/api#12');
    await select(wrapper, 'acme/api#15');
    await select(wrapper, 'acme/api#16');

    // Keeping one entry invalid forces the panel to show the local sum instead of the preview.
    await typePlanned(wrapper, 'acme/api#16', 'abc');
    await typePlanned(wrapper, 'acme/api#12', '0.1');
    await typePlanned(wrapper, 'acme/api#15', '0.2');
    expect(wrapper.get('[data-testid="planned-total"]').text()).toBe('Total planned0.3 SP');

    // `0.1234565` distinguishes `toFixed(6)` (`0.123456`) from `Math.round(x * 1e6) / 1e6` (`0.123457`).
    await typePlanned(wrapper, 'acme/api#12', '0.1234565');
    await typePlanned(wrapper, 'acme/api#15', '');
    expect(wrapper.get('[data-testid="planned-total"]').text()).toBe('Total planned0.123456 SP');
  });

  it('selects the tasks queued for the next sprint that can be selected', async () => {
    const items = ITEMS.map((item) =>
      item.number === 12 || item.number === 14 ? { ...item, nextSprint: true } : item,
    );
    const { wrapper, previews, router } = await mountView({ items });

    expect(checkbox(wrapper, 'acme/api#12').element.checked).toBe(true);
    expect(candidate(wrapper, 'acme/api#12').find('[data-testid="row-next-sprint"]').exists()).toBe(
      true,
    );
    // #14 has no estimate and its type requires story points: queued, but not selected.
    expect(checkbox(wrapper, 'acme/api#14').element.checked).toBe(false);
    expect(previews.at(-1)).toEqual([
      { repo: { host: 'github.com', path: 'acme/api' }, number: 12, plannedSp: 5 },
    ]);

    // The preselection alone is no change to keep: leaving asks nothing.
    await router.push('/backlog');
    await settle(wrapper);
    expect(dialog()).toBeNull();
    expect(router.currentRoute.value.fullPath).toBe('/backlog');
  });

  it('preselects only once: a queued task unchecked stays unchecked when the filters change', async () => {
    const items = ITEMS.map((item) => (item.number === 12 ? { ...item, nextSprint: true } : item));
    const { wrapper, router } = await mountView({ items });
    expect(checkbox(wrapper, 'acme/api#12').element.checked).toBe(true);

    await checkbox(wrapper, 'acme/api#12').setValue(false);
    await settle(wrapper);
    await router.replace({ query: { ready: 'true', plan: '1' } });
    await settle(wrapper);

    expect(checkbox(wrapper, 'acme/api#12').element.checked).toBe(false);
    expect(wrapper.find('[data-testid="selected-task"]').exists()).toBe(false);
  });

  it('shows the capacity history with Not planned Done SP apart', async () => {
    const { wrapper } = await mountView();

    const rows = wrapper.findAll('[data-testid="capacity-sprint"]');
    expect(rows.map((row) => row.findAll('td').map((cell) => cell.text()))).toEqual([
      ['Sprint 4', '2026-11-16', '8', '2'],
      ['Sprint 3', '2026-11-02', '6', '0'],
    ]);
    expect(wrapper.get('[data-testid="capacity-average"]').text()).toContain('7 SP');
  });

  it('shows the violations of the preview inline and keeps Start disabled', async () => {
    const { wrapper } = await mountView({
      preview: (selections) =>
        previewOf(selections, {
          violations: (selection) =>
            selection.plannedSp !== null && selection.plannedSp > 5
              ? [{ code: 'planned-above-estimate', message: 'Planned SP above the estimate (5).' }]
              : [],
        }),
    });

    await select(wrapper, 'acme/api#12');
    await typePlanned(wrapper, 'acme/api#12', '8');

    expect(
      selected(wrapper, 'acme/api#12')
        .findAll('[data-testid="violation"]')
        .map((v) => v.text()),
    ).toEqual(['Planned SP above the estimate (5).']);
    expect(startButton(wrapper).attributes('disabled')).toBeDefined();

    await typePlanned(wrapper, 'acme/api#12', 'abc');
    expect(selected(wrapper, 'acme/api#12').get('[data-testid="violation"]').text()).toBe(
      'Enter a number of story points.',
    );
    expect(startButton(wrapper).attributes('disabled')).toBeDefined();

    await typePlanned(wrapper, 'acme/api#12', '4');
    expect(selected(wrapper, 'acme/api#12').find('[data-testid="violation"]').exists()).toBe(false);
    expect(startButton(wrapper).attributes('disabled')).toBeUndefined();
  });

  it('keeps Start disabled while previewing', async () => {
    const answer = gate();
    const { wrapper } = await mountView({
      routes: {
        'POST /api/sprints/preview': async (request) => {
          const body = (await request.json()) as { selections: Selection[] };
          await answer.opened;
          return Response.json(previewOf(body.selections));
        },
      },
    });

    await select(wrapper, 'acme/api#12', false);
    expect(wrapper.find('[data-testid="checking"]').exists()).toBe(true);
    expect(startButton(wrapper).attributes('disabled')).toBeDefined();

    answer.open();
    await settle(wrapper);
    expect(wrapper.find('[data-testid="checking"]').exists()).toBe(false);
    expect(startButton(wrapper).attributes('disabled')).toBeUndefined();
  });

  it('stays on the result when a repository without task did not get the milestone', async () => {
    const web = { forge: 'github', host: 'github.com', path: 'acme/web' } as const;
    const docs = { forge: 'github', host: 'github.com', path: 'acme/docs' } as const;
    let started = false;
    const { wrapper, router } = await mountView({
      routes: {
        'GET /api/backlog': () =>
          Response.json({
            items: [task(12, { nextSprint: !started, milestone: started ? 'Sprint 5' : null })],
            warnings: [],
          }),
        'POST /api/sprints': () => {
          started = true;
          return Response.json(
            {
              sprint: 5,
              team: null,
              totalPlannedSp: 5,
              repos: [
                {
                  repo: API,
                  selected: [12],
                  milestoneCreated: true,
                  assigned: [12],
                  commented: [12],
                  complete: true,
                },
                {
                  repo: web,
                  selected: [],
                  milestoneCreated: true,
                  assigned: [],
                  commented: [],
                  complete: true,
                },
                {
                  repo: docs,
                  selected: [],
                  milestoneCreated: false,
                  assigned: [],
                  commented: [],
                  complete: false,
                },
              ],
              warnings: [
                {
                  repo: docs,
                  code: 'sprint-milestone-not-created',
                  message: 'The Sprint 5 milestone could not be created in github.com/acme/docs.',
                },
              ],
            },
            { status: 201 },
          );
        },
      },
    });

    expect(checkbox(wrapper, 'acme/api#12').element.checked).toBe(true);
    await startButton(wrapper).trigger('click');
    await settle(wrapper);

    const result = wrapper.get('[data-testid="sprint-started"]').text();
    expect(result).toContain('5 SP planned, in 1 repository.');
    expect(result).toContain('github.com/acme/api: 1 task attached, milestone created');
    expect(result).toContain('github.com/acme/web: milestone created');
    expect(result).toContain('github.com/acme/docs: milestone not created');
    expect(
      wrapper
        .get('[data-testid="sprint-started-warnings"] [data-code="sprint-milestone-not-created"]')
        .text(),
    ).toContain('could not be created in github.com/acme/docs');
    expect(router.currentRoute.value.fullPath).toBe('/backlog');
    // The task started is in the active sprint now: hidden until shown.
    expect(wrapper.find('[data-testid="backlog-row"]').exists()).toBe(false);
    expect(wrapper.get('[data-testid="backlog-count"]').text()).toBe(
      '0 tasks · 1 in Sprint 5 hidden',
    );
    await wrapper.get('[data-testid="backlog-empty-show-sprint"]').trigger('click');
    await settle(wrapper);
    const row = candidate(wrapper, 'acme/api#12');
    expect(row.get('[data-testid="row-sprint"]').text()).toBe('Sprint 5');
    expect(row.find('[data-testid="row-next-sprint"]').exists()).toBe(false);
  });

  it('tells what a resumed start wrote in each repository', async () => {
    const web = { forge: 'github', host: 'github.com', path: 'acme/web' } as const;
    const { wrapper } = await mountView({
      routes: {
        'POST /api/sprints': () =>
          Response.json(
            {
              sprint: 5,
              team: null,
              totalPlannedSp: 5,
              repos: [
                // Attached before the interruption: only its start comment was left to post.
                {
                  repo: API,
                  selected: [12],
                  milestoneCreated: false,
                  assigned: [],
                  commented: [12],
                  complete: true,
                },
                {
                  repo: web,
                  selected: [],
                  milestoneCreated: false,
                  assigned: [],
                  commented: [],
                  complete: true,
                },
              ],
              warnings: [],
            },
            { status: 201 },
          ),
      },
    });

    await select(wrapper, 'acme/api#12');
    await startButton(wrapper).trigger('click');
    await settle(wrapper);

    const result = wrapper.get('[data-testid="sprint-started"]').text();
    expect(result).toContain('5 SP planned, in 1 repository.');
    expect(result).toContain('github.com/acme/api: 0 tasks attached');
    expect(result).toContain('github.com/acme/web: already up to date');
  });

  it('starts without a dialog when the preview has no warning', async () => {
    const { wrapper, starts, router } = await mountView();

    await select(wrapper, 'acme/api#12');
    await startButton(wrapper).trigger('click');
    await settle(wrapper);

    expect(dialog()).toBeNull();
    expect(starts).toEqual([
      {
        selections: [{ repo: { host: 'github.com', path: 'acme/api' }, number: 12, plannedSp: 5 }],
      },
    ]);
    expect(wrapper.get('[data-testid="sprint-started"]').text()).toContain('Sprint 5 started');
    expect(wrapper.get('[data-testid="sprint-started-link"]').attributes('href')).toBe('/kanban');
    expect(router.currentRoute.value.path).toBe('/kanban');
  });

  it('asks to confirm the warnings, then sends the confirmations', async () => {
    const warnings = [
      {
        code: 'tasks-without-story-points',
        tasks: [{ repo: API, number: 15 }],
        message: '1 selected task has no planned story points.',
      },
      {
        code: 'capacity-deviation',
        plannedSp: 5,
        averageSp: 7,
        deviation: 0.29,
        sprints: [4, 3],
        message: '5 SP planned, 29 % away from the average capacity of 7 SP.',
      },
    ];
    const { wrapper, starts } = await mountView({
      preview: (selections) => previewOf(selections, { warnings }),
    });

    await select(wrapper, 'acme/api#12');
    await select(wrapper, 'acme/api#15');
    expect(wrapper.get('[data-testid="capacity-warning"]').text()).toContain('29 % away');
    expect(
      wrapper.get('[data-testid="start-warning"][data-code="tasks-without-story-points"]').text(),
    ).toContain('no planned story points');

    await startButton(wrapper).trigger('click');
    await settle(wrapper);
    const listed = [...(dialog()?.querySelectorAll('[data-testid="confirm-warning"]') ?? [])];
    expect(listed.map((item) => item.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
      '1 selected task has no planned story points. (acme/api#15)',
      '5 SP planned, 29 % away from the average capacity of 7 SP.',
    ]);

    // Cancelling sends nothing.
    dialog()?.querySelector<HTMLElement>('[data-testid="confirm-start-cancel"]')?.click();
    await settle(wrapper);
    expect(starts).toEqual([]);

    await startButton(wrapper).trigger('click');
    await settle(wrapper);
    dialog()?.querySelector<HTMLElement>('[data-testid="confirm-start"]')?.click();
    await settle(wrapper);

    expect(starts).toEqual([
      {
        selections: [
          { repo: { host: 'github.com', path: 'acme/api' }, number: 12, plannedSp: 5 },
          { repo: { host: 'github.com', path: 'acme/api' }, number: 15, plannedSp: null },
        ],
        confirmations: ['tasks-without-story-points', 'capacity-deviation'],
      },
    ]);
    expect(dialog()).toBeNull();
    expect(wrapper.find('[data-testid="sprint-started"]').exists()).toBe(true);
  });

  it('asks again when the server names warnings the preview did not have', async () => {
    const starts: unknown[] = [];
    const deviation = {
      code: 'capacity-deviation',
      plannedSp: 5,
      averageSp: 7,
      deviation: 0.29,
      sprints: [4, 3],
      message: '5 SP planned, 29 % away from the average capacity of 7 SP.',
    };
    const { wrapper } = await mountView({
      routes: {
        'POST /api/sprints': async (request) => {
          const body = (await request.json()) as { confirmations?: unknown };
          starts.push(body);
          if (body.confirmations === undefined) {
            return refusal(409, 'confirmation-required', 'Confirm the warnings to start.', {
              warnings: [deviation],
            });
          }
          return Response.json(
            { sprint: 5, totalPlannedSp: 5, repos: [], warnings: [] },
            { status: 201 },
          );
        },
      },
    });

    await select(wrapper, 'acme/api#12');
    await startButton(wrapper).trigger('click');
    await settle(wrapper);

    expect(dialog()?.querySelector('[data-testid="confirm-warning"]')?.textContent).toContain(
      '29 % away',
    );
    dialog()?.querySelector<HTMLElement>('[data-testid="confirm-start"]')?.click();
    await settle(wrapper);

    expect(starts.at(-1)).toMatchObject({ confirmations: ['capacity-deviation'] });
    expect(wrapper.find('[data-testid="sprint-started"]').exists()).toBe(true);
  });

  it('shows the error when the warnings the server names cannot be read', async () => {
    const { wrapper } = await mountView({
      routes: {
        'POST /api/sprints': () =>
          refusal(409, 'confirmation-required', 'Confirm the warnings to start.', {
            // `tasks` is missing: the warning cannot be shown with its tasks.
            warnings: [{ code: 'tasks-without-story-points', message: 'No planned SP.' }],
          }),
      },
    });

    await select(wrapper, 'acme/api#12');
    await startButton(wrapper).trigger('click');
    await settle(wrapper);

    expect(dialog()).toBeNull();
    expect(wrapper.text()).toContain('The sprint was not started.');
    expect(wrapper.text()).toContain('Confirm the warnings to start.');
  });

  it('sends the warnings already confirmed again with the ones the server adds', async () => {
    const withoutSp = {
      code: 'tasks-without-story-points',
      tasks: [{ repo: API, number: 15 }],
      message: '1 selected task has no planned story points.',
    };
    const deviation = {
      code: 'capacity-deviation',
      plannedSp: 0,
      averageSp: 7,
      deviation: 1,
      sprints: [4, 3],
      message: '0 SP planned, 100 % away from the average capacity of 7 SP.',
    };
    const starts: { confirmations?: string[] }[] = [];
    const { wrapper } = await mountView({
      preview: (selections) => previewOf(selections, { warnings: [withoutSp] }),
      routes: {
        'POST /api/sprints': async (request) => {
          const body = (await request.json()) as { confirmations?: string[] };
          starts.push(body);
          const confirmed = body.confirmations ?? [];
          const missing = [withoutSp, deviation].filter(
            (warning) => !confirmed.includes(warning.code),
          );
          if (missing.length > 0) {
            return refusal(409, 'confirmation-required', 'Confirm the warnings to start.', {
              warnings: missing,
            });
          }
          return Response.json(
            { sprint: 5, totalPlannedSp: 0, repos: [], warnings: [] },
            { status: 201 },
          );
        },
      },
    });

    await select(wrapper, 'acme/api#15');
    await startButton(wrapper).trigger('click');
    await settle(wrapper);
    dialog()?.querySelector<HTMLElement>('[data-testid="confirm-start"]')?.click();
    await settle(wrapper);

    const listed = [...(dialog()?.querySelectorAll('[data-testid="confirm-warning"]') ?? [])];
    expect(listed.map((item) => item.getAttribute('data-code'))).toEqual([
      'tasks-without-story-points',
      'capacity-deviation',
    ]);
    dialog()?.querySelector<HTMLElement>('[data-testid="confirm-start"]')?.click();
    await settle(wrapper);

    expect(starts.map((body) => body.confirmations)).toEqual([
      ['tasks-without-story-points'],
      ['tasks-without-story-points', 'capacity-deviation'],
    ]);
    expect(wrapper.find('[data-testid="sprint-started"]').exists()).toBe(true);
  });

  it('offers to finish a start that stopped half way', async () => {
    const starts: unknown[] = [];
    const previewBodies: unknown[] = [];
    const { wrapper, previews } = await mountView({
      routes: {
        'POST /api/sprints/preview': async (request) => {
          const body = (await request.json()) as { selections: Selection[]; resume?: number };
          previews.push(body.selections);
          previewBodies.push(body);
          return Response.json(previewOf(body.selections));
        },
        'POST /api/sprints': async (request) => {
          const body = (await request.json()) as { resume?: number };
          starts.push(body);
          if (body.resume === undefined) {
            return refusal(502, 'sprint-start-incomplete', 'Sprint 5 was only partly started.', {
              sprint: 5,
              progress: [],
            });
          }
          return Response.json(
            { sprint: 5, totalPlannedSp: 5, repos: [], warnings: [] },
            { status: 201 },
          );
        },
      },
    });

    await select(wrapper, 'acme/api#12');
    await startButton(wrapper).trigger('click');
    await settle(wrapper);
    expect(wrapper.get('[role="alert"][data-code="sprint-start-incomplete"]').text()).toContain(
      'only partly started',
    );

    // The next previews continue sprint 5, even with another selection.
    await select(wrapper, 'acme/api#15');
    expect(previews.at(-1)).toHaveLength(2);
    expect(previewBodies.at(-1)).toMatchObject({ resume: 5 });
    expect(wrapper.find('[data-testid="selection-panel"]').exists()).toBe(true);

    await wrapper.get('[data-testid="resume-start"]').trigger('click');
    await settle(wrapper);

    expect(starts.at(-1)).toMatchObject({ resume: 5 });
    expect(wrapper.find('[data-testid="sprint-started"]').exists()).toBe(true);
  });

  it('stops resuming when the half-done sprint no longer applies', async () => {
    let started = false;
    const previewBodies: { resume?: number }[] = [];
    const { wrapper, api } = await mountView({
      routes: {
        'POST /api/sprints/preview': async (request) => {
          const body = (await request.json()) as { selections: Selection[]; resume?: number };
          previewBodies.push(body);
          const answer = previewOf(body.selections);
          return Response.json(
            body.resume === undefined
              ? answer
              : {
                  ...answer,
                  errors: [
                    {
                      code: 'resume-mismatch',
                      resume: body.resume,
                      active: null,
                      message: 'Sprint 5 is not the active sprint.',
                    },
                  ],
                  canStart: false,
                },
          );
        },
        'POST /api/sprints': () => {
          if (started)
            return Response.json(
              { sprint: 5, totalPlannedSp: 5, repos: [], warnings: [] },
              { status: 201 },
            );
          started = true;
          return refusal(502, 'sprint-start-incomplete', 'Sprint 5 was only partly started.', {
            sprint: 5,
            progress: [],
          });
        },
      },
    });

    await select(wrapper, 'acme/api#12');
    await startButton(wrapper).trigger('click');
    await settle(wrapper);
    expect(previewBodies.map((body) => body.resume)).toEqual([undefined, 5, undefined]);
    expect(wrapper.find('[data-testid="resume-start"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="preview-error"]').exists()).toBe(false);
    expect(api.requests.filter((r) => r === 'GET /api/sprints')).toHaveLength(2);
    expect(startButton(wrapper).attributes('disabled')).toBeUndefined();
  });

  it('shows no preview failure once a newer preview answered', async () => {
    let calls = 0;
    const failOld = gate();
    const { wrapper, api } = await mountView({
      routes: {
        'POST /api/sprints/preview': async (request) => {
          const body = (await request.json()) as { selections: Selection[] };
          calls += 1;
          if (calls === 1) {
            await failOld.opened;
            return refusal(502, 'forge-error', 'The forge did not answer.');
          }
          return Response.json(previewOf(body.selections));
        },
      },
    });

    await select(wrapper, 'acme/api#12', false);
    await select(wrapper, 'acme/api#15');
    expect(calls).toBe(2);
    failOld.open();
    // The old answer is read and dropped.
    await api.idle();
    await settle(wrapper);

    expect(wrapper.find('[role="alert"][data-code="forge-error"]').exists()).toBe(false);
    expect(startButton(wrapper).attributes('disabled')).toBeUndefined();
  });

  it('drops the previous answer while a planned SP is not a number', async () => {
    const warnings = [
      {
        code: 'capacity-deviation',
        plannedSp: 5,
        averageSp: 7,
        deviation: 0.29,
        sprints: [4, 3],
        message: '5 SP planned, 29 % away from the average capacity of 7 SP.',
      },
    ];
    const { wrapper } = await mountView({
      preview: (selections) => previewOf(selections, { warnings }),
    });

    await select(wrapper, 'acme/api#12');
    expect(wrapper.find('[data-testid="capacity-warning"]').exists()).toBe(true);
    await typePlanned(wrapper, 'acme/api#12', 'x');
    await select(wrapper, 'acme/api#15');

    expect(wrapper.find('[data-testid="capacity-warning"]').exists()).toBe(false);
    expect(wrapper.get('[data-testid="planned-total"]').text()).toContain('0 SP');
    expect(startButton(wrapper).attributes('disabled')).toBeDefined();
  });

  it('shows the backlog without planning while a sprint is active', async () => {
    const { wrapper, api } = await mountView({
      sprints: [
        { number: 4, state: 'active', repos: [], startedOn: '2026-11-16', closedOn: null },
        { number: 3, state: 'closed', repos: [], startedOn: '2026-11-02', closedOn: '2026-11-16' },
      ],
      activeSprint: 4,
    });

    expect(wrapper.get('[data-testid="active-sprint"]').text()).toBe('Sprint 4 is active.');
    expect(wrapper.find('[data-testid="plan-sprint"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="row-select"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="backlog-list"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="start-sprint"]').exists()).toBe(false);
    expect(api.requests).not.toContain('POST /api/sprints/preview');
  });

  it('leaves the planning when the preview finds a sprint started meanwhile', async () => {
    const { wrapper } = await mountView({
      preview: (selections) => ({
        ...previewOf(selections),
        errors: [{ code: 'active-sprint-exists', sprint: 5, message: 'Sprint 5 is active.' }],
        canStart: false,
      }),
    });

    await select(wrapper, 'acme/api#12');

    expect(wrapper.get('[data-testid="active-sprint"]').text()).toBe('Sprint 5 is active.');
    expect(wrapper.find('[data-testid="selection-panel"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="planning-refused"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="row-select"]').exists()).toBe(false);
  });

  it('leaves the planning when another start won the race, and names the sprint it started', async () => {
    let started = false;
    const { wrapper } = await mountView({
      routes: {
        'GET /api/sprints': () =>
          Response.json({
            sprints: started
              ? [{ number: 5, state: 'active', repos: [], startedOn: '2026-11-16', closedOn: null }]
              : [],
            activeSprint: started ? 5 : null,
            warnings: [],
            repoWarnings: [],
          }),
        'POST /api/sprints': () => {
          started = true;
          return refusal(
            409,
            'sprint-started-meanwhile',
            'Sprint 5 was started by someone else while this start was being checked. Nothing was written.',
            { sprint: 5 },
          );
        },
      },
    });

    await select(wrapper, 'acme/api#12');
    await startButton(wrapper).trigger('click');
    await settle(wrapper);

    expect(wrapper.get('[data-testid="active-sprint"]').text()).toBe('Sprint 5 is active.');
    expect(wrapper.find('[data-testid="selection-panel"]').exists()).toBe(false);
    // The refusal stays visible, with the server's reason and where to go.
    const refused = wrapper.get('[data-testid="planning-refused"]');
    expect(refused.text()).toContain('Sprint 5 is active: no sprint can be started');
    expect(refused.get('[data-testid="planning-refused-reason"]').text()).toContain(
      'started by someone else',
    );
    expect(refused.get('[data-testid="planning-refused-kanban"]').attributes('href')).toBe(
      '/kanban',
    );

    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    await refused.get('[data-testid="planning-refused-dismiss"]').trigger('click');
    await settle(wrapper);
    expect(confirm).toHaveBeenCalledOnce();
    confirm.mockRestore();
    expect(wrapper.find('[data-testid="planning-refused"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="row-select"]').exists()).toBe(false);
  });

  it('keeps the selection when the filters hide a selected task, and removes it', async () => {
    let filtered = false;
    const { wrapper, router, previews } = await mountView({
      routes: {
        'GET /api/backlog': () =>
          Response.json({ items: filtered ? [ITEMS[2]] : ITEMS, warnings: [] }),
      },
    });

    await select(wrapper, 'acme/api#12');
    filtered = true;
    await router.replace({ query: { ready: 'false', plan: '1' } });
    await settle(wrapper);

    expect(wrapper.findAll('[data-testid="backlog-row"]')).toHaveLength(1);
    expect(wrapper.find('[data-testid="selected-task"][data-ref="acme/api#12"]').exists()).toBe(
      true,
    );

    await selected(wrapper, 'acme/api#12').get('[data-testid="selected-remove"]').trigger('click');
    await settle(wrapper);
    expect(wrapper.find('[data-testid="selected-task"]').exists()).toBe(false);
    expect(startButton(wrapper).attributes('disabled')).toBeDefined();
    expect(previews).toHaveLength(1);
  });

  it('plans a sprint from the backlog toolbar, and leaves the planning with Cancel', async () => {
    const { wrapper, router, api } = await mountView({ path: '/backlog?type=bugfix' });
    expect(wrapper.find('[data-testid="row-select"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="selection-panel"]').exists()).toBe(false);
    expect(api.requests).not.toContain('GET /api/capacity');

    await wrapper.get('[data-testid="plan-sprint"]').trigger('click');
    await settle(wrapper);

    // The filters stay as they were.
    expect(router.currentRoute.value.query).toEqual({ type: ['bugfix'], plan: '1' });
    expect(wrapper.findAll('[data-testid="backlog-row"]')).toHaveLength(4);
    expect(wrapper.findAll('[data-testid="row-select"]')).toHaveLength(4);
    expect(wrapper.get('[data-testid="selection-panel"]').text()).toContain('Start the sprint');
    expect(api.requests).toContain('GET /api/capacity');
    expect(api.requests.filter((r) => r === 'GET /api/backlog')).toHaveLength(1);
    await select(wrapper, 'acme/api#12');

    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    await wrapper.get('[data-testid="plan-sprint-cancel"]').trigger('click');
    await settle(wrapper);
    expect(confirm).toHaveBeenCalledExactlyOnceWith(
      'Drop the selected tasks? The sprint has not been started.',
    );
    confirm.mockRestore();
    expect(router.currentRoute.value.query).toEqual({ type: ['bugfix'] });
    expect(api.requests.filter((r) => r === 'GET /api/backlog')).toHaveLength(1);
    expect(wrapper.find('[data-testid="selection-panel"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="backlog-list"]').exists()).toBe(true);

    // With nothing ticked, Cancel planning leaves at once.
    await wrapper.get('[data-testid="plan-sprint"]').trigger('click');
    await settle(wrapper);
    const unasked = vi.spyOn(window, 'confirm');
    await wrapper.get('[data-testid="plan-sprint-cancel"]').trigger('click');
    await settle(wrapper);
    expect(unasked).not.toHaveBeenCalled();
    unasked.mockRestore();
    expect(router.currentRoute.value.query).toEqual({ type: ['bugfix'] });

    // Planning again starts from an empty selection.
    await wrapper.get('[data-testid="plan-sprint"]').trigger('click');
    await settle(wrapper);
    expect(wrapper.find('[data-testid="selected-task"]').exists()).toBe(false);
    expect(checkbox(wrapper, 'acme/api#12').element.checked).toBe(false);
  });

  it('keeps the edits in place while planning, and a click on the card ticks it', async () => {
    let estimate = 5;
    const writes: unknown[] = [];
    const { wrapper, previews } = await mountView({
      routes: {
        'GET /api/backlog': () =>
          Response.json({ items: [{ ...ITEMS[0], estimate }, ...ITEMS.slice(1)], warnings: [] }),
        'PUT /api/tasks/github.com/acme/api/12/story-points': async (request) => {
          const body = (await request.json()) as { storyPoints: number };
          writes.push(body);
          estimate = body.storyPoints;
          return Response.json({ task: task(12, { estimate }), warnings: [] });
        },
      },
    });

    const row = candidate(wrapper, 'acme/api#12');
    (row.element as HTMLElement).click();
    await settle(wrapper);
    expect(checkbox(wrapper, 'acme/api#12').element.checked).toBe(true);
    expect(row.attributes('data-selected')).toBe('true');
    expect(selected(wrapper, 'acme/api#12').get('[data-testid="selected-estimate"]').text()).toBe(
      '5',
    );

    // A blocked task cannot be ticked from its card either.
    (candidate(wrapper, 'acme/api#13').element as HTMLElement).click();
    await settle(wrapper);
    expect(checkbox(wrapper, 'acme/api#13').element.checked).toBe(false);

    const points = row.get('[data-testid="row-estimate"]');
    await points.setValue('8');
    await points.trigger('change');
    await settle(wrapper);

    expect(writes).toEqual([{ storyPoints: 8 }]);
    // The selected task takes its new estimate, which becomes its planned SP.
    expect(selected(wrapper, 'acme/api#12').get('[data-testid="selected-estimate"]').text()).toBe(
      '8',
    );
    expect(
      selected(wrapper, 'acme/api#12').get<HTMLInputElement>('[data-testid="planned-input"]')
        .element.value,
    ).toBe('8');
    expect(previews.at(-1)).toEqual([
      { repo: { host: 'github.com', path: 'acme/api' }, number: 12, plannedSp: 8 },
    ]);
  });

  it('updates planned SP after a row edit hides a preselected task without a discard prompt', async () => {
    let saved = false;
    const queued = task(12, { nextSprint: true, type: 'documentation', estimate: 3 });
    const { wrapper, router, previews } = await mountView({
      path: '/backlog?needs-attention=true&plan=1',
      routes: {
        'GET /api/backlog': () => Response.json({ items: saved ? [] : [queued], warnings: [] }),
        'PUT /api/tasks/github.com/acme/api/12/story-points': () => {
          saved = true;
          return Response.json({ task: { ...queued, estimate: 5 }, warnings: [] });
        },
      },
    });
    const points = candidate(wrapper, 'acme/api#12').get('[data-testid="row-estimate"]');
    await points.setValue('5');
    await points.trigger('change');
    await settle(wrapper);

    expect(wrapper.find('[data-testid="backlog-row"]').exists()).toBe(false);
    expect(
      selected(wrapper, 'acme/api#12').get<HTMLInputElement>('[data-testid="planned-input"]')
        .element.value,
    ).toBe('5');
    expect(previews.at(-1)).toMatchObject([{ number: 12, plannedSp: 5 }]);

    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await wrapper.get('[data-testid="plan-sprint-cancel"]').trigger('click');
    await settle(wrapper);
    expect(confirm).not.toHaveBeenCalled();
    confirm.mockRestore();
    expect(router.currentRoute.value.query.plan).toBeUndefined();
  });

  it('keeps the typed planned SP when another field of a selected task changes', async () => {
    let priority = 'normal';
    const { wrapper } = await mountView({
      routes: {
        'GET /api/backlog': () =>
          Response.json({ items: [{ ...ITEMS[0], priority }, ...ITEMS.slice(1)], warnings: [] }),
        'PUT /api/tasks/github.com/acme/api/12/priority': async (request) => {
          priority = ((await request.json()) as { priority: string }).priority;
          return Response.json({ task: task(12, { priority, estimate: 5 }), warnings: [] });
        },
      },
    });
    await select(wrapper, 'acme/api#12');
    await typePlanned(wrapper, 'acme/api#12', '2');

    await candidate(wrapper, 'acme/api#12').get('[data-testid="row-priority"]').setValue('high');
    await settle(wrapper);

    expect(
      candidate(wrapper, 'acme/api#12')
        .get('[data-testid="row-priority"]')
        .attributes('data-priority'),
    ).toBe('high');
    expect(
      selected(wrapper, 'acme/api#12').get<HTMLInputElement>('[data-testid="planned-input"]')
        .element.value,
    ).toBe('2');
  });

  it('lets a selected task that became blocked be unticked from its row', async () => {
    let blocked = false;
    const { wrapper, router } = await mountView({
      routes: {
        'GET /api/backlog': () =>
          Response.json({
            items: [
              blocked
                ? {
                    ...ITEMS[0],
                    blocked: true,
                    ready: false,
                    readyReasons: [{ code: 'blocked', message: 'The task is blocked.' }],
                  }
                : ITEMS[0],
              ...ITEMS.slice(1),
            ],
            warnings: [],
          }),
      },
    });
    await select(wrapper, 'acme/api#12');
    blocked = true;
    // The backlog is read again (the filters changed): the task comes back blocked.
    await router.replace({ query: { plan: '1', priority: 'normal' } });
    await settle(wrapper);

    expect(checkbox(wrapper, 'acme/api#12').element.checked).toBe(true);
    expect(checkbox(wrapper, 'acme/api#12').element.disabled).toBe(false);
    await checkbox(wrapper, 'acme/api#12').setValue(false);
    await settle(wrapper);
    expect(wrapper.find('[data-testid="selected-task"]').exists()).toBe(false);
    expect(checkbox(wrapper, 'acme/api#12').element.disabled).toBe(true);
  });
});
