import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { createMemoryHistory } from 'vue-router';
import App from './App.vue';
import { DISCARD_QUESTION } from './composables/useUnsavedChanges.js';
import { createAppRouter } from './router.js';
import { fakeApi, meBody, type FakeRoutes } from './testing/fake-api.js';

/*
 * Input typed and not saved is not lost without a question: Refresh in the header, leaving the
 * screen and closing the tab ask first, on the closing screen and in an open New task dialog.
 * The sprint planning of the backlog asks before leaving planning. Refresh and a reload of
 * the tab keep its selection.
 */

const API = { forge: 'github', host: 'github.com', path: 'acme/api' } as const;
const RULES = { version: 1, types: { bugfix: { storyPoints: 'optional' } } };
const REPOS = { repos: [{ repo: API, rules: { status: 'ok', rules: RULES } }] };
const DROP_SELECTION_QUESTION = 'Drop the selected tasks? The sprint has not been started.';
const DROP_DRAFT_QUESTION = 'Discard the new task draft? It has not been saved.';

const CLOSING_TASK = {
  ref: { repo: API, number: 13 },
  title: 'Rate limit',
  webUrl: 'https://github.com/acme/api/issues/13',
  type: 'bugfix',
  assignee: 'alice',
  status: 'in-progress',
  estimate: 5,
  estimateAtStart: 5,
  plannedSp: 5,
  planned: true,
  statusAtStart: 'todo',
  closing: null,
  corruptedRecords: false,
};

const BACKLOG_ITEM = {
  ref: 'acme/api#12',
  repo: API,
  number: 12,
  title: 'Fix the login',
  url: 'https://github.com/acme/api/issues/12',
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
  ready: true,
  readyReasons: [],
  anomalies: [],
};

const ACTIVE_SPRINT = {
  number: 5,
  state: 'active',
  repos: [{ repo: API, state: 'open', startedOn: '2026-11-02', closedOn: null }],
  startedOn: '2026-11-02',
  closedOn: null,
};

let wrapper: VueWrapper | undefined;
let confirm: MockInstance<(message?: string) => boolean>;

beforeEach(() => {
  // The debounced checks of the forms are not what these tests look at: they never run.
  vi.useFakeTimers();
  confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
});

afterEach(() => {
  wrapper?.unmount();
  wrapper = undefined;
  confirm.mockRestore();
  vi.useRealTimers();
  sessionStorage.clear();
  document.body.innerHTML = '';
});

async function mountShell(path: string, routes: FakeRoutes) {
  const api = fakeApi({
    'GET /api/health': () => Response.json({ ok: true, name: 'KanbAI', mode: 'fake' }),
    'GET /api/me': () => Response.json(meBody()),
    'GET /api/team': () => Response.json({ team: null }),
    'POST /api/refresh': () => Response.json({ ok: true }),
    'GET /api/repos': () => Response.json(REPOS),
    ...routes,
  });
  const router = createAppRouter(createMemoryHistory());
  await router.push(path);
  wrapper = mount(App, {
    global: { plugins: [router], provide: api.provide },
    attachTo: document.body,
  });
  await flushPromises();
  return { wrapper, router, api };
}

function closingScreen() {
  return mountShell('/sprints/close', {
    'GET /api/sprints': () =>
      Response.json({ sprints: [ACTIVE_SPRINT], warnings: [], repoWarnings: [] }),
    'GET /api/sprints/active/closing': () =>
      Response.json({
        ok: true,
        sprint: 5,
        startedOn: '2026-11-02',
        tasks: [CLOSING_TASK],
        time: {
          tasks: [
            {
              ref: CLOSING_TASK.ref,
              title: CLOSING_TASK.title,
              type: 'bugfix',
              assignee: 'alice',
              trackedHours: 2,
            },
          ],
        },
        warnings: [],
      }),
  });
}

function startScreen() {
  return mountShell('/backlog?plan=1', {
    'GET /api/sprints': () => Response.json({ sprints: [], warnings: [], repoWarnings: [] }),
    'GET /api/capacity': () => Response.json({ sprints: [], warnings: [] }),
    'GET /api/backlog': () => Response.json({ items: [BACKLOG_ITEM], warnings: [] }),
  });
}

