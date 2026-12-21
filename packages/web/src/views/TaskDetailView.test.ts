import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createMemoryHistory } from 'vue-router';
import { createAppRouter } from '../router.js';
import type { TaskDetail } from '../components/task/task.js';
import { cachedOnly, fakeApi, meBody, type FakeRoutes } from '../testing/fake-api.js';
import TaskDetailView from './TaskDetailView.vue';

const REPO = { forge: 'github', host: 'github.com', path: 'acme/api' } as const;
const RULES = {
  version: 1,
  types: {
    bugfix: { storyPoints: 'required' },
    'technical-debt': { storyPoints: 'optional' },
  },
};
const TASK_URL = '/api/tasks/github.com/acme/api/12';

function makeTask(overrides: Partial<TaskDetail> = {}): TaskDetail {
  return {
    ref: 'acme/api#12',
    repo: REPO,
    number: 12,
    title: 'Fix the login',
    url: 'https://github.com/acme/api/issues/12',
    createdAt: '2026-11-01T09:00:00Z',
    updatedAt: '2026-11-03T10:00:00Z',
    status: 'todo',
    blocked: false,
    paused: false,
    type: 'bugfix',
    team: null,
    otherSprint: null,
    nextSprintTeams: [],
    nextSprint: false,
    missingStoryPoints: false,
    priority: 'high',
    estimate: 3,
    assignee: null,
    // In the active sprint of `mountView`: Start is offered.
    milestone: 'Sprint 5',
    ready: true,
    readyReasons: [],
    anomalies: [],
    authorLogin: 'bob',
    description: 'Users cannot log in with **SSO**.',
    uploadsUrl: null,
    definitionOfDone: {
      text: '- [x] SSO login works\n- [ ] A test covers it',
      criteria: [
        { text: 'SSO login works', checked: true },
        { text: 'A test covers it', checked: false },
      ],
    },
    comments: [],
    blockHistory: [],
    sprintHistory: [],
    linkedChangeRequests: [],
    timeTracking: { running: false, intervals: [] },
    ...overrides,
  };
}

function refusal(status: number, code: string, message: string, details?: unknown) {
  return Response.json({ error: { code, message, details } }, { status });
}

/** A route that answers the task changed by `change`, and records the JSON bodies it received. */
function writeRoute(bodies: unknown[], answer: () => TaskDetail, status = 200) {
  return async (request: Request) => {
    const text = await request.text();
    bodies.push(text === '' ? null : JSON.parse(text));
    return Response.json({ task: answer(), warnings: [] }, { status });
  };
}

const SPRINT_5 = {
  number: 5,
  team: null,
  name: 'Sprint 5',
  state: 'active',
  repos: [],
  startedOn: '2026-11-16',
  closedOn: null,
};

/** `GET …/sprint`: Sprint 5 active (null: no active sprint), and whether the task is in it. */
function sprintBody(inActiveSprint: boolean, activeSprint: unknown = SPRINT_5) {
  return Response.json({ activeSprint, inActiveSprint, warnings: [] });
}

async function mountView(task: TaskDetail, routes: FakeRoutes = {}, path = '/tasks/acme/api%2312') {
  const all: FakeRoutes = {
    'GET /api/repos': () =>
      Response.json({ repos: [{ repo: REPO, rules: { status: 'ok', rules: RULES } }] }),
    'GET /api/me': () => Response.json(meBody('alice', 'Alice Martin')),
    // Sprint 5 is active; the server says whether the task is in it.
    [`GET ${TASK_URL}/sprint`]: () => sprintBody(task.milestone === 'Sprint 5'),
    [`GET ${TASK_URL}`]: () => Response.json({ task, warnings: [] }),
    ...routes,
  };
  const api = fakeApi({
    // The followed repositories are those of the repository list, without their rules.
    'GET /api/repos/followed': async (request) => {
      const listed = await all['GET /api/repos']!(request);
      if (!listed.ok) return listed;
      const { repos } = (await listed.json()) as { repos: { repo: unknown }[] };
      return Response.json({ repos: repos.map((entry) => entry.repo) });
    },
    ...all,
    'GET /api/repos': cachedOnly(all['GET /api/repos']!),
  });
  const router = createAppRouter(createMemoryHistory());
  await router.push(path);
  const wrapper = mount(TaskDetailView, {
    global: { plugins: [router], provide: api.provide },
    attachTo: document.body,
  });
  await flushPromises();
  return { wrapper, api };
}

type Wrapper = Awaited<ReturnType<typeof mountView>>['wrapper'];

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const inDialog = (testId: string) =>
  dialog()?.querySelector<HTMLElement>(`[data-testid="${testId}"]`) ?? null;

async function clickInDialog(testId: string) {
  inDialog(testId)?.click();
  await flushPromises();
}

async function typeInDialog(testId: string, value: string) {
  const field = inDialog(testId) as HTMLTextAreaElement | null;
  if (field === null) throw new Error(`No ${testId} in the dialog.`);
  field.value = value;
  field.dispatchEvent(new Event('input'));
  await flushPromises();
}

async function click(wrapper: Wrapper, selector: string) {
  await wrapper.get(selector).trigger('click');
  await flushPromises();
}

const confirmButton = () => inDialog('confirm-confirm') as HTMLButtonElement | null;

