import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMemoryHistory } from 'vue-router';
import { createAppRouter } from '../router.js';
import { stubClipboard } from '../testing/clipboard.js';
import { fakeApi, type FakeRoutes } from '../testing/fake-api.js';
import { API, WEB, refusal, sprint } from '../testing/sprints.js';
import SprintsView from './SprintsView.vue';

async function mountView(routes: FakeRoutes) {
  const api = fakeApi(routes);
  const router = createAppRouter(createMemoryHistory());
  await router.push('/reports');
  const wrapper = mount(SprintsView, { global: { plugins: [router], provide: api.provide } });
  await flushPromises();
  return { wrapper, api };
}

/** `GET /api/sprints`; the active sprint is the first one given that is not closed. */
const list =
  (sprints: { number: number; state: string }[], extra: Record<string, unknown> = {}) =>
  () =>
    Response.json({
      sprints,
      activeSprint: sprints.find((one) => one.state !== 'closed')?.number ?? null,
      warnings: [],
      repoWarnings: [],
      ...extra,
    });

const totals = (plannedSp: number, doneSp: number | null, notPlannedDoneSp = 0) => ({
  totals: { plannedSp, doneSp, notPlannedDoneSp },
});

type Wrapper = Awaited<ReturnType<typeof mountView>>['wrapper'];
const cell = (wrapper: Wrapper, number: number, testId: string) =>
  wrapper.get(`[data-testid="sprint-row-${String(number)}"] [data-testid="${testId}"]`).text();