async function refresh(shell: VueWrapper): Promise<void> {
  await shell.get('[data-testid="refresh-button"]').trigger('click');
  await flushPromises();
}

const doneField = (shell: VueWrapper) =>
  shell.get<HTMLInputElement>('[data-testid="closing-done"]');

function beforeUnloadCancelled(): boolean {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

describe('the closing screen', () => {
  it('refreshes without asking while nothing is typed', async () => {
    const { wrapper: shell, api } = await closingScreen();
    api.requests.length = 0;

    await refresh(shell);

    expect(confirm).not.toHaveBeenCalled();
    expect(api.requests).toContain('POST /api/refresh');
    expect(beforeUnloadCancelled()).toBe(false);
  });

  it('asks before Refresh throws away the values typed, and keeps them when told no', async () => {
    const { wrapper: shell, api } = await closingScreen();
    await doneField(shell).setValue('4');
    api.requests.length = 0;

    await refresh(shell);

    expect(confirm).toHaveBeenCalledWith(DISCARD_QUESTION);
    expect(api.requests).not.toContain('POST /api/refresh');
    expect(doneField(shell).element.value).toBe('4');
  });

  it('refreshes and starts again from the forge when the user agrees', async () => {
    const { wrapper: shell, api } = await closingScreen();
    await doneField(shell).setValue('4');
    confirm.mockReturnValue(true);
    api.requests.length = 0;

    await refresh(shell);

    expect(api.requests).toContain('POST /api/refresh');
    expect(doneField(shell).element.value).toBe('');
  });

  it('asks before Refresh when only the hours were corrected', async () => {
    const { wrapper: shell, api } = await closingScreen();
    await shell.get('[data-testid="closing-hours"]').setValue('3');
    api.requests.length = 0;

    await refresh(shell);

    expect(confirm).toHaveBeenCalledOnce();
    expect(api.requests).not.toContain('POST /api/refresh');
  });

  it('asks before leaving the screen, and stays when told no', async () => {
    const { wrapper: shell, router } = await closingScreen();
    await doneField(shell).setValue('4');

    await router.push('/backlog');
    await flushPromises();

    expect(confirm).toHaveBeenCalledWith(DISCARD_QUESTION);
    expect(router.currentRoute.value.path).toBe('/sprints/close');
    expect(doneField(shell).element.value).toBe('4');

    confirm.mockReturnValue(true);
    await router.push('/backlog');
    expect(router.currentRoute.value.path).toBe('/backlog');
  });

  it('makes the browser ask before closing the tab', async () => {
    const { wrapper: shell } = await closingScreen();
    await doneField(shell).setValue('4');

    expect(beforeUnloadCancelled()).toBe(true);
  });
});

describe('the sprint planning of the backlog', () => {
  async function selectTask(shell: VueWrapper): Promise<void> {
    await shell
      .get('[data-testid="backlog-row"][data-ref="acme/api#12"] [data-testid="row-select"]')
      .setValue(true);
  }

  it('asks before Cancel planning throws the selection away', async () => {
    const { wrapper: shell, router } = await startScreen();
    await selectTask(shell);

    await shell.get('[data-testid="plan-sprint-cancel"]').trigger('click');
    await flushPromises();

    expect(confirm).toHaveBeenCalledExactlyOnceWith(DROP_SELECTION_QUESTION);
    expect(router.currentRoute.value.query).toMatchObject({ plan: '1' });
    expect(shell.findAll('[data-testid="selected-task"]')).toHaveLength(1);
  });
  it('keeps the selection through Refresh without asking, and checks it again', async () => {
    const { wrapper: shell, api } = await startScreen();
    await selectTask(shell);
    await shell.get('[data-testid="planned-input"]').setValue('2');
    api.requests.length = 0;

    await refresh(shell);
    // The preview of the kept selection runs after a timer.
    vi.runOnlyPendingTimers();
    await flushPromises();

    expect(confirm).not.toHaveBeenCalled();
    expect(api.requests).toContain('POST /api/refresh');
    expect(api.requests).toContain('GET /api/backlog');
    expect(api.requests).toContain('POST /api/sprints/preview');
    expect(shell.findAll('[data-testid="selected-task"]')).toHaveLength(1);
    expect(shell.get<HTMLInputElement>('[data-testid="planned-input"]').element.value).toBe('2');
    expect(
      shell.get<HTMLInputElement>(
        '[data-testid="backlog-row"][data-ref="acme/api#12"] [data-testid="row-select"]',
      ).element.checked,
    ).toBe(true);
  });

  it('keeps the selection through a reload of the tab, without asking', async () => {
    const first = await startScreen();
    await selectTask(first.wrapper);
    await first.wrapper.get('[data-testid="planned-input"]').setValue('2');
    await flushPromises();
    expect(beforeUnloadCancelled()).toBe(false);
    first.wrapper.unmount();

    const { wrapper: shell } = await startScreen();
    expect(shell.findAll('[data-testid="selected-task"]')).toHaveLength(1);
    expect(shell.get<HTMLInputElement>('[data-testid="planned-input"]').element.value).toBe('2');
  });

  it.each([
    { scenario: 'after reloading the tab', refreshDuringStart: false },
    { scenario: 'after Refresh remounts the backlog during the start', refreshDuringStart: true },
  ])('resumes a partly started sprint $scenario', async ({ refreshDuringStart }) => {
    let active = false;
    let releaseStart = () => {};
    const pendingStart = new Promise<void>((resolve) => (releaseStart = resolve));
    const starts: unknown[] = [];
    const previews: unknown[] = [];
    const warning = {
      code: 'capacity-deviation',
      plannedSp: 3,
      averageSp: 8,
      deviation: 0.625,
      sprints: [4],
      message: 'The selection is below capacity.',
    };
    const routes: FakeRoutes = {
      'GET /api/sprints': () =>
        Response.json({
          sprints: active ? [ACTIVE_SPRINT] : [],
          activeSprint: active ? 5 : null,
          warnings: [],
          repoWarnings: [],
        }),
      // Once partly started, the task is attached to the active sprint's milestone.
      'GET /api/backlog': () =>
        Response.json({
          items: [active ? { ...BACKLOG_ITEM, milestone: 'Sprint 5' } : BACKLOG_ITEM],
          warnings: [],
        }),
      'GET /api/capacity': () => Response.json({ sprints: [], warnings: [] }),
      'POST /api/sprints/preview': async (request) => {
        const body = (await request.json()) as { resume?: number };
        previews.push(body);
        const needsResume = active && body.resume === undefined;
        return Response.json({
          sprint: 5,
          selections: [],
          warnings: [warning],
          errors: needsResume
            ? [{ code: 'active-sprint-exists', sprint: 5, message: 'Sprint 5 is active.' }]
            : [],
          canStart: !needsResume,
          totalPlannedSp: 3,
          capacity: { sprints: [], warnings: [] },
        });
      },
      'POST /api/sprints': async (request) => {
        starts.push(await request.json());
        if (active) {
          return Response.json(
            { sprint: 5, totalPlannedSp: 3, repos: [], warnings: [] },
            { status: 201 },
          );
        }
        active = true;
        if (refreshDuringStart) await pendingStart;
        return Response.json(
          {
            error: {
              code: 'sprint-start-incomplete',
              message: 'Sprint 5 was only partly started.',
              details: { sprint: 5, progress: [] },
            },
          },
          { status: 502 },
        );
      },
    };
    const first = await mountShell('/backlog?plan=1', routes);
    await selectTask(first.wrapper);
    vi.runOnlyPendingTimers();
    await flushPromises();
    await first.wrapper.get('[data-testid="start-sprint"]').trigger('click');
    await flushPromises();
    document.querySelector<HTMLElement>('[data-testid="confirm-start"]')?.click();
    await flushPromises();
    let shell: VueWrapper;
    if (refreshDuringStart) {
      shell = first.wrapper;
      try {
        await refresh(shell);
        vi.runOnlyPendingTimers();
        await flushPromises();
        expect(shell.find('[data-testid="planning-refused"]').exists()).toBe(true);
      } finally {
        releaseStart();
      }
      await flushPromises();
      expect(shell.find('[data-code="sprint-start-incomplete"]').exists()).toBe(true);
    } else {
      expect(first.wrapper.find('[data-code="sprint-start-incomplete"]').exists()).toBe(true);
      first.wrapper.unmount();
      shell = (await mountShell('/backlog?plan=1', routes)).wrapper;
    }
    expect(shell.find('[data-testid="planning-refused"]').exists()).toBe(false);
    expect(shell.findAll('[data-testid="selected-task"]')).toHaveLength(1);
    // Planning lists the tasks of the sprint it resumes, although that sprint is active.
    expect(shell.find('[data-testid="backlog-row"][data-ref="acme/api#12"]').exists()).toBe(true);
    expect(shell.find('[data-testid="filter-sprintTasks"]').exists()).toBe(false);
    const resume = shell.get('[data-testid="resume-start"]');
    expect(resume.text()).toContain('Finish starting Sprint 5');
    expect(resume.attributes('disabled')).toBeDefined();
    vi.runOnlyPendingTimers();
    await flushPromises();
    expect(previews.at(-1)).toMatchObject({ resume: 5 });
    expect(resume.attributes('disabled')).toBeUndefined();
    await resume.trigger('click');
    await flushPromises();

    expect(starts).toHaveLength(2);
    expect(starts.at(-1)).toMatchObject({
      resume: 5,
      confirmations: ['capacity-deviation'],
      selections: [{ number: 12, plannedSp: 3 }],
    });
  });

  it('ignores a saved selection that cannot be read', async () => {
    sessionStorage.setItem(
      'kanbai:kept:sprint-start:selection',
      JSON.stringify({ path: '/backlog', value: [{ item: { ref: 'acme/api#12' } }] }),
    );
    const { wrapper: shell } = await startScreen();

    expect(shell.find('[data-testid="selected-task"]').exists()).toBe(false);
  });

  it('keeps the selection through Refresh after the user refused to leave', async () => {
    const { wrapper: shell, router } = await startScreen();
    await selectTask(shell);

    await router.push('/kanban');
    expect(router.currentRoute.value.path).toBe('/backlog');
    await refresh(shell);
    await flushPromises();

    expect(shell.findAll('[data-testid="selected-task"]')).toHaveLength(1);
  });

  it('asks before the Backlog link ends the planning, then drops the selection', async () => {
    const { wrapper: shell, router } = await startScreen();
    await selectTask(shell);

    await router.replace({ query: { plan: '1', sort: 'newest' } });
    expect(confirm).not.toHaveBeenCalled();
    expect(router.currentRoute.value.query).toEqual({ plan: '1', sort: 'newest' });
    expect(shell.findAll('[data-testid="selected-task"]')).toHaveLength(1);

    // Told no: the planning and its selection stay.
    await shell.get('[data-testid="nav-backlog"]').trigger('click');
    await flushPromises();
    expect(confirm).toHaveBeenLastCalledWith(DROP_SELECTION_QUESTION);
    expect(router.currentRoute.value.query).toEqual({ plan: '1', sort: 'newest' });
    expect(shell.findAll('[data-testid="selected-task"]')).toHaveLength(1);

    confirm.mockReturnValue(true);
    await shell.get('[data-testid="nav-backlog"]').trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.fullPath).toBe('/backlog');
    expect(shell.find('[data-testid="selection-panel"]').exists()).toBe(false);

    // Planning again, on the same screen, starts from an empty selection.
    await shell.get('[data-testid="plan-sprint"]').trigger('click');
    await flushPromises();
    expect(shell.find('[data-testid="selected-task"]').exists()).toBe(false);

    // Nothing at stake: leaving asks nothing more.
    confirm.mockClear();
    await router.push('/kanban');
    expect(confirm).not.toHaveBeenCalled();
    expect(router.currentRoute.value.path).toBe('/kanban');
  });

  it('asks about the selection before leaving while the sprints are read again', async () => {
    let held: Promise<void> | null = null;
    let release: () => void = () => undefined;
    const { wrapper: shell, router } = await mountShell('/backlog?plan=1', {
      'GET /api/sprints': async () => {
        if (held !== null) await held;
        return Response.json({ sprints: [], warnings: [], repoWarnings: [] });
      },
      'GET /api/capacity': () => Response.json({ sprints: [], warnings: [] }),
      'GET /api/backlog': () => Response.json({ items: [BACKLOG_ITEM], warnings: [] }),
    });
    await selectTask(shell);
    held = new Promise<void>((resolve) => (release = resolve));

    await refresh(shell);
    expect(shell.find('[data-testid="selection-panel"]').exists()).toBe(false);
    await router.push('/kanban');

    expect(confirm).toHaveBeenCalledWith(DROP_SELECTION_QUESTION);
    expect(router.currentRoute.value.path).toBe('/backlog');
    release();
    await flushPromises();
    expect(shell.findAll('[data-testid="selected-task"]')).toHaveLength(1);
  });

  it('names the selection when leaving the screen asks', async () => {
    const { wrapper: shell, router } = await startScreen();
    await selectTask(shell);

    await router.push('/kanban');

    expect(confirm).toHaveBeenCalledWith(DROP_SELECTION_QUESTION);
  });

  it('drops the selection once the user agreed to leave the screen', async () => {
    const { wrapper: shell, router } = await startScreen();
    await selectTask(shell);
    confirm.mockReturnValue(true);

    await router.push('/kanban');
    await flushPromises();
    expect(sessionStorage.getItem('kanbai:kept:sprint-start:selection')).toBeNull();
    await router.push('/backlog?plan=1');
    await flushPromises();

    expect(shell.find('[data-testid="selected-task"]').exists()).toBe(false);
  });

  it('does not ask when only the filters change', async () => {
    const { wrapper: shell, router } = await startScreen();
    await selectTask(shell);

    await router.push('/backlog?type=bugfix&plan=1');
    await flushPromises();

    expect(confirm).not.toHaveBeenCalled();
    expect(shell.findAll('[data-testid="selected-task"]')).toHaveLength(1);
  });

  it('asks before leaving the screen, but not before a reload, which keeps it', async () => {
    const { wrapper: shell, router } = await startScreen();
    await selectTask(shell);

    await router.push('/kanban');

    expect(router.currentRoute.value.path).toBe('/backlog');
    expect(beforeUnloadCancelled()).toBe(false);
  });
});

