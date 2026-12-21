import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMemoryHistory, type RouteLocationRaw } from 'vue-router';
import { createAppRouter } from '../router.js';
import { cachedOnly, fakeApi, type FakeRoutes } from '../testing/fake-api.js';
import BacklogView from './BacklogView.vue';

const API = { forge: 'github', host: 'github.com', path: 'acme/api' } as const;
const WEB = { forge: 'gitlab', host: 'gitlab.example.com', path: 'group/sub/web' } as const;
const BARE = { forge: 'github', host: 'github.com', path: 'acme/bare' } as const;

const API_RULES = {
  version: 1,
  types: {
    bugfix: { storyPoints: 'required' },
    documentation: { storyPoints: 'optional' },
  },
};
const WEB_RULES = { version: 1, types: { migration: { storyPoints: 'optional' } } };

const REPOS = {
  repos: [
    { repo: API, rules: { status: 'ok', rules: API_RULES } },
    { repo: WEB, rules: { status: 'ok', rules: WEB_RULES } },
    {
      repo: BARE,
      rules: {
        status: 'missing-rules',
        file: '.kanbai.yaml',
        defaultBranch: 'main',
        defaultRules: 'version: 1\n',
      },
    },
  ],
};

const alice = { login: 'alice', name: 'Alice Martin', avatarUrl: 'https://avatars.example/alice' };

function task(overrides: Record<string, unknown> = {}) {
  const repo = (overrides.repo as typeof API | undefined) ?? API;
  const number = (overrides.number as number | undefined) ?? 12;
  return {
    ref: `${repo.path}#${String(number)}`,
    repo,
    number,
    title: 'Fix the login',
    url: `https://${repo.host}/${repo.path}/issues/${String(number)}`,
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
    ready: false,
    readyReasons: [],
    anomalies: [],
    ...overrides,
  };
}

const ITEMS = [
  task({
    number: 12,
    title: 'Fix the login',
    priority: 'critical',
    status: 'in-progress',
    assignee: alice,
    ready: true,
  }),
  task({
    repo: WEB,
    number: 7,
    title: 'Move to Postgres',
    type: null,
    estimate: null,
    blocked: true,
    anomalies: [
      { code: 'missing-type', message: 'The issue has no type:* label.' },
      { code: 'missing-dod', message: 'The issue body has no Definition of Done section.' },
    ],
  }),
];

interface Options {
  items?: unknown[];
  warnings?: unknown[];
  routes?: FakeRoutes;
}

async function mountView(path: RouteLocationRaw = '/backlog', options: Options = {}) {
  const backlogUrls: URL[] = [];
  const bodies: { key: string; body: unknown }[] = [];
  /**
   * Records the JSON body of a write before answering it. A multipart upload is recorded as
   * `'multipart'` without reading it: reading a body that holds a jsdom `File` never resolves on
   * some platforms (Windows, Node 24.7), which would leave the route unanswered.
   */
  const record = (key: string, answer: FakeRoutes[string]) => async (request: Request) => {
    if (request.headers.get('content-type')?.startsWith('multipart/') === true) {
      bodies.push({ key, body: 'multipart' });
      return answer(request);
    }
    const text = await request.clone().text();
    bodies.push({ key, body: text === '' ? null : (JSON.parse(text) as unknown) });
    return answer(request);
  };
  const api = fakeApi({
    'GET /api/repos': cachedOnly(() => Response.json(REPOS)),
    'GET /api/sprints': () =>
      Response.json({ sprints: [], activeSprint: null, warnings: [], repoWarnings: [] }),
    'GET /api/backlog': (request) => {
      backlogUrls.push(new URL(request.url));
      return Response.json({ items: options.items ?? ITEMS, warnings: options.warnings ?? [] });
    },
    ...Object.fromEntries(
      Object.entries(options.routes ?? {}).map(([key, answer]) => [
        key,
        key.startsWith('GET ') ? answer : record(key, answer),
      ]),
    ),
  });
  const router = createAppRouter(createMemoryHistory());
  await router.push(path);
  const wrapper = mount(BacklogView, {
    global: { plugins: [router], provide: api.provide },
    attachTo: document.body,
  });
  await flushPromises();
  return { wrapper, router, api, backlogUrls, bodies };
}

type Wrapper = Awaited<ReturnType<typeof mountView>>['wrapper'];

const row = (wrapper: Wrapper, ref: string) =>
  wrapper.get(`[data-testid="backlog-row"][data-ref="${ref}"]`);
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const inDialog = <E extends HTMLElement = HTMLElement>(testId: string) =>
  dialog()?.querySelector<E>(`[data-testid="${testId}"]`) ?? null;

function setValue(element: HTMLInputElement | HTMLSelectElement | null, value: string): void {
  if (element === null) throw new Error('No such field.');
  element.value = value;
  element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? 'change' : 'input'));
}

const params = (url: URL | undefined) =>
  url === undefined ? [] : [...url.searchParams.entries()].map(([k, v]) => `${k}=${v}`);

const created = () =>
  Response.json(
    { task: task({ number: 13, title: 'Add a rate limit' }), warnings: [] },
    { status: 201 },
  );
const refusal = (code: string, message: string, status = 422) =>
  Response.json({ error: { code, message, details: {} } }, { status });