describe('SprintsView', () => {
  it('lists every sprint with its state, dates, repositories and story points', async () => {
    const queries: string[] = [];
    const { wrapper, api } = await mountView({
      'GET /api/sprints': (request) => {
        queries.push(new URL(request.url).search);
        return list([
          sprint(3, 'active', totals(5.5, null)),
          sprint(2, 'closed', totals(3, 6, 1)),
        ])();
      },
    });

    const rows = wrapper.findAll('[data-testid^="sprint-row-"]');
    expect(rows.map((row) => row.get('[data-testid="sprint-link"]').text())).toEqual([
      'Sprint 3',
      'Sprint 2',
    ]);
    expect(wrapper.get('[data-testid="sprints-count"]').text()).toBe('2 sprints');
    expect(cell(wrapper, 3, 'sprint-state')).toBe('Active');
    expect(cell(wrapper, 3, 'sprint-dates')).toBe('2026-11-02 → ongoing');
    expect(cell(wrapper, 3, 'sprint-repos')).toContain('github.com/acme/api');
    expect(cell(wrapper, 3, 'sprint-repos')).toContain('gitlab.example.com/group/web');
    // Done SP waits for the closing.
    expect(cell(wrapper, 3, 'sprint-planned-sp')).toBe('5.5');
    expect(cell(wrapper, 3, 'sprint-done-sp')).toBe('-');

    expect(cell(wrapper, 2, 'sprint-state')).toBe('Closed');
    expect(cell(wrapper, 2, 'sprint-dates')).toBe('2026-11-02 → 2026-11-16');
    expect(cell(wrapper, 2, 'sprint-planned-sp')).toBe('3');
    expect(cell(wrapper, 2, 'sprint-done-sp')).toBe('6 incl. 1 Not planned');

    const links = wrapper.findAll('[data-testid="sprint-row-2"] a');
    expect(links.map((link) => link.attributes('href'))).toEqual([
      '/reports/2',
      '/reports/2/report',
    ]);
    // One request: the server sums the story points, no report is read per sprint.
    expect(api.requests).toEqual(['GET /api/sprints']);
    expect(queries).toEqual(['?totals=true']);
  });

  it('offers neither to start nor to close a sprint: the Backlog and the Kanban do', async () => {
    for (const state of ['active', 'closed'] as const) {
      const { wrapper } = await mountView({
        'GET /api/sprints': list([sprint(3, state, totals(0, null))]),
      });

      expect(wrapper.find('[data-testid="sprint-row-3"]').exists()).toBe(true);
      expect(wrapper.find('a[href="/sprints/close"]').exists()).toBe(false);
      expect(wrapper.find('a[href="/backlog?plan=1"]').exists()).toBe(false);
      expect(wrapper.find('a[href="/sprints/start"]').exists()).toBe(false);
      wrapper.unmount();
    }
  });

  it('says to pick a team when only the sprints of teams exist, without calling them disagreeing', async () => {
    const message =
      'No team is set, and the followed repositories only have sprints of teams (`api`), so no sprint is shown. Pick your team on the Repositories screen or with `kanbai team <key>`.';
    const { wrapper } = await mountView({
      'GET /api/sprints': list([], {
        warnings: [{ code: 'team-not-set', teams: ['api'], message }],
      }),
    });

    const warnings = wrapper.get('[data-testid="sprint-warnings"]');
    expect(warnings.get('[data-testid="warning"]').attributes('data-code')).toBe('team-not-set');
    expect(warnings.text()).toContain(message);
    expect(warnings.text()).not.toContain('The sprint milestones disagree.');
  });

  it('warns about mixed states and unreadable repositories', async () => {
    const mixed = sprint(4, 'mixed');
    const { wrapper } = await mountView({
      'GET /api/sprints': list([mixed, sprint(3, 'active')], {
        warnings: [
          {
            code: 'multiple-open',
            sprints: [4, 3],
            message: 'Sprints 4 and 3 both have open milestones. Sprint 4 is the active one.',
          },
          {
            code: 'mixed-state',
            sprint: 4,
            open: [WEB],
            closed: [API],
            message: 'The Sprint 4 milestones disagree: open in group/web, closed in acme/api.',
          },
        ],
        repoWarnings: [
          { repo: API, code: 'unreachable', message: 'github.com/acme/other cannot be read.' },
        ],
      }),
    });

    const warnings = wrapper.get('[data-testid="sprint-warnings"]');
    expect(warnings.text()).toContain('The sprint milestones disagree.');
    expect(
      warnings.findAll('[data-testid="warning"]').map((w) => w.attributes('data-code')),
    ).toEqual(['multiple-open', 'mixed-state']);
    expect(wrapper.get('[data-testid="repo-warnings"]').text()).toContain(
      'One repository cannot be read: its sprints are missing.',
    );
    expect(cell(wrapper, 4, 'sprint-state')).toBe('Mixed');
    expect(cell(wrapper, 4, 'sprint-active')).toBe('Active');
    expect(cell(wrapper, 4, 'sprint-repos')).toContain('github.com/acme/api (closed)');
    expect(cell(wrapper, 4, 'sprint-repos')).toContain('gitlab.example.com/group/web (open)');
    expect(cell(wrapper, 3, 'sprint-state')).toBe('Active');
    expect(
      wrapper.find('[data-testid="sprint-row-3"] [data-testid="sprint-active"]').exists(),
    ).toBe(false);
  });

  it('shows a dash for the story points of a sprint the server could not sum', async () => {
    const { wrapper } = await mountView({
      'GET /api/sprints': list([sprint(3, 'active', totals(3, null)), sprint(2, 'closed')], {
        repoWarnings: [
          {
            repo: API,
            code: 'unreachable',
            message: 'The Sprint 2 issues of github.com/acme/api could not be read: 500.',
          },
        ],
      }),
    });

    expect(cell(wrapper, 3, 'sprint-planned-sp')).toBe('3');
    expect(cell(wrapper, 2, 'sprint-totals-missing')).toBe('-');
    expect(wrapper.get('[data-testid="repo-warnings"]').text()).toContain(
      'The Sprint 2 issues of github.com/acme/api could not be read',
    );
  });

  it('explains an empty history', async () => {
    const { wrapper } = await mountView({ 'GET /api/sprints': list([]) });

    expect(wrapper.get('[data-testid="sprints-empty"]').text()).toContain('No sprint yet');
    expect(wrapper.get('[data-testid="sprints-empty-backlog"]').attributes('href')).toBe(
      '/backlog',
    );
  });

  it('shows why the sprints cannot be read', async () => {
    const { wrapper } = await mountView({
      'GET /api/sprints': () => refusal('forge-error', 'The forge answered 500.', 502),
    });

    expect(wrapper.get('[role="alert"]').text()).toContain('The sprints cannot be read.');
  });
});