describe('TaskDetailView', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  describe('header', () => {
    it('shows the repository, number, title, forge link, status and badges', async () => {
      const { wrapper } = await mountView(
        makeTask({
          status: 'in-progress',
          blocked: true,
          anomalies: [
            { code: 'missing-dod', message: 'The body has no Definition of Done section.' },
            { code: 'multiple-assignees', message: 'Several assignees: KanbAI uses the first.' },
          ],
        }),
      );

      expect(wrapper.get('[data-testid="task-repo"]').text()).toBe('github.com/acme/api');
      expect(wrapper.get('[data-testid="task-number"]').text()).toBe('#12');
      expect(wrapper.get('[data-testid="task-title"]').text()).toBe('Fix the login');
      const link = wrapper.get('[data-testid="task-forge-link"]');
      expect(link.text()).toBe('Open on GitHub');
      expect(link.attributes('href')).toBe('https://github.com/acme/api/issues/12');
      expect(wrapper.get('[data-testid="task-status"]').text()).toBe('In progress');
      expect(wrapper.find('[data-testid="badge-ready"]').exists()).toBe(true);
      expect(wrapper.find('[data-testid="badge-blocked"]').exists()).toBe(true);
      expect(wrapper.find('[data-testid="badge-attention"]').exists()).toBe(true);
      expect(wrapper.findAll('[data-testid="anomalies"] li').map((li) => li.text())).toEqual([
        'The body has no Definition of Done section.',
        'Several assignees: KanbAI uses the first.',
      ]);
    });

    it('names GitLab in the forge link of a GitLab task, and hides badges that do not apply', async () => {
      const gitlab = { forge: 'gitlab', host: 'gitlab.example.com', path: 'group/web' } as const;
      const task = makeTask({
        repo: gitlab,
        ref: 'group/web#7',
        number: 7,
        ready: false,
        url: 'https://gitlab.example.com/group/web/-/issues/7',
      });
      const { wrapper } = await mountView(
        task,
        {
          'GET /api/repos': () =>
            Response.json({ repos: [{ repo: gitlab, rules: { status: 'ok', rules: RULES } }] }),
          'GET /api/tasks/gitlab.example.com/group/web/7': () =>
            Response.json({ task, warnings: [] }),
        },
        '/tasks/group/web%237',
      );

      expect(wrapper.get('[data-testid="task-forge-link"]').text()).toBe('Open on GitLab');
      expect(wrapper.find('[data-testid="badge-ready"]').exists()).toBe(false);
      expect(wrapper.find('[data-testid="badge-blocked"]').exists()).toBe(false);
      expect(wrapper.find('[data-testid="badge-attention"]').exists()).toBe(false);
    });

    it('edits the title, and shows the refusal of an invalid one', async () => {
      const bodies: unknown[] = [];
      let answer = refusal(422, 'invalid-title', 'The title is empty.');
      const { wrapper } = await mountView(makeTask(), {
        [`PATCH ${TASK_URL}`]: async (request) => {
          bodies.push(await request.json());
          return answer;
        },
      });

      await click(wrapper, '[data-testid="title-edit"]');
      await wrapper.get('[data-testid="title-input"]').setValue('   ');
      await wrapper.get('[data-testid="title-form"]').trigger('submit');
      await flushPromises();
      expect(wrapper.get('[role="alert"]').attributes('data-code')).toBe('invalid-title');
      expect(wrapper.find('[data-testid="title-input"]').exists()).toBe(true);

      answer = Response.json({ task: makeTask({ title: 'Fix the SSO login' }), warnings: [] });
      await wrapper.get('[data-testid="title-input"]').setValue('Fix the SSO login');
      await wrapper.get('[data-testid="title-form"]').trigger('submit');
      await flushPromises();

      // The title the input opened with: the server refuses a title changed on the forge since.
      const base = { title: 'Fix the login' };
      expect(bodies).toEqual([
        { title: '   ', base },
        { title: 'Fix the SSO login', base },
      ]);
      expect(wrapper.get('[data-testid="task-title"]').text()).toBe('Fix the SSO login');
    });

    it('explains a reference that names no followed repository', async () => {
      const { wrapper, api } = await mountView(makeTask(), {}, '/tasks/acme/web%2312');

      expect(wrapper.get('[data-testid="task-problem"]').text()).toContain(
        'acme/web is not followed.',
      );
      expect(api.requests).not.toContain(`GET ${TASK_URL}`);
    });

    it('opens a reference prefixed with its host, when two repositories share the path', async () => {
      const other = { forge: 'gitlab', host: 'gitlab.example.com', path: 'acme/api' } as const;
      const repos = () =>
        Response.json({
          repos: [
            { repo: REPO, rules: { status: 'ok', rules: RULES } },
            { repo: other, rules: { status: 'ok', rules: RULES } },
          ],
        });
      const task = makeTask({ repo: other, ref: 'gitlab.example.com/acme/api#12' });

      const ambiguous = await mountView(makeTask(), { 'GET /api/repos': repos });
      expect(ambiguous.wrapper.get('[data-testid="task-problem"]').text()).toContain(
        'acme/api names several followed repositories: github.com/acme/api, gitlab.example.com/acme/api.',
      );
      expect(ambiguous.api.requests.some((r) => r.startsWith('GET /api/tasks/'))).toBe(false);
      ambiguous.wrapper.unmount();

      const { wrapper, api } = await mountView(
        task,
        {
          'GET /api/repos': repos,
          'GET /api/tasks/gitlab.example.com/acme/api/12': () =>
            Response.json({ task, warnings: [] }),
        },
        '/tasks/GitLab.example.com/acme/api%2312',
      );
      expect(api.requests).toContain('GET /api/tasks/gitlab.example.com/acme/api/12');
      expect(wrapper.get('[data-testid="task-repo"]').text()).toBe('gitlab.example.com/acme/api');
    });

    it('explains a URL that is not a task reference', async () => {
      const { wrapper } = await mountView(makeTask(), {}, '/tasks/acme/api');

      expect(wrapper.get('[data-testid="task-problem"]').text()).toContain(
        '"acme/api" is not a task reference.',
      );
    });

    it('shows a task the forge does not have as an error', async () => {
      const { wrapper } = await mountView(makeTask(), {
        [`GET ${TASK_URL}`]: () => refusal(404, 'task-not-found', 'acme/api has no issue #12.'),
      });

      expect(wrapper.get('[role="alert"]').text()).toContain('acme/api has no issue #12.');
    });
  });

  describe('side panel', () => {
    it('links the pull requests that close or mention the task, on every tab, and none when there is none', async () => {
      const { wrapper } = await mountView(
        makeTask({
          linkedChangeRequests: [
            {
              url: 'https://github.com/acme/api/pull/30',
              path: 'acme/api',
              number: 30,
              title: 'Fix the SSO login',
              merged: false,
              closes: true,
            },
            {
              url: 'https://github.com/acme/api/pull/31',
              path: 'acme/api',
              number: 31,
              title: 'Log the SSO errors',
              merged: true,
              closes: true,
            },
            {
              url: 'https://github.com/acme/web/pull/7',
              path: 'acme/web',
              number: 7,
              title: 'Prepare the SSO button',
              merged: false,
              closes: false,
            },
            {
              // The forge may give the repository's path in another case.
              url: 'https://github.com/Acme/API/pull/28',
              path: 'Acme/API',
              number: 28,
              title: 'Rename the SSO settings',
              merged: true,
              closes: false,
            },
          ],
        }),
      );

      const card = wrapper.get('[data-testid="linked-change-requests"]');
      expect(card.get('h3').text()).toBe('Pull requests');
      const rows = () =>
        wrapper
          .findAll('[data-testid="linked-change-request"]')
          .map((li) => [
            li.get('a').text(),
            li.get('a').attributes('href'),
            li.get('[data-testid="change-request-state"]').text(),
            li.get('[data-testid="change-request-title"]').text(),
            li.get('[data-testid="change-request-link"]').text(),
          ]);
      expect(rows()).toEqual([
        [
          'Pull request #30',
          'https://github.com/acme/api/pull/30',
          'Open',
          'Fix the SSO login',
          'Closes the task when merged',
        ],
        [
          'Pull request #31',
          'https://github.com/acme/api/pull/31',
          'Merged',
          'Log the SSO errors',
          'Closed the task',
        ],
        [
          'Pull request acme/web#7',
          'https://github.com/acme/web/pull/7',
          'Open',
          'Prepare the SSO button',
          'Mentions the task: merging it will not close it',
        ],
        [
          'Pull request #28',
          'https://github.com/Acme/API/pull/28',
          'Merged',
          'Rename the SSO settings',
          'Mentions the task: merged without closing it',
        ],
      ]);
      await click(wrapper, '[data-testid="tab-history"]');
      expect(wrapper.get('[data-testid="linked-change-requests"]').isVisible()).toBe(true);
      expect(rows()).toHaveLength(4);

      const none = await mountView(makeTask());
      expect(none.wrapper.find('[data-testid="linked-change-requests"]').exists()).toBe(false);
    });

    it('names merge requests with their GitLab reference', async () => {
      const { wrapper } = await mountView(
        makeTask({
          repo: { ...REPO, forge: 'gitlab', host: 'gitlab.com' },
          linkedChangeRequests: [
            {
              url: 'https://gitlab.com/acme/api/-/merge_requests/4',
              path: 'acme/api',
              number: 4,
              title: 'Switch the profiles',
              merged: false,
              closes: false,
            },
          ],
        }),
      );

      const card = wrapper.get('[data-testid="linked-change-requests"]');
      expect(card.get('h3').text()).toBe('Merge requests');
      expect(card.get('a').text()).toBe('Merge request !4');
      expect(card.get('[data-testid="change-request-link"]').text()).toBe(
        'Mentions the task: merging it will not close it',
      );
    });

    it('sets the type and the priority', async () => {
      const types: unknown[] = [];
      const priorities: unknown[] = [];
      const { wrapper } = await mountView(makeTask(), {
        [`PUT ${TASK_URL}/type`]: writeRoute(types, () => makeTask({ type: 'technical-debt' })),
        [`PUT ${TASK_URL}/priority`]: writeRoute(priorities, () =>
          makeTask({ type: 'technical-debt', priority: 'critical' }),
        ),
      });

      const type = wrapper.get<HTMLSelectElement>('[data-testid="field-type"]');
      expect(type.findAll('option').map((o) => o.text())).toEqual(['bugfix', 'technical-debt']);
      await type.setValue('technical-debt');
      await flushPromises();
      await wrapper.get('[data-testid="field-priority"]').setValue('critical');
      await flushPromises();

      expect(types).toEqual([{ type: 'technical-debt' }]);
      expect(priorities).toEqual([{ priority: 'critical' }]);
      expect(type.element.value).toBe('technical-debt');
    });

    /**
     * A forge that writes each field at once and answers the task read right after the write,
     * but holds every answer until the test releases it, oldest first.
     */
    function slowForge(start: TaskDetail) {
      let forge = start;
      const held: (() => void)[] = [];
      const sent: unknown[] = [];
      const route =
        (apply: (task: TaskDetail, body: Record<string, unknown>) => TaskDetail) =>
        async (request: Request) => {
          const body = (await request.json()) as Record<string, unknown>;
          sent.push(body);
          forge = apply(forge, body);
          const answer = forge;
          await new Promise<void>((resolve) => held.push(resolve));
          return Response.json({ task: answer, warnings: [] });
        };
      return {
        sent,
        held: () => held.length,
        forge: () => forge,
        routes: {
          [`PUT ${TASK_URL}/type`]: route((task, body) => ({ ...task, type: body.type as string })),
          [`PUT ${TASK_URL}/priority`]: route((task, body) => ({
            ...task,
            priority: body.priority as TaskDetail['priority'],
          })),
        },
        async release() {
          held.shift()?.();
          await flushPromises();
        },
      };
    }

    it('writes the last priority chosen while an earlier write is running', async () => {
      const forge = slowForge(makeTask({ priority: 'high' }));
      const { wrapper } = await mountView(forge.forge(), forge.routes);
      const priority = wrapper.get<HTMLSelectElement>('[data-testid="field-priority"]');

      await priority.setValue('critical');
      await flushPromises();
      await priority.setValue('low');
      await flushPromises();
      await priority.setValue('normal');
      await flushPromises();

      // One write at a time: the others wait for the first to be over.
      expect(forge.sent).toEqual([{ priority: 'critical' }]);
      expect(forge.held()).toBe(1);
      expect(priority.element.value).toBe('normal');

      await forge.release();
      // "low" was replaced before its turn came: never sent.
      expect(forge.sent).toEqual([{ priority: 'critical' }, { priority: 'normal' }]);
      expect(priority.element.value).toBe('normal');

      await forge.release();
      expect(forge.forge().priority).toBe('normal');
      expect(priority.element.value).toBe('normal');
      expect(wrapper.get('[data-testid="field-priority-status"]').attributes('data-state')).toBe(
        'saved',
      );
    });

    it('shows the forge values after overlapping writes of the type and the priority', async () => {
      const forge = slowForge(makeTask({ type: 'bugfix', priority: 'high' }));
      const { wrapper } = await mountView(forge.forge(), forge.routes);
      const type = wrapper.get<HTMLSelectElement>('[data-testid="field-type"]');
      const priority = wrapper.get<HTMLSelectElement>('[data-testid="field-priority"]');

      await type.setValue('technical-debt');
      await flushPromises();
      await priority.setValue('critical');
      await flushPromises();
      expect(forge.sent).toEqual([{ type: 'technical-debt' }]);

      // The type answer was read before the priority write: the priority set stays shown.
      await forge.release();
      expect(forge.sent).toEqual([{ type: 'technical-debt' }, { priority: 'critical' }]);
      expect(type.element.value).toBe('technical-debt');
      expect(priority.element.value).toBe('critical');

      await forge.release();
      expect(forge.forge()).toMatchObject({ type: 'technical-debt', priority: 'critical' });
      expect(type.element.value).toBe('technical-debt');
      expect(priority.element.value).toBe('critical');
    });

    it('sets the team in a repository shared by several teams, and has no team field elsewhere', async () => {
      expect(
        (await mountView(makeTask())).wrapper.find('[data-testid="field-team"]').exists(),
      ).toBe(false);

      const teams: unknown[] = [];
      const { wrapper } = await mountView(makeTask({ team: null }), {
        'GET /api/repos': () =>
          Response.json({
            repos: [
              { repo: REPO, rules: { status: 'ok', rules: { ...RULES, teams: ['api', 'web'] } } },
            ],
          }),
        [`PUT ${TASK_URL}/team`]: writeRoute(teams, () => makeTask({ team: 'web' })),
      });
      const team = wrapper.get<HTMLSelectElement>('[data-testid="field-team"]');
      expect(team.findAll('option').map((o) => o.text())).toEqual(['No single team', 'api', 'web']);

      await team.setValue('web');
      await flushPromises();

      expect(teams).toEqual([{ team: 'web' }]);
      expect(team.element.value).toBe('web');
    });

    it('offers a type unknown to .kanbai.yaml as it is', async () => {
      const { wrapper } = await mountView(makeTask({ type: 'chore' }));

      expect(
        wrapper
          .get('[data-testid="field-type"]')
          .findAll('option')
          .map((o) => o.text()),
      ).toEqual(['bugfix', 'technical-debt', 'chore (unknown)']);
    });

    it('sets and removes the story points, and shows a refusal', async () => {
      const bodies: unknown[] = [];
      let answer: Response | null = refusal(
        422,
        'invalid-story-points',
        'Story points must be 0 or more.',
      );
      const { wrapper } = await mountView(makeTask(), {
        [`PUT ${TASK_URL}/story-points`]: async (request) => {
          bodies.push(await request.json());
          const next = answer;
          answer = null;
          return next ?? Response.json({ task: makeTask({ estimate: 0.5 }), warnings: [] });
        },
      });
      const field = wrapper.get<HTMLInputElement>('[data-testid="field-story-points"]');
      const save = () => field.trigger('change');
      expect(field.element.value).toBe('3');

      await field.setValue('-2');
      await save();
      await flushPromises();
      expect(wrapper.get('[role="alert"]').attributes('data-code')).toBe('invalid-story-points');

      expect(field.element.value).toBe('3');
      expect(
        wrapper.get('[data-testid="field-story-points-status"]').attributes('data-state'),
      ).toBe('failed');

      await field.setValue('abc');
      await save();
      await flushPromises();
      expect(wrapper.get('[role="alert"]').text()).toContain('"abc" is not a number.');
      expect(field.element.value).toBe('3');

      for (const text of ['Infinity', '1e999', '0x10', '3.']) {
        await field.setValue(text);
        await save();
        await flushPromises();
        expect(wrapper.get('[role="alert"]').text()).toContain(`"${text}" is not a number.`);
      }

      await field.setValue('0,5');
      await save();
      await flushPromises();
      expect(field.element.value).toBe('0.5');

      await field.setValue('');
      await save();
      await flushPromises();
      expect(bodies).toEqual([{ storyPoints: -2 }, { storyPoints: 0.5 }, { storyPoints: null }]);
    });

    it('assigns the current user, a login typed in, or nobody', async () => {
      const bodies: unknown[] = [];
      const alice = { login: 'alice', name: 'Alice Martin', avatarUrl: '' };
      const { wrapper } = await mountView(makeTask(), {
        [`POST ${TASK_URL}/assign`]: writeRoute(bodies, () => makeTask({ assignee: alice })),
      });
      expect(wrapper.get('[data-testid="assignee"]').text()).toBe('Unassigned');
      expect(wrapper.find('[data-testid="unassign"]').exists()).toBe(false);

      await click(wrapper, '[data-testid="assign-me"]');
      expect(wrapper.get('[data-testid="assignee-login"]').text()).toBe('alice');
      expect(wrapper.find('[data-testid="assign-me"]').exists()).toBe(false);

      await wrapper.get('[data-testid="assign-login"]').setValue(' bob ');
      await wrapper.get('[data-testid="assign-form"]').trigger('submit');
      await flushPromises();
      await click(wrapper, '[data-testid="unassign"]');

      expect(bodies).toEqual([{ login: 'alice' }, { login: 'bob' }, { login: null }]);
    });

    it('shows the login as the forge spells it once the assignment is saved', async () => {
      const bodies: unknown[] = [];
      const alice = { login: 'alice', name: 'Alice Martin', avatarUrl: '' };
      const { wrapper } = await mountView(makeTask(), {
        [`POST ${TASK_URL}/assign`]: writeRoute(bodies, () => makeTask({ assignee: alice })),
      });

      await wrapper.get('[data-testid="assign-login"]').setValue('Alice');
      await wrapper.get('[data-testid="assign-form"]').trigger('submit');
      await flushPromises();

      expect(bodies).toEqual([{ login: 'Alice' }]);
      expect(wrapper.get('[data-testid="assignee-login"]').text()).toBe('alice');
      expect(wrapper.get('[data-testid="assignee"] [role="img"]').attributes('title')).toBe(
        'Alice Martin (alice)',
      );
      expect(wrapper.find('[data-testid="assign-me"]').exists()).toBe(false);
    });

    it('keeps the assignee as the forge spells it when the same login is typed in another case', async () => {
      const bodies: unknown[] = [];
      const alice = { login: 'alice', name: 'Alice Martin', avatarUrl: '' };
      const { wrapper } = await mountView(makeTask({ assignee: alice }), {
        [`POST ${TASK_URL}/assign`]: writeRoute(bodies, () => makeTask({ assignee: alice })),
      });

      await wrapper.get('[data-testid="assign-login"]').setValue('Alice');
      await wrapper.get('[data-testid="assign-form"]').trigger('submit');
      await flushPromises();

      expect(bodies).toEqual([]);
      expect(wrapper.get('[data-testid="assignee-login"]').text()).toBe('alice');
      expect(wrapper.get('[data-testid="assignee"] [role="img"]').attributes('title')).toBe(
        'Alice Martin (alice)',
      );
    });

    it('suggests the users the forge lets assign once the login field gets the focus', async () => {
      let reads = 0;
      const { wrapper } = await mountView(makeTask(), {
        [`GET ${TASK_URL}/assignees`]: () => {
          reads += 1;
          return Response.json({
            users: [
              { login: 'alice', name: 'Alice Martin', avatarUrl: '' },
              { login: 'bob', name: null, avatarUrl: '' },
            ],
          });
        },
      });
      const input = wrapper.get('[data-testid="assign-login"]');
      const shown = (): string[] =>
        wrapper
          .findAll('[data-testid="assign-candidate"]')
          .filter((option) => option.isVisible())
          .map((option) => option.attributes('data-login') ?? '');
      expect(input.attributes('aria-controls')).toBe(
        wrapper.get('[data-testid="assign-candidates"]').attributes('id'),
      );
      expect(shown()).toEqual([]);

      // The users arrive after the focus: the list opens without another keystroke.
      await input.trigger('focus');
      await flushPromises();
      expect(input.attributes('aria-expanded')).toBe('true');
      expect(shown()).toEqual(['alice', 'bob']);

      // Typed text filters on the login or the name.
      await input.setValue('mart');
      expect(shown()).toEqual(['alice']);

      await input.trigger('blur');
      await input.trigger('focus');
      await flushPromises();
      expect(reads).toBe(1);
    });

    describe('suggestions', () => {
      const scrolled: string[] = [];
      const original = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');
      beforeEach(() => {
        scrolled.length = 0;
        // jsdom has no layout: record which row the list keeps in view.
        Element.prototype.scrollIntoView = function (this: Element) {
          scrolled.push(this.getAttribute('data-login') ?? '');
        };
      });
      afterEach(() => {
        if (original === undefined) Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
        else Object.defineProperty(Element.prototype, 'scrollIntoView', original);
      });

      async function mountWithUsers(bodies: unknown[]) {
        const { wrapper } = await mountView(makeTask(), {
          [`GET ${TASK_URL}/assignees`]: () =>
            Response.json({
              users: ['alice', 'bob', 'carol'].map((login) => ({
                login,
                name: null,
                avatarUrl: '',
              })),
            }),
          [`POST ${TASK_URL}/assign`]: writeRoute(bodies, () => {
            const { login } = bodies.at(-1) as { login: string };
            return makeTask({ assignee: { login, name: null, avatarUrl: '' } });
          }),
        });
        const input = wrapper.get('[data-testid="assign-login"]');
        await input.trigger('focus');
        await flushPromises();
        const key = (name: string) => input.trigger('keydown', { key: name });
        const highlighted = () =>
          wrapper
            .find('[data-testid="assign-candidate"][aria-selected="true"]')
            .attributes('data-login');
        return { wrapper, input, key, highlighted };
      }

      it('moves with the arrow keys, wrapping at both ends, and keeps the row in view', async () => {
        const { key, highlighted } = await mountWithUsers([]);

        await key('ArrowUp');
        expect(highlighted()).toBe('carol');
        await key('ArrowDown');
        expect(highlighted()).toBe('alice');
        await key('ArrowUp');
        expect(highlighted()).toBe('carol');
        await flushPromises();
        expect(scrolled).toEqual(['carol', 'alice', 'carol']);
      });

      it('assigns the user picked with Enter or a click, never with another button', async () => {
        const bodies: unknown[] = [];
        const { wrapper, input, key } = await mountWithUsers(bodies);

        await key('ArrowDown');
        await key('ArrowDown');
        await key('Enter');
        await flushPromises();
        expect(bodies).toEqual([{ login: 'bob' }]);
        expect(wrapper.get('[data-testid="assignee-login"]').text()).toBe('bob');

        await input.trigger('focus');
        const alice = wrapper.get('[data-testid="assign-candidate"][data-login="alice"]');
        await alice.trigger('mousedown', { button: 2 });
        await flushPromises();
        expect(bodies).toEqual([{ login: 'bob' }]);
        // A press on a row must not take the focus off the field, or the list closes before the click.
        const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
        alice.element.dispatchEvent(press);
        expect(press.defaultPrevented).toBe(true);
        await alice.trigger('click');
        await flushPromises();
        expect(bodies).toEqual([{ login: 'bob' }, { login: 'alice' }]);
      });

      it('closes the list with Escape without assigning anyone', async () => {
        const bodies: unknown[] = [];
        const { input, key } = await mountWithUsers(bodies);

        await key('ArrowDown');
        await key('Escape');
        expect(input.attributes('aria-expanded')).toBe('false');
        await key('Enter');
        await flushPromises();
        expect(bodies).toEqual([]);
      });
    });

    it('shows an assignee refusal', async () => {
      const { wrapper } = await mountView(makeTask(), {
        [`POST ${TASK_URL}/assign`]: () =>
          refusal(422, 'invalid-assignee', 'nobody is not a user of github.com.'),
      });

      await wrapper.get('[data-testid="assign-login"]').setValue('nobody');
      await wrapper.get('[data-testid="assign-form"]').trigger('submit');
      await flushPromises();

      expect(wrapper.get('[role="alert"]').text()).toContain('nobody is not a user of github.com.');
    });
  });

  describe('description and Definition of Done', () => {
    it('links the files of a GitLab issue where GitLab serves them, in the description and comments', async () => {
      // GitLab writes uploads relative to the project and serves them under `/-/project/<id>`:
      // the project-path URL (`/group/web/uploads/…`) answers 404.
      const { wrapper } = await mountView(
        makeTask({
          url: 'https://gitlab.example.com/group/web/-/issues/12',
          uploadsUrl: 'https://gitlab.example.com/-/project/7',
          description: [
            '[spec.pdf](/uploads/0123abcd/spec.pdf)',
            '![shot](/uploads/4567ef/shot.png)',
          ].join('\n\n'),
          comments: [
            {
              id: '12:1',
              author: 'carol',
              body: 'Updated: [spec v2.pdf](/uploads/89ab/spec_v2.pdf)',
              createdAt: '2026-11-03T09:00:00Z',
              updatedAt: '2026-11-03T09:00:00Z',
              generated: false,
              record: null,
            },
          ],
        }),
      );

      const description = wrapper.get('[data-testid="task-description"]');
      expect(description.get('a').attributes('href')).toBe(
        'https://gitlab.example.com/-/project/7/uploads/0123abcd/spec.pdf',
      );
      expect(description.get('img').attributes('src')).toBe(
        'https://gitlab.example.com/-/project/7/uploads/4567ef/shot.png',
      );
      expect(wrapper.get('[data-testid="task-history"] .markdown a').attributes('href')).toBe(
        'https://gitlab.example.com/-/project/7/uploads/89ab/spec_v2.pdf',
      );
    });

    it('renders the description and the criteria with their checked state', async () => {
      const { wrapper } = await mountView(makeTask());

      expect(wrapper.get('[data-testid="task-description"] strong').text()).toBe('SSO');
      const criteria = wrapper.findAll('[data-testid="dod-criterion"]');
      expect(criteria.map((c) => [c.text(), c.attributes('data-checked')])).toEqual([
        ['SSO login works', 'true'],
        ['A test covers it', 'false'],
      ]);
      expect(criteria[0]?.get('input').element.checked).toBe(true);
    });

    it('says when the issue has no Definition of Done section', async () => {
      const { wrapper } = await mountView(
        makeTask({ definitionOfDone: { text: null, criteria: [] } }),
      );

      expect(wrapper.find('[data-testid="task-dod-missing"]').exists()).toBe(true);
    });

    it('sends only the sections that changed, keeping checked criteria checked', async () => {
      const bodies: unknown[] = [];
      const { wrapper } = await mountView(makeTask(), {
        [`PATCH ${TASK_URL}`]: writeRoute(bodies, () =>
          makeTask({
            definitionOfDone: {
              text: '',
              criteria: [
                { text: 'SSO login works', checked: true },
                { text: 'A test covers it', checked: false },
                { text: 'Documented', checked: false },
              ],
            },
          }),
        ),
      });

      await click(wrapper, '[data-testid="content-edit"]');
      await click(wrapper, '[data-testid="dod-add"]');
      const texts = wrapper.findAll('[data-testid="dod-text"]');
      await texts[2]?.setValue('Documented');
      await click(wrapper, '[data-testid="content-save"]');

      expect(bodies).toEqual([
        {
          definitionOfDone: ['- [x] SSO login works', '- [ ] A test covers it', '- [ ] Documented'],
          base: {
            description: 'Users cannot log in with **SSO**.',
            definitionOfDone: '- [x] SSO login works\n- [ ] A test covers it',
          },
        },
      ]);
      expect(wrapper.findAll('[data-testid="dod-criterion"]')).toHaveLength(3);
    });

    it('turns every line of a Definition of Done that is not a checkbox list into a criterion', async () => {
      const bodies: unknown[] = [];
      const { wrapper, api } = await mountView(
        makeTask({
          definitionOfDone: {
            text: 'Works in production.\n\n- [x] Tested',
            criteria: [{ text: 'Tested', checked: true }],
          },
        }),
        { [`PATCH ${TASK_URL}`]: writeRoute(bodies, () => makeTask()) },
      );
      // The view shows the whole section, not only its checkboxes.
      expect(wrapper.find('[data-testid="dod-criterion"]').exists()).toBe(false);
      const view = wrapper.get('[data-testid="task-dod"]');
      expect(view.text()).toContain('Works in production.');
      expect(view.text()).toContain('Tested');

      await click(wrapper, '[data-testid="content-edit"]');
      expect(wrapper.find('[data-testid="dod-rewrite-warning"]').exists()).toBe(true);
      const texts = wrapper.findAll<HTMLInputElement>('[data-testid="dod-text"]');
      expect(texts.map((t) => t.element.value)).toEqual(['Works in production.', 'Tested']);

      await click(wrapper, '[data-testid="content-save"]');
      expect(api.requests).not.toContain(`PATCH ${TASK_URL}`);

      await click(wrapper, '[data-testid="content-edit"]');
      await wrapper.findAll('[data-testid="dod-text"]')[1]?.setValue('Tested in CI');
      await click(wrapper, '[data-testid="content-save"]');
      expect(bodies).toEqual([
        {
          definitionOfDone: ['- [ ] Works in production.', '- [x] Tested in CI'],
          base: {
            description: 'Users cannot log in with **SSO**.',
            definitionOfDone: 'Works in production.\n\n- [x] Tested',
          },
        },
      ]);
    });

    it('keeps what was typed when the forge changed the section since the editor opened', async () => {
      const { wrapper } = await mountView(makeTask(), {
        [`PATCH ${TASK_URL}`]: () =>
          refusal(
            409,
            'content-changed',
            'The description of group/web#7 changed on the forge since you read it.',
          ),
      });

      await click(wrapper, '[data-testid="content-edit"]');
      await wrapper.get('textarea').setValue('My description.');
      await click(wrapper, '[data-testid="content-save"]');

      expect(wrapper.get('[role="alert"]').attributes('data-code')).toBe('content-changed');
      expect(wrapper.get<HTMLTextAreaElement>('textarea').element.value).toBe('My description.');
    });

    it('opens a checkbox-only Definition of Done without warning, in any list syntax', async () => {
      const { wrapper } = await mountView(
        makeTask({
          definitionOfDone: {
            text: '* [ ] First\n\n1. [X] Second\n+ [x] Third',
            criteria: [
              { text: 'First', checked: false },
              { text: 'Second', checked: true },
              { text: 'Third', checked: true },
            ],
          },
        }),
      );
      expect(wrapper.findAll('[data-testid="dod-criterion"]')).toHaveLength(3);

      await click(wrapper, '[data-testid="content-edit"]');

      expect(wrapper.find('[data-testid="dod-rewrite-warning"]').exists()).toBe(false);
    });

    it('sends nothing when nothing changed', async () => {
      const { wrapper, api } = await mountView(makeTask());

      await click(wrapper, '[data-testid="content-edit"]');
      await click(wrapper, '[data-testid="content-save"]');

      expect(api.requests).not.toContain(`PATCH ${TASK_URL}`);
      expect(wrapper.find('[data-testid="task-description"]').exists()).toBe(true);
    });

    it('keeps the editors open on a dod-required refusal', async () => {
      const { wrapper } = await mountView(makeTask(), {
        [`PATCH ${TASK_URL}`]: () =>
          refusal(422, 'dod-required', 'The Definition of Done needs at least one criterion.'),
      });

      await click(wrapper, '[data-testid="content-edit"]');
      await click(wrapper, '[data-testid="dod-remove"]');
      await click(wrapper, '[data-testid="dod-remove"]');
      await click(wrapper, '[data-testid="content-save"]');

      expect(wrapper.get('[role="alert"]').attributes('data-code')).toBe('dod-required');
      expect(wrapper.find('[data-testid="dod-editor"]').exists()).toBe(true);
    });

    it('keeps an edit and a comment being typed across tab switches', async () => {
      const { wrapper } = await mountView(makeTask());
      const overview = () => wrapper.get('[data-testid="panel-overview"]');
      const history = () => wrapper.get('[data-testid="panel-history"]');

      await click(wrapper, '[data-testid="content-edit"]');
      await overview().get('[data-testid="markdown-input"]').setValue('Edited description');

      await click(wrapper, '[data-testid="tab-history"]');
      expect(overview().isVisible()).toBe(false);
      expect(history().isVisible()).toBe(true);
      expect(history().attributes('aria-labelledby')).toBe('task-tab-history');
      expect(wrapper.get('[data-testid="tab-history"]').attributes('aria-controls')).toBe(
        'task-panel-history',
      );
      await history().get('[data-testid="markdown-input"]').setValue('Half a comment');

      await click(wrapper, '[data-testid="tab-overview"]');
      expect(overview().isVisible()).toBe(true);
      expect(history().isVisible()).toBe(false);
      expect(
        overview().get<HTMLTextAreaElement>('[data-testid="markdown-input"]').element.value,
      ).toBe('Edited description');

      await click(wrapper, '[data-testid="tab-history"]');
      expect(
        history().get<HTMLTextAreaElement>('[data-testid="markdown-input"]').element.value,
      ).toBe('Half a comment');
    });
  });

  describe('workflow actions', () => {
    it('offers the actions that fit the status', async () => {
      const actions = async (task: TaskDetail) => {
        const { wrapper } = await mountView(task);
        const ids = wrapper
          .findAll('[data-testid="task-actions"] [data-testid^="action-"]')
          .map((el) => el.attributes('data-testid'));
        wrapper.unmount();
        return ids;
      };

      expect(await actions(makeTask({ status: 'todo' }))).toEqual([
        'action-start',
        'action-block',
        'action-abandon',
      ]);
      expect(await actions(makeTask({ status: 'in-progress', blocked: true }))).toEqual([
        'action-pause',
        'action-todo',
        'action-unblock',
        'action-abandon',
      ]);
      expect(await actions(makeTask({ status: 'in-progress', paused: true }))).toEqual([
        'action-resume',
        'action-todo',
        'action-block',
        'action-abandon',
      ]);
      expect(await actions(makeTask({ status: 'done' }))).toEqual(['action-reopen']);
      expect(await actions(makeTask({ status: 'abandoned', blocked: true }))).toEqual([
        'action-reopen',
        'action-unblock',
      ]);
    });

    it('offers Start only for a task of the active sprint', async () => {
      const outside = await mountView(makeTask({ milestone: null }));
      expect(outside.wrapper.find('[data-testid="action-start"]').exists()).toBe(false);
      outside.wrapper.unmount();
      const inside = await mountView(makeTask());
      expect(inside.wrapper.find('[data-testid="action-start"]').exists()).toBe(true);
    });

    it('adds the task to the active sprint, Ready or not, and shows a refusal', async () => {
      // Out of the sprint until the addition, in it after.
      let added = false;
      const sprints = () => sprintBody(added);
      const bodies: unknown[] = [];
      const notReady = makeTask({
        milestone: null,
        ready: false,
        readyReasons: [{ code: 'blocked', message: 'The task is blocked.' }],
      });
      const { wrapper } = await mountView(notReady, {
        [`GET ${TASK_URL}/sprint`]: sprints,
        'POST /api/sprints/active/tasks': async (request) => {
          bodies.push(await request.json());
          added = true;
          return Response.json({
            sprint: 5,
            milestoneCreated: true,
            task: makeTask({ milestone: 'Sprint 5' }),
            warnings: [],
          });
        },
      });

      const add = wrapper.get('[data-testid="action-add-to-sprint"]');
      expect(add.text()).toBe('Add to active sprint (Sprint 5)');
      await click(wrapper, '[data-testid="action-add-to-sprint"]');

      expect(bodies).toEqual([{ repo: { host: 'github.com', path: 'acme/api' }, number: 12 }]);
      expect(wrapper.find('[data-testid="action-add-to-sprint"]').exists()).toBe(false);
      // In the sprint now: work can start on it.
      expect(wrapper.find('[data-testid="action-start"]').exists()).toBe(true);
      wrapper.unmount();
      added = false;

      const refused = await mountView(makeTask({ milestone: null }), {
        [`GET ${TASK_URL}/sprint`]: sprints,
        'POST /api/sprints/active/tasks': () =>
          refusal(422, 'missing-story-points', 'acme/api#12 has no estimate.'),
      });
      await click(refused.wrapper, '[data-testid="action-add-to-sprint"]');
      expect(
        refused.wrapper.get('[role="alert"][data-code="missing-story-points"]').text(),
      ).toContain('acme/api#12 has no estimate.');
    });

    it('offers no addition without an active sprint, or for a closed task', async () => {
      const { wrapper } = await mountView(makeTask(), {
        [`GET ${TASK_URL}/sprint`]: () => sprintBody(false, null),
      });
      expect(wrapper.find('[data-testid="action-add-to-sprint"]').exists()).toBe(false);
      wrapper.unmount();

      const closed = await mountView(makeTask({ status: 'done' }), {
        [`GET ${TASK_URL}/sprint`]: () => sprintBody(false),
      });
      expect(closed.wrapper.find('[data-testid="action-add-to-sprint"]').exists()).toBe(false);
    });

    it('starts an unassigned task', async () => {
      const bodies: unknown[] = [];
      const { wrapper } = await mountView(makeTask(), {
        [`POST ${TASK_URL}/start`]: writeRoute(bodies, () => makeTask({ status: 'in-progress' })),
      });

      await click(wrapper, '[data-testid="action-start"]');

      expect(bodies).toEqual([{}]);
      expect(wrapper.get('[data-testid="task-status"]').text()).toBe('In progress');
      expect(dialog()).toBeNull();
    });

    it('asks before taking over a task assigned to someone else', async () => {
      const bodies: unknown[] = [];
      const bob = { login: 'bob', name: 'Bob', avatarUrl: '' };
      const { wrapper } = await mountView(makeTask({ assignee: bob }), {
        [`POST ${TASK_URL}/start`]: writeRoute(bodies, () => makeTask({ status: 'in-progress' })),
      });

      await click(wrapper, '[data-testid="action-start"]');
      expect(inDialog('take-over-message')?.textContent).toContain('assigned to bob');
      expect(bodies).toEqual([]);

      await clickInDialog('take-over-cancel');
      expect(dialog()).toBeNull();
      expect(bodies).toEqual([]);

      await click(wrapper, '[data-testid="action-start"]');
      await clickInDialog('take-over-confirm');
      expect(bodies).toEqual([{ takeOver: true }]);
      expect(dialog()).toBeNull();
    });

    it('starts a task assigned to someone else and keeps the assignee when asked', async () => {
      const bodies: unknown[] = [];
      const bob = { login: 'bob', name: 'Bob', avatarUrl: '' };
      const { wrapper } = await mountView(makeTask({ assignee: bob }), {
        [`POST ${TASK_URL}/start`]: writeRoute(bodies, () =>
          makeTask({ status: 'in-progress', assignee: bob }),
        ),
      });

      await click(wrapper, '[data-testid="action-start"]');
      expect(inDialog('take-over-message')?.textContent).toContain('keep the current assignee');
      await clickInDialog('take-over-keep');
      expect(bodies).toEqual([{ keepAssignee: true }]);
      expect(dialog()).toBeNull();
      expect(wrapper.get('[data-testid="task-status"]').text()).toBe('In progress');
    });

    it('asks to take over when the server refuses because someone was assigned meanwhile', async () => {
      const bodies: unknown[] = [];
      const { wrapper } = await mountView(makeTask(), {
        [`POST ${TASK_URL}/start`]: async (request) => {
          const body = (await request.json()) as { takeOver?: boolean };
          bodies.push(body);
          return body.takeOver === true
            ? Response.json({ task: makeTask({ status: 'in-progress' }), warnings: [] })
            : refusal(409, 'assigned-to-someone-else', 'acme/api#12 is assigned to carol.', {
                assignees: [{ login: 'carol', name: null, avatarUrl: '' }],
                currentUser: 'alice',
              });
        },
      });

      await click(wrapper, '[data-testid="action-start"]');
      expect(inDialog('take-over-message')?.textContent).toContain('assigned to carol');
      expect(wrapper.find('[role="alert"]').exists()).toBe(false);

      await clickInDialog('take-over-confirm');
      expect(bodies).toEqual([{}, { takeOver: true }]);
      expect(wrapper.get('[data-testid="task-status"]').text()).toBe('In progress');
    });

    it.each([
      ['action-todo', 'todo', 'in-progress', 'todo'],
      ['action-reopen', 'reopen', 'abandoned', 'todo'],
    ] as const)('%s posts to /%s', async (button, action, from, to) => {
      const bodies: unknown[] = [];
      const { wrapper } = await mountView(makeTask({ status: from }), {
        [`POST ${TASK_URL}/${action}`]: writeRoute(bodies, () => makeTask({ status: to })),
      });

      await click(wrapper, `[data-testid="${button}"]`);

      expect(bodies).toHaveLength(1);
      expect(wrapper.get('[data-testid="task-status"]').attributes('data-status')).toBe(to);
    });

    it.each([
      ['action-todo', 'todo', 'in-progress'],
      ['action-reopen', 'reopen', 'done'],
      ['action-start', 'start', 'todo'],
    ] as const)('%s shows a refusal and keeps the task as it was', async (button, action, from) => {
      const { wrapper } = await mountView(makeTask({ status: from }), {
        [`POST ${TASK_URL}/${action}`]: () =>
          refusal(502, 'forge-error', 'github.com answered 500 Internal Server Error.'),
      });

      await click(wrapper, `[data-testid="${button}"]`);

      const alert = wrapper.get('[role="alert"]');
      expect(alert.attributes('data-code')).toBe('forge-error');
      expect(alert.text()).toContain('github.com answered 500 Internal Server Error.');
      expect(wrapper.get('[data-testid="task-status"]').attributes('data-status')).toBe(from);
      expect(dialog()).toBeNull();
    });

    it('keeps the assignee when the server refuses because someone was assigned meanwhile', async () => {
      const bodies: unknown[] = [];
      const carol = { login: 'carol', name: null, avatarUrl: '' };
      const { wrapper } = await mountView(makeTask(), {
        [`POST ${TASK_URL}/start`]: async (request) => {
          const body = (await request.json()) as { keepAssignee?: boolean };
          bodies.push(body);
          return body.keepAssignee === true
            ? Response.json({
                task: makeTask({ status: 'in-progress', assignee: carol }),
                warnings: [],
              })
            : refusal(409, 'assigned-to-someone-else', 'acme/api#12 is assigned to carol.', {
                assignees: [carol],
                currentUser: 'alice',
              });
        },
      });

      await click(wrapper, '[data-testid="action-start"]');
      await clickInDialog('take-over-keep');
      expect(bodies).toEqual([{}, { keepAssignee: true }]);
      expect(dialog()).toBeNull();
      expect(wrapper.get('[data-testid="task-status"]').text()).toBe('In progress');
    });

    it('keeps a refused Keep assignee in its dialog', async () => {
      const bob = { login: 'bob', name: 'Bob', avatarUrl: '' };
      const { wrapper } = await mountView(makeTask({ assignee: bob }), {
        [`POST ${TASK_URL}/start`]: () =>
          refusal(502, 'forge-error', 'github.com answered 500 Internal Server Error.'),
      });

      await click(wrapper, '[data-testid="action-start"]');
      await clickInDialog('take-over-keep');

      expect(dialog()?.querySelector('[role="alert"]')?.getAttribute('data-code')).toBe(
        'forge-error',
      );
      expect(wrapper.find('[role="alert"]').exists()).toBe(false);
    });

    it('starts without asking when the current user is assigned with another case', async () => {
      const bodies: unknown[] = [];
      const alice = { login: 'Alice', name: 'Alice', avatarUrl: '' };
      const { wrapper } = await mountView(makeTask({ assignee: alice }), {
        [`POST ${TASK_URL}/start`]: writeRoute(bodies, () => makeTask({ status: 'in-progress' })),
      });

      await click(wrapper, '[data-testid="action-start"]');
      expect(bodies).toEqual([{}]);
      expect(dialog()).toBeNull();
    });

    it('keeps a refused take-over in its dialog', async () => {
      const bob = { login: 'bob', name: 'Bob', avatarUrl: '' };
      let answer = refusal(502, 'forge-error', 'github.com answered 500 Internal Server Error.');
      const { wrapper } = await mountView(makeTask({ assignee: bob }), {
        [`POST ${TASK_URL}/start`]: () => answer,
      });

      await click(wrapper, '[data-testid="action-start"]');
      await clickInDialog('take-over-confirm');

      expect(dialog()?.querySelector('[role="alert"]')?.getAttribute('data-code')).toBe(
        'forge-error',
      );
      expect(wrapper.find('[role="alert"]').exists()).toBe(false);

      answer = Response.json({ task: makeTask({ status: 'in-progress' }), warnings: [] });
      await clickInDialog('take-over-confirm');
      expect(dialog()).toBeNull();
      expect(wrapper.get('[data-testid="task-status"]').text()).toBe('In progress');
    });

    it('unblocks, and shows a not-blocked refusal', async () => {
      let answer = refusal(409, 'not-blocked', 'acme/api#12 is not blocked.');
      const { wrapper } = await mountView(makeTask({ blocked: true }), {
        [`POST ${TASK_URL}/unblock`]: () => answer,
      });

      await click(wrapper, '[data-testid="action-unblock"]');
      expect(wrapper.get('[role="alert"]').attributes('data-code')).toBe('not-blocked');

      answer = Response.json({ task: makeTask({ blocked: false }), warnings: [] });
      await click(wrapper, '[data-testid="action-unblock"]');
      expect(wrapper.find('[data-testid="badge-blocked"]').exists()).toBe(false);
      expect(wrapper.find('[role="alert"]').exists()).toBe(false);
    });

    it('pauses the time tracking, shows the Paused badge, and resumes it', async () => {
      const paused = makeTask({
        status: 'in-progress',
        paused: true,
        timeTracking: {
          running: false,
          intervals: [{ from: '2026-11-02T09:00:00Z', to: '2026-11-02T11:30:00Z' }],
        },
      });
      const { wrapper } = await mountView(makeTask({ status: 'in-progress' }), {
        [`POST ${TASK_URL}/pause`]: () => Response.json({ task: paused, warnings: [] }),
        [`POST ${TASK_URL}/resume`]: () =>
          Response.json({
            task: makeTask({
              status: 'in-progress',
              timeTracking: {
                running: true,
                intervals: [
                  ...paused.timeTracking.intervals,
                  { from: new Date().toISOString(), to: null },
                ],
              },
            }),
            warnings: [],
          }),
      });

      await click(wrapper, '[data-testid="action-pause"]');
      expect(wrapper.find('[data-testid="badge-paused"]').exists()).toBe(true);
      expect(wrapper.get('[data-testid="task-time-state"]').text()).toBe('Paused');
      expect(wrapper.get('[data-testid="task-time-total"]').text()).toBe('2h 30m');
      expect(wrapper.findAll('[data-testid="task-time-periods"] li')).toHaveLength(1);

      await click(wrapper, '[data-testid="action-resume"]');
      expect(wrapper.find('[data-testid="badge-paused"]').exists()).toBe(false);
      expect(wrapper.get('[data-testid="task-time-state"]').text()).toBe('Tracking');
      expect(wrapper.get('[data-testid="task-time-periods"]').text()).toContain('→ now');
    });

    it('says the time stops while an In progress task is blocked', async () => {
      const { wrapper } = await mountView(makeTask({ status: 'in-progress', blocked: true }));
      expect(wrapper.get('[data-testid="task-time-state"]').text()).toBe('Blocked');
      expect(wrapper.get('[data-testid="task-time"]').text()).toContain('paused label');
    });

    it('blocks with a required reason, and keeps a refusal in the dialog', async () => {
      const bodies: unknown[] = [];
      let answer = refusal(409, 'already-blocked', 'acme/api#12 is already blocked.');
      const { wrapper } = await mountView(makeTask(), {
        [`POST ${TASK_URL}/block`]: async (request) => {
          bodies.push(await request.json());
          return answer;
        },
      });

      await click(wrapper, '[data-testid="action-block"] [data-testid="confirm-trigger"]');
      expect(confirmButton()?.disabled).toBe(true);
      await typeInDialog('block-reason', '  ');
      expect(confirmButton()?.disabled).toBe(true);

      await typeInDialog('block-reason', 'Waiting for the API key');
      await clickInDialog('confirm-confirm');
      expect(dialog()?.querySelector('[role="alert"]')?.getAttribute('data-code')).toBe(
        'already-blocked',
      );
      // Shown once, in the dialog, not on the page too.
      expect(wrapper.find('[role="alert"]').exists()).toBe(false);

      answer = Response.json({ task: makeTask({ blocked: true }), warnings: [] });
      // Enter in the reason confirms.
      inDialog('block-reason')?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
      );
      await flushPromises();
      expect(dialog()).toBeNull();
      expect(bodies).toEqual([
        { reason: 'Waiting for the API key' },
        { reason: 'Waiting for the API key' },
      ]);
      expect(wrapper.find('[data-testid="badge-blocked"]').exists()).toBe(true);
    });

    it('abandons after confirmation with a required reason, and shows a refusal', async () => {
      const bodies: unknown[] = [];
      let answer = refusal(422, 'reason-required', 'Give a reason to abandon a task.');
      const { wrapper } = await mountView(makeTask(), {
        [`POST ${TASK_URL}/abandon`]: async (request) => {
          bodies.push(await request.json());
          return answer;
        },
      });

      await click(wrapper, '[data-testid="action-abandon"] [data-testid="confirm-trigger"]');
      expect(dialog()?.textContent).toContain('closes the issue as not planned');
      await clickInDialog('confirm-cancel');
      expect(dialog()).toBeNull();
      expect(bodies).toEqual([]);

      await click(wrapper, '[data-testid="action-abandon"] [data-testid="confirm-trigger"]');
      expect(confirmButton()?.disabled).toBe(true);
      await typeInDialog('abandon-reason', 'Superseded by #14');
      await clickInDialog('confirm-confirm');
      expect(dialog()?.querySelector('[role="alert"]')?.getAttribute('data-code')).toBe(
        'reason-required',
      );
      expect(wrapper.find('[role="alert"]').exists()).toBe(false);

      answer = Response.json({ task: makeTask({ status: 'abandoned' }), warnings: [] });
      await clickInDialog('confirm-confirm');
      expect(dialog()).toBeNull();
      expect(bodies).toEqual([{ reason: 'Superseded by #14' }, { reason: 'Superseded by #14' }]);
      expect(wrapper.get('[data-testid="task-status"]').text()).toBe('Abandoned');
    });
  });

  describe('history', () => {
    async function openHistory(task: TaskDetail, routes: FakeRoutes = {}) {
      const mounted = await mountView(task, routes);
      await click(mounted.wrapper, '[data-testid="tab-history"]');
      return mounted;
    }

    it('renders KanbAI comments as compact cards and other comments as Markdown', async () => {
      const comment = (id: string, body: string, record: unknown) => ({
        id,
        author: 'alice',
        body,
        createdAt: '2026-11-05T10:00:00Z',
        updatedAt: '2026-11-05T10:00:00Z',
        generated: record !== null,
        record,
      });
      const { wrapper } = await openHistory(
        makeTask({
          comments: [
            comment('1', 'Looks *good*.', null),
            comment('2', '**KanbAI · Blocked** …', {
              kind: 'blocked',
              reason: 'Waiting for the staging database.',
            }),
            comment('3', '**KanbAI · Sprint 12 · start** …', {
              kind: 'start',
              sprint: 12,
              statusAtStart: 'todo',
              estimatedSp: 5,
              plannedSp: 3,
            }),
            comment('4', '**KanbAI · Sprint 11 · closing** …', {
              kind: 'corrupted',
              sprint: 11,
              raw: '…',
            }),
          ] as TaskDetail['comments'],
        }),
      );

      const plain = wrapper.get('[data-testid="comment"]');
      expect(plain.get('em').text()).toBe('good');
      const cards = wrapper.findAll('[data-testid="generated-comment"]');
      expect(cards.map((card) => card.get('[data-testid="generated-title"]').text())).toEqual([
        'KanbAI · Blocked',
        'KanbAI · Sprint 12 · start',
        'KanbAI · Sprint 11 · unreadable record',
      ]);
      expect(cards[0]?.get('[data-testid="generated-text"]').text()).toBe(
        'Waiting for the staging database.',
      );
      expect(cards[1]?.text()).toContain('Status at startTo do');
      expect(cards[1]?.text()).toContain('Planned SP3');
      expect(wrapper.get('[data-testid="tab-history"]').text()).toBe('History (4)');
    });

    it('lists the block cycles with their reasons, open cycle last', async () => {
      const { wrapper } = await openHistory(
        makeTask({
          blocked: true,
          blockHistory: [
            {
              blockedAt: '2026-11-02T10:00:00Z',
              blockedBy: 'alice',
              reason: 'Waiting for the API key',
              unblockedAt: '2026-11-03T10:00:00Z',
              unblockedBy: 'bob',
            },
            {
              blockedAt: '2026-11-06T10:00:00Z',
              blockedBy: 'carol',
              reason: null,
              unblockedAt: null,
              unblockedBy: null,
            },
          ],
        }),
      );

      const cycles = wrapper.findAll('[data-testid="block-cycle"]');
      expect(cycles.map((c) => c.attributes('data-open'))).toEqual(['false', 'true']);
      expect(cycles[0]?.text()).toContain('Blocked on 2026-11-02 by alice');
      expect(cycles[0]?.get('[data-testid="block-reason"]').text()).toBe('Waiting for the API key');
      expect(cycles[0]?.text()).toContain('Unblocked on 2026-11-03 by bob');
      expect(cycles[1]?.get('[data-testid="block-reason"]').text()).toBe('No reason given.');
      expect(cycles[1]?.text()).toContain('Still blocked.');
    });

    it('shows each sprint, planned or not, with its statuses, SP and closing comment', async () => {
      const { wrapper } = await openHistory(
        makeTask({
          milestone: 'Sprint 13',
          sprintHistory: [
            {
              sprint: 12,
              team: null,
              milestoneState: 'closed',
              current: false,
              start: {
                kind: 'start',
                sprint: 12,
                team: null,
                statusAtStart: 'todo',
                estimatedSp: 5,
                plannedSp: 3,
              },
              added: null,
              closing: {
                kind: 'closing',
                sprint: 12,
                team: null,
                statusAtStart: 'todo',
                statusAtEnd: 'in-progress',
                estimatedSpAtStart: 5,
                plannedSp: 3,
                doneSp: 3,
                remainingSp: 4,
                revisedTotal: 7,
                comment: 'Estimate revised after the schema migration.',
              },
              corrupted: [],
              notPlanned: false,
              // Taken out of the sprint after its closing, by hand.
              removed: true,
            },
            {
              sprint: 13,
              team: null,
              milestoneState: 'open',
              current: true,
              start: null,
              added: {
                kind: 'added',
                sprint: 13,
                team: null,
                statusAtEntry: 'in-progress',
                estimatedSp: 4,
              },
              closing: null,
              corrupted: [{ kind: 'corrupted', sprint: 13, team: null, raw: '…' }],
              notPlanned: true,
              removed: false,
            },
          ] as TaskDetail['sprintHistory'],
        }),
      );

      const entries = wrapper.findAll('[data-testid="sprint-entry"]');
      const facts = (index: number) =>
        entries[index]
          ?.findAll('[data-testid="sprint-fact"]')
          .map((fact) => [fact.get('dt').text(), fact.get('dd').text()]);
      expect(entries.map((e) => e.get('[data-testid="sprint-planned"]').text())).toEqual([
        'Planned',
        'Not planned',
      ]);
      expect(facts(0)).toEqual([
        ['Status at start', 'To do'],
        ['Status at end', 'In progress'],
        ['Estimated SP', '5'],
        ['Planned SP', '3'],
        ['Done SP', '3'],
        ['Remaining SP', '4'],
        ['Revised total', '7'],
      ]);
      expect(entries[0]?.get('[data-testid="sprint-closing-comment"]').text()).toBe(
        'Comment: Estimate revised after the schema migration.',
      );
      expect(facts(1)).toEqual([
        ['Status at start', 'Not planned'],
        ['Status at end', '-'],
        ['Estimated SP', '4'],
        ['Planned SP', '-'],
        ['Done SP', '-'],
        ['Remaining SP', '-'],
        ['Revised total', '-'],
      ]);
      expect(entries[1]?.text()).toContain('Current milestone');
      expect(entries.map((e) => e.find('[data-testid="sprint-removed"]').exists())).toEqual([
        true,
        false,
      ]);
      expect(entries[1]?.get('[data-testid="sprint-corrupted"]').text()).toContain(
        '1 sprint comment of this sprint cannot be read.',
      );
    });

    it('posts a comment, and shows an empty-comment refusal', async () => {
      const bodies: unknown[] = [];
      let answer = refusal(422, 'empty-comment', 'The comment is empty.');
      const posted = {
        id: '9',
        author: 'alice',
        body: 'On it.',
        createdAt: '2026-11-06T10:00:00Z',
        updatedAt: '2026-11-06T10:00:00Z',
        generated: false,
        record: null,
      };
      const { wrapper } = await openHistory(makeTask(), {
        [`POST ${TASK_URL}/comments`]: async (request) => {
          bodies.push(await request.json());
          return answer;
        },
      });
      const input = wrapper.get<HTMLTextAreaElement>(
        '[data-testid="comment-box"] [data-testid="markdown-input"]',
      );
      expect(wrapper.get('[data-testid="comment-post"]').attributes('disabled')).toBeDefined();

      await input.setValue('​ x');
      await wrapper.get('[data-testid="comment-box"]').trigger('submit');
      await flushPromises();
      expect(wrapper.get('[role="alert"]').attributes('data-code')).toBe('empty-comment');
      expect(input.element.value).toBe('​ x');

      answer = Response.json(
        { task: makeTask({ comments: [posted] }), warnings: [] },
        { status: 201 },
      );
      await input.setValue('On it.');
      await wrapper.get('[data-testid="comment-box"]').trigger('submit');
      await flushPromises();

      expect(bodies).toEqual([{ body: '​ x' }, { body: 'On it.' }]);
      expect(input.element.value).toBe('');
      expect(wrapper.get('[data-testid="comment"]').text()).toContain('On it.');
    });
  });

  it('shows the warnings of a write', async () => {
    const { wrapper } = await mountView(makeTask(), {
      [`POST ${TASK_URL}/start`]: () =>
        Response.json({
          task: makeTask({ status: 'in-progress' }),
          warnings: [
            {
              repo: REPO,
              code: 'readiness-sync-failed',
              message: 'The ready label could not be updated.',
            },
          ],
        }),
    });

    await click(wrapper, '[data-testid="action-start"]');

    const banner = wrapper.get('[data-testid="task-warnings"]');
    expect(banner.attributes('role')).toBe('status');
    expect(banner.text()).toBe('The ready label could not be updated.');
  });
});