describe('BacklogView', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('renders each task with its pills, state band, estimate and assignee', async () => {
    const { wrapper } = await mountView();

    const rows = wrapper.findAll('[data-testid="backlog-row"]');
    expect(rows.map((r) => r.attributes('data-ref'))).toEqual(['acme/api#12', 'group/sub/web#7']);
    expect(wrapper.get('[data-testid="backlog-count"]').text()).toBe('2 tasks');

    const login = row(wrapper, 'acme/api#12');
    const priority = login.get<HTMLSelectElement>('[data-testid="row-priority"]');
    expect(priority.element.value).toBe('critical');
    expect(priority.classes()).toContain('bg-danger-soft');
    expect(login.get('[data-testid="row-repo"]').text()).toBe('github.com/acme/api');
    expect(login.get('[data-testid="row-number"]').text()).toBe('#12');
    expect(login.get('[data-testid="row-title"]').text()).toBe('Fix the login');
    expect(login.get('[data-testid="row-title"]').attributes('href')).toBe('/tasks/acme/api%2312');
    expect(login.get<HTMLSelectElement>('[data-testid="row-type"]').element.value).toBe('bugfix');
    expect(login.findAll('[data-testid="row-type"] option').map((option) => option.text())).toEqual(
      ['bugfix', 'documentation'],
    );
    expect(login.get<HTMLInputElement>('[data-testid="row-estimate"]').element.value).toBe('3');
    expect(login.get('[data-testid="row-assignee"] [role="img"]').attributes('aria-label')).toBe(
      'Alice Martin (alice)',
    );
    // In progress wins over Ready; both are named for screen readers.
    expect(login.attributes('data-state')).toBe('in-progress');
    expect(login.get('[data-testid="row-state"]').classes()).toContain('bg-accent');
    expect(login.get('[data-testid="row-state-label"]').text()).toBe(
      'In progress · Ready for work',
    );
    for (const gone of ['row-status', 'badge-ready', 'badge-blocked', 'badge-attention']) {
      expect(login.find(`[data-testid="${gone}"]`).exists()).toBe(false);
    }
    expect(login.find('[data-testid="row-menu-button"]').exists()).toBe(false);

    const postgres = row(wrapper, 'group/sub/web#7');
    expect(postgres.get<HTMLSelectElement>('[data-testid="row-priority"]').element.value).toBe(
      'normal',
    );
    expect(postgres.get('[data-testid="row-repo"]').text()).toBe(
      'gitlab.example.com/group/sub/web',
    );
    expect(postgres.get<HTMLSelectElement>('[data-testid="row-type"]').element.value).toBe('');
    expect(postgres.get('[data-testid="row-type"] option').text()).toBe('No type');
    expect(postgres.get<HTMLInputElement>('[data-testid="row-estimate"]').element.value).toBe('');
    expect(postgres.find('[data-testid="row-assignee"] [role="img"]').exists()).toBe(false);
    // Blocked wins over Needs attention.
    expect(postgres.attributes('data-state')).toBe('blocked');
    expect(postgres.get('[data-testid="row-state"]').classes()).toContain('bg-danger');
    expect(postgres.get('[data-testid="row-state"]').attributes('title')).toBe(
      'Blocked · Needs attention: The issue has no type:* label. The issue body has no Definition of Done section.',
    );
  });

  it('opens the task from anywhere on the card, but not from its controls', async () => {
    const { wrapper, router } = await mountView();
    const login = row(wrapper, 'acme/api#12');

    await login.get('[data-testid="row-type"]').trigger('click');
    await login.get('[data-testid="row-estimate"]').trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.path).toBe('/backlog');

    await login.get('[data-testid="row-repo"]').trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.fullPath).toBe('/tasks/acme/api%2312');
  });

  it.each([
    ['repo', 'gitlab.example.com/group/sub/web', 'repo=gitlab.example.com/group/sub/web'],
    ['type', 'migration', 'type=migration'],
    ['type', '', 'type='],
    ['priority', 'high', 'priority=high'],
    ['status', 'in-progress', 'status=in-progress'],
    ['assignee', 'alice', 'assignee=alice'],
    ['assignee', '', 'assignee='],
    ['ready', 'true', 'ready=true'],
    ['blocked', 'false', 'blocked=false'],
  ])('filter %s=%s updates the URL query and the request', async (key, value, param) => {
    const { wrapper, router, backlogUrls } = await mountView();
    expect(params(backlogUrls.at(-1))).toEqual([]);

    await wrapper.get(`[data-testid="filter-${key}"] summary`).trigger('click');
    await wrapper.get(`[data-testid="filter-option-${key}"][data-value="${value}"]`).setValue(true);
    await flushPromises();

    expect(router.currentRoute.value.query).toEqual({ [key]: [value] });
    expect(params(backlogUrls.at(-1))).toEqual([param]);
    expect(backlogUrls).toHaveLength(2);
  });

  it('combines filters, reads them from the URL and clears them', async () => {
    const { wrapper, router, backlogUrls } = await mountView(
      '/backlog?priority=critical&priority=high&assignee=&status=urgent',
    );

    // `urgent` is not a status: dropped rather than refused by the API.
    expect(params(backlogUrls[0])).toEqual(['priority=critical', 'priority=high', 'assignee=']);
    expect(wrapper.get('[data-testid="filter-count-priority"]').text()).toBe('2 selected');
    expect(wrapper.get('[data-testid="filter-toggle-assignee"]').text()).toBe(
      'Assignee: Unassigned',
    );

    await wrapper.get('[data-testid="filter-option-priority"][data-value="high"]').setValue(false);
    await flushPromises();
    expect(router.currentRoute.value.query).toEqual({ priority: ['critical'], assignee: [''] });
    expect(params(backlogUrls.at(-1))).toEqual(['priority=critical', 'assignee=']);

    await wrapper.get('[data-testid="filters-clear"]').trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.query).toEqual({});
    expect(params(backlogUrls.at(-1))).toEqual([]);
  });

  it('ticks Not ready and Not blocked with Needs attention, and unticks them', async () => {
    const { wrapper, router, backlogUrls } = await mountView('/backlog?priority=high&ready=true');
    const button = () => wrapper.get('[data-testid="filter-needs-attention"]');
    expect(button().attributes('aria-pressed')).toBe('false');

    await button().trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.query).toEqual({
      priority: ['high'],
      ready: ['false'],
      blocked: ['false'],
    });
    expect(params(backlogUrls.at(-1))).toEqual(['priority=high', 'ready=false', 'blocked=false']);
    expect(button().attributes('aria-pressed')).toBe('true');
    expect(wrapper.get('[data-testid="filter-toggle-ready"]').text()).toBe('Ready: Not ready');
    expect(wrapper.get('[data-testid="filter-toggle-blocked"]').text()).toBe(
      'Blocked: Not blocked',
    );

    await button().trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.query).toEqual({ priority: ['high'] });
    expect(params(backlogUrls.at(-1))).toEqual(['priority=high']);
    expect(button().attributes('aria-pressed')).toBe('false');
  });

  it('shows Needs attention on when the filters are Not ready and Not blocked, and only then', async () => {
    const { wrapper } = await mountView('/backlog?ready=false&blocked=false');
    const button = () => wrapper.get('[data-testid="filter-needs-attention"]');
    expect(button().attributes('aria-pressed')).toBe('true');

    await wrapper.get('[data-testid="filter-option-blocked"][data-value="true"]').setValue(true);
    await flushPromises();
    expect(button().attributes('aria-pressed')).toBe('false');
  });

  it('shows Needs attention off when Ready and Not ready are both ticked', async () => {
    const { wrapper } = await mountView('/backlog?ready=false&blocked=false');
    const button = () => wrapper.get('[data-testid="filter-needs-attention"]');

    await wrapper.get('[data-testid="filter-option-ready"][data-value="true"]').setValue(true);
    await flushPromises();
    expect(button().attributes('aria-pressed')).toBe('false');
  });

  it('drops the anomalies filter of an old URL', async () => {
    const { wrapper, backlogUrls } = await mountView('/backlog?anomalies=true&priority=high');
    expect(params(backlogUrls[0])).toEqual(['priority=high']);
    expect(wrapper.find('[data-testid="filter-anomalies"]').exists()).toBe(false);
  });

  it('sorts the backlog, keeps the sort in the URL and with the filters', async () => {
    const { wrapper, router, backlogUrls } = await mountView('/backlog?priority=critical');
    const select = wrapper.get<HTMLSelectElement>('[data-testid="backlog-sort"]');
    // Backlog order by default, not sent to the API.
    expect(select.element.value).toBe('priority');
    expect(params(backlogUrls[0])).toEqual(['priority=critical']);
    expect([...select.element.options].map((option) => option.text)).toEqual([
      'Priority',
      'Newest first',
      'Oldest first',
      'Recently updated',
      'Least recently updated',
    ]);

    await select.setValue('newest');
    await flushPromises();
    expect(router.currentRoute.value.query).toEqual({ priority: ['critical'], sort: 'newest' });
    expect(params(backlogUrls.at(-1))).toEqual(['priority=critical', 'sort=newest']);

    // Clearing the filters keeps the sort.
    await wrapper.get('[data-testid="filters-clear"]').trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.query).toEqual({ sort: 'newest' });
    expect(params(backlogUrls.at(-1))).toEqual(['sort=newest']);

    await select.setValue('priority');
    await flushPromises();
    expect(router.currentRoute.value.query).toEqual({});
  });

  it('reads the sort from the URL, and ignores a sort it does not know', async () => {
    const sorted = await mountView('/backlog?sort=recently-updated');
    expect(
      sorted.wrapper.get<HTMLSelectElement>('[data-testid="backlog-sort"]').element.value,
    ).toBe('recently-updated');
    expect(params(sorted.backlogUrls[0])).toEqual(['sort=recently-updated']);
    sorted.wrapper.unmount();

    const unknown = await mountView('/backlog?sort=title');
    expect(params(unknown.backlogUrls[0])).toEqual([]);
    expect(
      unknown.wrapper.get<HTMLSelectElement>('[data-testid="backlog-sort"]').element.value,
    ).toBe('priority');
  });

  it('offers the types of every repository and the assignees seen', async () => {
    const { wrapper } = await mountView();

    const values = (key: string) =>
      wrapper
        .findAll(`[data-testid="filter-option-${key}"]`)
        .map((option) => option.attributes('data-value'));
    expect(values('repo')).toEqual([
      'github.com/acme/api',
      'gitlab.example.com/group/sub/web',
      'github.com/acme/bare',
    ]);
    expect(values('type')).toEqual(['bugfix', 'documentation', 'migration', '']);
    expect(values('assignee')).toEqual(['', 'alice']);
    expect(values('status')).toEqual(['todo', 'in-progress']);
  });

  it('says when no task matches the filters', async () => {
    const { wrapper, router } = await mountView('/backlog?blocked=true', { items: [] });

    expect(wrapper.get('[data-testid="backlog-empty"]').text()).toContain(
      'No task matches the filters',
    );
    await wrapper.get('[data-testid="backlog-empty-clear"]').trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.query).toEqual({});
  });

  it('says when no repository is followed, with a link to Repositories', async () => {
    const { wrapper } = await mountView('/backlog', {
      items: [],
      routes: { 'GET /api/repos': cachedOnly(() => Response.json({ repos: [] })) },
    });

    const empty = wrapper.get('[data-testid="backlog-empty"]');
    expect(empty.text()).toContain('No repository followed');
    expect(empty.get('a').attributes('href')).toBe('/repositories');
  });

  it('says when the followed repositories have no open issue', async () => {
    const { wrapper } = await mountView('/backlog', { items: [] });

    const empty = wrapper.get('[data-testid="backlog-empty"]');
    expect(empty.text()).toContain('The backlog is empty');
    expect(empty.text()).toContain('No open issue in the followed repositories.');
  });

  it('warns about repositories in error, with a link to Repositories', async () => {
    const { wrapper } = await mountView('/backlog', {
      warnings: [
        { repo: BARE, code: 'missing-rules', message: 'github.com/acme/bare has no .kanbai.yaml.' },
        {
          repo: API,
          code: 'readiness-sync-failed',
          message: 'acme/api#12: the ready label could not be updated.',
        },
      ],
    });

    const banner = wrapper.get('[data-testid="repo-warnings"]');
    expect(banner.text()).toContain('One repository cannot be read: its tasks are missing.');
    expect(banner.findAll('[data-testid="repo-warning"]').map((w) => w.text())).toEqual([
      'github.com/acme/bare has no .kanbai.yaml.',
    ]);
    expect(banner.get('[data-testid="repo-warnings-link"]').attributes('href')).toBe(
      '/repositories',
    );
    const taskWarnings = wrapper.findAll('[data-testid="task-warning"]');
    expect(taskWarnings.map((w) => w.text())).toEqual([
      'acme/api#12: the ready label could not be updated.',
    ]);
    expect(taskWarnings[0]?.element.closest('[role="status"]')).not.toBeNull();
  });

  it('shows no repository banner when every repository is read', async () => {
    const { wrapper } = await mountView();

    expect(wrapper.find('[data-testid="repo-warnings"]').exists()).toBe(false);
  });

  it('creates a task, then shows it with a notice', async () => {
    const { wrapper, api, bodies } = await mountView('/backlog', {
      routes: { 'POST /api/tasks': created },
    });

    await wrapper.get('[data-testid="new-task-open"]').trigger('click');
    await flushPromises();
    expect(dialog()?.textContent).toContain('New task');
    // Repositories without valid rules cannot receive tasks.
    expect(
      [...(inDialog<HTMLSelectElement>('new-task-repo')?.options ?? [])].map((o) => o.value),
    ).toEqual(['', 'github.com/acme/api', 'gitlab.example.com/group/sub/web']);
    expect(inDialog<HTMLSelectElement>('new-task-priority')?.value).toBe('normal');

    setValue(inDialog('new-task-repo'), 'github.com/acme/api');
    await flushPromises();
    expect(
      [...(inDialog<HTMLSelectElement>('new-task-type')?.options ?? [])].map((o) => o.value),
    ).toEqual(['', 'bugfix', 'documentation']);
    // The first type of the repository is chosen until changed.
    expect(inDialog<HTMLSelectElement>('new-task-type')?.value).toBe('bugfix');
    setValue(inDialog('new-task-type'), 'bugfix');
    setValue(inDialog('new-task-priority'), 'high');
    setValue(inDialog('new-task-title'), 'Add a rate limit');
    setValue(inDialog('new-task-story-points'), '2,5');
    setValue(dialog()?.querySelector('[data-testid="markdown-input"]') ?? null, 'Too many tries.');
    setValue(inDialog('dod-text'), 'Login is limited to 5 tries');
    await flushPromises();
    inDialog('new-task-submit')?.click();
    await flushPromises();

    expect(bodies).toEqual([
      {
        key: 'POST /api/tasks',
        body: {
          repo: { host: 'github.com', path: 'acme/api' },
          title: 'Add a rate limit',
          type: 'bugfix',
          priority: 'high',
          description: 'Too many tries.',
          definitionOfDone: ['- [ ] Login is limited to 5 tries'],
          storyPoints: 2.5,
        },
      },
    ]);
    expect(dialog()).toBeNull();
    expect(wrapper.get('[data-testid="backlog-notice"]').text()).toContain(
      'Task created: acme/api#13.',
    );
    expect(wrapper.get('[data-testid="backlog-notice"] a').attributes('href')).toBe(
      '/tasks/acme/api%2313',
    );
    // Read again: the server lists the new task at its place, even before the forge does.
    expect(api.requests.filter((r) => r === 'GET /api/backlog')).toHaveLength(2);
  });

  it('creates a task of a shared repository with the team of the user by default', async () => {
    const { wrapper, bodies } = await mountView('/backlog', {
      routes: {
        'GET /api/repos': () =>
          Response.json({
            repos: [
              {
                repo: API,
                rules: { status: 'ok', rules: { ...API_RULES, teams: ['api', 'web'] } },
              },
            ],
          }),
        'GET /api/team': () => Response.json({ team: 'web' }),
        'POST /api/tasks': created,
      },
    });
    await wrapper.get('[data-testid="new-task-open"]').trigger('click');
    await flushPromises();

    expect(
      [...(inDialog<HTMLSelectElement>('new-task-team')?.options ?? [])].map((o) => o.value),
    ).toEqual(['', 'api', 'web']);
    expect(inDialog<HTMLSelectElement>('new-task-team')?.value).toBe('web');
    setValue(inDialog('new-task-title'), 'Share the cache');
    setValue(inDialog('new-task-story-points'), '1');
    await flushPromises();
    inDialog('new-task-submit')?.click();
    await flushPromises();

    expect(bodies).toEqual([
      {
        key: 'POST /api/tasks',
        body: expect.objectContaining({ title: 'Share the cache', team: 'web' }) as object,
      },
    ]);
  });

  it('creates a task assigned to a user picked among the users of the repository', async () => {
    const { wrapper, api, bodies } = await mountView('/backlog', {
      routes: {
        'GET /api/repos/github.com/acme/api/users': () =>
          Response.json({
            users: [alice, { login: 'bob', name: null, avatarUrl: '' }],
          }),
        'POST /api/tasks': created,
      },
    });
    await wrapper.get('[data-testid="new-task-open"]').trigger('click');
    await flushPromises();
    // No repository chosen yet: nobody to suggest.
    expect(inDialog<HTMLInputElement>('new-task-assignee')?.disabled).toBe(true);

    setValue(inDialog('new-task-repo'), 'github.com/acme/api');
    await flushPromises();
    const field = inDialog<HTMLInputElement>('new-task-assignee');
    const labelId = field?.getAttribute('aria-labelledby') ?? '';
    expect(document.getElementById(labelId)?.textContent).toBe('Assignee (optional)');
    field?.dispatchEvent(new FocusEvent('focus'));
    await flushPromises();
    expect(api.requests).toContain('GET /api/repos/github.com/acme/api/users');
    const options = [...(dialog()?.querySelectorAll('[data-testid="assign-candidate"]') ?? [])];
    expect(options.map((option) => option.getAttribute('data-login'))).toEqual(['alice', 'bob']);
    (options[1] as HTMLElement).click();
    await flushPromises();
    expect(field?.value).toBe('bob');

    setValue(inDialog('new-task-title'), 'Add a rate limit');
    setValue(inDialog('new-task-story-points'), '1');
    await flushPromises();
    inDialog('new-task-submit')?.click();
    await flushPromises();

    expect(bodies).toEqual([
      {
        key: 'POST /api/tasks',
        body: expect.objectContaining({ title: 'Add a rate limit', assignee: 'bob' }) as object,
      },
    ]);
  });

  it('marks the assignee field when the server refuses the login', async () => {
    const { wrapper, bodies } = await mountView('/backlog', {
      routes: {
        'POST /api/tasks': () => refusal('invalid-assignee', 'The assignee login cannot be empty.'),
      },
    });
    await wrapper.get('[data-testid="new-task-open"]').trigger('click');
    await flushPromises();
    setValue(inDialog('new-task-repo'), 'github.com/acme/api');
    setValue(inDialog('new-task-title'), 'Add a rate limit');
    setValue(inDialog('new-task-assignee'), '@carol ');
    await flushPromises();
    inDialog('new-task-submit')?.click();
    await flushPromises();

    expect(bodies[0]?.body).toMatchObject({ assignee: 'carol' });
    expect(inDialog('new-task-error-assignee')?.textContent?.trim()).toBe(
      'The assignee login cannot be empty.',
    );
    expect(inDialog('new-task-assignee')?.getAttribute('aria-invalid')).toBe('true');
    expect(inDialog('new-task-error')).toBeNull();
  });

  it('attaches a file on GitLab, previews it, and warns when the repository changes', async () => {
    const markdown = '![shot](/uploads/abc/shot.png)';
    const { wrapper, bodies } = await mountView('/backlog', {
      routes: {
        'POST /api/repos/gitlab.example.com/group/sub/web/uploads': () =>
          Response.json(
            {
              file: {
                name: 'shot.png',
                url: 'u',
                uploadsUrl: 'https://gitlab.example.com/-/project/7',
                markdown,
              },
            },
            { status: 201 },
          ),
      },
    });
    await wrapper.get('[data-testid="new-task-open"]').trigger('click');
    await flushPromises();
    setValue(inDialog('new-task-repo'), 'gitlab.example.com/group/sub/web');
    await flushPromises();

    const input = inDialog<HTMLInputElement>('markdown-file-input');
    if (input === null) throw new Error('No file input.');
    Object.defineProperty(input, 'files', { value: [new File(['png'], 'shot.png')] });
    input.dispatchEvent(new Event('change'));
    await vi.waitFor(() =>
      expect(inDialog<HTMLTextAreaElement>('markdown-input')?.value).toBe(`${markdown}\n`),
    );
    expect(bodies).toEqual([
      { key: 'POST /api/repos/gitlab.example.com/group/sub/web/uploads', body: 'multipart' },
    ]);
    inDialog('markdown-tab-preview')?.click();
    await flushPromises();
    expect(inDialog('markdown-preview')?.querySelector('img')?.getAttribute('src')).toBe(
      'https://gitlab.example.com/-/project/7/uploads/abc/shot.png',
    );
    expect(inDialog('new-task-uploads-elsewhere')).toBeNull();

    setValue(inDialog('new-task-repo'), 'github.com/acme/api');
    await flushPromises();
    expect(inDialog('new-task-uploads-elsewhere')?.textContent).toContain(
      'The files attached above are stored in gitlab.example.com/group/sub/web',
    );
  });

  it('keeps the repository while a file uploads, since the file belongs to its project', async () => {
    let answer: (response: Response) => void = () => undefined;
    const { wrapper } = await mountView('/backlog', {
      routes: {
        'POST /api/repos/gitlab.example.com/group/sub/web/uploads': () =>
          new Promise<Response>((resolve) => (answer = resolve)),
      },
    });
    await wrapper.get('[data-testid="new-task-open"]').trigger('click');
    await flushPromises();
    setValue(inDialog('new-task-repo'), 'gitlab.example.com/group/sub/web');
    await flushPromises();
    const input = inDialog<HTMLInputElement>('markdown-file-input');
    if (input === null) throw new Error('No file input.');
    Object.defineProperty(input, 'files', { value: [new File(['png'], 'shot.png')] });
    input.dispatchEvent(new Event('change'));
    await flushPromises();

    expect(inDialog<HTMLSelectElement>('new-task-repo')?.disabled).toBe(true);
    expect(inDialog<HTMLButtonElement>('new-task-submit')?.disabled).toBe(true);
    answer(
      Response.json(
        {
          file: {
            name: 'shot.png',
            url: 'u',
            uploadsUrl: 'https://gitlab.example.com/-/project/7',
            markdown: '![shot](/uploads/abc/shot.png)',
          },
        },
        { status: 201 },
      ),
    );
    await vi.waitFor(() =>
      expect(inDialog<HTMLSelectElement>('new-task-repo')?.disabled).toBe(false),
    );
    setValue(inDialog('new-task-repo'), 'github.com/acme/api');
    await flushPromises();
    expect(inDialog('new-task-uploads-elsewhere')?.textContent).toContain(
      'gitlab.example.com/group/sub/web',
    );
  });

  it('has no team field for a repository without teams', async () => {
    const { wrapper } = await mountView();
    await wrapper.get('[data-testid="new-task-open"]').trigger('click');
    await flushPromises();
    setValue(inDialog('new-task-repo'), 'github.com/acme/api');
    await flushPromises();
    expect(inDialog('new-task-team')).toBeNull();
  });

  it('marks the story points optional only when the type allows it', async () => {
    const { wrapper } = await mountView();
    await wrapper.get('[data-testid="new-task-open"]').trigger('click');
    await flushPromises();

    setValue(inDialog('new-task-repo'), 'github.com/acme/api');
    await flushPromises();
    setValue(inDialog('new-task-type'), 'documentation');
    await flushPromises();
    expect(inDialog('new-task-points-label')?.textContent).toBe('Story points (optional)');

    setValue(inDialog('new-task-type'), 'bugfix');
    await flushPromises();
    expect(inDialog('new-task-points-label')?.textContent).toBe('Story points');
  });

  it('shows a dod-required refusal next to the Definition of Done', async () => {
    const { wrapper } = await mountView('/backlog', {
      routes: {
        'POST /api/tasks': () =>
          refusal('dod-required', 'The Definition of Done needs at least one criterion.'),
      },
    });
    await wrapper.get('[data-testid="new-task-open"]').trigger('click');
    await flushPromises();

    setValue(inDialog('new-task-repo'), 'github.com/acme/api');
    setValue(inDialog('new-task-type'), 'bugfix');
    setValue(inDialog('new-task-title'), 'Add a rate limit');
    await flushPromises();
    inDialog('new-task-submit')?.click();
    await flushPromises();

    expect(dialog()).not.toBeNull();
    const field = inDialog('new-task-dod');
    expect(field?.querySelector('[data-testid="new-task-error-dod"]')?.textContent?.trim()).toBe(
      'The Definition of Done needs at least one criterion.',
    );
    expect(inDialog('new-task-error')).toBeNull();
    expect(inDialog('new-task-error-title')).toBeNull();
  });

  it('shows other field refusals next to their field, and the rest under the form', async () => {
    let answer = refusal('invalid-title', 'The title cannot be empty.');
    const { wrapper } = await mountView('/backlog', {
      routes: { 'POST /api/tasks': () => answer },
    });
    await wrapper.get('[data-testid="new-task-open"]').trigger('click');
    await flushPromises();
    setValue(inDialog('new-task-repo'), 'github.com/acme/api');
    await flushPromises();

    inDialog('new-task-submit')?.click();
    await flushPromises();
    expect(inDialog('new-task-error-title')?.textContent?.trim()).toBe(
      'The title cannot be empty.',
    );

    answer = refusal('forge-error', 'GitHub answered 502.', 502);
    inDialog('new-task-submit')?.click();
    await flushPromises();
    expect(inDialog('new-task-error-title')).toBeNull();
    expect(inDialog('new-task-error')?.textContent?.trim()).toBe('GitHub answered 502.');

    setValue(inDialog('new-task-story-points'), 'three');
    inDialog('new-task-submit')?.click();
    await flushPromises();
    expect(inDialog('new-task-error-story-points')?.textContent?.trim()).toBe(
      'Enter a number of story points, 0 or more, or leave it empty.',
    );
  });

  it('shows a new priority at once, writes it, then checks it and reads the backlog again', async () => {
    let answer: (response: Response) => void = () => undefined;
    const { wrapper, api, bodies } = await mountView('/backlog', {
      routes: {
        'PUT /api/tasks/github.com/acme/api/12/priority': () =>
          new Promise<Response>((resolve) => (answer = resolve)),
        'PUT /api/tasks/gitlab.example.com/group/sub/web/7/type': () =>
          Response.json({ task: task(), warnings: [] }),
      },
    });

    const login = row(wrapper, 'acme/api#12');
    expect(
      login.findAll('[data-testid="row-priority"] option').map((option) => option.text()),
    ).toEqual(['Critical', 'High', 'Normal', 'Low']);
    await login.get('[data-testid="row-priority"]').setValue('low');
    await flushPromises();
    const priority = login.get<HTMLSelectElement>('[data-testid="row-priority"]');
    expect(priority.element.value).toBe('low');
    expect(priority.classes()).toContain('bg-tint-aqua-bg');
    expect(login.get('[data-testid="row-priority-status"]').attributes('data-state')).toBe(
      'saving',
    );

    answer(Response.json({ task: task(), warnings: [] }));
    await flushPromises();
    expect(login.get('[data-testid="row-priority-status"]').attributes('data-state')).toBe('saved');
    expect(wrapper.find('[data-testid="backlog-notice"]').exists()).toBe(false);

    const postgres = row(wrapper, 'group/sub/web#7');
    expect(
      postgres.findAll('[data-testid="row-type"] option').map((option) => option.text()),
    ).toEqual(['No type', 'migration']);
    await postgres.get('[data-testid="row-type"]').setValue('migration');
    await flushPromises();

    expect(bodies).toEqual([
      { key: 'PUT /api/tasks/github.com/acme/api/12/priority', body: { priority: 'low' } },
      {
        key: 'PUT /api/tasks/gitlab.example.com/group/sub/web/7/type',
        body: { type: 'migration' },
      },
    ]);
    expect(api.requests.filter((r) => r === 'GET /api/backlog')).toHaveLength(3);
  });

  it('offers to start a sprint when none is active, else names the active one and links to its closing', async () => {
    const sprints = (list: unknown[], activeSprint: number | null) => () =>
      Response.json({ sprints: list, activeSprint, warnings: [], repoWarnings: [] });
    const none = await mountView('/backlog', { routes: { 'GET /api/sprints': sprints([], null) } });
    expect(none.wrapper.get('[data-testid="plan-sprint"]').text()).toBe('Start a sprint');
    expect(none.wrapper.find('[data-testid="backlog-refresh"]').exists()).toBe(false);
    expect(none.wrapper.find('[data-testid="close-sprint-link"]').exists()).toBe(false);
    none.wrapper.unmount();

    const active = await mountView('/backlog', {
      routes: {
        'GET /api/sprints': sprints(
          [
            {
              number: 5,
              team: 'api',
              name: 'Sprint 5 · api',
              state: 'active',
              repos: [],
              startedOn: '2026-11-16',
              closedOn: null,
              totals: null,
            },
          ],
          5,
        ),
      },
    });
    expect(active.wrapper.find('[data-testid="plan-sprint"]').exists()).toBe(false);
    expect(active.wrapper.get('[data-testid="active-sprint"]').text()).toBe(
      'Sprint 5 · api is active.',
    );
    const close = active.wrapper.get('[data-testid="close-sprint-link"]');
    expect(close.text()).toBe('Close the sprint');
    expect(close.attributes('href')).toBe('/sprints/close?from=backlog');
  });

  it('tells which sprint the closing just closed, with a link to its report, once', async () => {
    const first = await mountView({
      path: '/backlog',
      state: { closedSprint: { title: 'Sprint 5 · api', number: 5 } },
    });
    const notice = first.wrapper.get('[data-testid="backlog-notice"]');
    expect(notice.text()).toBe('Sprint 5 · api closed. Open its report');
    expect(notice.get('a').attributes('href')).toBe('/reports/5/report');
    expect(first.router.options.history.state['closedSprint']).toBeNull();
    first.wrapper.unmount();

    const again = await mountView('/backlog');
    expect(again.wrapper.find('[data-testid="backlog-notice"]').exists()).toBe(false);
  });

  describe('sprint menu', () => {
    const SPRINT_5 = {
      number: 5,
      team: null,
      name: 'Sprint 5',
      state: 'active',
      repos: [],
      startedOn: '2026-11-16',
      closedOn: null,
      totals: null,
    };
    const sprintRoutes = (extra: FakeRoutes = {}): FakeRoutes => ({
      'GET /api/sprints': () =>
        Response.json({ sprints: [SPRINT_5], activeSprint: 5, warnings: [], repoWarnings: [] }),
      ...extra,
    });
    const items = [
      task({ number: 12, title: 'In the sprint', milestone: 'Sprint 5' }),
      task({ repo: WEB, number: 7, title: 'Queued', nextSprint: true }),
      task({ number: 13, title: 'Free' }),
    ];
    const menuItems = () =>
      [...document.querySelectorAll<HTMLButtonElement>('[data-testid="sprint-menu-item"]')].map(
        (item) => [item.dataset.action, item.textContent.trim(), item.disabled],
      );
    const choose = (action: string) => {
      document
        .querySelector<HTMLButtonElement>(
          `[data-testid="sprint-menu-item"][data-action="${action}"]`,
        )
        ?.click();
    };
    const ok = () => Response.json({ task: task(), warnings: [] });

    it('hides the tasks of the active sprint until the filters bar shows them', async () => {
      const { wrapper, router, backlogUrls } = await mountView('/backlog', {
        items,
        routes: sprintRoutes(),
      });
      const refs = () =>
        wrapper.findAll('[data-testid="backlog-row"]').map((r) => r.attributes('data-ref'));
      expect(refs()).toEqual(['group/sub/web#7', 'acme/api#13']);
      expect(wrapper.get('[data-testid="backlog-count"]').text()).toBe(
        '2 tasks · 1 in Sprint 5 hidden',
      );
      const toggle = wrapper.get('[data-testid="filter-toggle-sprintTasks"]');
      expect(toggle.text()).toBe('Sprint 5 tasks: hidden');

      const reads = backlogUrls.length;
      await wrapper
        .get('[data-testid="filter-option-sprintTasks"][data-value="shown"]')
        .setValue(true);
      await flushPromises();
      expect(router.currentRoute.value.fullPath).toBe('/backlog?sprintTasks=shown');
      // Shown and hidden come from the same read: the server is not asked again.
      expect(backlogUrls.length).toBe(reads);
      expect(backlogUrls.at(-1)?.search).not.toContain('sprintTasks');
      expect(refs()).toEqual(['acme/api#12', 'group/sub/web#7', 'acme/api#13']);
      expect(toggle.text()).toBe('Sprint 5 tasks: shown');
      expect(wrapper.get('[data-testid="backlog-count"]').text()).toBe('3 tasks');

      // Clear filters keeps the choice: it is not a filter.
      await wrapper
        .get('[data-testid="filter-option-priority"][data-value="critical"]')
        .setValue(true);
      await flushPromises();
      await wrapper.get('[data-testid="filters-clear"]').trigger('click');
      await flushPromises();
      expect(router.currentRoute.value.fullPath).toBe('/backlog?sprintTasks=shown');

      await wrapper
        .get('[data-testid="filter-option-sprintTasks"][data-value="hidden"]')
        .setValue(true);
      await flushPromises();
      expect(router.currentRoute.value.fullPath).toBe('/backlog');
      expect(refs()).toEqual(['group/sub/web#7', 'acme/api#13']);
    });

    it('says so when every task listed is in the active sprint, and shows them on demand', async () => {
      const { wrapper, router } = await mountView('/backlog', {
        items: [items[0]],
        routes: sprintRoutes(),
      });
      const empty = wrapper.get('[data-testid="backlog-empty"]');
      expect(empty.text()).toContain('Every open task is in Sprint 5');
      await wrapper.get('[data-testid="backlog-empty-show-sprint"]').trigger('click');
      await flushPromises();
      expect(router.currentRoute.value.fullPath).toBe('/backlog?sprintTasks=shown');
      expect(row(wrapper, 'acme/api#12').text()).toContain('In the sprint');
      // The button went away with the message: the list that replaced it has the focus.
      expect(document.activeElement).toBe(wrapper.get('[data-testid="backlog-list"]').element);
    });

    it('says the filters match only tasks of the hidden sprint, rather than nothing', async () => {
      const { wrapper } = await mountView('/backlog?priority=critical', {
        items: [{ ...items[0], priority: 'critical' }],
        routes: sprintRoutes(),
      });
      expect(wrapper.get('[data-testid="backlog-empty"]').text()).toContain(
        'Every task that matches the filters is in Sprint 5',
      );
      expect(wrapper.find('[data-testid="backlog-empty-show-sprint"]').exists()).toBe(true);
    });

    it('lists nothing until it knows which sprint is active, so no row comes and goes', async () => {
      let answerSprints: () => void = () => undefined;
      const sprintsRead = new Promise<void>((resolve) => (answerSprints = resolve));
      const { wrapper } = await mountView('/backlog', {
        items,
        routes: sprintRoutes({
          'GET /api/sprints': async () => {
            await sprintsRead;
            return Response.json({
              sprints: [SPRINT_5],
              activeSprint: 5,
              warnings: [],
              repoWarnings: [],
            });
          },
        }),
      });
      expect(wrapper.find('[data-testid="backlog-row"]').exists()).toBe(false);
      expect(wrapper.find('[data-testid="backlog-count"]').exists()).toBe(false);
      expect(wrapper.text()).toContain('Loading…');

      answerSprints();
      await flushPromises();
      expect(
        wrapper.findAll('[data-testid="backlog-row"]').map((r) => r.attributes('data-ref')),
      ).toEqual(['group/sub/web#7', 'acme/api#13']);
    });

    it('lists the backlog when the sprints cannot be read, hiding nothing', async () => {
      const { wrapper } = await mountView('/backlog', {
        items,
        routes: {
          'GET /api/sprints': () =>
            Response.json(
              { error: { code: 'forge-error', message: 'The forge failed.', details: {} } },
              { status: 502 },
            ),
        },
      });
      expect(wrapper.find('[data-testid="backlog-sprint-error"]').exists()).toBe(true);
      expect(wrapper.findAll('[data-testid="backlog-row"]')).toHaveLength(3);
    });

    it('offers no sprint tasks choice while no sprint is active', async () => {
      const { wrapper } = await mountView('/backlog?sprintTasks=shown', { items });
      expect(wrapper.find('[data-testid="filter-sprintTasks"]').exists()).toBe(false);
      expect(wrapper.findAll('[data-testid="backlog-row"]')).toHaveLength(3);
    });

    it('shows where each task stands in the sprints', async () => {
      const { wrapper } = await mountView('/backlog?sprintTasks=shown', {
        items,
        routes: sprintRoutes(),
      });
      expect(row(wrapper, 'acme/api#12').get('[data-testid="row-sprint"]').text()).toBe('Sprint 5');
      expect(row(wrapper, 'group/sub/web#7').find('[data-testid="row-next-sprint"]').exists()).toBe(
        true,
      );
      expect(row(wrapper, 'acme/api#13').find('[data-testid="row-sprint"]').exists()).toBe(false);
    });

    it('takes a task out of the active sprint from a right click, after confirmation', async () => {
      const { wrapper, bodies, backlogUrls } = await mountView('/backlog?sprintTasks=shown', {
        items,
        routes: sprintRoutes({ 'DELETE /api/sprints/active/tasks': ok }),
      });
      await row(wrapper, 'acme/api#12').trigger('contextmenu', { clientX: 40, clientY: 50 });
      await flushPromises();
      expect(menuItems()).toEqual([['remove-active', 'Remove from Sprint 5', false]]);

      choose('remove-active');
      await flushPromises();
      expect(document.querySelector('[data-testid="sprint-menu"]')).toBeNull();
      expect(dialog()?.textContent).toContain('Remove acme/api#12 from Sprint 5?');
      expect(bodies).toEqual([]);

      const reads = backlogUrls.length;
      inDialog('confirm-confirm')?.click();
      await flushPromises();
      expect(bodies).toEqual([
        {
          key: 'DELETE /api/sprints/active/tasks',
          body: { repo: { host: 'github.com', path: 'acme/api' }, number: 12 },
        },
      ]);
      expect(dialog()).toBeNull();
      expect(backlogUrls.length).toBe(reads + 1);
      // The focus is back on the menu button of the row.
      expect(document.activeElement).toBe(
        row(wrapper, 'acme/api#12').get('[data-testid="row-menu"]').element,
      );
      expect(wrapper.get('[data-testid="backlog-notice"]').text()).toContain(
        'acme/api#12 was removed from Sprint 5.',
      );
    });

    it('adds a task to the next sprint from its menu button, and cancels without writing', async () => {
      const { wrapper, bodies } = await mountView('/backlog', {
        items,
        routes: sprintRoutes({ 'POST /api/sprints/next/tasks': ok }),
      });
      await row(wrapper, 'acme/api#13').get('[data-testid="row-menu"]').trigger('click');
      await flushPromises();
      expect(menuItems()).toEqual([
        ['add-active', 'Add to Sprint 5', false],
        ['add-next', 'Add to the next sprint', false],
      ]);
      choose('add-next');
      await flushPromises();
      inDialog('confirm-cancel')?.click();
      await flushPromises();
      expect(bodies).toEqual([]);

      await row(wrapper, 'acme/api#13').trigger('contextmenu');
      choose('add-next');
      await flushPromises();
      inDialog('confirm-confirm')?.click();
      await flushPromises();
      expect(bodies).toEqual([
        {
          key: 'POST /api/sprints/next/tasks',
          body: { repo: { host: 'github.com', path: 'acme/api' }, number: 13 },
        },
      ]);
    });

    it('adds a task to the active sprint from the menu, after confirmation', async () => {
      const { wrapper, bodies } = await mountView('/backlog', {
        items,
        routes: sprintRoutes({ 'POST /api/sprints/active/tasks': ok }),
      });
      await row(wrapper, 'acme/api#13').trigger('contextmenu');
      await flushPromises();
      choose('add-active');
      await flushPromises();
      expect(dialog()?.textContent).toContain('Add acme/api#13 to Sprint 5?');
      inDialog('confirm-confirm')?.click();
      await flushPromises();
      expect(bodies).toEqual([
        {
          key: 'POST /api/sprints/active/tasks',
          body: { repo: { host: 'github.com', path: 'acme/api' }, number: 13 },
        },
      ]);
      expect(wrapper.get('[data-testid="backlog-notice"]').text()).toContain(
        'acme/api#13 was added to Sprint 5.',
      );
    });

    it('moves the focus to the next row when the task added to the sprint is hidden', async () => {
      let added = false;
      const { wrapper } = await mountView('/backlog', {
        items,
        routes: sprintRoutes({
          'POST /api/sprints/active/tasks': () => {
            added = true;
            return ok();
          },
          'GET /api/backlog': () =>
            Response.json({
              items: added ? [items[0], { ...items[1], milestone: 'Sprint 5' }, items[2]] : items,
              warnings: [],
            }),
        }),
      });
      // Listed: #7 then #13. #7 joins the sprint and leaves the list: #13 takes its place.
      await row(wrapper, 'group/sub/web#7').get('[data-testid="row-menu"]').trigger('click');
      await flushPromises();
      choose('add-active');
      await flushPromises();
      inDialog('confirm-confirm')?.click();
      await flushPromises();
      expect(wrapper.find('[data-ref="group/sub/web#7"]').exists()).toBe(false);
      expect(document.activeElement).toBe(
        row(wrapper, 'acme/api#13').get('[data-testid="row-menu"]').element,
      );
    });

    it('moves the focus to the row now at its place when a middle row joins the sprint', async () => {
      const third = task({ number: 14, title: 'Third' });
      let added = false;
      const { wrapper } = await mountView('/backlog', {
        items: [items[1], items[2], third],
        routes: sprintRoutes({
          'POST /api/sprints/active/tasks': () => {
            added = true;
            return ok();
          },
          'GET /api/backlog': () =>
            Response.json({
              items: [items[1], { ...items[2], milestone: added ? 'Sprint 5' : null }, third],
              warnings: [],
            }),
        }),
      });
      // Listed: #7, #13, #14. #13 joins the sprint: #14, now second, gets the focus.
      await row(wrapper, 'acme/api#13').get('[data-testid="row-menu"]').trigger('click');
      await flushPromises();
      choose('add-active');
      await flushPromises();
      inDialog('confirm-confirm')?.click();
      await flushPromises();
      expect(wrapper.find('[data-ref="acme/api#13"]').exists()).toBe(false);
      expect(document.activeElement).toBe(
        row(wrapper, 'acme/api#14').get('[data-testid="row-menu"]').element,
      );
    });

    it('moves the focus to the row before when the last row listed joins the sprint', async () => {
      let added = false;
      const { wrapper } = await mountView('/backlog', {
        items,
        routes: sprintRoutes({
          'POST /api/sprints/active/tasks': () => {
            added = true;
            return ok();
          },
          'GET /api/backlog': () =>
            Response.json({
              items: added ? [items[0], items[1], { ...items[2], milestone: 'Sprint 5' }] : items,
              warnings: [],
            }),
        }),
      });
      // Listed: #7 then #13, the last one. #13 joins the sprint: #7 gets the focus.
      await row(wrapper, 'acme/api#13').get('[data-testid="row-menu"]').trigger('click');
      await flushPromises();
      choose('add-active');
      await flushPromises();
      inDialog('confirm-confirm')?.click();
      await flushPromises();
      expect(wrapper.find('[data-ref="acme/api#13"]').exists()).toBe(false);
      expect(document.activeElement).toBe(
        row(wrapper, 'group/sub/web#7').get('[data-testid="row-menu"]').element,
      );
    });

    it('leaves the focus where the user moved it while the backlog was read again', async () => {
      let added = false;
      let answerRead: () => void = () => undefined;
      const { wrapper } = await mountView('/backlog', {
        items,
        routes: sprintRoutes({
          'POST /api/sprints/active/tasks': () => {
            added = true;
            return ok();
          },
          'GET /api/backlog': async () => {
            if (added) await new Promise<void>((resolve) => (answerRead = resolve));
            return Response.json({
              items: added ? [items[0], { ...items[1], milestone: 'Sprint 5' }, items[2]] : items,
              warnings: [],
            });
          },
        }),
      });
      await row(wrapper, 'group/sub/web#7').get('[data-testid="row-menu"]').trigger('click');
      await flushPromises();
      choose('add-active');
      await flushPromises();
      inDialog('confirm-confirm')?.click();
      await flushPromises();
      // While the backlog is read again, the user moves on to the sort.
      const sortSelect = wrapper.get<HTMLSelectElement>('[data-testid="backlog-sort"]').element;
      sortSelect.focus();
      answerRead();
      await flushPromises();
      expect(wrapper.find('[data-ref="group/sub/web#7"]').exists()).toBe(false);
      expect(document.activeElement).toBe(sortSelect);
    });

    it('moves the focus to the empty list when the last task listed joins the sprint', async () => {
      let added = false;
      const { wrapper } = await mountView('/backlog', {
        items: [items[0], items[2]],
        routes: sprintRoutes({
          'POST /api/sprints/active/tasks': () => {
            added = true;
            return ok();
          },
          'GET /api/backlog': () =>
            Response.json({
              items: [items[0], { ...items[2], milestone: added ? 'Sprint 5' : null }],
              warnings: [],
            }),
        }),
      });
      await row(wrapper, 'acme/api#13').get('[data-testid="row-menu"]').trigger('click');
      await flushPromises();
      choose('add-active');
      await flushPromises();
      inDialog('confirm-confirm')?.click();
      await flushPromises();
      expect(document.activeElement).toBe(
        wrapper.get('[data-testid="backlog-empty-show-sprint"]').element,
      );
    });

    it('offers to take a queued task out of the next sprint, and keeps a refusal in the dialog', async () => {
      const { wrapper, api } = await mountView('/backlog', {
        items,
        routes: sprintRoutes({
          'DELETE /api/sprints/next/tasks': () =>
            refusal('not-in-next-sprint', 'group/sub/web#7 is not in the next sprint.', 409),
        }),
      });
      await row(wrapper, 'group/sub/web#7').trigger('contextmenu');
      await flushPromises();
      expect(menuItems()).toEqual([
        ['add-active', 'Add to Sprint 5', false],
        ['remove-next', 'Remove from the next sprint', false],
      ]);
      choose('remove-next');
      await flushPromises();
      const reads = api.requests.filter((r) => r === 'GET /api/backlog').length;
      inDialog('confirm-confirm')?.click();
      await flushPromises();
      expect(dialog()?.textContent).toContain('group/sub/web#7 is not in the next sprint.');
      // The forge changed meanwhile: the backlog is read again.
      expect(api.requests.filter((r) => r === 'GET /api/backlog')).toHaveLength(reads + 1);
    });

    it('shows why an entry cannot be used, and closes a menu with no usable entry with Escape', async () => {
      const { wrapper } = await mountView('/backlog', {
        items: [task({ number: 20, title: 'Elsewhere', otherSprint: 'Sprint 3 · web' })],
        routes: sprintRoutes(),
      });
      const button = row(wrapper, 'acme/api#20').get('[data-testid="row-menu"]');
      expect(button.attributes('aria-expanded')).toBe('false');
      await button.trigger('click');
      await flushPromises();
      expect(button.attributes('aria-expanded')).toBe('true');
      expect(
        [...document.querySelectorAll('[data-testid="sprint-menu-reason"]')].map((reason) =>
          reason.textContent.trim(),
        ),
      ).toEqual([
        'The task is in Sprint 3 · web, a sprint of another team that is still open: take it out of that sprint first.',
        'The task is in Sprint 3 · web, a sprint of another team that is still open: take it out of that sprint first.',
      ]);
      const menu = document.querySelector<HTMLElement>('[data-testid="sprint-menu"]');
      expect(document.activeElement).toBe(menu);
      menu?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await flushPromises();
      expect(document.querySelector('[data-testid="sprint-menu"]')).toBeNull();
    });

    it('closes the menu with Escape, and keeps the browser menu in fields and with Shift', async () => {
      const { wrapper } = await mountView('/backlog', { items, routes: sprintRoutes() });
      await row(wrapper, 'acme/api#13').trigger('contextmenu');
      await flushPromises();
      document
        .querySelector('[data-testid="sprint-menu"]')
        ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await flushPromises();
      expect(document.querySelector('[data-testid="sprint-menu"]')).toBeNull();

      await row(wrapper, 'acme/api#13').trigger('contextmenu', { shiftKey: true });
      await row(wrapper, 'acme/api#13').get('[data-testid="row-estimate"]').trigger('contextmenu');
      await flushPromises();
      expect(document.querySelector('[data-testid="sprint-menu"]')).toBeNull();
    });
  });

  it.each([
    {
      failure: () =>
        Response.json({
          sprints: [],
          activeSprint: null,
          warnings: [],
          repoWarnings: [
            { repo: API, code: 'unreachable', message: 'Milestones are unavailable.' },
          ],
        }),
      notice: 'backlog-sprint-warnings',
    },
    {
      failure: () =>
        Response.json(
          { error: { code: 'forge-unavailable', message: 'Milestones are unavailable.' } },
          { status: 502 },
        ),
      notice: 'backlog-sprint-error',
    },
  ])('waits for a complete sprint read after $notice', async ({ failure, notice }) => {
    let reads = 0;
    const routes: FakeRoutes = {
      'GET /api/sprints': () => {
        reads += 1;
        if (reads === 1) return failure();
        return Response.json({
          sprints: [],
          activeSprint: null,
          warnings: [],
          repoWarnings: [],
        });
      },
    };
    const incomplete = await mountView('/backlog', { routes });
    expect(incomplete.wrapper.get(`[data-testid="${notice}"]`).text()).toContain(
      'Milestones are unavailable.',
    );
    expect(incomplete.wrapper.find('[data-testid="close-sprint-link"]').exists()).toBe(false);
    expect(incomplete.wrapper.find('[data-testid="plan-sprint"]').exists()).toBe(false);
    incomplete.wrapper.unmount();

    const complete = await mountView('/backlog', { routes });
    expect(complete.wrapper.find(`[data-testid="${notice}"]`).exists()).toBe(false);
    expect(complete.wrapper.find('[data-testid="plan-sprint"]').exists()).toBe(true);
  });
  it('puts the old value back with a cross when a change is refused', async () => {
    const { wrapper } = await mountView('/backlog', {
      routes: {
        'PUT /api/tasks/github.com/acme/api/12/type': () =>
          refusal('unknown-type', 'documentation is not a type of acme/api.'),
      },
    });

    const login = row(wrapper, 'acme/api#12');
    await login.get('[data-testid="row-type"]').setValue('documentation');
    await flushPromises();

    expect(login.get<HTMLSelectElement>('[data-testid="row-type"]').element.value).toBe('bugfix');
    expect(login.get('[data-testid="row-type-status"]').attributes('data-state')).toBe('failed');
    expect(wrapper.get('[role="alert"][data-code="unknown-type"]').text()).toContain(
      'documentation is not a type of acme/api.',
    );
  });

  it('writes the story points typed in the row, and removes them when emptied', async () => {
    const { wrapper, bodies } = await mountView('/backlog', {
      routes: {
        'PUT /api/tasks/github.com/acme/api/12/story-points': () =>
          Response.json({ task: task(), warnings: [] }),
      },
    });
    const login = row(wrapper, 'acme/api#12');
    const input = login.get<HTMLInputElement>('[data-testid="row-estimate"]');

    await input.setValue('5');
    await input.trigger('change');
    await flushPromises();
    expect(input.element.value).toBe('5');
    expect(login.get('[data-testid="row-estimate-status"]').attributes('data-state')).toBe('saved');

    await input.setValue('lots');
    await input.trigger('change');
    await flushPromises();
    expect(input.element.value).toBe('5');
    expect(login.get('[data-testid="row-estimate-status"]').attributes('data-state')).toBe(
      'failed',
    );
    expect(wrapper.get('[role="alert"]').attributes('data-code')).toBe('invalid-story-points');

    await input.setValue('');
    await input.trigger('change');
    await flushPromises();
    expect(bodies.map((b) => b.body)).toEqual([{ storyPoints: 5 }, { storyPoints: null }]);
  });

  it('drops an empty repository from the URL rather than sending it', async () => {
    const { backlogUrls } = await mountView('/backlog?repo&repo=github.com/acme/api&type=');

    expect(params(backlogUrls[0])).toEqual(['repo=github.com/acme/api', 'type=']);
  });

  it('shows the answer of the latest request when an older one answers last', async () => {
    let releaseFirst: (response: Response) => void = () => undefined;
    let calls = 0;
    const { wrapper } = await mountView('/backlog', {
      routes: {
        'GET /api/backlog': () => {
          calls += 1;
          if (calls === 1) {
            return new Promise<Response>((resolve) => (releaseFirst = resolve));
          }
          return Response.json({ items: [ITEMS[1]], warnings: [] });
        },
      },
    });
    expect(wrapper.find('[data-testid="backlog-list"]').exists()).toBe(false);

    await wrapper.get('[data-testid="filter-option-blocked"][data-value="true"]').setValue(true);
    await flushPromises();
    releaseFirst(Response.json({ items: ITEMS, warnings: [] }));
    await flushPromises();

    expect(
      wrapper.findAll('[data-testid="backlog-row"]').map((r) => r.attributes('data-ref')),
    ).toEqual(['group/sub/web#7']);
  });

  it('ignores the failure of an older request once a newer one answered', async () => {
    let releaseFirst: (response: Response) => void = () => undefined;
    let calls = 0;
    const { wrapper } = await mountView('/backlog', {
      routes: {
        'GET /api/backlog': () => {
          calls += 1;
          if (calls === 1) {
            return new Promise<Response>((resolve) => (releaseFirst = resolve));
          }
          return Response.json({ items: [ITEMS[1]], warnings: [] });
        },
      },
    });

    await wrapper.get('[data-testid="filter-option-blocked"][data-value="true"]').setValue(true);
    await flushPromises();
    releaseFirst(refusal('forge-error', 'GitHub answered 502.', 502));
    await flushPromises();

    expect(wrapper.findAll('[data-testid="backlog-row"]')).toHaveLength(1);
    expect(wrapper.find('[role="alert"][data-code="forge-error"]').exists()).toBe(false);
  });

  it('shows why the backlog cannot be read', async () => {
    const { wrapper } = await mountView('/backlog', {
      routes: {
        'GET /api/backlog': () =>
          Response.json(
            {
              error: {
                code: 'forge-auth',
                message: 'GitHub refused the token.',
                details: { login: 'gh auth login --hostname github.com' },
              },
            },
            { status: 401 },
          ),
      },
    });

    expect(wrapper.get('[role="alert"][data-code="forge-auth"]').text()).toContain(
      'gh auth login --hostname github.com',
    );
  });
});
