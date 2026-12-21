import { flushPromises, mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { createMemoryHistory } from 'vue-router';
import { createAppRouter } from '../router.js';
import { fakeApi, type FakeRoutes } from '../testing/fake-api.js';
import { API, WEB, activeRow, closedRow, refusal, report, sprint } from '../testing/sprints.js';
import SprintView from './SprintView.vue';

const LIST = () =>
  Response.json({
    sprints: [sprint(3, 'active'), sprint(2, 'closed')],
    activeSprint: 3,
    warnings: [],
    repoWarnings: [],
  });

const CLOSED_ROWS = [
  closedRow({
    comments: [
      { kind: 'blocked', text: 'Waiting for staging.', createdAt: '2026-11-04T10:00:00Z' },
      { kind: 'closing', text: 'Estimate revised after the migration.', createdAt: null },
    ],
  }),
  closedRow({
    repo: WEB,
    number: 7,
    title: 'Move to Postgres',
    type: null,
    assignee: null,
    planned: false,
    statusAtStart: 'not-planned',
    statusAtEnd: 'in-progress',
    expectedStatus: 'not-planned',
    estimatedSpAtStart: 2,
    plannedSp: null,
    doneSp: 1,
    remainingSp: 2,
    revisedTotal: 3,
    comments: [],
  }),
];

const NO_MISMATCH = () => Response.json({ sprint: 2, mismatches: [], repoWarnings: [] });

async function mountView(path: string, routes: FakeRoutes) {
  const reportUrls: URL[] = [];
  const api = fakeApi({
    'GET /api/sprints': LIST,
    ...routes,
    ...Object.fromEntries(
      Object.entries(routes)
        .filter(([key]) => key.endsWith('/report'))
        .map(([key, answer]) => [
          key,
          (request: Request) => {
            reportUrls.push(new URL(request.url));
            return answer(request);
          },
        ]),
    ),
  });
  const router = createAppRouter(createMemoryHistory());
  await router.push(path);
  const wrapper = mount(SprintView, { global: { plugins: [router], provide: api.provide } });
  await flushPromises();
  return { wrapper, router, api, reportUrls };
}

type Wrapper = Awaited<ReturnType<typeof mountView>>['wrapper'];
const task = (wrapper: Wrapper, ref: string) =>
  wrapper.get(`[data-testid="sprint-task"][data-ref="${ref}"]`);
const params = (url: URL | undefined) => [...(url?.searchParams.entries() ?? [])];

function select(wrapper: Wrapper, key: string, value: string): Promise<void> {
  return wrapper.get(`[data-testid="report-filter-${key}"]`).setValue(value);
}

describe('SprintView', () => {
  it('shows each task of a closed sprint with its sprint values and comments', async () => {
    const { wrapper, api } = await mountView('/reports/2', {
      'GET /api/sprints/2/report': () =>
        Response.json(
          report(2, 'closed', CLOSED_ROWS, {
            totals: { plannedSp: 3, doneSp: 6, notPlannedDoneSp: 1 },
          }),
        ),
      'GET /api/sprints/2/consistency': NO_MISMATCH,
    });

    expect(wrapper.get('[data-testid="sprint-name"]').text()).toBe('Sprint 2');
    expect(wrapper.get('[data-testid="sprint-state"]').text()).toBe('Closed');
    expect(wrapper.get('[data-testid="sprint-dates"]').text()).toBe('2026-11-02 → 2026-11-16');
    expect(wrapper.get('[data-testid="sprint-repos"]').text()).toBe(
      'github.com/acme/api · gitlab.example.com/group/web',
    );
    expect(wrapper.get('[data-testid="sprint-totals"]').text()).toBe(
      '2 tasks · Planned 3 SP · Done 6 SP',
    );

    const login = task(wrapper, 'acme/api#12');
    expect(login.get('a').attributes('href')).toBe('/tasks/github.com/acme/api%2312');
    expect(login.get('[data-testid="task-statuses"]').text()).toBe('To do → Done');
    expect(login.text()).toContain('Estimated at start5');
    expect(login.text()).toContain('Planned3');
    expect(login.get('[data-testid="task-done-sp"]').text()).toBe('5');
    expect(login.text()).toContain('Revised total5');
    expect(login.findAll('[data-testid="task-comment"]').map((c) => c.text())).toEqual([
      'Blocked: Waiting for staging.',
      'Closing: Estimate revised after the migration.',
    ]);
    expect(login.find('[data-testid="not-planned"]').exists()).toBe(false);

    const postgres = task(wrapper, 'group/web#7');
    expect(postgres.get('[data-testid="task-statuses"]').text()).toBe('Not planned → In progress');
    expect(postgres.find('[data-testid="not-planned"]').exists()).toBe(true);
    expect(postgres.text()).toContain('Unassigned');

    expect(wrapper.get('[data-testid="sprint-report-link"]').attributes('href')).toBe(
      '/reports/2/report',
    );
    expect(api.requests).toContain('GET /api/sprints/2/consistency');
  });

  it('shows the assignee, Unassigned, or `-` when the issue could not be read', async () => {
    const { wrapper } = await mountView('/reports/2', {
      'GET /api/sprints/2/report': () =>
        Response.json(
          report(2, 'closed', [
            closedRow({ number: 1 }),
            closedRow({ number: 2, assignee: null }),
            closedRow({ number: 3, assignee: null, webUrl: null }),
          ]),
        ),
      'GET /api/sprints/2/consistency': NO_MISMATCH,
    });

    expect(
      ['acme/api#1', 'acme/api#2', 'acme/api#3'].map((ref) =>
        task(wrapper, ref).get('[data-testid="task-assignee"]').text(),
      ),
    ).toEqual(['alice', 'Unassigned', '-']);
  });

  it('shows `-` for the end values of the active sprint', async () => {
    const { wrapper } = await mountView('/reports/3', {
      'GET /api/sprints/3/report': () => Response.json(report(3, 'active', [activeRow()])),
      'GET /api/sprints/3/consistency': () =>
        Response.json({ sprint: 3, mismatches: [], repoWarnings: [] }),
    });

    const login = task(wrapper, 'acme/api#12');
    expect(login.get('[data-testid="task-statuses"]').text()).toBe('To do → -');
    expect(login.get('[data-testid="task-done-sp"]').text()).toBe('-');
    expect(wrapper.get('[data-testid="sprint-dates"]').text()).toBe('2026-11-02 → ongoing');
    // The Backlog and the Kanban close the active sprint, not the sprint screen.
    expect(wrapper.find('[data-testid="sprint-close-link"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="consistency-warnings"]').exists()).toBe(false);
  });

  it('shows the consistency warnings of the sprint, each message once', async () => {
    const differing = {
      code: 'differing-values',
      task: { repo: API, number: 12 },
      fields: ['doneSp'],
      comment: {},
      row: {},
      message:
        'The sprint 2 closing comment of acme/api#12 and the milestone summary disagree on doneSp.',
    };
    const missing = {
      code: 'missing-summary',
      repo: WEB,
      message:
        'The Sprint 2 milestone of gitlab.example.com/group/web is closed but has no KanbAI summary.',
    };
    const { wrapper } = await mountView('/reports/2', {
      'GET /api/sprints/2/report': () =>
        Response.json(
          report(2, 'closed', CLOSED_ROWS, {
            warnings: [{ ...missing, sprint: 2 }],
            repoWarnings: [
              { repo: API, code: 'unreachable', message: 'github.com/acme/api cannot be read.' },
            ],
          }),
        ),
      'GET /api/sprints/2/consistency': () =>
        Response.json({ sprint: 2, mismatches: [differing, missing], repoWarnings: [] }),
    });

    const warnings = wrapper.get('[data-testid="consistency-warnings"]');
    expect(warnings.text()).toContain('The sprint history is not consistent.');
    expect(
      warnings.findAll('[data-testid="warning"]').map((w) => w.attributes('data-code')),
    ).toEqual(['differing-values', 'missing-summary']);
    expect(wrapper.get('[data-testid="repo-warnings"]').text()).toContain(
      'github.com/acme/api cannot be read.',
    );
    // The warnings never hide the tasks.
    expect(wrapper.findAll('[data-testid="sprint-task"]')).toHaveLength(2);
  });

  it('reads the filters from the URL and sends them to the report', async () => {
    const { wrapper, reportUrls } = await mountView('/reports/2?assignee=&status=done&bogus=1', {
      'GET /api/sprints/2/report': () => Response.json(report(2, 'closed', [CLOSED_ROWS[1]])),
      'GET /api/sprints/2/consistency': NO_MISMATCH,
    });

    expect(params(reportUrls[0])).toEqual([
      ['assignee', ''],
      ['status', 'done'],
    ]);
    expect(
      (wrapper.get('[data-testid="report-filter-assignee"]').element as HTMLSelectElement).value,
    ).toBe('');
    expect(wrapper.get('[data-testid="sprint-report-link"]').attributes('href')).toBe(
      // The meeting report has no filters.
      '/reports/2/report',
    );
  });

  it('applies a filter: the URL and the report request change, the choices stay', async () => {
    const { wrapper, router, reportUrls } = await mountView('/reports/2', {
      'GET /api/sprints/2/report': (request) => {
        const repo = new URL(request.url).searchParams.get('repo');
        return Response.json(
          report(2, 'closed', repo === 'github.com/acme/api' ? [CLOSED_ROWS[0]] : CLOSED_ROWS),
        );
      },
      'GET /api/sprints/2/consistency': NO_MISMATCH,
    });

    const repoChoices = wrapper
      .findAll('[data-testid="report-filter-repo"] option')
      .map((option) => option.text());
    expect(repoChoices).toEqual([
      'All repositories',
      'github.com/acme/api',
      'gitlab.example.com/group/web',
    ]);

    await select(wrapper, 'repo', 'github.com/acme/api');
    await flushPromises();

    expect(router.currentRoute.value.query).toEqual({ repo: 'github.com/acme/api' });
    expect(params(reportUrls.at(-1))).toEqual([['repo', 'github.com/acme/api']]);
    expect(wrapper.findAll('[data-testid="sprint-task"]')).toHaveLength(1);
    // Assignees seen before the filter stay offered.
    const assignees = wrapper
      .findAll('[data-testid="report-filter-assignee"] option')
      .map((option) => option.text());
    expect(assignees).toEqual(['Everyone', 'Unassigned', 'alice']);

    await wrapper.get('[data-testid="report-filters-clear"]').trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.query).toEqual({});
    expect(wrapper.findAll('[data-testid="sprint-task"]')).toHaveLength(2);
  });

  it('says when no task matches the filters', async () => {
    const { wrapper } = await mountView('/reports/2?type=documentation', {
      'GET /api/sprints/2/report': () => Response.json(report(2, 'closed', [])),
      'GET /api/sprints/2/consistency': NO_MISMATCH,
    });

    expect(wrapper.get('[data-testid="sprint-empty"]').text()).toContain(
      'No task matches the filters',
    );
  });

  it('names two repositories sharing a path with their host', async () => {
    const LAB = { forge: 'gitlab', host: 'gitlab.com', path: 'acme/api' } as const;
    const { wrapper } = await mountView('/reports/2', {
      'GET /api/sprints/2/report': () =>
        Response.json(report(2, 'closed', [closedRow(), closedRow({ repo: LAB })])),
      'GET /api/sprints/2/consistency': NO_MISMATCH,
    });

    const labels = wrapper
      .findAll('[data-testid="sprint-task"] .font-mono')
      .map((label) => label.text());
    expect(labels).toEqual(['github.com/acme/api#12', 'gitlab.com/acme/api#12']);
  });

  it('says so when the sprint number is too large to name a sprint', async () => {
    const { wrapper, api } = await mountView('/reports/99999999999999999999', {});

    expect(wrapper.get('[role="alert"]').text()).toContain('This sprint number is too large.');
    expect(api.requests.filter((key) => key.includes('/report'))).toEqual([]);
  });

  it('shows the refusal of an unknown sprint', async () => {
    const notFound = () =>
      refusal('sprint-not-found', 'No followed repository has a Sprint 9 milestone.');
    const { wrapper } = await mountView('/reports/9', {
      'GET /api/sprints/9/report': notFound,
      'GET /api/sprints/9/consistency': notFound,
    });

    const alerts = wrapper.findAll('[role="alert"]');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.text()).toContain('The sprint cannot be read.');
    expect(alerts[0]?.text()).toContain('No followed repository has a Sprint 9 milestone.');
  });
});
