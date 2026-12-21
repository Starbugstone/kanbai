import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryHistory } from 'vue-router';
import { VALIDATE_DELAY_MS } from '../components/sprints/closing.js';
import { createAppRouter } from '../router.js';
import { fakeApi, type FakeRoutes } from '../testing/fake-api.js';
import SprintCloseView from './SprintCloseView.vue';

const API = { forge: 'github', host: 'github.com', path: 'acme/api' } as const;
const WEB = { forge: 'gitlab', host: 'gitlab.example.com', path: 'group/web' } as const;

type Repo = typeof API | typeof WEB;

interface TaskData {
  ref: { repo: Repo; number: number };
  title: string;
  webUrl: string;
  type: string | null;
  assignee: string | null;
  status: 'todo' | 'in-progress' | 'done' | 'abandoned';
  estimate: number | null;
  estimateAtStart: number | null;
  plannedSp: number | null;
  planned: boolean;
  statusAtStart: string;
  closing: Record<string, unknown> | null;
  corruptedRecords: boolean;
}

function task(repo: Repo, number: number, overrides: Partial<TaskData> = {}): TaskData {
  return {
    ref: { repo, number },
    title: `Task ${String(number)}`,
    webUrl: `https://${repo.host}/${repo.path}/issues/${String(number)}`,
    type: 'bugfix',
    assignee: 'alice',
    status: 'todo',
    estimate: 3,
    estimateAtStart: 3,
    plannedSp: 3,
    planned: true,
    statusAtStart: 'todo',
    closing: null,
    corruptedRecords: false,
    ...overrides,
  };
}

const DONE = task(API, 12, { title: 'Fix the login', status: 'done' });
const ONGOING = task(API, 13, {
  title: 'Rate limit',
  status: 'in-progress',
  estimate: 5,
  estimateAtStart: 5,
  plannedSp: 5,
});
const ADDED = task(WEB, 7, {
  title: 'Move to Postgres',
  assignee: null,
  estimate: 2,
  estimateAtStart: 2,
  plannedSp: null,
  planned: false,
  statusAtStart: 'not-planned',
});

/** Working hours tracked: 6.5 on #13, nothing on the others. */
function timeOf(tasks: TaskData[]) {
  return {
    tasks: tasks.map((item) => ({
      ref: item.ref,
      title: item.title,
      type: 'bugfix',
      assignee: item.assignee,
      trackedHours: item.ref.number === 13 ? 6.5 : 0,
    })),
  };
}

function preparation(tasks: TaskData[] = [DONE, ONGOING, ADDED], sprint = 5, team?: string) {
  return {
    ok: true,
    sprint,
    ...(team === undefined ? {} : { team }),
    startedOn: '2026-11-02',
    tasks,
    time: timeOf(tasks),
    warnings: [],
  };
}

const SPRINTS = {
  sprints: [
    {
      number: 5,
      state: 'active',
      repos: [
        { repo: API, state: 'open', startedOn: '2026-11-02', closedOn: null },
        { repo: WEB, state: 'open', startedOn: '2026-11-02', closedOn: null },
      ],
      startedOn: '2026-11-02',
      closedOn: null,
    },
  ],
  warnings: [],
  repoWarnings: [],
};

interface Entry {
  repo: { host: string; path: string };
  number: number;
  doneSp: number | null;
  remainingSp: number | null;
  comment?: string;
}

interface Body {
  entries: Entry[];
  hours?: { repo: { host: string; path: string }; number: number; hours: number }[];
  sprint?: number;
}

/** The server's closing rules, enough for the form: what `validateClosing` answers. */
function check(tasks: TaskData[], body: Body) {
  const checks = tasks.map((item) => {
    const entry = body.entries.find(
      (candidate) =>
        candidate.repo.path === item.ref.repo.path && candidate.number === item.ref.number,
    );
    if (entry === undefined) {
      return {
        ref: item.ref,
        task: item,
        entry: null,
        violations: [{ code: 'missing-entry', message: 'Enter the story points.' }],
        revisedTotal: null,
      };
    }
    const violations: { code: string; message: string }[] = [];
    const abandoned = item.status === 'abandoned';
    if (abandoned && entry.doneSp !== 0) {
      violations.push({ code: 'done-must-be-zero', message: 'Done must be 0.' });
    } else if (entry.doneSp === null) {
      violations.push({ code: 'done-required', message: 'Done story points are required.' });
    } else if (entry.doneSp < 0) {
      violations.push({ code: 'done-negative', message: 'Done story points cannot be negative.' });
    }
    const done = item.status === 'done' || abandoned;
    if (entry.remainingSp === null && !done) {
      violations.push({
        code: 'remaining-required',
        message: 'Remaining story points are required.',
      });
    } else if (done && entry.remainingSp !== 0) {
      violations.push({ code: 'remaining-must-be-zero', message: 'Remaining must be 0.' });
    } else if (!done && entry.remainingSp !== null && entry.remainingSp <= 0) {
      violations.push({
        code: 'remaining-must-be-positive',
        message: 'The task is not Done: remaining story points must be above 0.',
      });
    }
    const valid = violations.length === 0;
    const revisedTotal = valid ? (entry.doneSp ?? 0) + (entry.remainingSp ?? 0) : null;
    if (
      revisedTotal !== null &&
      !abandoned &&
      revisedTotal !== (item.estimateAtStart ?? 0) &&
      (entry.comment ?? '') === ''
    ) {
      violations.push({
        code: 'comment-required',
        message: 'The revised total differs from the estimate at start: explain why in a comment.',
      });
    }
    return { ref: item.ref, task: item, entry, violations, revisedTotal };
  });
  const hoursChecks = (body.hours ?? []).map((entry) => ({
    ref: {
      repo: { forge: entry.repo.host === API.host ? API.forge : WEB.forge, ...entry.repo },
      number: entry.number,
    },
    hours: entry.hours,
    violations:
      entry.hours < 0 ? [{ code: 'hours-invalid', message: 'Hours cannot be negative.' }] : [],
  }));
  return {
    ok: true,
    sprint: 5,
    checks,
    hoursChecks,
    canClose: [...checks, ...hoursChecks].every((item) => item.violations.length === 0),
  };
}

/** The rules of acme/api are read; those of group/web are not. */
const REPOS = {
  repos: [
    {
      repo: API,
      rules: { status: 'ok', rules: { version: 1, types: { bugfix: {}, feature: {} } } },
    },
    { repo: WEB, rules: { status: 'missing' } },
  ],
};

interface Options {
  tasks?: TaskData[];
  routes?: FakeRoutes;
  /** Address the closing is opened at. Default: `/sprints/close`. */
  path?: string;
}

let wrapper: VueWrapper | undefined;

async function mountView(options: Options = {}) {
  const tasks = options.tasks ?? [DONE, ONGOING, ADDED];
  const validations: Body[] = [];
  const closes: Body[] = [];
  const api = fakeApi({
    'GET /api/sprints': () => Response.json(SPRINTS),
    'GET /api/repos': () => Response.json(REPOS),
    'GET /api/sprints/active/closing': () => Response.json(preparation(tasks)),
    'POST /api/sprints/active/closing/validate': async (request) => {
      const body = (await request.json()) as Body;
      validations.push(body);
      return Response.json(check(tasks, body));
    },
    'POST /api/sprints/active/close': async (request) => {
      const body = (await request.json()) as Body;
      closes.push(body);
      return Response.json({
        ok: true,
        sprint: 5,
        closedOn: '2026-11-16',
        repos: [
          {
            repo: API,
            commented: [12, 13],
            reestimated: [13],
            partlyReestimated: [],
            carriedOver: [],
            milestoneClosed: true,
            complete: true,
          },
          {
            repo: WEB,
            commented: [7],
            reestimated: [],
            partlyReestimated: [],
            carriedOver: [],
            milestoneClosed: true,
            complete: true,
          },
        ],
      });
    },
    ...options.routes,
  });
  const router = createAppRouter(createMemoryHistory());
  await router.push(options.path ?? '/sprints/close');
  wrapper = mount(SprintCloseView, {
    global: { plugins: [router], provide: api.provide },
    attachTo: document.body,
  });
  await flushPromises();
  return { wrapper, validations, closes, requests: api.requests, router };
}

function row(view: VueWrapper, ref: string) {
  return view.get(`[data-testid="closing-task"][data-ref="${ref}"]`);
}

/** Types in a field, then lets the debounced check run. */
async function type(view: VueWrapper, ref: string, field: string, value: string) {
  await row(view, ref).get(`[data-testid="closing-${field}"]`).setValue(value);
  await settle();
}

async function settle() {
  await vi.advanceTimersByTimeAsync(VALIDATE_DELAY_MS);
  await flushPromises();
}

/** Fills every task so that the closing is accepted. */
async function fillValid(view: VueWrapper) {
  await type(view, 'acme/api#12', 'done', '3');
  await type(view, 'acme/api#13', 'done', '2');
  await type(view, 'acme/api#13', 'remaining', '3');
  await type(view, 'group/web#7', 'done', '1');
  await type(view, 'group/web#7', 'remaining', '1');
}

const trigger = (view: VueWrapper) => view.get('[data-testid="confirm-trigger"]');
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');