describe('SprintsView, Copy for Confluence', () => {
  const HTML = '<table><tbody><tr><th>Project</th><th>Issue</th></tr></tbody></table>\n';

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const sprints = list([sprint(3, 'active', totals(2, null)), sprint(2, 'closed', totals(3, 3))]);
  const confluence = (number: number) => ({
    [`GET /api/sprints/${String(number)}/report/confluence`]: () =>
      Response.json({ sprint: number, team: null, html: HTML }),
  });
  const button = (wrapper: Wrapper, number: number) =>
    wrapper.get(`[data-testid="sprint-row-${String(number)}"] [data-testid="confluence-copy"]`);
  const status = (wrapper: Wrapper, number: number) => cell(wrapper, number, 'confluence-status');
  const copyRow = async (wrapper: Wrapper, number: number) => {
    await button(wrapper, number).trigger('click');
    await flushPromises();
  };

  it('puts the copy button before the meeting report link, named after the sprint', async () => {
    const { wrapper } = await mountView({ 'GET /api/sprints': sprints });

    const actions = wrapper.get('[data-testid="sprint-row-2"] td:last-child');
    expect(actions.text()).toMatch(/Copy for Confluence.*Meeting report/);
    expect(button(wrapper, 2).attributes('aria-label')).toBe('Copy for Confluence, Sprint 2');
    expect(wrapper.get('thead th:last-child').text()).toBe('Actions');
  });

  it('copies the meeting report of the row, in the report order', async () => {
    const { written } = stubClipboard();
    const queries: string[] = [];
    const { wrapper, api } = await mountView({
      'GET /api/sprints': sprints,
      'GET /api/sprints/2/report/confluence': (request) => {
        queries.push(new URL(request.url).search);
        return Response.json({ sprint: 2, team: null, html: HTML });
      },
    });

    await copyRow(wrapper, 2);

    expect(api.requests).toEqual(['GET /api/sprints', 'GET /api/sprints/2/report/confluence']);
    expect(queries).toEqual(['']);
    expect(written.map((item) => item['text/html'])).toEqual([HTML]);
    expect(status(wrapper, 2)).toBe('Copied: paste it in a Confluence page.');
    expect(status(wrapper, 3)).toBe('');
  });

  it('says Copied on the last row copied only', async () => {
    const { written } = stubClipboard();
    const { wrapper } = await mountView({
      'GET /api/sprints': sprints,
      ...confluence(3),
      ...confluence(2),
    });

    await copyRow(wrapper, 3);
    expect(status(wrapper, 3)).toBe('Copied: paste it in a Confluence page.');
    await copyRow(wrapper, 2);

    expect(written).toHaveLength(2);
    expect(status(wrapper, 2)).toBe('Copied: paste it in a Confluence page.');
    expect(status(wrapper, 3)).toBe('');
  });

  it('copies a sprint without story points', async () => {
    const { written } = stubClipboard();
    const { wrapper } = await mountView({
      'GET /api/sprints': list([sprint(3, 'active', totals(0, null))]),
      ...confluence(3),
    });

    await copyRow(wrapper, 3);
    expect(written).toHaveLength(1);
    expect(status(wrapper, 3)).toBe('Copied: paste it in a Confluence page.');
  });

  const blocked =
    'Copy for Confluence is off while a repository cannot be read: a copy would miss its tasks.';
  const warning = {
    repoWarnings: [
      { repo: WEB, code: 'unreachable', message: 'gitlab.example.com cannot be reached.' },
    ],
  };

  it('copies no report while a repository cannot be read, and says why once', async () => {
    // Unreadable issues of a sprint: its totals are missing, and the server warns.
    const issues = await mountView({
      'GET /api/sprints': list(
        [sprint(3, 'active', totals(2, null)), sprint(2, 'closed')],
        warning,
      ),
      ...confluence(3),
    });
    // Unreadable milestones: the repository is missing from every sprint, whose totals are
    // still summed; only the warning tells.
    const milestones = await mountView({
      'GET /api/sprints': list(
        [sprint(3, 'active', totals(2, null)), sprint(2, 'closed', totals(3, 3))],
        warning,
      ),
      ...confluence(3),
      ...confluence(2),
    });

    for (const { wrapper, api } of [issues, milestones]) {
      const reasons = wrapper.findAll('[data-testid="copy-disabled"]');
      expect(reasons.map((p) => p.text())).toEqual([blocked]);
      for (const number of [3, 2]) {
        const copy = button(wrapper, number);
        expect(copy.attributes('disabled')).toBeDefined();
        // Each button points to the one sentence instead of repeating it.
        expect(copy.attributes('aria-describedby')).toBe(reasons[0]?.attributes('id'));
        expect(status(wrapper, number)).toBe('');
        await copyRow(wrapper, number);
      }
      expect(api.requests).toEqual(['GET /api/sprints']);
      expect(wrapper.text().split(blocked)).toHaveLength(2);
    }
  });

  it('says nothing about copies on an empty history, even with a repository warning', async () => {
    const { wrapper } = await mountView({ 'GET /api/sprints': list([], warning) });

    expect(wrapper.find('[data-testid="sprints-empty"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="copy-disabled"]').exists()).toBe(false);
  });

  it('keeps the Copied message of a row when a later copy fails', async () => {
    const { written } = stubClipboard();
    const { wrapper } = await mountView({
      'GET /api/sprints': sprints,
      ...confluence(3),
      'GET /api/sprints/2/report/confluence': () =>
        Response.json(
          { error: { code: 'unreachable', message: 'GitHub cannot be reached.', details: {} } },
          { status: 502 },
        ),
    });

    await copyRow(wrapper, 3);
    await copyRow(wrapper, 2);

    expect(written).toHaveLength(1);
    expect(status(wrapper, 3)).toBe('Copied: paste it in a Confluence page.');
    expect(status(wrapper, 2)).toBe('GitHub cannot be reached.');
  });

  it('keeps the failure message of a row when another row copies afterwards', async () => {
    stubClipboard();
    const { wrapper } = await mountView({
      'GET /api/sprints': sprints,
      'GET /api/sprints/3/report/confluence': () =>
        Response.json(
          { error: { code: 'unreachable', message: 'GitHub cannot be reached.', details: {} } },
          { status: 502 },
        ),
      ...confluence(2),
    });

    await copyRow(wrapper, 3);
    await copyRow(wrapper, 2);

    expect(status(wrapper, 3)).toBe('GitHub cannot be reached.');
    expect(status(wrapper, 2)).toBe('Copied: paste it in a Confluence page.');
  });

  it('says Copied on the row whose copy ended last, when an earlier copy answers late', async () => {
    const { written } = stubClipboard();
    let answer3: () => void = () => undefined;
    const { wrapper } = await mountView({
      'GET /api/sprints': sprints,
      'GET /api/sprints/3/report/confluence': () =>
        new Promise<Response>((resolve) => {
          answer3 = () => {
            resolve(Response.json({ sprint: 3, team: null, html: HTML }));
          };
        }),
      ...confluence(2),
    });

    await button(wrapper, 3).trigger('click');
    await copyRow(wrapper, 2);
    expect(status(wrapper, 2)).toBe('Copied: paste it in a Confluence page.');
    answer3();
    await flushPromises();

    expect(written).toHaveLength(2);
    expect(status(wrapper, 3)).toBe('Copied: paste it in a Confluence page.');
    expect(status(wrapper, 2)).toBe('');
  });

  it('says on the row why the report could not be read', async () => {
    const { written } = stubClipboard();
    const { wrapper } = await mountView({
      'GET /api/sprints': sprints,
      'GET /api/sprints/3/report/confluence': () =>
        Response.json(
          { error: { code: 'unreachable', message: 'GitHub cannot be reached.', details: {} } },
          { status: 502 },
        ),
    });

    await copyRow(wrapper, 3);

    expect(written).toEqual([]);
    expect(status(wrapper, 3)).toBe('GitHub cannot be reached.');
    expect(status(wrapper, 2)).toBe('');
  });

  it('says on the row when the browser refuses the clipboard', async () => {
    // What browsers throw when the page may not write the clipboard.
    stubClipboard(
      Object.assign(new Error('Write permission denied.'), { name: 'NotAllowedError' }),
    );
    const { wrapper } = await mountView({ 'GET /api/sprints': sprints, ...confluence(2) });

    await copyRow(wrapper, 2);

    expect(status(wrapper, 2)).toBe('The browser refused the clipboard.');
    expect(status(wrapper, 3)).toBe('');
  });
});
