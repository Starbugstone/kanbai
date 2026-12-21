import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import { fakeApi, type FakeRoutes } from '../../testing/fake-api.js';
import TaskActions from './TaskActions.vue';
import type { TaskBody, TaskDetail } from './task.js';

const REPO = { forge: 'github', host: 'github.com', path: 'acme/api' } as const;
const TASK_URL = '/api/tasks/github.com/acme/api/12';

const bob = { login: 'bob', name: 'Bob', avatarUrl: 'https://avatars.example/bob' };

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
    milestone: 'Sprint 5',
    ready: true,
    readyReasons: [],
    anomalies: [],
    authorLogin: 'bob',
    description: '',
    uploadsUrl: null,
    definitionOfDone: { text: '', criteria: [] },
    comments: [],
    blockHistory: [],
    sprintHistory: [],
    linkedChangeRequests: [],
    timeTracking: { running: false, intervals: [] },
    ...overrides,
  };
}

function refusal(code: string, message: string, details?: unknown, status = 409) {
  return Response.json({ error: { code, message, details } }, { status });
}

/** A route that answers `answer` and records the JSON bodies it received. */
function route(bodies: unknown[], answer: () => Response) {
  return async (request: Request) => {
    const text = await request.text();
    bodies.push(text === '' ? null : JSON.parse(text));
    return answer();
  };
}

/** A route that holds its answer until the test gives it. */
function held() {
  let give: (response: Response) => void = () => undefined;
  const answer = () => new Promise<Response>((resolve) => (give = resolve));
  return { route: answer, answer: (response: Response) => give(response) };
}

const body = (overrides: Partial<TaskDetail> = {}) =>
  Response.json({ task: makeTask(overrides), warnings: [] });

interface Props {
  task: TaskDetail;
  me: string | null;
  activeSprint?: { name: string } | null;
  inActiveSprint?: boolean;
}

function mountActions(props: Props, routes: FakeRoutes = {}) {
  const api = fakeApi(routes);
  const wrapper = mount(TaskActions, {
    props,
    global: { provide: api.provide },
    attachTo: document.body,
  });
  return { wrapper, api };
}

type Wrapper = ReturnType<typeof mountActions>['wrapper'];

const actions = (wrapper: Wrapper) =>
  wrapper.findAll('[data-testid^="action-"]').map((item) => item.attributes('data-testid'));
const buttons = (wrapper: Wrapper) => wrapper.findAll<HTMLButtonElement>('button');
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const inDialog = <E extends HTMLElement = HTMLElement>(testId: string) =>
  dialog()?.querySelector<E>(`[data-testid="${testId}"]`) ?? null;
const updates = (wrapper: Wrapper) =>
  (wrapper.emitted<[TaskBody]>('updated') ?? []).map(([update]) => update.task.status);