describe('the New task dialog', () => {
  const inDialog = (testId: string) =>
    document.querySelector<HTMLInputElement>(`[role="dialog"] [data-testid="${testId}"]`);

  it('asks before Refresh throws away what is typed in it', async () => {
    const { wrapper: shell, api } = await mountShell('/backlog', {
      'GET /api/backlog': () => Response.json({ items: [BACKLOG_ITEM], warnings: [] }),
    });
    await shell.get('[data-testid="new-task-open"]').trigger('click');
    await flushPromises();
    await refresh(shell);
    // An empty dialog has nothing to lose.
    expect(confirm).not.toHaveBeenCalled();

    await shell.get('[data-testid="new-task-open"]').trigger('click');
    await flushPromises();
    const title = inDialog('new-task-title');
    if (title === null) throw new Error('No title field.');
    title.value = 'Add a rate limit';
    title.dispatchEvent(new Event('input'));
    api.requests.length = 0;

    await refresh(shell);

    expect(confirm).toHaveBeenCalledWith(DROP_DRAFT_QUESTION);
    expect(api.requests).not.toContain('POST /api/refresh');
    expect(inDialog('new-task-title')?.value).toBe('Add a rate limit');
  });

  it('names the draft and the sprint selection in one question when leaving the backlog', async () => {
    const { wrapper: shell, router } = await startScreen();
    await shell.get('[data-testid="row-select"]').setValue(true);
    await shell.get('[data-testid="new-task-open"]').trigger('click');
    await flushPromises();
    const title = inDialog('new-task-title');
    if (title === null) throw new Error('No title field.');
    title.value = 'Add a rate limit';
    title.dispatchEvent(new Event('input'));

    await router.push('/kanban');

    expect(confirm).toHaveBeenCalledExactlyOnceWith(
      `${DROP_SELECTION_QUESTION}\n\n${DROP_DRAFT_QUESTION}`,
    );
    expect(router.currentRoute.value.fullPath).toBe('/backlog?plan=1');
    expect(inDialog('new-task-title')?.value).toBe('Add a rate limit');
    expect(shell.findAll('[data-testid="selected-task"]')).toHaveLength(1);

    confirm.mockClear();
    confirm.mockReturnValue(true);
    await router.replace({ query: {} });
    expect(confirm).toHaveBeenCalledExactlyOnceWith(DROP_SELECTION_QUESTION);
    expect(inDialog('new-task-title')?.value).toBe('Add a rate limit');
  });
});
