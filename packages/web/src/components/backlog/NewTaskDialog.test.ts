import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import type { ApiError } from '../../api.js';
import { fakeApi, type FakeRoutes } from '../../testing/fake-api.js';
import type { FollowedRepository } from '../repositories/repositories.js';
import NewTaskDialog from './NewTaskDialog.vue';

const API = { forge: 'github', host: 'github.com', path: 'acme/api' } as const;
const WEB = { forge: 'gitlab', host: 'gitlab.example.com', path: 'group/web' } as const;

const API_REPO: FollowedRepository = {
  repo: API,
  name: null,
  rules: {
    status: 'ok',
    rules: {
      version: 1,
      types: {
        bugfix: { storyPoints: 'required' },
        documentation: { storyPoints: 'optional' },
      },
    },
  },
};
const WEB_REPO: FollowedRepository = {
  repo: WEB,
  name: null,
  rules: {
    status: 'ok',
    rules: {
      version: 1,
      teams: ['front', 'design'],
      types: {
        documentation: { storyPoints: 'optional' },
        migration: { storyPoints: 'optional' },
      },
    },
  },
};

const user = (login: string) => ({
  login,
  name: null,
  avatarUrl: `https://avatars.example/${login}`,
});

function created() {
  return Response.json(
    {
      task: { ref: 'acme/api#13', repo: API, number: 13, title: 'Add a rate limit' },
      warnings: [],
    },
    { status: 201 },
  );
}

function refusal(code: string, message: string, status = 422) {
  return Response.json({ error: { code, message } }, { status });
}

/** A route that holds its answer until the test gives it. */
function held() {
  let give: (response: Response) => void = () => undefined;
  const route = () => new Promise<Response>((resolve) => (give = resolve));
  return { route, answer: (response: Response) => give(response) };
}

interface Props {
  repos?: readonly FollowedRepository[];
  sprint?: string | null;
}

async function mountDialog({ repos = [API_REPO], ...props }: Props = {}, routes: FakeRoutes = {}) {
  const bodies: { key: string; body: unknown }[] = [];
  const recorded = Object.fromEntries(
    Object.entries(routes).map(([key, answer]) => [
      key,
      async (request: Request) => {
        if (request.method === 'POST') bodies.push({ key, body: await request.clone().json() });
        return answer(request);
      },
    ]),
  );
  const api = fakeApi({ 'GET /api/team': () => Response.json({ team: null }), ...recorded });
  const wrapper = mount(NewTaskDialog, {
    props: { open: true, repos, ...props },
    global: { provide: api.provide },
    attachTo: document.body,
  });
  await flushPromises();
  return { wrapper, api, bodies };
}

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const inDialog = <E extends HTMLElement = HTMLElement>(testId: string) =>
  dialog()?.querySelector<E>(`[data-testid="${testId}"]`) ?? null;
const valueOf = (testId: string) => inDialog<HTMLInputElement | HTMLSelectElement>(testId)?.value;
const optionsOf = (testId: string) =>
  [...(inDialog<HTMLSelectElement>(testId)?.options ?? [])].map((option) => option.value);

async function fill(testId: string, value: string) {
  const field = inDialog<HTMLInputElement | HTMLSelectElement>(testId);
  if (field === null) throw new Error(`No ${testId} in the dialog.`);
  field.value = value;
  field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? 'change' : 'input'));
  await flushPromises();
}