async function typeIn(testId: string, value: string) {
  const field = inDialog<HTMLInputElement>(testId);
  if (field === null) throw new Error(`No ${testId} in the dialog.`);
  field.value = value;
  field.dispatchEvent(new Event('input'));
  await flushPromises();
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('TaskActions', () => {
  it('offers the actions of the status', () => {
    const offered = (task: TaskDetail, inActiveSprint = true) =>
      actions(mountActions({ task, me: 'alice', inActiveSprint }).wrapper);

    expect(offered(makeTask())).toEqual(['action-start', 'action-block', 'action-abandon']);
    expect(offered(makeTask(), false)).toEqual(['action-block', 'action-abandon']);
    expect(offered(makeTask({ status: 'in-progress', blocked: true }))).toEqual([
      'action-pause',
      'action-todo',
      'action-unblock',
      'action-abandon',
    ]);
    expect(offered(makeTask({ status: 'in-progress', paused: true }))).toEqual([
      'action-resume',
      'action-todo',
      'action-block',
      'action-abandon',
    ]);
    expect(offered(makeTask({ status: 'abandoned' }))).toEqual(['action-reopen']);
  });

  it('writes an action and emits the task read back', async () => {
    const bodies: unknown[] = [];
    const { wrapper } = mountActions(
      { task: makeTask({ status: 'in-progress' }), me: 'alice' },
      { [`POST ${TASK_URL}/pause`]: route(bodies, () => body({ paused: true })) },
    );

    await wrapper.get('[data-testid="action-pause"]').trigger('click');
    await flushPromises();

    expect(bodies).toEqual([null]);
    expect(wrapper.emitted<[TaskBody]>('updated')?.[0]?.[0].task.paused).toBe(true);
  });

  it('locks every action while one is written', async () => {
    const write = held();
    const { wrapper, api } = mountActions(
      { task: makeTask({ status: 'in-progress' }), me: 'alice' },
      { [`POST ${TASK_URL}/todo`]: write.route },
    );

    await wrapper.get('[data-testid="action-todo"]').trigger('click');
    await flushPromises();
    expect(buttons(wrapper).every((button) => button.element.disabled)).toBe(true);
    await wrapper.get('[data-testid="action-pause"]').trigger('click');

    write.answer(body());
    await flushPromises();
    expect(api.requests).toEqual([`POST ${TASK_URL}/todo`]);
    expect(buttons(wrapper).some((button) => button.element.disabled)).toBe(false);
    expect(updates(wrapper)).toEqual(['todo']);
  });

  it('shows a refusal under the actions and emits nothing', async () => {
    const { wrapper } = mountActions(
      { task: makeTask({ status: 'done' }), me: 'alice' },
      {
        [`POST ${TASK_URL}/reopen`]: () => refusal('forbidden', 'You cannot reopen it.', null, 403),
      },
    );

    await wrapper.get('[data-testid="action-reopen"]').trigger('click');
    await flushPromises();

    expect(wrapper.get('[role="alert"]').text()).toContain('Not done.');
    expect(wrapper.get('[role="alert"]').text()).toContain('You cannot reopen it.');
    expect(wrapper.emitted('updated')).toBeUndefined();
  });

  describe('Start', () => {
    it('starts at once a task assigned to the current user, whatever the case', async () => {
      const bodies: unknown[] = [];
      const { wrapper } = mountActions(
        { task: makeTask({ assignee: { ...bob, login: 'Bob' } }), me: 'bob', inActiveSprint: true },
        { [`POST ${TASK_URL}/start`]: route(bodies, () => body({ status: 'in-progress' })) },
      );

      await wrapper.get('[data-testid="action-start"]').trigger('click');
      await flushPromises();

      expect(bodies).toEqual([{}]);
      expect(dialog()).toBeNull();
      expect(updates(wrapper)).toEqual(['in-progress']);
    });

    it('asks before taking over, then sends the choice', async () => {
      const bodies: unknown[] = [];
      const { wrapper } = mountActions(
        { task: makeTask({ assignee: bob }), me: 'alice', inActiveSprint: true },
        { [`POST ${TASK_URL}/start`]: route(bodies, () => body({ status: 'in-progress' })) },
      );

      await wrapper.get('[data-testid="action-start"]').trigger('click');
      await flushPromises();
      expect(bodies).toEqual([]);
      expect(inDialog('take-over-message')?.textContent).toContain('assigned to bob');

      inDialog('take-over-confirm')?.click();
      await flushPromises();
      expect(bodies).toEqual([{ takeOver: true }]);
      expect(dialog()).toBeNull();

      await wrapper.get('[data-testid="action-start"]').trigger('click');
      await flushPromises();
      inDialog('take-over-keep')?.click();
      await flushPromises();
      expect(bodies).toEqual([{ takeOver: true }, { keepAssignee: true }]);
      expect(updates(wrapper)).toEqual(['in-progress', 'in-progress']);
    });

    it('asks when the forge says the task was assigned meanwhile', async () => {
      const { wrapper } = mountActions(
        { task: makeTask(), me: 'alice', inActiveSprint: true },
        {
          [`POST ${TASK_URL}/start`]: () =>
            refusal('assigned-to-someone-else', 'Assigned to carol, dave.', {
              assignees: [
                { login: 'carol', name: null, avatarUrl: 'https://avatars.example/carol' },
                { login: 'dave', name: null, avatarUrl: 'https://avatars.example/dave' },
              ],
            }),
        },
      );

      await wrapper.get('[data-testid="action-start"]').trigger('click');
      await flushPromises();

      expect(inDialog('take-over-message')?.textContent).toContain('assigned to carol, dave');
      // The refusal is the question: no error under the actions.
      expect(wrapper.find('[role="alert"]').exists()).toBe(false);
    });

    it('keeps a refused take-over in its dialog, locked while it runs', async () => {
      const write = held();
      const { wrapper } = mountActions(
        { task: makeTask({ assignee: bob }), me: 'alice', inActiveSprint: true },
        { [`POST ${TASK_URL}/start`]: write.route },
      );

      await wrapper.get('[data-testid="action-start"]').trigger('click');
      await flushPromises();
      inDialog('take-over-confirm')?.click();
      await flushPromises();
      for (const id of ['take-over-cancel', 'take-over-keep', 'take-over-confirm'])
        expect(inDialog<HTMLButtonElement>(id)?.disabled).toBe(true);

      write.answer(refusal('forbidden', 'You cannot assign this task.', null, 403));
      await flushPromises();

      expect(dialog()?.textContent).toContain('You cannot assign this task.');
      expect(wrapper.find('[role="alert"]').exists()).toBe(false);
      expect(wrapper.emitted('updated')).toBeUndefined();
      inDialog('take-over-cancel')?.click();
      await flushPromises();
      expect(dialog()).toBeNull();
    });
  });

  describe('Block and Abandon', () => {
    it('blocks with the reason typed, and only with one', async () => {
      const bodies: unknown[] = [];
      const { wrapper } = mountActions(
        { task: makeTask(), me: 'alice' },
        { [`POST ${TASK_URL}/block`]: route(bodies, () => body({ blocked: true })) },
      );

      await wrapper.get('[data-testid="action-block"] button').trigger('click');
      await flushPromises();
      expect(inDialog<HTMLButtonElement>('confirm-confirm')?.disabled).toBe(true);
      await typeIn('block-reason', 'Waiting for the keys');
      inDialog('confirm-confirm')?.click();
      await flushPromises();

      expect(bodies).toEqual([{ reason: 'Waiting for the keys' }]);
      expect(dialog()).toBeNull();
      expect(wrapper.emitted<[TaskBody]>('updated')?.[0]?.[0].task.blocked).toBe(true);
    });

    it('abandons with a one-line reason, confirmed on Enter', async () => {
      const bodies: unknown[] = [];
      const { wrapper } = mountActions(
        { task: makeTask(), me: 'alice' },
        { [`POST ${TASK_URL}/abandon`]: route(bodies, () => body({ status: 'abandoned' })) },
      );

      await wrapper.get('[data-testid="action-abandon"] button').trigger('click');
      await flushPromises();
      expect(inDialog<HTMLInputElement>('abandon-reason')?.type).toBe('text');
      await typeIn('abandon-reason', 'Superseded by #14');
      inDialog('abandon-reason')?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
      );
      await flushPromises();

      expect(bodies).toEqual([{ reason: 'Superseded by #14' }]);
      expect(dialog()).toBeNull();
      expect(updates(wrapper)).toEqual(['abandoned']);
    });

    it('keeps an Abandon refusal in its dialog, with its reason, and locks the actions meanwhile', async () => {
      const write = held();
      const bodies: unknown[] = [];
      const { wrapper } = mountActions(
        { task: makeTask(), me: 'alice' },
        {
          [`POST ${TASK_URL}/abandon`]: async (request) => {
            bodies.push(await request.json());
            return write.route();
          },
        },
      );

      await wrapper.get('[data-testid="action-abandon"] button').trigger('click');
      await flushPromises();
      await typeIn('abandon-reason', 'Out of scope');
      inDialog('confirm-confirm')?.click();
      await flushPromises();
      expect(
        wrapper.get<HTMLButtonElement>('[data-testid="action-block"] button').element.disabled,
      ).toBe(true);

      write.answer(refusal('already-closed', 'The issue is closed.'));
      await flushPromises();

      expect(bodies).toEqual([{ reason: 'Out of scope' }]);
      expect(dialog()?.textContent).toContain('The issue is closed.');
      expect(inDialog<HTMLInputElement>('abandon-reason')?.value).toBe('Out of scope');
      expect(wrapper.emitted('updated')).toBeUndefined();
    });
  });

  describe('Add to the active sprint', () => {
    it('is offered for an open task outside the active sprint, and adds it', async () => {
      const bodies: unknown[] = [];
      const { wrapper } = mountActions(
        {
          task: makeTask(),
          me: 'alice',
          activeSprint: { name: 'Sprint 6' },
          inActiveSprint: false,
        },
        { 'POST /api/sprints/active/tasks': route(bodies, () => body({ milestone: 'Sprint 6' })) },
      );

      expect(wrapper.get('[data-testid="action-add-to-sprint"]').text()).toBe(
        'Add to active sprint (Sprint 6)',
      );
      await wrapper.get('[data-testid="action-add-to-sprint"]').trigger('click');
      await flushPromises();

      expect(bodies).toEqual([{ repo: { host: 'github.com', path: 'acme/api' }, number: 12 }]);
      expect(wrapper.emitted<[TaskBody]>('updated')?.[0]?.[0].task.milestone).toBe('Sprint 6');
    });

    it('is not offered in the sprint, without one, or on a closed task', () => {
      const offered = (props: Props) =>
        mountActions(props).wrapper.find('[data-testid="action-add-to-sprint"]').exists();
      const sprint = { name: 'Sprint 6' };

      expect(
        offered({ task: makeTask(), me: null, activeSprint: sprint, inActiveSprint: true }),
      ).toBe(false);
      expect(offered({ task: makeTask(), me: null, activeSprint: null })).toBe(false);
      expect(offered({ task: makeTask({ status: 'done' }), me: null, activeSprint: sprint })).toBe(
        false,
      );
    });

    it('shows a refusal under the actions', async () => {
      const { wrapper } = mountActions(
        { task: makeTask(), me: 'alice', activeSprint: { name: 'Sprint 6' } },
        {
          'POST /api/sprints/active/tasks': () => refusal('no-active-sprint', 'No active sprint.'),
        },
      );

      await wrapper.get('[data-testid="action-add-to-sprint"]').trigger('click');
      await flushPromises();

      expect(wrapper.get('[role="alert"]').text()).toContain('No active sprint.');
      expect(wrapper.emitted('updated')).toBeUndefined();
    });
  });
});
