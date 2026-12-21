import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMemoryHistory } from 'vue-router';
import { createAppRouter } from '../router.js';
import { stubClipboard } from '../testing/clipboard.js';
import { fakeApi, type FakeRoutes } from '../testing/fake-api.js';
import { API, WEB, activeRow, closedRow, report, sprint } from '../testing/sprints.js';
import SprintReportView from './SprintReportView.vue';

const LIST = () =>
  Response.json({
    sprints: [sprint(3, 'active'), sprint(2, 'closed')],
    activeSprint: 3,
    warnings: [],
    repoWarnings: [],
  });

/** `GET /api/sprints/:number/time` of a sprint nobody tracked time on. */
function noTime(number: number, state: 'active' | 'closed') {
  return () =>
    Response.json({
      ok: true,
      sprint: number,
      team: null,
      state,
      source: state === 'active' ? 'live' : 'closing',
      users: [],
      groups: [],
      tasks: [],
      warnings: [],
      repoWarnings: [],
    });
}

async function mountView(path: string, routes: FakeRoutes, timeRoutes: FakeRoutes = {}) {
  const reportUrls: URL[] = [];
  const api = fakeApi({
    'GET /api/sprints': LIST,
    'GET /api/sprints/2/time': noTime(2, 'closed'),
    'GET /api/sprints/3/time': noTime(3, 'active'),
    ...timeRoutes,
    ...Object.fromEntries(
      Object.entries(routes).map(([key, answer]) => [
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
  const wrapper = mount(SprintReportView, { global: { plugins: [router], provide: api.provide } });
  await flushPromises();
  return { wrapper, router, reportUrls };
}

type Wrapper = Awaited<ReturnType<typeof mountView>>['wrapper'];

/** The cells of each body row, as text. */
const cells = (wrapper: Wrapper) =>
  wrapper
    .findAll('[data-testid="report-row"]')
    .map((row) => row.findAll('td').map((cell) => cell.text()));

const params = (url: URL | undefined) => [...(url?.searchParams.entries() ?? [])];

const COLUMNS = [
  'Project',
  'Issue',
  'Title',
  'Type',
  'Assignee',
  'Status at end',
  'Expected status',
  'Comments',
];

describe('SprintReportView', () => {
  it('shows every report column of a closed sprint', async () => {
    const { wrapper } = await mountView('/reports/2/report', {
      'GET /api/sprints/2/report': () =>
        Response.json(
          report(2, 'closed', [
            closedRow({
              comments: [
                { kind: 'blocked', text: 'Waiting for staging.', createdAt: null },
                { kind: 'closing', text: 'Estimate revised.', createdAt: null },
              ],
            }),
            closedRow({
              repo: WEB,
              number: 7,
              title: 'Drop the old table',
              type: 'migration',
              assignee: null,
              planned: false,
              statusAtStart: 'not-planned',
              statusAtEnd: 'abandoned',
              expectedStatus: 'not-planned',
              estimatedSpAtStart: null,
              plannedSp: null,
              doneSp: 0,
              remainingSp: 0,
              revisedTotal: 0,
              comments: [{ kind: 'abandoned', text: 'Duplicate of #42.', createdAt: null }],
            }),
          ]),
        ),
    });

    expect(wrapper.get('[data-testid="report-name"]').text()).toBe('Sprint 2 · meeting report');
    expect(wrapper.get('[data-testid="report-state"]').text()).toBe('Closed');
    expect(wrapper.get('[data-testid="report-dates"]').text()).toBe('2026-11-02 → 2026-11-16');
    expect(wrapper.findAll('[data-testid="report-column"]').map((th) => th.text())).toEqual(
      COLUMNS,
    );
    expect(cells(wrapper)).toEqual([
      [
        'acme/api',
        '#12',
        'Fix the login',
        'bugfix',
        'alice',
        'Done',
        'In progress',
        'Blocked: Waiting for staging.Closing: Estimate revised.',
      ],
      [
        'group/web',
        '#7',
        'Drop the old table',
        'migration',
        'Unassigned',
        'Abandoned',
        // A Not planned task expects nothing.
        '-',
        'Abandoned: Duplicate of #42.',
      ],
    ]);
    const issue = wrapper.get('[data-testid="report-row"] td:nth-child(2) a');
    expect(issue.attributes('href')).toBe('https://github.com/acme/api/issues/12');
    expect(wrapper.get('[data-testid="report-totals"]').text()).toContain('2 tasks');
    expect(wrapper.text()).not.toContain('Definition of Done');
  });

  it('names the repository with its host, and links the task with it, when two share a path', async () => {
    const LAB = { forge: 'gitlab', host: 'gitlab.com', path: 'acme/api' } as const;
    const { wrapper } = await mountView('/reports/2/report', {
      'GET /api/sprints/2/report': () =>
        Response.json(
          report(2, 'closed', [closedRow(), closedRow({ repo: LAB }), closedRow({ repo: WEB })]),
        ),
    });

    expect(cells(wrapper).map((row) => row[0])).toEqual([
      'github.com/acme/api',
      'gitlab.com/acme/api',
      'group/web',
    ]);
    expect(
      wrapper
        .findAll('[data-testid="report-row"] td:nth-child(3) a')
        .map((a) => a.attributes('href')),
    ).toEqual([
      '/tasks/github.com/acme/api%2312',
      '/tasks/gitlab.com/acme/api%2312',
      '/tasks/gitlab.example.com/group/web%2312',
    ]);
  });

  it('shows `-` for the end values of the active sprint', async () => {
    const { wrapper } = await mountView('/reports/3/report', {
      'GET /api/sprints/3/report': () =>
        Response.json(report(3, 'active', [activeRow({ expectedStatus: 'done' })])),
    });

    expect(wrapper.get('[data-testid="report-state"]').text()).toBe('Active');
    expect(wrapper.get('[data-testid="report-dates"]').text()).toBe('2026-11-02 → ongoing');
    expect(cells(wrapper)).toEqual([
      ['acme/api', '#12', 'Fix the login', 'bugfix', 'alice', '-', 'Done', '-'],
    ]);
  });

  it('sorts the rows on the column clicked, and in reverse on a second click', async () => {
    const { wrapper } = await mountView('/reports/2/report', {
      'GET /api/sprints/2/report': () =>
        Response.json(
          report(2, 'closed', [
            closedRow({ title: 'Beta' }),
            closedRow({ repo: WEB, number: 7, title: 'Alpha' }),
          ]),
        ),
    });
    const titles = () => cells(wrapper).map((row) => row[2]);
    expect(titles()).toEqual(['Beta', 'Alpha']);

    await wrapper.get('[data-testid="report-sort"][data-column="Title"]').trigger('click');
    expect(titles()).toEqual(['Alpha', 'Beta']);
    expect(wrapper.findAll('[data-testid="report-column"]')[2]?.attributes('aria-sort')).toBe(
      'ascending',
    );
    await wrapper.get('[data-testid="report-sort"][data-column="Title"]').trigger('click');
    expect(titles()).toEqual(['Beta', 'Alpha']);
  });

  it('shows `-` as the assignee of an issue that could not be read', async () => {
    const { wrapper } = await mountView('/reports/2/report', {
      'GET /api/sprints/2/report': () =>
        Response.json(report(2, 'closed', [closedRow({ webUrl: null, assignee: null })])),
    });

    expect(cells(wrapper).map((row) => row[4])).toEqual(['-']);
  });

  it('sorts the rows on the assignee: an unreadable issue, then unassigned tasks, then logins', async () => {
    const { wrapper } = await mountView('/reports/2/report', {
      'GET /api/sprints/2/report': () =>
        Response.json(
          report(2, 'closed', [
            closedRow({ number: 1, assignee: 'carol' }),
            closedRow({ number: 2, assignee: null }),
            closedRow({ number: 3, assignee: 'alice' }),
            closedRow({ number: 4, assignee: null, webUrl: null }),
            closedRow({ number: 5, assignee: '42bot' }),
          ]),
        ),
    });
    const assignees = () => cells(wrapper).map((row) => row[4]);
    const header = () =>
      wrapper.findAll('[data-testid="report-column"]')[4]?.attributes('aria-sort');

    await wrapper.get('[data-testid="report-sort"][data-column="Assignee"]').trigger('click');
    expect(assignees()).toEqual(['-', 'Unassigned', '42bot', 'alice', 'carol']);
    expect(header()).toBe('ascending');
    await wrapper.get('[data-testid="report-sort"][data-column="Assignee"]').trigger('click');
    expect(assignees()).toEqual(['carol', 'alice', '42bot', 'Unassigned', '-']);
    expect(header()).toBe('descending');
  });

  it('colors the projects, types and statuses, whatever the order of the rows', async () => {
    const { wrapper } = await mountView('/reports/2/report', {
      'GET /api/sprints/2/report': () =>
        Response.json(
          report(2, 'closed', [
            // Rows out of alphabetical order: the tints follow the values, not the rows.
            closedRow({ repo: WEB, number: 7, type: 'feature', statusAtEnd: 'in-progress' }),
            closedRow(),
            closedRow({ number: 8, type: null, expectedStatus: 'not-planned' }),
          ]),
        ),
    });
    const tone = (testid: string) =>
      wrapper.findAll(`[data-testid="${testid}"]`).map((cell) => {
        const pill = cell.find('[data-tone]');
        return pill.exists() ? pill.attributes('data-tone') : '-';
      });

    // The same project shares a color, two projects differ; acme/api comes first.
    expect(tone('report-project')).toEqual(['aqua', 'violet', 'violet']);
    // Types take the tints in alphabetical order: bugfix, then feature. No type: no pill.
    expect(tone('report-type')).toEqual(['aqua', 'violet', '-']);
    expect(tone('report-end')).toEqual(['blue', 'success', 'success']);
    // A Not planned task expects nothing: no pill.
    expect(tone('report-expected')).toEqual(['blue', 'blue', '-']);

    // Sorting moves the rows, each project keeps its color.
    await wrapper.get('[data-testid="report-sort"][data-column="Issue"]').trigger('click');
    expect(cells(wrapper).map((row) => row[0])).toEqual(['group/web', 'acme/api', 'acme/api']);
    expect(tone('report-project')).toEqual(['aqua', 'violet', 'violet']);
    await wrapper.get('[data-testid="report-sort"][data-column="Project"]').trigger('click');
    expect(tone('report-project')).toEqual(['violet', 'violet', 'aqua']);
  });

  it('has no filters: it shows the whole sprint whatever the URL query', async () => {
    const { wrapper, reportUrls } = await mountView('/reports/2/report?type=bugfix&status=done', {
      'GET /api/sprints/2/report': () => Response.json(report(2, 'closed', [closedRow()])),
    });

    expect(params(reportUrls[0])).toEqual([]);
    expect(wrapper.find('[data-testid="report-filter-type"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="report-filter-status"]').exists()).toBe(false);
    expect(wrapper.get('[data-testid="report-sprint-link"]').attributes('href')).toBe('/reports/2');
  });

  it('shows the warnings of the sprint history above the table', async () => {
    const { wrapper } = await mountView('/reports/2/report', {
      'GET /api/sprints/2/report': () =>
        Response.json(
          report(2, 'closed', [closedRow()], {
            warnings: [
              {
                code: 'summary-fallback',
                sprint: 2,
                task: { repo: WEB, number: 7 },
                reason: 'missing-comment',
                message:
                  'group/web#7 has no sprint 2 closing comment: its values come from the milestone summary.',
              },
            ],
          }),
        ),
    });

    const warning = wrapper.get('[data-testid="report-warnings"] [data-testid="warning"]');
    expect(warning.attributes('data-code')).toBe('summary-fallback');
    expect(wrapper.findAll('[data-testid="report-row"]')).toHaveLength(1);
  });

  it('spreads the hours each person worked over repositories and types, without saving them', async () => {
    // The example of issue #85: Robert spent 20 h on A-X and 30 h on B-Y, Benoit 30 h on A-X and
    // 20 h on B-X.
    const timeTask = (
      repo: typeof API | typeof WEB,
      number: number,
      type: string,
      assignee: string,
      hours: number,
    ) => ({
      ref: { repo, number },
      title: null,
      type,
      assignee,
      trackedHours: hours,
    });
    const { wrapper } = await mountView(
      '/reports/2/report',
      { 'GET /api/sprints/2/report': () => Response.json(report(2, 'closed', [closedRow()])) },
      {
        'GET /api/sprints/2/time': () =>
          Response.json({
            ok: true,
            sprint: 2,
            team: null,
            state: 'closed',
            source: 'closing',
            users: [
              { login: 'robert', trackedHours: 50 },
              { login: 'benoit', trackedHours: 50 },
            ],
            groups: [],
            tasks: [
              timeTask(API, 1, 'X', 'robert', 20),
              timeTask(API, 2, 'X', 'benoit', 30),
              timeTask(WEB, 3, 'Y', 'robert', 30),
              timeTask(WEB, 4, 'X', 'benoit', 20),
            ],
            warnings: [],
            repoWarnings: [],
          }),
      },
    );

    const time = wrapper.get('[data-testid="report-time"]');
    const groups = () =>
      time
        .findAll('[data-testid="report-time-group"]')
        .map((row) => row.findAll('td').map((cell) => cell.text()));
    expect(groups()).toEqual([
      ['acme/api', 'X', '50h 00m', '-'],
      ['group/web', 'Y', '30h 00m', '-'],
      ['group/web', 'X', '20h 00m', '-'],
    ]);

    const worked = (login: string) =>
      time.get(`[data-testid="report-time-user"][data-login="${login}"] input`);
    await worked('robert').setValue('30');
    await worked('benoit').setValue('20');
    expect(groups()).toEqual([
      ['acme/api', 'X', '50h 00m', '24h 00m'],
      ['group/web', 'Y', '30h 00m', '18h 00m'],
      ['group/web', 'X', '20h 00m', '8h 00m'],
    ]);
    expect(time.get('[data-testid="report-time-total"]').text()).toBe('Total100h 00m50h 00m');

    await worked('benoit').setValue('-2');
    expect(worked('benoit').attributes('aria-invalid')).toBe('true');
    expect(groups()[2]).toEqual(['group/web', 'X', '20h 00m', '-']);
  });

  it('says when nobody tracked time in the sprint', async () => {
    const { wrapper } = await mountView('/reports/3/report', {
      'GET /api/sprints/3/report': () => Response.json(report(3, 'active', [activeRow()])),
    });
    expect(wrapper.get('[data-testid="report-time-source"]').text()).toContain('up to now');
    expect(wrapper.find('[data-testid="report-time-empty"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="report-time-worked"]').exists()).toBe(false);
  });
});

describe('SprintReportView, Copy for Confluence', () => {
  const HTML =
    '<table><tbody><tr><th>Project</th><th>Issue</th></tr><tr><td>acme/api</td><td><a href="https://github.com/acme/api/issues/12">#12</a></td><td><p><strong>Blocked:</strong> Waiting for<br />the API</p><p><strong>Closing:</strong> Done</p></td></tr></tbody></table>\n';

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const reportRoute = () =>
    Response.json(
      report(2, 'closed', [
        closedRow({ title: 'Beta' }),
        closedRow({ repo: WEB, number: 7, title: 'Alpha' }),
      ]),
    );

  it('copies the report as an HTML table, in the sort of the screen', async () => {
    const { written } = stubClipboard();
    const { wrapper, reportUrls } = await mountView('/reports/2/report', {
      'GET /api/sprints/2/report': reportRoute,
      'GET /api/sprints/2/report/confluence': () =>
        Response.json({ sprint: 2, team: null, html: HTML }),
    });

    await wrapper.get('[data-testid="report-sort"][data-column="Title"]').trigger('click');
    await wrapper.get('[data-testid="report-sort"][data-column="Title"]').trigger('click');
    await wrapper.get('[data-testid="confluence-copy"]').trigger('click');
    await flushPromises();

    const exportUrl = reportUrls.find((url) => url.pathname.endsWith('/confluence'));
    expect(params(exportUrl)).toEqual([
      ['sort', 'title'],
      ['order', 'desc'],
    ]);
    expect(written).toEqual([
      {
        'text/html': HTML,
        'text/plain': 'Project\tIssue\nacme/api\t#12\tBlocked: Waiting for the API Closing: Done',
      },
    ]);
    expect(wrapper.get('[data-testid="confluence-status"]').text()).toBe(
      'Copied: paste it in a Confluence page.',
    );
  });

  it('sends the assignee sort of the screen to the export', async () => {
    stubClipboard();
    const { wrapper, reportUrls } = await mountView('/reports/2/report', {
      'GET /api/sprints/2/report': reportRoute,
      'GET /api/sprints/2/report/confluence': () =>
        Response.json({ sprint: 2, team: null, html: HTML }),
    });

    await wrapper.get('[data-testid="report-sort"][data-column="Assignee"]').trigger('click');
    await wrapper.get('[data-testid="confluence-copy"]').trigger('click');
    await flushPromises();

    expect(params(reportUrls.find((url) => url.pathname.endsWith('/confluence')))).toEqual([
      ['sort', 'assignee'],
      ['order', 'asc'],
    ]);
  });

  it('keeps the report order while the screen is not sorted', async () => {
    stubClipboard();
    const { wrapper, reportUrls } = await mountView('/reports/2/report', {
      'GET /api/sprints/2/report': reportRoute,
      'GET /api/sprints/2/report/confluence': () =>
        Response.json({ sprint: 2, team: null, html: HTML }),
    });

    await wrapper.get('[data-testid="confluence-copy"]').trigger('click');
    await flushPromises();

    expect(params(reportUrls.find((url) => url.pathname.endsWith('/confluence')))).toEqual([]);
  });

  it('says why nothing was copied', async () => {
    stubClipboard();
    const { wrapper } = await mountView('/reports/2/report', {
      'GET /api/sprints/2/report': reportRoute,
      'GET /api/sprints/2/report/confluence': () =>
        Response.json(
          { error: { code: 'unreachable', message: 'GitHub cannot be reached.', details: {} } },
          { status: 502 },
        ),
    });

    await wrapper.get('[data-testid="confluence-copy"]').trigger('click');
    await flushPromises();
    expect(wrapper.get('[data-testid="confluence-status"]').text()).toBe(
      'GitHub cannot be reached.',
    );
  });

  it('says when the browser has no rich clipboard', async () => {
    stubClipboard();
    vi.stubGlobal('ClipboardItem', undefined);
    const { wrapper } = await mountView('/reports/2/report', {
      'GET /api/sprints/2/report': reportRoute,
      'GET /api/sprints/2/report/confluence': () =>
        Response.json({ sprint: 2, team: null, html: HTML }),
    });

    await wrapper.get('[data-testid="confluence-copy"]').trigger('click');
    await flushPromises();
    expect(wrapper.get('[data-testid="confluence-status"]').text()).toBe(
      'The clipboard is not available in this browser.',
    );
  });

  it('cannot copy a report without rows', async () => {
    const { wrapper } = await mountView('/reports/2/report', {
      'GET /api/sprints/2/report': () => Response.json(report(2, 'closed', [])),
    });
    const copy = wrapper.get('[data-testid="confluence-copy"]');
    expect(copy.attributes('disabled')).toBeDefined();
    expect(wrapper.get(`[id="${copy.attributes('aria-describedby') ?? ''}"]`).text()).toBe(
      'The report has no task to copy.',
    );
  });
});