async function submit() {
  inDialog('new-task-submit')?.click();
  await flushPromises();
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('NewTaskDialog', () => {
  it('chooses the only repository, its first type and the normal priority', async () => {
    await mountDialog();

    expect(dialog()?.textContent).toContain('New task');
    expect(dialog()?.textContent).not.toContain('New task in');
    expect(valueOf('new-task-repo')).toBe('github.com/acme/api');
    expect(valueOf('new-task-type')).toBe('bugfix');
    expect(valueOf('new-task-priority')).toBe('normal');
    expect(inDialog('new-task-team')).toBeNull();
    expect(inDialog('new-task-sprint-note')).toBeNull();
  });

  it('offers the repositories it is given, none chosen among several', async () => {
    await mountDialog({ repos: [API_REPO, WEB_REPO] });

    expect(optionsOf('new-task-repo')).toEqual([
      '',
      'github.com/acme/api',
      'gitlab.example.com/group/web',
    ]);
    expect(valueOf('new-task-repo')).toBe('');
    expect(inDialog<HTMLSelectElement>('new-task-type')?.disabled).toBe(true);
    expect(inDialog<HTMLInputElement>('new-task-assignee')?.disabled).toBe(true);
  });

  it('says story points are optional only when the type allows it', async () => {
    await mountDialog();

    expect(inDialog('new-task-points-label')?.textContent).toBe('Story points');
    await fill('new-task-type', 'documentation');
    expect(inDialog('new-task-points-label')?.textContent).toBe('Story points (optional)');
  });

  it('keeps a type the new repository has, takes its first one otherwise, and its teams', async () => {
    await mountDialog(
      { repos: [API_REPO, WEB_REPO] },
      { 'GET /api/team': () => Response.json({ team: 'design' }) },
    );

    await fill('new-task-repo', 'github.com/acme/api');
    await fill('new-task-type', 'documentation');
    await fill('new-task-repo', 'gitlab.example.com/group/web');
    expect(valueOf('new-task-type')).toBe('documentation');
    // The user's team, declared by the repository, is chosen.
    expect(optionsOf('new-task-team')).toEqual(['', 'front', 'design']);
    expect(valueOf('new-task-team')).toBe('design');

    await fill('new-task-type', 'migration');
    await fill('new-task-repo', 'github.com/acme/api');
    expect(valueOf('new-task-type')).toBe('bugfix');
    expect(inDialog('new-task-team')).toBeNull();
  });

  it('creates the task with what was typed, and emits it', async () => {
    const { wrapper, bodies } = await mountDialog(
      { repos: [WEB_REPO] },
      { 'POST /api/tasks': created },
    );

    await fill('new-task-title', 'Add a rate limit');
    await fill('new-task-priority', 'high');
    await fill('new-task-story-points', '2,5');
    await fill('new-task-team', 'front');
    await fill('new-task-assignee', ' @carol ');
    await fill('dod-text', 'Login is limited to 5 tries');
    await submit();

    expect(bodies).toEqual([
      {
        key: 'POST /api/tasks',
        body: {
          repo: { host: 'gitlab.example.com', path: 'group/web' },
          title: 'Add a rate limit',
          type: 'documentation',
          priority: 'high',
          description: '',
          definitionOfDone: ['- [ ] Login is limited to 5 tries'],
          storyPoints: 2.5,
          team: 'front',
          assignee: 'carol',
        },
      },
    ]);
    const emitted = wrapper.emitted<[{ ref: string }]>('created');
    expect(emitted?.map(([task]) => task.ref)).toEqual(['acme/api#13']);
  });

  it('sends nothing without a repository or with story points that are not a number', async () => {
    const { bodies } = await mountDialog({ repos: [API_REPO, WEB_REPO] });

    await submit();
    expect(inDialog('new-task-error-repo')?.textContent?.trim()).toBe('Choose a repository.');
    expect(inDialog('new-task-repo')?.getAttribute('aria-invalid')).toBe('true');

    await fill('new-task-repo', 'github.com/acme/api');
    await fill('new-task-story-points', '-1');
    await submit();
    expect(inDialog('new-task-error-repo')).toBeNull();
    expect(inDialog('new-task-error-story-points')?.textContent).toContain('0 or more');

    expect(bodies).toEqual([]);
  });

  it('marks the field a refusal is about, and keeps the dialog open', async () => {
    const { wrapper } = await mountDialog(
      {},
      { 'POST /api/tasks': () => refusal('missing-story-points', 'bugfix requires story points.') },
    );

    await fill('new-task-title', 'Add a rate limit');
    await submit();

    expect(inDialog('new-task-error-story-points')?.textContent?.trim()).toBe(
      'bugfix requires story points.',
    );
    expect(inDialog('new-task-story-points')?.getAttribute('title')).toBe(
      'bugfix requires story points.',
    );
    expect(inDialog('new-task-error')).toBeNull();
    expect(valueOf('new-task-title')).toBe('Add a rate limit');
    expect(wrapper.emitted('created')).toBeUndefined();
  });

  it('shows a refusal about no field under the form', async () => {
    await mountDialog(
      {},
      { 'POST /api/tasks': () => refusal('forge-unavailable', 'GitHub does not answer.', 502) },
    );

    await submit();

    expect(inDialog('new-task-error')?.getAttribute('data-code')).toBe('forge-unavailable');
    expect(inDialog('new-task-error')?.textContent).toContain('GitHub does not answer.');
  });

  it('locks the form while the task is created, so that one issue only is created', async () => {
    const write = held();
    const { wrapper, api } = await mountDialog({}, { 'POST /api/tasks': write.route });

    await fill('new-task-title', 'Add a rate limit');
    await submit();
    expect(inDialog<HTMLButtonElement>('new-task-submit')?.disabled).toBe(true);
    expect(inDialog<HTMLButtonElement>('new-task-cancel')?.disabled).toBe(true);
    await submit();

    write.answer(created());
    await flushPromises();
    expect(api.requests.filter((key) => key === 'POST /api/tasks')).toHaveLength(1);
    expect(wrapper.emitted('created')).toHaveLength(1);
  });

  it('reads the users of the chosen repository once, on the first focus of the assignee', async () => {
    const { api } = await mountDialog(
      { repos: [API_REPO, WEB_REPO] },
      {
        'GET /api/repos/github.com/acme/api/users': () => Response.json({ users: [user('carol')] }),
        'GET /api/repos/gitlab.example.com/group/web/users': () =>
          Response.json({ users: [user('dave')] }),
      },
    );
    const focus = async () => {
      inDialog('new-task-assignee')?.dispatchEvent(new Event('focus'));
      await flushPromises();
    };
    const candidates = () =>
      [...(dialog()?.querySelectorAll('[data-testid="assign-candidate"]') ?? [])].map((item) =>
        item.getAttribute('data-login'),
      );

    await fill('new-task-repo', 'github.com/acme/api');
    await focus();
    await focus();
    expect(candidates()).toEqual(['carol']);
    await fill('new-task-repo', 'gitlab.example.com/group/web');
    expect(candidates()).toEqual([]);
    await focus();
    expect(candidates()).toEqual(['dave']);

    expect(api.requests.filter((key) => key.endsWith('/users'))).toEqual([
      'GET /api/repos/github.com/acme/api/users',
      'GET /api/repos/gitlab.example.com/group/web/users',
    ]);
  });

  it('starts empty again when opened again', async () => {
    const { wrapper } = await mountDialog();

    await fill('new-task-title', 'Add a rate limit');
    await fill('new-task-priority', 'high');
    await wrapper.setProps({ open: false });
    await wrapper.setProps({ open: true });
    await flushPromises();

    expect(valueOf('new-task-title')).toBe('');
    expect(valueOf('new-task-priority')).toBe('normal');
  });

  it('emits close on Cancel', async () => {
    const { wrapper } = await mountDialog();

    inDialog('new-task-cancel')?.click();

    expect(wrapper.emitted('close')).toHaveLength(1);
  });

  describe('in the active sprint', () => {
    it('says so and creates the task in the sprint', async () => {
      const { wrapper, bodies } = await mountDialog(
        { sprint: 'Sprint 12' },
        { 'POST /api/sprints/active/tasks/new': created },
      );

      expect(dialog()?.textContent).toContain('New task in Sprint 12');
      expect(inDialog('new-task-sprint-note')?.textContent).toContain('Sprint 12 as Not planned');
      await fill('new-task-title', 'Add a rate limit');
      await fill('new-task-story-points', '1');
      await submit();

      expect(bodies.map(({ key }) => key)).toEqual(['POST /api/sprints/active/tasks/new']);
      expect(wrapper.emitted('created')).toHaveLength(1);
    });

    it('emits incomplete, not created, when the task was created but not added', async () => {
      const { wrapper } = await mountDialog(
        { sprint: 'Sprint 12' },
        {
          'POST /api/sprints/active/tasks/new': () =>
            refusal('sprint-add-incomplete', 'acme/api#13 was created but not added.', 502),
        },
      );

      await fill('new-task-title', 'Add a rate limit');
      await fill('new-task-story-points', '1');
      await submit();

      const incomplete = wrapper.emitted<[ApiError]>('incomplete');
      expect(incomplete?.map(([error]) => error.code)).toEqual(['sprint-add-incomplete']);
      expect(wrapper.emitted('created')).toBeUndefined();
      expect(inDialog('new-task-error')).toBeNull();
    });
  });
});
