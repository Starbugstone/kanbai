import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import { createMemoryHistory } from 'vue-router';
import { createAppRouter } from '../router.js';
import { cachedOnly, fakeApi, type FakeRoutes } from '../testing/fake-api.js';
import KanbanView from './KanbanView.vue';

const API = { forge: 'github', host: 'github.com', path: 'acme/api' } as const;
const WEB = { forge: 'gitlab', host: 'gitlab.example.com', path: 'group/sub/web' } as const;
const BARE = { forge: 'github', host: 'github.com', path: 'acme/bare' } as const;

const REPOS = {
  repos: [
    {
      repo: API,
      rules: {
        status: 'ok',
        rules: { version: 1, types: { bugfix: { storyPoints: 'required' } } },
      },
    },
    {
      repo: WEB,
      rules: {
        status: 'ok',
        rules: { version: 1, types: { migration: { storyPoints: 'optional' } } },
      },
    },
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

const SPRINT = {
  number: 12,
  team: null,
  name: 'Sprint 12',
  state: 'open',
  repos: [{ repo: API, state: 'open', startedOn: '2026-11-16', closedOn: null }],
  startedOn: '2026-11-16',
  closedOn: null,
};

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
    milestone: { number: 4, title: 'Sprint 12', state: 'open' },
    ready: false,
    readyReasons: [],
    anomalies: [],
    planned: true,
    ...overrides,
  };
}

const TASKS = [
  task({ number: 12, title: 'Fix the login', ready: true }),
  task({ number: 13, title: 'Rate limit', status: 'in-progress', assignee: alice }),
  task({
    repo: WEB,
    number: 7,
    title: 'Move to Postgres',
    type: 'migration',
    blocked: true,
    ready: true,
    planned: false,
  }),
  task({ number: 14, title: 'Old endpoint', status: 'done', estimate: 5 }),
  task({ number: 15, title: 'Dropped idea', status: 'abandoned', estimate: null }),
];

interface Options {
  /** Body of `GET /api/sprints/active`, or one per read (the last one repeats). */
  body?: unknown;
  bodies?: unknown[];
  routes?: FakeRoutes;
}

async function mountView(path = '/kanban', options: Options = {}) {
  const boardUrls: URL[] = [];
  const bodies: { key: string; body: unknown }[] = [];
  const record = (key: string, answer: FakeRoutes[string]) => async (request: Request) => {
    const text = await request.clone().text();
    bodies.push({ key, body: text === '' ? null : JSON.parse(text) });
    return answer(request);
  };
  const api = fakeApi({
    'GET /api/repos': cachedOnly(() => Response.json(REPOS)),
    'GET /api/sprints/active': (request) => {
      boardUrls.push(new URL(request.url));
      const read = options.bodies?.[Math.min(boardUrls.length, options.bodies.length) - 1];
      return Response.json(
        read ?? options.body ?? { sprint: SPRINT, tasks: TASKS, sprintWarnings: [], warnings: [] },
      );
    },
    ...Object.fromEntries(
      Object.entries(options.routes ?? {}).map(([key, answer]) => [key, record(key, answer)]),
    ),
  });
  const router = createAppRouter(createMemoryHistory());
  await router.push(path);
  const wrapper = mount(KanbanView, {
    global: { plugins: [router], provide: api.provide },
    attachTo: document.body,
  });
  await flushPromises();
  return { wrapper, router, api, boardUrls, bodies };
}

type Wrapper = Awaited<ReturnType<typeof mountView>>['wrapper'];

const card = (wrapper: Wrapper, ref: string) =>
  wrapper.get(`[data-testid="kanban-card"][data-ref="${ref}"]`);
const column = (wrapper: Wrapper, status: string) =>
  wrapper.get(`[data-testid="kanban-column"][data-status="${status}"]`);
const refsOf = (wrapper: Wrapper, status: string) =>
  column(wrapper, status)
    .findAll('[data-testid="kanban-card"]')
    .map((item) => item.attributes('data-ref'));
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const inDialog = <E extends HTMLElement = HTMLElement>(testId: string) =>
  dialog()?.querySelector<E>(`[data-testid="${testId}"]`) ?? null;

function setValue(element: HTMLInputElement | HTMLSelectElement | null, value: string): void {
  if (element === null) throw new Error('No such field.');
  element.value = value;
  element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? 'change' : 'input'));
}