describe('SprintCloseView', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });

  afterEach(() => {
    wrapper?.unmount();
    wrapper = undefined;
    document.body.innerHTML = '';
    vi.useRealTimers();
  });

  it('lists the sprint tasks with their start values', async () => {
    const { wrapper: view } = await mountView();

    expect(view.get('[data-testid="closing-title"]').text()).toBe('Sprint 5');
    const ongoing = row(view, 'acme/api#13');
    expect(ongoing.text()).toContain('Rate limit');
    expect(ongoing.get('[data-testid="closing-assignee"]').text()).toBe('alice');
    expect(ongoing.get('[data-testid="closing-status-select"]').attributes('data-status')).toBe(
      'in-progress',
    );
    expect(ongoing.get('[data-testid="closing-planned"]').text()).toBe('Planned');
    expect(ongoing.get('[data-testid="closing-estimate"]').text()).toBe('5');
    expect(ongoing.get('[data-testid="closing-planned-sp"]').text()).toBe('5');
    const added = row(view, 'group/web#7');
    expect(added.get('[data-testid="closing-planned"]').text()).toBe('Not planned');
    expect(added.get('[data-testid="closing-planned-sp"]').text()).toBe('-');
    expect(added.get('[data-testid="closing-assignee"]').text()).toBe('Unassigned');
  });

  it('leads back to the screen the closing was opened from', async () => {
    const fromBacklog = await mountView({ path: '/sprints/close?from=backlog' });
    const backlog = fromBacklog.wrapper.get('[data-testid="closing-back"]');
    expect([backlog.text(), backlog.attributes('href')]).toEqual([
      'Back to the Backlog',
      '/backlog',
    ]);
    await fromBacklog.router.push('/sprints/close?from=kanban');
    expect([backlog.text(), backlog.attributes('href')]).toEqual(['Back to the Kanban', '/kanban']);
    fromBacklog.wrapper.unmount();

    // From the Kanban, or opened by its address: the Kanban, where the closing belongs.
    const opened = await mountView();
    const kanban = opened.wrapper.get('[data-testid="closing-back"]');
    expect([kanban.text(), kanban.attributes('href')]).toEqual(['Back to the Kanban', '/kanban']);
  });

  it.each([
    { status: 409, code: 'no-active-sprint', title: 'No active sprint' },
    { status: 502, code: 'forge-unavailable', title: 'The sprint cannot be read.' },
  ])('links back to the Backlog when the form shows "$title"', async ({ status, code, title }) => {
    const { wrapper: view } = await mountView({
      path: '/sprints/close?from=backlog',
      routes: {
        'GET /api/sprints/active/closing': () =>
          Response.json({ error: { code, message: 'No sprint to show.' } }, { status }),
      },
    });

    expect(view.text()).toContain(title);
    expect(view.get('[data-testid="closing-back"]').attributes('href')).toBe('/backlog');
    expect(view.find('[data-testid="confirm-trigger"]').exists()).toBe(false);
  });

  it('forces the remaining story points of a Done task to 0', async () => {
    const { wrapper: view, validations } = await mountView();

    const remaining = row(view, 'acme/api#12').get<HTMLInputElement>(
      '[data-testid="closing-remaining"]',
    );
    expect(remaining.element.value).toBe('0');
    expect(remaining.element.readOnly).toBe(true);

    await type(view, 'acme/api#12', 'done', '3');
    const sent = validations.at(-1)?.entries.find((entry) => entry.number === 12);
    expect(sent).toEqual({
      repo: { host: 'github.com', path: 'acme/api' },
      number: 12,
      doneSp: 3,
      remainingSp: 0,
    });
    expect(row(view, 'acme/api#12').get('[data-testid="closing-revised"]').text()).toBe('3');
  });

  it('prefills a task still To do with nothing done and its estimate remaining', async () => {
    const { wrapper: view, validations } = await mountView();

    const added = row(view, 'group/web#7');
    expect(added.get<HTMLInputElement>('[data-testid="closing-done"]').element.value).toBe('0');
    expect(added.get<HTMLInputElement>('[data-testid="closing-remaining"]').element.value).toBe(
      '2',
    );
    expect(added.get('[data-testid="closing-revised"]').text()).toBe('2');
    expect(added.findAll('[data-testid="closing-violation"]')).toHaveLength(0);
    expect(added.find('[data-testid="closing-comment"]').exists()).toBe(false);
    expect(validations[0]?.entries.find((entry) => entry.number === 7)).toEqual({
      repo: { host: 'gitlab.example.com', path: 'group/web' },
      number: 7,
      doneSp: 0,
      remainingSp: 2,
    });
    // Only the tasks that are not To do are left to fill.
    const ongoing = row(view, 'acme/api#13');
    expect(ongoing.get<HTMLInputElement>('[data-testid="closing-done"]').element.value).toBe('');
    expect(ongoing.get<HTMLInputElement>('[data-testid="closing-remaining"]').element.value).toBe(
      '',
    );
  });

  it('prefills a To do task with its current estimate, asking why it changed', async () => {
    const reestimated = task(API, 14, { estimate: 5, estimateAtStart: 3 });
    const { wrapper: view, validations } = await mountView({ tasks: [reestimated] });

    const item = row(view, 'acme/api#14');
    expect(item.get<HTMLInputElement>('[data-testid="closing-remaining"]').element.value).toBe('5');
    expect(validations[0]?.entries[0]).toMatchObject({ doneSp: 0, remainingSp: 5 });
    expect(item.find('[data-testid="closing-comment"]').exists()).toBe(true);
  });

  it('leaves Remaining empty for a To do task without estimate', async () => {
    const unestimated = task(API, 14, { estimate: null, estimateAtStart: null });
    const { wrapper: view, validations } = await mountView({ tasks: [unestimated] });

    const item = row(view, 'acme/api#14');
    expect(item.get<HTMLInputElement>('[data-testid="closing-done"]').element.value).toBe('0');
    expect(item.get<HTMLInputElement>('[data-testid="closing-remaining"]').element.value).toBe('');
    expect(validations[0]?.entries[0]).toMatchObject({ doneSp: 0, remainingSp: null });
  });

  it('checks the entries on the server once the user stops typing', async () => {
    const { wrapper: view, validations } = await mountView();
    // The prefilled entries are checked as soon as the sprint is read.
    expect(validations).toHaveLength(1);
    expect(validations[0]?.sprint).toBe(5);

    const done = row(view, 'acme/api#13').get('[data-testid="closing-done"]');
    await done.setValue('1');
    await done.setValue('2');
    await vi.advanceTimersByTimeAsync(VALIDATE_DELAY_MS - 50);
    await flushPromises();
    expect(validations).toHaveLength(1);
    expect(view.find('[data-testid="closing-checking"]').exists()).toBe(true);

    await settle();
    expect(validations).toHaveLength(2);
    expect(validations[1]?.entries.find((entry) => entry.number === 13)?.doneSp).toBe(2);
  });

  it('shows the violations next to their task and keeps the closing disabled', async () => {
    const { wrapper: view } = await mountView();

    const codes = (ref: string) =>
      row(view, ref)
        .findAll('[data-testid="closing-violation"]')
        .map((item) => item.attributes('data-code'));
    expect(codes('acme/api#12')).toEqual(['done-required']);
    expect(codes('acme/api#13')).toEqual(['done-required', 'remaining-required']);
    expect(
      row(view, 'acme/api#13').get('[data-testid="closing-done"]').attributes('aria-invalid'),
    ).toBe('true');
    // The To do task is prefilled with nothing done and its estimate remaining: it is valid.
    expect(codes('group/web#7')).toEqual([]);
    expect(view.get('[data-testid="closing-hint"]').text()).toContain('2 tasks need');
    expect(trigger(view).attributes('disabled')).toBeDefined();

    await type(view, 'acme/api#13', 'remaining', '0');
    expect(codes('acme/api#13')).toEqual(['done-required', 'remaining-must-be-positive']);
    expect(row(view, 'acme/api#13').text()).toContain('remaining story points must be above 0');

    await type(view, 'acme/api#13', 'done', 'abc');
    expect(codes('acme/api#13')).toEqual(['done-not-a-number', 'remaining-must-be-positive']);
  });

  it('asks for a comment when the revised total differs from the estimate at start', async () => {
    const { wrapper: view, validations } = await mountView();
    const ongoing = () => row(view, 'acme/api#13');

    await type(view, 'acme/api#13', 'done', '2');
    await type(view, 'acme/api#13', 'remaining', '3');
    // 2 + 3 = the estimate at start: no comment.
    expect(ongoing().find('[data-testid="closing-comment"]').exists()).toBe(false);
    expect(ongoing().get('[data-testid="closing-revised"]').text()).toBe('5');

    await type(view, 'acme/api#13', 'remaining', '6');
    expect(ongoing().get('[data-testid="closing-revised"]').text()).toBe('8');
    const comment = ongoing().get('[data-testid="closing-comment"]');
    expect(comment.attributes('aria-invalid')).toBe('true');
    expect(
      ongoing()
        .findAll('[data-testid="closing-violation"]')
        .map((item) => item.attributes('data-code')),
    ).toEqual(['comment-required']);

    await type(view, 'acme/api#13', 'comment', '  Bigger than it looked.  ');
    expect(validations.at(-1)?.entries.find((entry) => entry.number === 13)?.comment).toBe(
      'Bigger than it looked.',
    );
    expect(ongoing().find('[data-testid="closing-violation"]').exists()).toBe(false);

    // Back to the estimate: the field goes, and its text is no longer sent.
    await type(view, 'acme/api#13', 'remaining', '3');
    await settle();
    expect(ongoing().find('[data-testid="closing-comment"]').exists()).toBe(false);
    expect(validations.at(-1)?.entries.find((entry) => entry.number === 13)).not.toHaveProperty(
      'comment',
    );
  });

  it('shows the comment field at once, and none for a task without estimate at start', async () => {
    const { wrapper: view } = await mountView({
      tasks: [DONE, ONGOING, task(WEB, 7, { estimateAtStart: null, plannedSp: null })],
    });
    await row(view, 'acme/api#13').get('[data-testid="closing-done"]').setValue('2');
    await row(view, 'acme/api#13').get('[data-testid="closing-remaining"]').setValue('6');
    // No check needed: the field shows before the server answers.
    expect(row(view, 'acme/api#13').find('[data-testid="closing-comment"]').exists()).toBe(true);

    await type(view, 'group/web#7', 'done', '2');
    await type(view, 'group/web#7', 'remaining', '4');
    expect(row(view, 'group/web#7').find('[data-testid="closing-comment"]').exists()).toBe(false);
  });

  it('rounds Done and Remaining before adding them, as the server checks the revised total', async () => {
    const { wrapper: view } = await mountView({
      tasks: [
        task(API, 13, { status: 'in-progress', estimate: 2.000001, estimateAtStart: 2.000001 }),
      ],
    });
    await row(view, 'acme/api#13').get('[data-testid="closing-done"]').setValue('1.0000005');
    await row(view, 'acme/api#13').get('[data-testid="closing-remaining"]').setValue('1.0000005');
    // Written 1.000001 + 1.000001 = 2.000002, not the estimate 2.000001: a comment is needed.
    expect(row(view, 'acme/api#13').get('[data-testid="closing-revised"]').text()).toBe('2.000002');
    expect(row(view, 'acme/api#13').find('[data-testid="closing-comment"]').exists()).toBe(true);
  });

  it('rounds the story points with toFixed, like the canonical format the server writes', async () => {
    const { wrapper: view } = await mountView({
      tasks: [
        task(API, 13, { status: 'in-progress', estimate: 1.123457, estimateAtStart: 1.123457 }),
      ],
    });
    await row(view, 'acme/api#13').get('[data-testid="closing-done"]').setValue('1');
    await row(view, 'acme/api#13').get('[data-testid="closing-remaining"]').setValue('0.1234565');
    // `(0.1234565).toFixed(6)` is 0.123456, while `Math.round(0.1234565 * 1e6)` gives 0.123457.
    expect(row(view, 'acme/api#13').get('[data-testid="closing-revised"]').text()).toBe('1.123456');
    expect(row(view, 'acme/api#13').find('[data-testid="closing-comment"]').exists()).toBe(true);
  });

  it('gives the focus to the first empty field, and keeps the reasons for screen readers only', async () => {
    const { wrapper: view } = await mountView();
    expect(document.activeElement?.getAttribute('data-testid')).toBe('closing-done');
    expect(
      document.activeElement?.closest('[data-testid="closing-task"]')?.getAttribute('data-ref'),
    ).toBe('acme/api#12');
    await type(view, 'acme/api#12', 'done', '');
    const reasons = row(view, 'acme/api#12').get('[data-testid="closing-violation"]').element;
    expect(reasons.closest('ul')?.classList.contains('sr-only')).toBe(true);
  });

  it('opens the confirmation on Enter, then the backlog once closed', async () => {
    const { wrapper: view, closes, router } = await mountView();
    await fillValid(view);
    await row(view, 'group/web#7').get('[data-testid="closing-remaining"]').trigger('keydown', {
      key: 'Enter',
    });
    await flushPromises();
    expect(dialog()?.textContent).toContain('Close Sprint 5?');

    document.querySelector<HTMLElement>('[data-testid="confirm-confirm"]')!.click();
    await flushPromises();
    expect(closes).toHaveLength(1);
    expect(router.currentRoute.value.path).toBe('/backlog');
  });

  it('lets Enter follow a link of the form instead of closing', async () => {
    const { wrapper: view } = await mountView();
    await fillValid(view);
    const back = view.get('a[href="/kanban"]');
    const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    back.element.dispatchEvent(event);
    await flushPromises();

    expect(event.defaultPrevented).toBe(false);
    expect(dialog()).toBeNull();
  });

  it('closes the sprint after a confirmation that names the repositories', async () => {
    const { wrapper: view, closes, router } = await mountView();
    await fillValid(view);
    expect(trigger(view).attributes('disabled')).toBeUndefined();

    await trigger(view).trigger('click');
    await flushPromises();
    expect(dialog()?.textContent).toContain('Close Sprint 5?');
    expect(dialog()?.textContent).toContain('Post a closing comment on 3 tasks.');
    expect(dialog()?.textContent).toContain('Close the Sprint 5 milestones in 2 repositories');
    expect(closes).toHaveLength(0);

    document.querySelector<HTMLElement>('[data-testid="confirm-confirm"]')!.click();
    await flushPromises();

    expect(closes).toHaveLength(1);
    expect(closes[0]?.sprint).toBe(5);
    expect(
      closes[0]?.entries.map((entry) => [entry.number, entry.doneSp, entry.remainingSp]),
    ).toEqual([
      [12, 3, 0],
      [13, 2, 3],
      [7, 1, 1],
    ]);
    expect(dialog()).toBeNull();
    // The Backlog opens next, with a notice naming the closed sprint.
    expect(router.currentRoute.value.path).toBe('/backlog');
    expect(router.options.history.state['closedSprint']).toEqual({ title: 'Sprint 5', number: 5 });
  });

  it('names the team of the closed sprint for the Backlog', async () => {
    const { wrapper: view, router } = await mountView({
      routes: {
        'GET /api/sprints/active/closing': () => Response.json(preparation(undefined, 5, 'api')),
      },
    });
    await fillValid(view);
    await trigger(view).trigger('click');
    await flushPromises();
    document.querySelector<HTMLElement>('[data-testid="confirm-confirm"]')!.click();
    await flushPromises();

    expect(router.options.history.state['closedSprint']).toEqual({
      title: 'Sprint 5 · api',
      number: 5,
    });
  });

  it('does not announce a closed sprint on a later visit if the original navigation was cancelled', async () => {
    const { wrapper: view, closes, router } = await mountView();
    const removeGuard = router.beforeEach((to) => to.path !== '/backlog');
    await fillValid(view);
    await trigger(view).trigger('click');
    await flushPromises();
    document.querySelector<HTMLElement>('[data-testid="confirm-confirm"]')!.click();
    await flushPromises();

    expect(closes).toHaveLength(1);
    expect(router.currentRoute.value.path).toBe('/sprints/close');
    expect(router.options.history.state['closedSprint']).toBeUndefined();

    removeGuard();
    await router.push('/backlog');
    expect(router.options.history.state['closedSprint']).toBeUndefined();
  });

  it('prefills the hours tracked on each task, and sends them as corrected', async () => {
    const { wrapper: view, validations, closes } = await mountView();
    const hours = (ref: string) => row(view, ref).get('[data-testid="closing-hours"]');
    expect((hours('acme/api#12').element as HTMLInputElement).value).toBe('0');
    expect((hours('acme/api#13').element as HTMLInputElement).value).toBe('6.5');
    expect(hours('acme/api#13').attributes('title')).toContain('6h 30m');
    await fillValid(view);
    expect(validations.at(-1)?.hours?.map((entry) => [entry.number, entry.hours])).toEqual([
      [12, 0],
      [13, 6.5],
      [7, 0],
    ]);
    expect(trigger(view).attributes('disabled')).toBeUndefined();

    await hours('acme/api#13').setValue('abc');
    await settle();
    expect(hours('acme/api#13').attributes('aria-invalid')).toBe('true');
    expect(
      row(view, 'acme/api#13')
        .findAll('[data-testid="closing-violation"]')
        .map((item) => item.attributes('data-code')),
    ).toEqual(['hours-not-a-number']);
    expect(trigger(view).attributes('disabled')).toBeDefined();

    await hours('acme/api#13').setValue('-1');
    await settle();
    expect(hours('acme/api#13').attributes('aria-invalid')).toBe('true');
    expect(view.get('[data-testid="closing-hours-hint"]').text()).toContain('1 task');
    expect(trigger(view).attributes('disabled')).toBeDefined();

    // Someone forgot to pause: 4 hours, not 6.5.
    await hours('acme/api#13').setValue('4');
    await settle();
    expect(hours('acme/api#13').attributes('aria-invalid')).toBeUndefined();
    await trigger(view).trigger('click');
    await flushPromises();
    expect(dialog()?.textContent).toContain('the hours of each task');
    document.querySelector<HTMLElement>('[data-testid="confirm-confirm"]')!.click();
    await flushPromises();
    expect(closes[0]?.hours?.map((entry) => [entry.number, entry.hours])).toEqual([
      [12, 0],
      [13, 4],
      [7, 0],
    ]);
  });

  it('does not close when the confirmation is cancelled', async () => {
    const { wrapper: view, closes } = await mountView();
    await fillValid(view);

    await trigger(view).trigger('click');
    await flushPromises();
    document.querySelector<HTMLElement>('[data-testid="confirm-cancel"]')!.click();
    await flushPromises();

    expect(closes).toHaveLength(0);
    expect(view.find('[data-testid="closing-table"]').exists()).toBe(true);
  });

  it('reports what each repository got when the closing stops half way', async () => {
    let reads = 0;
    const posted = {
      ...DONE,
      closing: {
        kind: 'closing',
        sprint: 5,
        statusAtStart: 'todo',
        statusAtEnd: 'done',
        estimatedSpAtStart: 3,
        plannedSp: 3,
        doneSp: 3,
        remainingSp: 0,
        revisedTotal: 3,
        comment: null,
      },
    };
    const { wrapper: view, router } = await mountView({
      routes: {
        'GET /api/sprints/active/closing': () => {
          reads += 1;
          return Response.json(
            preparation(reads === 1 ? [DONE, ONGOING, ADDED] : [posted, ONGOING, ADDED]),
          );
        },
        'POST /api/sprints/active/close': () =>
          Response.json(
            {
              error: {
                code: 'sprint-close-incomplete',
                message: 'Sprint 5 was only partly closed: gitlab.example.com/group/web failed.',
                details: {
                  sprint: 5,
                  progress: [
                    { repo: API, commented: [12, 13], milestoneClosed: true, complete: true },
                    {
                      repo: WEB,
                      commented: [],
                      reestimated: [],
                      partlyReestimated: [7],
                      milestoneClosed: false,
                      complete: false,
                    },
                  ],
                },
              },
            },
            { status: 502 },
          ),
      },
    });
    await fillValid(view);

    await trigger(view).trigger('click');
    await flushPromises();
    document.querySelector<HTMLElement>('[data-testid="confirm-confirm"]')!.click();
    await flushPromises();

    const report = view.get('[data-testid="closing-incomplete"]');
    expect(report.text()).toContain('gitlab.example.com/group/web failed');
    const repos = report.findAll('[data-testid="closing-repo-report"]');
    expect(repos.map((item) => [item.attributes('data-complete'), item.text()])).toEqual([
      ['true', 'github.com/acme/api: done (2 closing comments posted, milestone closed)'],
      [
        'false',
        'gitlab.example.com/group/web: not finished (0 closing comments posted, 1 estimate partly carried over, milestone not closed)',
      ],
    ]);
    // The sprint is read again: the task commented on needs no entry any more.
    expect(reads).toBe(2);
    expect(row(view, 'acme/api#12').find('[data-testid="closing-done"]').exists()).toBe(false);
    expect(row(view, 'acme/api#12').get('[data-testid="closing-posted"]').text()).toContain(
      'already posted',
    );
    expect(router.currentRoute.value.path).toBe('/sprints/close');
    expect(router.options.history.state['closedSprint']).toBeUndefined();
    await router.push('/backlog');
    expect(router.options.history.state['closedSprint']).toBeUndefined();
  });

  it('keeps a refused closing in the confirmation and shows the refused entries', async () => {
    const { wrapper: view } = await mountView({
      routes: {
        'POST /api/sprints/active/close': () =>
          Response.json(
            {
              error: {
                code: 'invalid-entries',
                message: '1 task prevents the closing.',
                details: {
                  checks: [
                    {
                      ref: ADDED.ref,
                      task: ADDED,
                      entry: null,
                      violations: [
                        { code: 'missing-entry', message: 'The task changed: enter it again.' },
                      ],
                      revisedTotal: null,
                    },
                  ],
                },
              },
            },
            { status: 422 },
          ),
      },
    });
    await fillValid(view);
    await trigger(view).trigger('click');
    await flushPromises();
    document.querySelector<HTMLElement>('[data-testid="confirm-confirm"]')!.click();
    await flushPromises();

    expect(dialog()?.textContent).toContain('1 task prevents the closing.');
    expect(row(view, 'group/web#7').text()).toContain('The task changed: enter it again.');
  });

  it.each([
    ['invalid-entries', { checks: [{ violations: [{ code: 'missing-entry' }] }] }],
    ['invalid-hours', { checks: [{ ref: { number: 7 }, hours: 2, violations: [] }] }],
    ['sprint-close-incomplete', { sprint: 5, progress: [{ repo: API }] }],
  ])('shows the message of a %s refusal whose details cannot be read', async (code, details) => {
    const { wrapper: view } = await mountView({
      routes: {
        'POST /api/sprints/active/close': () =>
          Response.json(
            { error: { code, message: 'The closing was refused.', details } },
            { status: code === 'sprint-close-incomplete' ? 502 : 422 },
          ),
      },
    });
    await fillValid(view);
    await trigger(view).trigger('click');
    await flushPromises();
    document.querySelector<HTMLElement>('[data-testid="confirm-confirm"]')!.click();
    await flushPromises();

    expect(document.body.textContent).toContain('The closing was refused.');
    expect(view.get('[data-testid="closing-title"]').text()).toBe('Sprint 5');
  });

  it('says when there is no active sprint', async () => {
    const { wrapper: view, requests } = await mountView({
      routes: {
        'GET /api/sprints/active/closing': () =>
          Response.json(
            { error: { code: 'no-active-sprint', message: 'No sprint is active.' } },
            { status: 409 },
          ),
      },
    });

    expect(view.find('[data-testid="closing-no-sprint"]').exists()).toBe(true);
    // Starting the next sprint is planned in the backlog.
    expect(view.get('[data-testid="closing-start-sprint"]').attributes('href')).toBe(
      '/backlog?plan=1',
    );
    expect(requests).not.toContain('POST /api/sprints/active/closing/validate');
  });

  it('says when the sprint changed on the forge, and reads it again keeping the entries', async () => {
    const extra = task(WEB, 9, { title: 'Added on the forge' });
    let reads = 0;
    const { wrapper: view } = await mountView({
      routes: {
        'GET /api/sprints/active/closing': () => {
          reads += 1;
          return Response.json(
            preparation(reads === 1 ? [DONE, ONGOING, ADDED] : [DONE, ONGOING, ADDED, extra]),
          );
        },
        // The server already sees the task added to the milestone.
        'POST /api/sprints/active/closing/validate': async (request) =>
          Response.json(check([DONE, ONGOING, ADDED, extra], (await request.json()) as Body)),
      },
    });
    await type(view, 'acme/api#13', 'done', '2');

    const banner = view.get('[data-testid="closing-sprint-changed"]');
    expect(banner.findAll('[data-testid="closing-stray"]').map((item) => item.text())).toEqual([
      'group/web#9: Enter the story points.',
    ]);
    expect(trigger(view).attributes('disabled')).toBeDefined();

    await view.get('[data-testid="closing-reload"]').trigger('click');
    await flushPromises();

    expect(reads).toBe(2);
    expect(view.find('[data-testid="closing-sprint-changed"]').exists()).toBe(false);
    expect(view.find('[data-testid="closing-task"][data-ref="group/web#9"]').exists()).toBe(true);
    expect(
      row(view, 'acme/api#13').get<HTMLInputElement>('[data-testid="closing-done"]').element.value,
    ).toBe('2');
  });

  it('offers to check again when a check fails', async () => {
    let failing = false;
    const sent: Body[] = [];
    const { wrapper: view } = await mountView({
      routes: {
        'POST /api/sprints/active/closing/validate': async (request) => {
          const body = (await request.json()) as Body;
          sent.push(body);
          return failing
            ? Response.json(
                { error: { code: 'forge-error', message: 'GitHub answered 502.' } },
                { status: 502 },
              )
            : Response.json(check([DONE, ONGOING, ADDED], body));
        },
      },
    });
    failing = true;
    await type(view, 'acme/api#13', 'done', '2');

    expect(view.get('[role="alert"]').text()).toContain('The entries cannot be checked.');
    expect(view.find('[data-testid="closing-checking"]').exists()).toBe(false);
    expect(trigger(view).attributes('disabled')).toBeDefined();

    failing = false;
    const before = sent.length;
    await view.get('[data-testid="closing-check-again"]').trigger('click');
    await flushPromises();

    expect(sent.length).toBe(before + 1);
    expect(view.find('[data-testid="closing-check-again"]').exists()).toBe(false);
    expect(row(view, 'acme/api#13').text()).toContain('Remaining story points are required.');
  });

  it('drops the answer of a check made for older entries', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { wrapper: view } = await mountView({
      routes: {
        'POST /api/sprints/active/closing/validate': async (request) => {
          const body = (await request.json()) as Body;
          // The check of Done = 1 answers after the check of Done = 2.
          if (body.entries.find((entry) => entry.number === 13)?.doneSp === 1) await gate;
          return Response.json(check([DONE, ONGOING, ADDED], body));
        },
      },
    });
    await type(view, 'acme/api#13', 'remaining', '3');
    await type(view, 'acme/api#13', 'done', '1');
    await type(view, 'acme/api#13', 'done', '2');
    expect(row(view, 'acme/api#13').get('[data-testid="closing-revised"]').text()).toBe('5');

    release();
    await flushPromises();

    expect(row(view, 'acme/api#13').get('[data-testid="closing-revised"]').text()).toBe('5');
    expect(row(view, 'acme/api#13').find('[data-testid="closing-comment"]').exists()).toBe(false);
  });

  it('sends acceptCorruptedRecords once the user accepts the unreadable sprint comments', async () => {
    const corrupted = { ...ONGOING, corruptedRecords: true };
    const { wrapper: view, validations, closes } = await mountView({ tasks: [DONE, corrupted] });
    expect(validations.at(-1)).not.toHaveProperty('acceptCorruptedRecords');
    const accept = view.get('[data-testid="closing-accept-corrupted"]');
    expect(accept.element.parentElement?.textContent).toContain('acme/api#13');

    await accept.setValue(true);
    await settle();
    expect(validations.at(-1)).toHaveProperty('acceptCorruptedRecords', true);

    await type(view, 'acme/api#12', 'done', '3');
    await type(view, 'acme/api#13', 'done', '2');
    await type(view, 'acme/api#13', 'remaining', '3');
    await trigger(view).trigger('click');
    await flushPromises();
    document.querySelector<HTMLElement>('[data-testid="confirm-confirm"]')!.click();
    await flushPromises();
    expect(closes[0]).toHaveProperty('acceptCorruptedRecords', true);
  });

  it('sends no entry for a task whose closing comment is already posted', async () => {
    const posted = {
      ...DONE,
      closing: {
        kind: 'closing',
        sprint: 5,
        statusAtStart: 'todo',
        statusAtEnd: 'done',
        estimatedSpAtStart: 3,
        plannedSp: 3,
        doneSp: 3,
        remainingSp: 0,
        revisedTotal: 3,
        comment: 'Done early.',
      },
    };
    const sent: Body[] = [];
    const { wrapper: view, closes } = await mountView({
      tasks: [posted, ONGOING],
      routes: {
        'POST /api/sprints/active/closing/validate': async (request) => {
          const body = (await request.json()) as Body;
          sent.push(body);
          const answer = check([ONGOING], body);
          const kept = {
            ref: posted.ref,
            task: posted,
            entry: null,
            violations: [],
            revisedTotal: 3,
          };
          return Response.json({ ...answer, checks: [kept, ...answer.checks] });
        },
      },
    });

    expect(row(view, 'acme/api#12').get('[data-testid="closing-posted"]').text()).toContain(
      'Done early.',
    );
    expect(row(view, 'acme/api#12').get('[data-testid="closing-revised"]').text()).toBe('3');
    // Its status is the one the closing comment recorded: it is no longer changed here.
    expect(row(view, 'acme/api#12').get('[data-testid="closing-status"]').text()).toBe('Done');
    expect(row(view, 'acme/api#12').find('[data-testid="closing-status-select"]').exists()).toBe(
      false,
    );
    await type(view, 'acme/api#13', 'done', '2');
    await type(view, 'acme/api#13', 'remaining', '3');
    expect(sent.at(-1)?.entries.map((entry) => entry.number)).toEqual([13]);

    await trigger(view).trigger('click');
    await flushPromises();
    document.querySelector<HTMLElement>('[data-testid="confirm-confirm"]')!.click();
    await flushPromises();
    expect(closes[0]?.entries.map((entry) => entry.number)).toEqual([13]);
  });

  it('drops the row of a task taken out of the sprint once the sprint is read again', async () => {
    let reads = 0;
    const sent: Body[] = [];
    const { wrapper: view } = await mountView({
      routes: {
        'GET /api/sprints/active/closing': () => {
          reads += 1;
          return Response.json(preparation(reads === 1 ? [DONE, ONGOING, ADDED] : [DONE, ADDED]));
        },
        // On the forge, acme/api#13 left the milestone after the screen read the sprint.
        'POST /api/sprints/active/closing/validate': async (request) => {
          const body = (await request.json()) as Body;
          sent.push(body);
          const answer = check([DONE, ADDED], body);
          const entry = body.entries.find((candidate) => candidate.number === 13);
          const stray =
            entry === undefined
              ? []
              : [
                  {
                    ref: ONGOING.ref,
                    task: null,
                    entry,
                    violations: [
                      { code: 'not-in-sprint', message: 'The task is not in Sprint 5 any more.' },
                    ],
                    revisedTotal: null,
                  },
                ];
          return Response.json({
            ...answer,
            checks: [...stray, ...answer.checks],
            canClose: false,
          });
        },
      },
    });

    const banner = view.get('[data-testid="closing-sprint-changed"]');
    expect(
      banner.findAll('[data-testid="closing-stray"]').map((item) => item.attributes('data-code')),
    ).toEqual(['not-in-sprint']);

    await view.get('[data-testid="closing-reload"]').trigger('click');
    await flushPromises();

    expect(view.find('[data-ref="acme/api#13"]').exists()).toBe(false);
    expect(view.find('[data-testid="closing-sprint-changed"]').exists()).toBe(false);
    expect(sent.at(-1)?.entries.map((entry) => entry.number)).toEqual([12, 7]);
  });

  it('reads the sprint again when another sprint is active, dropping the old entries', async () => {
    let reads = 0;
    const validations: Body[] = [];
    const { wrapper: view } = await mountView({
      routes: {
        'GET /api/sprints/active/closing': () => {
          reads += 1;
          return Response.json(
            reads === 1 ? preparation([DONE, ONGOING]) : preparation([ONGOING], 6),
          );
        },
        'POST /api/sprints/active/closing/validate': async (request) => {
          const body = (await request.json()) as Body;
          validations.push(body);
          if (body.sprint === 5 && validations.length > 1) {
            return Response.json(
              {
                error: {
                  code: 'sprint-mismatch',
                  message: 'The entries are for Sprint 5, but Sprint 6 is active.',
                  details: { requested: 5, active: 6 },
                },
              },
              { status: 409 },
            );
          }
          return Response.json({
            ...check(reads === 1 ? [DONE, ONGOING] : [ONGOING], body),
            sprint: body.sprint,
          });
        },
      },
    });
    await type(view, 'acme/api#13', 'done', '2');

    expect(view.get('[data-testid="closing-sprint-gone"]').text()).toBe(
      'The entries are for Sprint 5, but Sprint 6 is active.',
    );
    expect(view.find('[data-testid="closing-check-again"]').exists()).toBe(false);

    await view.get('[data-testid="closing-reload"]').trigger('click');
    await flushPromises();

    expect(view.get('[data-testid="closing-title"]').text()).toBe('Sprint 6');
    expect(view.find('[data-testid="closing-sprint-changed"]').exists()).toBe(false);
    expect(
      row(view, 'acme/api#13').get<HTMLInputElement>('[data-testid="closing-done"]').element.value,
    ).toBe('');
    expect(validations.at(-1)).toMatchObject({ sprint: 6 });
    expect(validations.at(-1)?.entries.map((entry) => entry.doneSp)).toEqual([null]);
  });

  it('stops offering the closing when the close finds another sprint active', async () => {
    const { wrapper: view } = await mountView({
      routes: {
        'POST /api/sprints/active/close': () =>
          Response.json(
            {
              error: {
                code: 'sprint-mismatch',
                message: 'The entries are for Sprint 5, but Sprint 6 is active.',
                details: { requested: 5, active: 6 },
              },
            },
            { status: 409 },
          ),
      },
    });
    await fillValid(view);
    await trigger(view).trigger('click');
    await flushPromises();
    document.querySelector<HTMLElement>('[data-testid="confirm-confirm"]')!.click();
    await flushPromises();

    expect(dialog()?.textContent).toContain('Sprint 6 is active.');
    document.querySelector<HTMLElement>('[data-testid="confirm-cancel"]')!.click();
    await flushPromises();

    expect(view.get('[data-testid="closing-sprint-gone"]').text()).toContain('Sprint 6 is active.');
    expect(trigger(view).attributes('disabled')).toBeDefined();
  });

  it('forgets a partial closing once another sprint is read', async () => {
    let reads = 0;
    const { wrapper: view } = await mountView({
      routes: {
        'GET /api/sprints/active/closing': () => {
          reads += 1;
          return Response.json(reads < 3 ? preparation() : preparation([ONGOING], 6));
        },
        'POST /api/sprints/active/close': () =>
          Response.json(
            {
              error: {
                code: 'sprint-close-incomplete',
                message: 'Sprint 5 was only partly closed.',
                details: { sprint: 5, progress: [] },
              },
            },
            { status: 502 },
          ),
        // Meanwhile, a teammate finished Sprint 5 and started Sprint 6.
        'POST /api/sprints/active/closing/validate': async (request) => {
          const body = (await request.json()) as Body;
          return reads >= 2 && body.sprint === 5
            ? Response.json(
                { error: { code: 'no-active-sprint', message: 'Sprint 5 is closed.' } },
                { status: 409 },
              )
            : Response.json(check(reads < 3 ? [DONE, ONGOING, ADDED] : [ONGOING], body));
        },
      },
    });
    await fillValid(view);
    await trigger(view).trigger('click');
    await flushPromises();
    document.querySelector<HTMLElement>('[data-testid="confirm-confirm"]')!.click();
    await flushPromises();
    expect(view.find('[data-testid="closing-incomplete"]').exists()).toBe(true);

    await view.get('[data-testid="closing-reload"]').trigger('click');
    await flushPromises();

    expect(view.get('[data-testid="closing-title"]').text()).toBe('Sprint 6');
    expect(view.find('[data-testid="closing-incomplete"]').exists()).toBe(false);
  });

  describe('status', () => {
    /** Tasks the fake forge changes when a workflow action is written. */
    function forgeTasks(): TaskData[] {
      return [structuredClone(DONE), structuredClone(ONGOING), structuredClone(ADDED)];
    }

    /** `POST /api/tasks/github.com/acme/api/<n>/<action>`, setting the status on the forge. */
    function action(
      tasks: TaskData[],
      number: number,
      name: string,
      status: TaskData['status'],
      sent: { action: string; body: unknown }[],
    ): FakeRoutes {
      return {
        [`POST /api/tasks/github.com/acme/api/${String(number)}/${name}`]: async (request) => {
          const text = await request.text();
          sent.push({ action: name, body: text === '' ? null : (JSON.parse(text) as unknown) });
          const item = tasks.find((candidate) => candidate.ref.number === number);
          if (item === undefined) throw new Error(`No task ${String(number)}.`);
          item.status = status;
          // Start assigns the current user to a task nobody is assigned to.
          if (name === 'start') item.assignee ??= 'alice';
          const assignee = item.assignee === null ? null : { login: item.assignee };
          return Response.json({ task: { status, assignee }, warnings: [] });
        },
      };
    }

    const select = (view: VueWrapper, ref: string) =>
      row(view, ref).get<HTMLSelectElement>('[data-testid="closing-status-select"]');

    it('marks a task Done on the forge, then checks the entries again with nothing remaining', async () => {
      const tasks = forgeTasks();
      const sent: { action: string; body: unknown }[] = [];
      const { wrapper: view, validations } = await mountView({
        tasks,
        routes: action(tasks, 13, 'done', 'done', sent),
      });
      await type(view, 'acme/api#13', 'done', '5');
      await type(view, 'acme/api#13', 'remaining', '1');
      const before = validations.length;

      await select(view, 'acme/api#13').setValue('done');
      await flushPromises();

      expect(sent).toEqual([{ action: 'done', body: null }]);
      expect(select(view, 'acme/api#13').attributes('data-status')).toBe('done');
      const remaining = row(view, 'acme/api#13').get<HTMLInputElement>(
        '[data-testid="closing-remaining"]',
      );
      expect(remaining.element.readOnly).toBe(true);
      expect(remaining.element.value).toBe('0');
      expect(row(view, 'acme/api#13').get('[data-testid="closing-revised"]').text()).toBe('5');
      expect(validations.length).toBeGreaterThan(before);
      expect(validations.at(-1)?.entries.find((entry) => entry.number === 13)?.remainingSp).toBe(0);
      expect(row(view, 'acme/api#13').findAll('[data-testid="closing-violation"]')).toHaveLength(0);
    });

    it('starts a Done task again keeping its assignee, and asks for what remains', async () => {
      const tasks = forgeTasks();
      const sent: { action: string; body: unknown }[] = [];
      const { wrapper: view, validations } = await mountView({
        tasks,
        routes: action(tasks, 12, 'start', 'in-progress', sent),
      });

      await select(view, 'acme/api#12').setValue('in-progress');
      await flushPromises();

      expect(sent).toEqual([{ action: 'start', body: { keepAssignee: true } }]);
      const remaining = row(view, 'acme/api#12').get<HTMLInputElement>(
        '[data-testid="closing-remaining"]',
      );
      expect(remaining.element.readOnly).toBe(false);
      expect(remaining.element.value).toBe('');
      expect(
        validations.at(-1)?.entries.find((entry) => entry.number === 12)?.remainingSp,
      ).toBeNull();
      const codes = row(view, 'acme/api#12')
        .findAll('[data-testid="closing-violation"]')
        .map((item) => item.attributes('data-code'));
      expect(codes).toContain('remaining-required');
    });

    it('prefills a task moved back to To do, and keeps what the user typed', async () => {
      const tasks = forgeTasks();
      const sent: { action: string; body: unknown }[] = [];
      const { wrapper: view, validations } = await mountView({
        tasks,
        routes: action(tasks, 13, 'todo', 'todo', sent),
      });

      await select(view, 'acme/api#13').setValue('todo');
      await flushPromises();

      expect(sent).toEqual([{ action: 'todo', body: null }]);
      const ongoing = row(view, 'acme/api#13');
      expect(ongoing.get<HTMLInputElement>('[data-testid="closing-done"]').element.value).toBe('0');
      expect(ongoing.get<HTMLInputElement>('[data-testid="closing-remaining"]').element.value).toBe(
        '5',
      );
      expect(validations.at(-1)?.entries.find((entry) => entry.number === 13)).toMatchObject({
        doneSp: 0,
        remainingSp: 5,
      });

      view.unmount();
      const typed = forgeTasks();
      const second = await mountView({
        tasks: typed,
        routes: action(typed, 13, 'todo', 'todo', []),
      });
      await type(second.wrapper, 'acme/api#13', 'done', '2');
      await select(second.wrapper, 'acme/api#13').setValue('todo');
      await flushPromises();
      const kept = row(second.wrapper, 'acme/api#13');
      expect(kept.get<HTMLInputElement>('[data-testid="closing-done"]').element.value).toBe('2');
      expect(kept.get<HTMLInputElement>('[data-testid="closing-remaining"]').element.value).toBe(
        '',
      );
    });

    it('clears the prefilled values of a To do task once it is started', async () => {
      const todo = task(API, 14, { estimate: 2, estimateAtStart: 2 });
      const tasks = [...forgeTasks(), todo];
      const { wrapper: view, validations } = await mountView({
        tasks,
        routes: action(tasks, 14, 'start', 'in-progress', []),
      });

      await select(view, 'acme/api#14').setValue('in-progress');
      await flushPromises();

      const started = row(view, 'acme/api#14');
      expect(started.get<HTMLInputElement>('[data-testid="closing-done"]').element.value).toBe('');
      expect(started.get<HTMLInputElement>('[data-testid="closing-remaining"]').element.value).toBe(
        '',
      );
      expect(validations.at(-1)?.entries.find((entry) => entry.number === 14)).toMatchObject({
        doneSp: null,
        remainingSp: null,
      });
    });

    it('shows the assignee Start gave to a task nobody was assigned to', async () => {
      const tasks = forgeTasks();
      const ongoing = tasks[1]!;
      ongoing.assignee = null;
      ongoing.status = 'todo';
      const sent: { action: string; body: unknown }[] = [];
      const { wrapper: view } = await mountView({
        tasks,
        routes: action(tasks, 13, 'start', 'in-progress', sent),
      });
      expect(row(view, 'acme/api#13').get('[data-testid="closing-assignee"]').text()).toBe(
        'Unassigned',
      );

      await select(view, 'acme/api#13').setValue('in-progress');
      await flushPromises();

      expect(row(view, 'acme/api#13').get('[data-testid="closing-assignee"]').text()).toBe('alice');
    });

    it('does not close the sprint while a status is being written', async () => {
      const tasks = forgeTasks();
      let answer: (() => void) | undefined;
      const { wrapper: view } = await mountView({
        tasks,
        routes: {
          'POST /api/tasks/github.com/acme/api/13/done': async () => {
            await new Promise<void>((resolve) => (answer = resolve));
            tasks[1]!.status = 'done';
            return Response.json({ task: { status: 'done', assignee: null }, warnings: [] });
          },
        },
      });
      await type(view, 'acme/api#12', 'done', '3');
      await type(view, 'acme/api#13', 'done', '5');
      await type(view, 'acme/api#13', 'remaining', '1');
      await type(view, 'group/web#7', 'done', '1');
      await type(view, 'group/web#7', 'remaining', '1');
      await type(view, 'acme/api#13', 'comment', 'Bigger than planned.');
      expect(trigger(view).attributes('disabled')).toBeUndefined();

      await select(view, 'acme/api#13').setValue('done');
      await settle();
      expect(trigger(view).attributes('disabled')).toBeDefined();

      answer?.();
      await settle();
      expect(select(view, 'acme/api#13').attributes('data-status')).toBe('done');
      expect(trigger(view).attributes('disabled')).toBeUndefined();
    });

    it('lets the sprint close once a task whose status is being written leaves the sprint', async () => {
      let reads = 0;
      const { wrapper: view } = await mountView({
        tasks: [DONE, ADDED],
        routes: {
          'GET /api/sprints/active/closing': () => {
            reads += 1;
            return Response.json(preparation(reads === 1 ? [DONE, ONGOING, ADDED] : [DONE, ADDED]));
          },
          // On the forge, acme/api#13 left the milestone after the screen read the sprint.
          'POST /api/sprints/active/closing/validate': async (request) => {
            const body = (await request.json()) as Body;
            const answer = check([DONE, ADDED], body);
            const entry = body.entries.find((candidate) => candidate.number === 13);
            const stray =
              entry === undefined
                ? []
                : [
                    {
                      ref: ONGOING.ref,
                      task: null,
                      entry,
                      violations: [{ code: 'not-in-sprint', message: 'Not in Sprint 5.' }],
                      revisedTotal: null,
                    },
                  ];
            return Response.json({
              ...answer,
              checks: [...stray, ...answer.checks],
              canClose: stray.length === 0 && answer.canClose,
            });
          },
          // Never answered: the write is still on its way when the task leaves the sprint.
          'POST /api/tasks/github.com/acme/api/13/done': () => new Promise<Response>(() => {}),
        },
      });
      await type(view, 'acme/api#12', 'done', '3');
      await type(view, 'group/web#7', 'done', '1');
      await type(view, 'group/web#7', 'remaining', '1');
      await select(view, 'acme/api#13').setValue('done');
      await flushPromises();

      await view.get('[data-testid="closing-reload"]').trigger('click');
      await settle();

      expect(view.find('[data-ref="acme/api#13"]').exists()).toBe(false);
      expect(trigger(view).attributes('disabled')).toBeUndefined();
    });

    it('counts an Abandoned task for nothing: Done and Remaining read-only at 0, no comment', async () => {
      const abandoned = task(API, 14, {
        title: 'Export as CSV',
        status: 'abandoned',
        estimate: 3,
        estimateAtStart: 3,
      });
      const { wrapper: view, validations } = await mountView({
        tasks: [abandoned],
      });

      const line = row(view, 'acme/api#14');
      for (const field of ['done', 'remaining']) {
        const input = line.get<HTMLInputElement>(`[data-testid="closing-${field}"]`);
        expect(input.element.readOnly).toBe(true);
        expect(input.element.value).toBe('0');
        expect(input.attributes('title')).toBe('The task is Abandoned: it counts for nothing.');
      }
      expect(line.get('[data-testid="closing-revised"]').text()).toBe('0');
      // The revised total 0 differs from the estimate at start 3: no comment is asked all the same.
      expect(view.find('[data-testid="closing-comment"]').exists()).toBe(false);
      expect(validations.at(-1)?.entries).toEqual([
        {
          repo: { host: API.host, path: API.path },
          number: 14,
          doneSp: 0,
          remainingSp: 0,
        },
      ]);
      expect(line.findAll('[data-testid="closing-violation"]')).toHaveLength(0);
      expect(trigger(view).attributes('disabled')).toBeUndefined();
    });

    it('sets Done and Remaining to 0 once a task is abandoned from the form, whatever was typed', async () => {
      const tasks = forgeTasks();
      const sent: { action: string; body: unknown }[] = [];
      const { wrapper: view, validations } = await mountView({
        tasks,
        routes: action(tasks, 13, 'abandon', 'abandoned', sent),
      });
      await type(view, 'acme/api#13', 'done', '2');
      await type(view, 'acme/api#13', 'remaining', 'abc');

      await select(view, 'acme/api#13').setValue('abandoned');
      await flushPromises();
      const reason = document.querySelector<HTMLInputElement>(
        '[data-testid="closing-abandon-reason"]',
      )!;
      reason.value = 'Replaced by the gateway.';
      reason.dispatchEvent(new Event('input'));
      await flushPromises();
      document.querySelector<HTMLElement>('[data-testid="confirm-confirm"]')!.click();
      await settle();

      const line = row(view, 'acme/api#13');
      for (const field of ['done', 'remaining']) {
        const input = line.get<HTMLInputElement>(`[data-testid="closing-${field}"]`);
        expect(input.element.readOnly).toBe(true);
        expect(input.element.value).toBe('0');
        expect(input.attributes('aria-invalid')).toBeUndefined();
      }
      expect(line.get('[data-testid="closing-revised"]').text()).toBe('0');
      expect(line.findAll('[data-testid="closing-violation"]')).toHaveLength(0);
      expect(line.text()).not.toContain('must be a number');
      const sentEntry = validations.at(-1)?.entries.find((entry) => entry.number === 13);
      expect([sentEntry?.doneSp, sentEntry?.remainingSp, sentEntry?.comment]).toEqual([
        0,
        0,
        undefined,
      ]);
    });

    it('moves a task back to To do', async () => {
      const tasks = forgeTasks();
      const sent: { action: string; body: unknown }[] = [];
      const { wrapper: view } = await mountView({
        tasks,
        routes: action(tasks, 13, 'todo', 'todo', sent),
      });

      await select(view, 'acme/api#13').setValue('todo');
      await flushPromises();

      expect(sent).toEqual([{ action: 'todo', body: null }]);
      expect(select(view, 'acme/api#13').attributes('data-status')).toBe('todo');
    });

    it('asks for a reason before abandoning a task', async () => {
      const tasks = forgeTasks();
      const sent: { action: string; body: unknown }[] = [];
      const { wrapper: view } = await mountView({
        tasks,
        routes: action(tasks, 13, 'abandon', 'abandoned', sent),
      });

      await select(view, 'acme/api#13').setValue('abandoned');
      await flushPromises();
      expect(sent).toEqual([]);
      // Shown as it was until the reason is given.
      expect(select(view, 'acme/api#13').element.value).toBe('in-progress');
      const confirm = document.querySelector<HTMLButtonElement>('[data-testid="confirm-confirm"]')!;
      expect(confirm.disabled).toBe(true);

      const reason = document.querySelector<HTMLInputElement>(
        '[data-testid="closing-abandon-reason"]',
      )!;
      reason.value = 'Replaced by the gateway.';
      reason.dispatchEvent(new Event('input'));
      await flushPromises();
      confirm.click();
      await flushPromises();

      expect(sent).toEqual([{ action: 'abandon', body: { reason: 'Replaced by the gateway.' } }]);
      expect(dialog()).toBeNull();
      expect(select(view, 'acme/api#13').attributes('data-status')).toBe('abandoned');
    });

    it('abandons nothing when the reason dialog is cancelled', async () => {
      const tasks = forgeTasks();
      const sent: { action: string; body: unknown }[] = [];
      const { wrapper: view } = await mountView({
        tasks,
        routes: action(tasks, 13, 'abandon', 'abandoned', sent),
      });

      await select(view, 'acme/api#13').setValue('abandoned');
      await flushPromises();
      document.querySelector<HTMLElement>('[data-testid="confirm-cancel"]')!.click();
      await flushPromises();

      expect(dialog()).toBeNull();
      expect(sent).toEqual([]);
      expect(select(view, 'acme/api#13').attributes('data-status')).toBe('in-progress');
    });

    it('keeps the reason dialog open when the forge refuses the abandon', async () => {
      const { wrapper: view } = await mountView({
        routes: {
          'POST /api/tasks/github.com/acme/api/13/abandon': () =>
            Response.json(
              { error: { code: 'forge-error', message: 'GitHub refused the change.' } },
              { status: 502 },
            ),
        },
      });

      await select(view, 'acme/api#13').setValue('abandoned');
      await flushPromises();
      const reason = document.querySelector<HTMLInputElement>(
        '[data-testid="closing-abandon-reason"]',
      )!;
      reason.value = 'Replaced by the gateway.';
      reason.dispatchEvent(new Event('input'));
      await flushPromises();
      document.querySelector<HTMLElement>('[data-testid="confirm-confirm"]')!.click();
      await flushPromises();

      expect(dialog()?.textContent).toContain('GitHub refused the change.');
      expect(
        document.querySelector<HTMLInputElement>('[data-testid="closing-abandon-reason"]')!.value,
      ).toBe('Replaced by the gateway.');
      expect(view.find('[data-testid="closing-status-error"]').exists()).toBe(false);
      expect(select(view, 'acme/api#13').attributes('data-status')).toBe('in-progress');
    });

    it('shows a refused change and keeps the status read from the forge', async () => {
      const { wrapper: view } = await mountView({
        routes: {
          'POST /api/tasks/github.com/acme/api/13/done': () =>
            Response.json(
              { error: { code: 'forge-error', message: 'GitHub refused the change.' } },
              { status: 502 },
            ),
        },
      });

      await select(view, 'acme/api#13').setValue('done');
      await flushPromises();

      expect(select(view, 'acme/api#13').attributes('data-status')).toBe('in-progress');
      expect(row(view, 'acme/api#13').get('[data-testid="closing-status-error"]').text()).toBe(
        'GitHub refused the change.',
      );
      expect(
        row(view, 'acme/api#13').get<HTMLInputElement>('[data-testid="closing-remaining"]').element
          .readOnly,
      ).toBe(false);
    });
  });

  describe('type', () => {
    const typeSelect = (view: VueWrapper, ref: string) =>
      row(view, ref).get<HTMLSelectElement>('[data-testid="closing-type-select"]');
    const TYPE_URL = 'PUT /api/tasks/github.com/acme/api/13/type';
    const typed = (type: string) => Response.json({ task: { type }, warnings: [] });

    it("shows the type of each task among its repository's types", async () => {
      const { wrapper: view } = await mountView({
        tasks: [DONE, { ...ONGOING, type: null }, { ...ADDED, type: 'chore' }],
        routes: {
          'GET /api/repos/names': () =>
            Response.json({ names: [{ host: WEB.host, path: WEB.path, name: 'Web' }] }),
        },
      });

      expect(typeSelect(view, 'acme/api#12').element.value).toBe('bugfix');
      expect(
        typeSelect(view, 'acme/api#12')
          .findAll('option')
          .map((option) => option.text()),
      ).toEqual(['bugfix', 'feature']);
      expect(typeSelect(view, 'acme/api#13').attributes('data-type')).toBe('');
      expect(typeSelect(view, 'acme/api#13').find('option:checked').text()).toBe('No type');
      // The rules of group/web cannot be read: its type shows, and cannot be changed.
      expect(typeSelect(view, 'group/web#7').element.value).toBe('chore');
      expect(
        typeSelect(view, 'group/web#7')
          .findAll('option')
          .map((option) => option.text()),
      ).toEqual(['chore']);
      expect(typeSelect(view, 'group/web#7').element.disabled).toBe(true);
      expect(view.get('[data-testid="closing-rules-warning"]').text()).toBe(
        'The rules of Web cannot be read: the types of its tasks cannot be changed. Fix them from Repositories.',
      );
    });

    it('marks a type the rules do not list', async () => {
      const { wrapper: view } = await mountView({ tasks: [{ ...ONGOING, type: 'chore' }] });
      expect(
        typeSelect(view, 'acme/api#13')
          .findAll('option')
          .map((option) => option.text()),
      ).toEqual(['bugfix', 'feature', 'chore (unknown)']);
      // group/web has no task in this sprint: its unreadable rules are not mentioned.
      expect(view.find('[data-testid="closing-rules-warning"]').exists()).toBe(false);
    });

    it('writes the status and the type of a task one after the other, and waits for both', async () => {
      const tasks = [structuredClone(DONE), structuredClone(ONGOING), structuredClone(ADDED)];
      const sent: string[] = [];
      let answerStatus: (() => void) | undefined;
      let answerType: (() => void) | undefined;
      const { wrapper: view } = await mountView({
        tasks,
        routes: {
          'POST /api/tasks/github.com/acme/api/13/done': async () => {
            sent.push('done');
            await new Promise<void>((resolve) => (answerStatus = resolve));
            tasks[1]!.status = 'done';
            return Response.json({ task: { status: 'done', assignee: null }, warnings: [] });
          },
          [TYPE_URL]: async () => {
            sent.push('type');
            await new Promise<void>((resolve) => (answerType = resolve));
            return typed('feature');
          },
        },
      });
      await fillValid(view);
      await type(view, 'acme/api#13', 'remaining', '0');
      await type(view, 'acme/api#13', 'comment', 'Smaller than planned.');
      const statusSelect = row(view, 'acme/api#13').get<HTMLSelectElement>(
        '[data-testid="closing-status-select"]',
      );

      await statusSelect.setValue('done');
      await settle();
      await typeSelect(view, 'acme/api#13').setValue('feature');
      await settle();
      // The type waits for the status write of the same task.
      expect(sent).toEqual(['done']);
      expect(trigger(view).attributes('disabled')).toBeDefined();

      answerStatus?.();
      await settle();
      expect(sent).toEqual(['done', 'type']);
      // The status is written, the type is still on its way.
      expect(trigger(view).attributes('disabled')).toBeDefined();

      answerType?.();
      await settle();
      expect(typeSelect(view, 'acme/api#13').attributes('data-type')).toBe('feature');
      expect(trigger(view).attributes('disabled')).toBeUndefined();
    });

    it('keeps the type read back when a later change is refused', async () => {
      let refuse = false;
      const { wrapper: view } = await mountView({
        routes: {
          [TYPE_URL]: () =>
            refuse
              ? Response.json(
                  { error: { code: 'forge-error', message: 'GitHub refused the change.' } },
                  { status: 502 },
                )
              : typed('feature'),
        },
      });

      await typeSelect(view, 'acme/api#13').setValue('feature');
      await flushPromises();
      refuse = true;
      await typeSelect(view, 'acme/api#13').setValue('bugfix');
      await flushPromises();

      // Back to the type the forge has now, not to the one first read.
      expect(typeSelect(view, 'acme/api#13').attributes('data-type')).toBe('feature');
    });

    it('locks the type while the sprint closes', async () => {
      let answer: (() => void) | undefined;
      const { wrapper: view } = await mountView({
        routes: {
          'POST /api/sprints/active/close': async () => {
            await new Promise<void>((resolve) => (answer = resolve));
            return Response.json(
              {
                error: { code: 'no-active-sprint', message: 'There is no active sprint to close.' },
              },
              { status: 409 },
            );
          },
        },
      });
      await fillValid(view);
      expect(typeSelect(view, 'acme/api#13').element.disabled).toBe(false);

      await trigger(view).trigger('click');
      document.querySelector<HTMLElement>('[data-testid="confirm-confirm"]')!.click();
      await flushPromises();
      expect(typeSelect(view, 'acme/api#13').element.disabled).toBe(true);

      answer?.();
      await flushPromises();
    });

    it('says when the rules cannot be read, and reads them again', async () => {
      let fail = true;
      const { wrapper: view } = await mountView({
        routes: {
          'GET /api/repos': () =>
            fail
              ? Response.json(
                  { error: { code: 'forge-error', message: 'GitHub is down.' } },
                  { status: 502 },
                )
              : Response.json(REPOS),
        },
      });
      expect(view.get('[data-testid="closing-repos-error"]').text()).toContain(
        'the types cannot be changed',
      );
      expect(typeSelect(view, 'acme/api#13').element.disabled).toBe(true);

      fail = false;
      await view.get('[data-testid="closing-repos-retry"]').trigger('click');
      await flushPromises();

      expect(view.find('[data-testid="closing-repos-error"]').exists()).toBe(false);
      expect(typeSelect(view, 'acme/api#13').element.disabled).toBe(false);
    });

    it('writes the type chosen on the forge and shows the type read back', async () => {
      const bodies: unknown[] = [];
      const { wrapper: view } = await mountView({
        routes: {
          [TYPE_URL]: async (request) => {
            bodies.push(await request.json());
            return typed('feature');
          },
        },
      });

      await typeSelect(view, 'acme/api#13').setValue('feature');
      await flushPromises();

      expect(bodies).toEqual([{ type: 'feature' }]);
      expect(typeSelect(view, 'acme/api#13').attributes('data-type')).toBe('feature');
      expect(row(view, 'acme/api#13').find('[data-testid="closing-type-error"]').exists()).toBe(
        false,
      );
    });

    it('keeps the type editable once the closing comment of the task is posted', async () => {
      const posted = {
        ...DONE,
        closing: {
          kind: 'closing',
          sprint: 5,
          statusAtStart: 'todo',
          statusAtEnd: 'done',
          estimatedSpAtStart: 3,
          plannedSp: 3,
          doneSp: 3,
          remainingSp: 0,
          revisedTotal: 3,
          comment: 'Done early.',
        },
      };
      const sent: unknown[] = [];
      const { wrapper: view } = await mountView({
        tasks: [posted, ONGOING],
        routes: {
          'PUT /api/tasks/github.com/acme/api/12/type': async (request) => {
            sent.push(await request.json());
            return typed('feature');
          },
        },
      });
      expect(typeSelect(view, 'acme/api#12').element.disabled).toBe(false);

      await typeSelect(view, 'acme/api#12').setValue('feature');
      await flushPromises();

      expect(sent).toEqual([{ type: 'feature' }]);
      expect(typeSelect(view, 'acme/api#12').attributes('data-type')).toBe('feature');
    });

    it('shows a refused change and keeps the type read from the forge', async () => {
      const { wrapper: view } = await mountView({
        routes: {
          [TYPE_URL]: () =>
            Response.json(
              { error: { code: 'forge-error', message: 'GitHub refused the change.' } },
              { status: 502 },
            ),
        },
      });

      await typeSelect(view, 'acme/api#13').setValue('feature');
      await flushPromises();

      expect(typeSelect(view, 'acme/api#13').attributes('data-type')).toBe('bugfix');
      expect(row(view, 'acme/api#13').get('[data-testid="closing-type-error"]').text()).toBe(
        'GitHub refused the change.',
      );
    });
  });

  describe('totals', () => {
    const totals = (view: VueWrapper) => ({
      done: view.get('[data-testid="closing-total-done"]').text(),
      notPlanned: view.get('[data-testid="closing-total-not-planned"]').text(),
    });

    it('adds up the Done SP typed, planned and Not planned tasks apart', async () => {
      const { wrapper: view } = await mountView();
      // Only the task still To do is prefilled, with Done 0.
      expect(totals(view)).toEqual({ done: '0', notPlanned: '0' });

      await type(view, 'acme/api#12', 'done', '3');
      await type(view, 'acme/api#13', 'done', '1.5');
      await type(view, 'group/web#7', 'done', '2');
      expect(totals(view)).toEqual({ done: '4.5', notPlanned: '2' });
      expect(view.get('[data-testid="closing-totals"]').text()).toBe(
        'Done SP: 4.5 planned · 2 not planned',
      );

      // A field that is not a number counts for nothing until it is corrected.
      await type(view, 'acme/api#13', 'done', 'abc');
      expect(totals(view)).toEqual({ done: '3', notPlanned: '2' });
      // Nor does a negative one, which the closing refuses.
      await type(view, 'acme/api#13', 'done', '-2');
      expect(totals(view)).toEqual({ done: '3', notPlanned: '2' });
    });

    it('counts the Done SP of a closing comment already posted, and nothing for an Abandoned task', async () => {
      const { wrapper: view } = await mountView({
        tasks: [
          {
            ...DONE,
            closing: {
              kind: 'closing',
              sprint: 5,
              statusAtStart: 'todo',
              statusAtEnd: 'done',
              estimatedSpAtStart: 3,
              plannedSp: 3,
              doneSp: 3,
              remainingSp: 0,
              revisedTotal: 3,
              comment: null,
            },
          },
          { ...ONGOING, status: 'abandoned' },
          ADDED,
        ],
      });
      await type(view, 'group/web#7', 'done', '1');

      expect(totals(view)).toEqual({ done: '3', notPlanned: '1' });
    });
  });
});