/** Drops the card `ref` on the column `status`, as a drag and drop does. */
async function drop(wrapper: Wrapper, ref: string, status: string) {
  await card(wrapper, ref).trigger('dragstart', { dataTransfer: { setData: () => undefined } });
  await column(wrapper, status).trigger('drop', { dataTransfer: { getData: () => ref } });
  await flushPromises();
}

const written = (ref: string) => ({ task: task({ ref }), warnings: [] });

afterEach(() => {
  document.body.innerHTML = '';
});

describe('KanbanView', () => {
  it('puts the tasks of the active sprint in three columns, in the order given', async () => {
    const { wrapper } = await mountView();

    expect(wrapper.get('[data-testid="kanban-sprint"]').text()).toBe('Sprint 12');
    expect(wrapper.get('[data-testid="kanban-close-sprint"]').attributes('href')).toBe(
      '/sprints/close?from=kanban',
    );
    expect(wrapper.findAll('[data-testid="kanban-column-title"]').map((t) => t.text())).toEqual([
      'To do',
      'In progress',
      'Done',
    ]);
    expect(refsOf(wrapper, 'todo')).toEqual(['acme/api#12', 'group/sub/web#7']);
    expect(refsOf(wrapper, 'in-progress')).toEqual(['acme/api#13']);
    expect(refsOf(wrapper, 'done')).toEqual(['acme/api#14', 'acme/api#15']);
    expect(column(wrapper, 'done').get('[data-testid="kanban-column-count"]').text()).toBe('· 2');
  });

  it('shows the abandoned tasks in Done with an Abandoned badge', async () => {
    const { wrapper } = await mountView();

    expect(card(wrapper, 'acme/api#15').find('[data-testid="card-abandoned"]').exists()).toBe(true);
    expect(card(wrapper, 'acme/api#14').find('[data-testid="card-abandoned"]').exists()).toBe(
      false,
    );
  });

  it('shows the repository, number, title, type, estimate, assignee and Not planned badge', async () => {
    const { wrapper } = await mountView();

    const started = card(wrapper, 'acme/api#13');
    expect(started.get('[data-testid="card-repo"]').text()).toBe('github.com/acme/api');
    expect(started.get('[data-testid="card-number"]').text()).toBe('#13');
    expect(started.get('[data-testid="card-title"]').text()).toBe('Rate limit');
    expect(started.get('[data-testid="card-title"]').attributes('href')).toBe(
      '/tasks/acme/api%2313',
    );
    expect(started.get('[data-testid="card-type"]').text()).toBe('bugfix');
    expect(started.get('[data-testid="card-estimate"]').text()).toBe('3 pts');
    expect(started.get('[data-testid="card-assignee"]').attributes('data-login')).toBe('alice');
    expect(started.find('[data-testid="card-not-planned"]').exists()).toBe(false);

    expect(card(wrapper, 'group/sub/web#7').find('[data-testid="card-not-planned"]').exists()).toBe(
      true,
    );
    expect(card(wrapper, 'acme/api#15').get('[data-testid="card-estimate"]').text()).toBe('-');
  });

  it('marks a blocked card with the red band, on a white card, with no Block or Unblock button', async () => {
    const { wrapper } = await mountView();

    const blocked = card(wrapper, 'group/sub/web#7');
    expect(blocked.attributes('data-blocked')).toBe('true');
    expect(blocked.attributes('data-state')).toBe('blocked');
    expect(blocked.get('[data-testid="card-state"]').classes()).toContain('bg-danger');
    expect(blocked.classes()).toContain('bg-surface');
    expect(blocked.find('button').exists()).toBe(false);

    const ready = card(wrapper, 'acme/api#12');
    expect(ready.attributes('data-state')).toBe('ready');
    expect(ready.find('button').exists()).toBe(false);
    // Closed tasks are not moved from the board.
    expect(card(wrapper, 'acme/api#14').attributes('draggable')).toBe('false');
    // Every card has the same height.
    expect(ready.classes()).toContain('h-30');
  });

  it('never shows the Definition of Done on a card', async () => {
    const { wrapper } = await mountView();

    expect(wrapper.text()).not.toContain('Definition of Done');
  });

  it.each([
    ['acme/api#12', 'in-progress', 'POST /api/tasks/github.com/acme/api/12/start'],
    ['acme/api#13', 'todo', 'POST /api/tasks/github.com/acme/api/13/todo'],
    ['acme/api#13', 'done', 'POST /api/tasks/github.com/acme/api/13/done'],
  ])('moves %s to %s with %s, then reads the board again', async (ref, status, route) => {
    const { wrapper, api, boardUrls } = await mountView('/kanban', {
      routes: { [route]: () => Response.json(written(ref)) },
    });

    await drop(wrapper, ref, status);

    expect(api.requests).toContain(route);
    expect(boardUrls).toHaveLength(2);
    expect(wrapper.find('[data-testid="kanban-notice"]').exists()).toBe(false);
  });

  it('shows the card in its new column with a spinner while the forge is written', async () => {
    let answer: (response: Response) => void = () => undefined;
    const { wrapper } = await mountView('/kanban', {
      routes: {
        'POST /api/tasks/github.com/acme/api/12/start': () =>
          new Promise<Response>((resolve) => (answer = resolve)),
      },
    });

    await drop(wrapper, 'acme/api#12', 'in-progress');

    expect(refsOf(wrapper, 'in-progress')).toContain('acme/api#12');
    const moving = card(wrapper, 'acme/api#12');
    expect(moving.attributes('aria-busy')).toBe('true');
    expect(moving.get('[data-testid="card-status"]').attributes('data-state')).toBe('saving');
    answer(Response.json(written('acme/api#12')));
    await flushPromises();
  });

  it('puts a refused move back, shows why and reads the board again', async () => {
    const route = 'POST /api/tasks/github.com/acme/api/13/done';
    const { wrapper, boardUrls } = await mountView('/kanban', {
      routes: {
        [route]: () =>
          Response.json(
            { error: { code: 'already-closed', message: 'acme/api#13 is already closed.' } },
            { status: 409 },
          ),
      },
    });

    await drop(wrapper, 'acme/api#13', 'done');

    expect(refsOf(wrapper, 'in-progress')).toContain('acme/api#13');
    expect(wrapper.get('[role="alert"]').text()).toContain('acme/api#13 is already closed.');
    expect(boardUrls).toHaveLength(2);
  });

  it('keeps a written move in its new column when the board cannot be read again', async () => {
    let reads = 0;
    const route = 'POST /api/tasks/github.com/acme/api/12/start';
    const { wrapper, api } = await mountView('/kanban', {
      routes: {
        [route]: () => Response.json(written('acme/api#12')),
        'GET /api/sprints/active': () =>
          ++reads === 1
            ? Response.json({ sprint: SPRINT, tasks: TASKS, sprintWarnings: [], warnings: [] })
            : Response.json(
                { error: { code: 'forge-error', message: 'GitHub is down.' } },
                { status: 502 },
              ),
      },
    });

    await drop(wrapper, 'acme/api#12', 'in-progress');

    expect(reads).toBe(2);
    expect(refsOf(wrapper, 'in-progress')).toContain('acme/api#12');
    expect(refsOf(wrapper, 'todo')).not.toContain('acme/api#12');
    expect(card(wrapper, 'acme/api#12').attributes('aria-busy')).not.toBe('true');
    expect(wrapper.get('[role="alert"]').text()).toContain('GitHub is down.');

    // Dropping it on In progress again writes nothing more.
    await drop(wrapper, 'acme/api#12', 'in-progress');
    expect(api.requests.filter((request) => request === route)).toHaveLength(1);
  });

  it('keeps a written move whose board read is superseded by another read that fails', async () => {
    const down = () =>
      Response.json(
        { error: { code: 'forge-error', message: 'GitHub is down.' } },
        { status: 502 },
      );
    let reads = 0;
    let answerSecond: (response: Response) => void = () => undefined;
    const route = 'POST /api/tasks/github.com/acme/api/12/start';
    const { wrapper, api } = await mountView('/kanban', {
      routes: {
        [route]: () => Response.json(written('acme/api#12')),
        'POST /api/tasks/gitlab.example.com/group/sub/web/7/start': () =>
          Response.json(written('group/sub/web#7')),
        'GET /api/sprints/active': () => {
          reads += 1;
          if (reads === 1)
            return Response.json({
              sprint: SPRINT,
              tasks: TASKS,
              sprintWarnings: [],
              warnings: [],
            });
          if (reads === 2) return new Promise<Response>((resolve) => (answerSecond = resolve));
          return down();
        },
      },
    });

    // The read after #12 is still running when #7 is written; the read after #7 fails.
    await drop(wrapper, 'acme/api#12', 'in-progress');
    await drop(wrapper, 'group/sub/web#7', 'in-progress');
    // Then the superseded read after #12 fails too.
    answerSecond(down());
    await flushPromises();

    expect(reads).toBe(3);
    expect(refsOf(wrapper, 'in-progress')).toEqual(
      expect.arrayContaining(['acme/api#12', 'group/sub/web#7']),
    );
    expect(refsOf(wrapper, 'todo')).not.toContain('acme/api#12');
    expect(wrapper.get('[role="alert"]').text()).toContain('GitHub is down.');

    await drop(wrapper, 'acme/api#12', 'in-progress');
    expect(api.requests.filter((request) => request === route)).toHaveLength(1);
  });

  it('does not move a closed card, nor a card dropped on its own column', async () => {
    const { wrapper, api } = await mountView();

    await drop(wrapper, 'acme/api#14', 'todo');
    await drop(wrapper, 'acme/api#12', 'todo');

    expect(api.requests.filter((request) => request.startsWith('POST'))).toEqual([]);
  });

  it('asks before taking over a task assigned to someone else', async () => {
    const route = 'POST /api/tasks/github.com/acme/api/12/start';
    const { wrapper, bodies } = await mountView('/kanban', {
      routes: {
        [route]: async (request) => {
          const body = (await request.json()) as { takeOver?: boolean };
          return body.takeOver === true
            ? Response.json(written('acme/api#12'))
            : Response.json(
                {
                  error: {
                    code: 'assigned-to-someone-else',
                    message: 'acme/api#12 is assigned to bob.',
                    details: { assignees: [{ login: 'bob' }] },
                  },
                },
                { status: 409 },
              );
        },
      },
    });

    await drop(wrapper, 'acme/api#12', 'in-progress');
    expect(inDialog('take-over-message')?.textContent).toContain('assigned to bob');
    inDialog<HTMLButtonElement>('take-over-confirm')?.click();
    await flushPromises();

    expect(bodies.map((entry) => entry.body)).toEqual([{}, { takeOver: true }]);
    expect(dialog()).toBeNull();
  });

  it('starts a task assigned to someone else and keeps the assignee when asked', async () => {
    const route = 'POST /api/tasks/github.com/acme/api/12/start';
    const { wrapper, bodies, boardUrls } = await mountView('/kanban', {
      routes: {
        [route]: async (request) => {
          const body = (await request.json()) as { keepAssignee?: boolean };
          return body.keepAssignee === true
            ? Response.json(written('acme/api#12'))
            : Response.json(
                {
                  error: {
                    code: 'assigned-to-someone-else',
                    message: 'acme/api#12 is assigned to bob.',
                    details: { assignees: [{ login: 'bob' }] },
                  },
                },
                { status: 409 },
              );
        },
      },
    });

    await drop(wrapper, 'acme/api#12', 'in-progress');
    expect(inDialog('take-over-message')?.textContent).toContain('keep the current assignee');
    inDialog<HTMLButtonElement>('take-over-keep')?.click();
    await flushPromises();

    expect(bodies.map((entry) => entry.body)).toEqual([{}, { keepAssignee: true }]);
    expect(dialog()).toBeNull();
    expect(boardUrls).toHaveLength(2);
  });

  it('shows a refused Keep assignee in its dialog, puts the card back and reads the board again', async () => {
    const route = 'POST /api/tasks/github.com/acme/api/12/start';
    const { wrapper, boardUrls } = await mountView('/kanban', {
      routes: {
        [route]: async (request) => {
          const body = (await request.json()) as { keepAssignee?: boolean };
          return body.keepAssignee === true
            ? Response.json(
                { error: { code: 'forge-error', message: 'github.com answered 500.' } },
                { status: 502 },
              )
            : Response.json(
                {
                  error: {
                    code: 'assigned-to-someone-else',
                    message: 'acme/api#12 is assigned to bob.',
                    details: { assignees: [{ login: 'bob' }] },
                  },
                },
                { status: 409 },
              );
        },
      },
    });

    await drop(wrapper, 'acme/api#12', 'in-progress');
    inDialog<HTMLButtonElement>('take-over-keep')?.click();
    await flushPromises();

    expect(dialog()?.querySelector('[role="alert"]')?.textContent).toContain(
      'github.com answered 500.',
    );
    expect(refsOf(wrapper, 'todo')).toContain('acme/api#12');
    expect(boardUrls).toHaveLength(2);
  });

  it('tells how to move a card without dragging it', async () => {
    const { wrapper } = await mountView();

    expect(wrapper.get('[data-testid="kanban-help"]').text()).toBe(
      'Drag a card to another column to move it. Without dragging, open the task to start it or move it back to To do.',
    );
  });

  it('opens the task detail from anywhere on the card', async () => {
    const { wrapper, router } = await mountView();

    await card(wrapper, 'group/sub/web#7').get('[data-testid="card-estimate"]').trigger('click');
    await flushPromises();

    expect(router.currentRoute.value.path).toBe('/tasks/group/sub/web%237');
  });

  it('keeps the filters in the URL and sends them to the API', async () => {
    const { wrapper, router, boardUrls } = await mountView(
      '/kanban?status=done&status=abandoned&assignee=&priority=high',
    );

    // The columns are the statuses: an old `status` filter is dropped.
    expect(boardUrls[0]?.searchParams.has('status')).toBe(false);
    expect(boardUrls[0]?.searchParams.getAll('assignee')).toEqual(['']);
    // The backlog's other filters are not the Kanban's.
    expect(boardUrls[0]?.searchParams.has('priority')).toBe(false);
    expect(
      wrapper.findAll('[data-testid^="filter-toggle-"]').map((t) => t.attributes('data-testid')),
    ).toEqual(['filter-toggle-repo', 'filter-toggle-type', 'filter-toggle-assignee']);
    // The Kanban has no Ready and Blocked filters: no Needs attention button either.
    expect(wrapper.find('[data-testid="filter-needs-attention"]').exists()).toBe(false);

    await wrapper.get('[data-testid="filter-toggle-repo"]').trigger('click');
    await wrapper
      .get('[data-testid="filter-option-repo"][data-value="github.com/acme/api"]')
      .setValue(true);
    await flushPromises();

    expect(router.currentRoute.value.query).toEqual({
      repo: ['github.com/acme/api'],
      assignee: [''],
    });
    expect(boardUrls.at(-1)?.searchParams.getAll('repo')).toEqual(['github.com/acme/api']);
  });

  it('offers no meeting report link: the sprint screens have it', async () => {
    const { wrapper } = await mountView('/kanban');

    expect(wrapper.find('[data-testid="kanban-report-link"]').exists()).toBe(false);
  });

  it('says when no task matches the filters', async () => {
    const { wrapper } = await mountView('/kanban?type=bugfix', {
      body: { sprint: SPRINT, tasks: [], sprintWarnings: [], warnings: [] },
    });

    expect(wrapper.find('[data-testid="kanban-no-match"]').exists()).toBe(true);
    await wrapper.get('[data-testid="kanban-clear"]').trigger('click');
    await flushPromises();
    expect(wrapper.vm.$route.query).toEqual({});
  });

  it('creates a task in the active sprint, then reads the board again with a notice', async () => {
    const { wrapper, bodies, boardUrls } = await mountView('/kanban', {
      routes: {
        'GET /api/team': () => Response.json({ team: null }),
        'POST /api/sprints/active/tasks/new': () =>
          Response.json(
            {
              sprint: 12,
              team: null,
              milestoneCreated: false,
              task: task({ number: 20, title: 'Add a rate limit', planned: false }),
              warnings: [],
            },
            { status: 201 },
          ),
      },
    });

    await wrapper.get('[data-testid="kanban-new-task"]').trigger('click');
    await flushPromises();
    expect(dialog()?.textContent).toContain('New task in Sprint 12');
    expect(inDialog('new-task-sprint-note')?.textContent).toContain(
      'The task enters Sprint 12 as Not planned',
    );
    // Repositories without valid rules cannot receive tasks.
    expect(
      [...(inDialog<HTMLSelectElement>('new-task-repo')?.options ?? [])].map((o) => o.value),
    ).toEqual(['', 'github.com/acme/api', 'gitlab.example.com/group/sub/web']);
    setValue(inDialog('new-task-repo'), 'github.com/acme/api');
    await flushPromises();
    setValue(inDialog('new-task-title'), 'Add a rate limit');
    setValue(inDialog('new-task-story-points'), '2');
    setValue(inDialog('dod-text'), 'Login is limited');
    await flushPromises();
    inDialog('new-task-submit')?.click();
    await flushPromises();

    expect(bodies.filter((entry) => entry.key.startsWith('POST'))).toEqual([
      {
        key: 'POST /api/sprints/active/tasks/new',
        body: {
          repo: { host: 'github.com', path: 'acme/api' },
          title: 'Add a rate limit',
          type: 'bugfix',
          priority: 'normal',
          description: '',
          definitionOfDone: ['- [ ] Login is limited'],
          storyPoints: 2,
        },
      },
    ]);
    expect(dialog()).toBeNull();
    expect(wrapper.get('[data-testid="kanban-notice"]').text()).toContain(
      'Task created in Sprint 12: acme/api#20.',
    );
    expect(wrapper.get('[data-testid="kanban-notice"] a').attributes('href')).toBe(
      '/tasks/acme/api%2320',
    );
    expect(boardUrls).toHaveLength(2);
  });

  it('shows a refused creation on its field and keeps the dialog open', async () => {
    const { wrapper } = await mountView('/kanban', {
      routes: {
        'GET /api/team': () => Response.json({ team: null }),
        'POST /api/sprints/active/tasks/new': () =>
          Response.json(
            {
              error: {
                code: 'missing-story-points',
                message: 'The type bugfix requires story points to enter Sprint 12.',
                details: {},
              },
            },
            { status: 422 },
          ),
      },
    });

    await wrapper.get('[data-testid="kanban-new-task"]').trigger('click');
    await flushPromises();
    setValue(inDialog('new-task-repo'), 'github.com/acme/api');
    setValue(inDialog('new-task-title'), 'Add a rate limit');
    await flushPromises();
    inDialog('new-task-submit')?.click();
    await flushPromises();

    expect(dialog()).not.toBeNull();
    expect(inDialog('new-task-error-story-points')?.textContent).toContain('requires story points');
    expect(inDialog<HTMLInputElement>('new-task-story-points')?.getAttribute('aria-invalid')).toBe(
      'true',
    );
  });

  it('closes the dialog and reads the board again when the task was created but not added', async () => {
    const { wrapper, boardUrls } = await mountView('/kanban', {
      routes: {
        'GET /api/team': () => Response.json({ team: null }),
        'POST /api/sprints/active/tasks/new': () =>
          Response.json(
            {
              error: {
                code: 'sprint-add-incomplete',
                message:
                  'acme/api#20 was created and added to Sprint 12, but reading it back failed (Bad gateway). The task is in the sprint, Not planned.',
                details: { task: { repo: API, number: 20 }, sprint: 12, step: 'added' },
              },
            },
            { status: 502 },
          ),
      },
    });

    await wrapper.get('[data-testid="kanban-new-task"]').trigger('click');
    await flushPromises();
    setValue(inDialog('new-task-repo'), 'github.com/acme/api');
    setValue(inDialog('new-task-title'), 'Add a rate limit');
    setValue(inDialog('new-task-story-points'), '2');
    await flushPromises();
    inDialog('new-task-submit')?.click();
    await flushPromises();

    // Sending the form again would create a second issue.
    expect(dialog()).toBeNull();
    const alert = wrapper.get('[role="alert"][data-code="sprint-add-incomplete"]');
    // The title holds for every step: the message says where the task is.
    expect(alert.text()).toContain('The task was created.');
    expect(alert.text()).toContain('The task is in the sprint, Not planned.');
    expect(boardUrls).toHaveLength(2);
  });

  describe('progress bar', () => {
    const progressOf = async (tasks: unknown[]) => {
      const { wrapper } = await mountView('/kanban', {
        body: { sprint: SPRINT, tasks, sprintWarnings: [], warnings: [] },
      });
      const bar = wrapper.get('[data-testid="kanban-progress"]');
      return {
        percent: bar.text(),
        width: bar.get('.bg-success').attributes('style'),
        title: bar.attributes('title'),
        points: bar.element.nextElementSibling?.textContent,
      };
    };

    it('gives the points of the Done column over those of the board, rounded', async () => {
      // 5 points done over 3 + 3 + 3 + 5: 35.7 %; a task without estimate counts for nothing.
      expect(await progressOf(TASKS)).toEqual({
        percent: '36 %',
        width: 'width: 36%;',
        title: '5 / 14 points done',
        points: '5 / 14 pts',
      });
    });

    it('counts the points of an abandoned task in the board, not in Done', async () => {
      const tasks = [
        task({ number: 1, status: 'done', estimate: 1.5 }),
        task({ number: 2, status: 'abandoned', estimate: 2 }),
        task({ number: 3, status: 'in-progress', estimate: 0.5 }),
      ];

      expect(await progressOf(tasks)).toMatchObject({ percent: '38 %', points: '1.5 / 4 pts' });
    });

    it('is empty without points, and full when every point is done', async () => {
      expect(await progressOf([])).toMatchObject({ percent: '0 %', points: '0 / 0 pts' });
      expect(
        await progressOf([task({ number: 1, estimate: null }), task({ number: 2, estimate: 0 })]),
      ).toMatchObject({ percent: '0 %', width: 'width: 0%;', points: '0 / 0 pts' });
      expect(
        await progressOf([
          task({ number: 1, status: 'done', estimate: 2 }),
          task({ number: 2, status: 'done', estimate: 3 }),
        ]),
      ).toMatchObject({ percent: '100 %', width: 'width: 100%;', points: '5 / 5 pts' });
    });
  });

  it('shows empty columns when the sprint has no task', async () => {
    const { wrapper } = await mountView('/kanban', {
      body: { sprint: SPRINT, tasks: [], sprintWarnings: [], warnings: [] },
    });

    expect(wrapper.findAll('[data-testid="kanban-column-empty"]')).toHaveLength(3);
  });

  it('links to the sprint start when no sprint is active', async () => {
    const { wrapper } = await mountView('/kanban', {
      body: { sprint: null, tasks: [], sprintWarnings: [], warnings: [] },
    });

    expect(wrapper.get('[data-testid="kanban-empty"]').text()).toContain('No active sprint');
    expect(wrapper.get('[data-testid="kanban-start-sprint"]').attributes('href')).toBe(
      '/backlog?plan=1',
    );
    expect(wrapper.find('[data-testid="kanban-board"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="kanban-report-link"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="kanban-new-task"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="kanban-close-sprint"]').exists()).toBe(false);
  });

  it('warns about several open sprints and about milestones that disagree', async () => {
    const { wrapper } = await mountView('/kanban', {
      body: {
        sprint: SPRINT,
        tasks: TASKS,
        sprintWarnings: [
          {
            code: 'multiple-open',
            sprints: [12, 11],
            message: 'Sprints 12, 11 all have open milestones.',
          },
          {
            code: 'mixed-state',
            sprint: 12,
            open: [API],
            closed: [WEB],
            message: 'Sprint 12 is open in acme/api but closed in group/sub/web.',
          },
        ],
        warnings: [
          { code: 'unreachable', repo: WEB, message: 'gitlab.example.com cannot be reached.' },
        ],
      },
    });

    expect(wrapper.get('[data-testid="sprint-warnings"]').attributes('role')).toBe('status');
    const warnings = wrapper.findAll('[data-testid="sprint-warning"]');
    expect(warnings.map((w) => w.attributes('data-code'))).toEqual([
      'multiple-open',
      'mixed-state',
    ]);
    expect(warnings[1]?.text()).toContain('closed in group/sub/web');
    expect(wrapper.get('[data-testid="repo-warning"]').text()).toContain('cannot be reached');
    // The board still shows what could be read.
    expect(wrapper.findAll('[data-testid="kanban-card"]')).toHaveLength(5);
  });

  it('says when the board cannot be read', async () => {
    const api = fakeApi({
      'GET /api/repos': () => Response.json(REPOS),
      'GET /api/sprints/active': () =>
        Response.json(
          { error: { code: 'forge-error', message: 'GitHub is down.' } },
          { status: 502 },
        ),
    });
    const router = createAppRouter(createMemoryHistory());
    await router.push('/kanban');
    const wrapper = mount(KanbanView, { global: { plugins: [router], provide: api.provide } });
    await flushPromises();

    expect(wrapper.get('[role="alert"]').text()).toContain('GitHub is down.');
  });
});
