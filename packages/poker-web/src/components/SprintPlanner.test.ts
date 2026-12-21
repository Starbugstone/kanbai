import type { SprintBoard, SprintRow } from '@kanbai/poker-server/protocol';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';
import { fakeHost, jsonResponse, type SentRequest } from '../fakeHost.js';
import { provideRoom } from '../room.js';
import { testRoom, testSnapshot, testTask } from '../testRoom.js';
import { toasts } from '../toasts.js';
import SprintPlanner from './SprintPlanner.vue';

function row(number: number, estimate: number | null, extra: Partial<SprintRow> = {}): SprintRow {
  return {
    ...testTask(number, { estimate, missingStoryPoints: false }),
    status: 'todo',
    ready: true,
    readyReasons: [],
    otherSprint: null,
    nextSprint: false,
    planned: null,
    ...extra,
  };
}

function board(extra: Partial<SprintBoard> = {}): SprintBoard {
  return {
    active: null,
    next: { number: 3, name: 'Sprint 3' },
    members: [],
    candidates: [],
    capacity: [
      { sprint: 2, plannedDoneSp: 8 },
      { sprint: 1, plannedDoneSp: 6 },
    ],
    interrupted: null,
    ...extra,
  };
}

const PREVIEW = { sprint: 3, problems: [], errors: [], canStart: true };

function mountPlanner(
  read: SprintBoard,
  answer: (request: SentRequest) => Response | undefined = () => undefined,
  decided: readonly SprintRow[] = [],
) {
  const { host, requests } = fakeHost(
    (request) =>
      answer(request) ?? (request.path === '/api/host/sprint' ? jsonResponse(read) : undefined),
  );
  const decisions = decided.map((task, index) => ({
    task,
    points: task.estimate ?? 0,
    at: `2026-12-21T10:0${String(index)}:00Z`,
  }));
  const room = testRoom({
    snapshot: ref(testSnapshot({ decisions, decisionCount: decisions.length })),
    isHost: ref(true),
    host,
  });
  const planner = mount(SprintPlanner, {
    attachTo: document.body,
    global: { plugins: [{ install: (app) => provideRoom(app, room) }] },
  });
  return { planner, requests };
}

type Planner = ReturnType<typeof mountPlanner>['planner'];

function column(planner: Planner, side: 'backlog' | 'sprint') {
  return planner.get(`[data-plan-column="${side}"]`);
}

function refsIn(planner: Planner, side: 'backlog' | 'sprint') {
  return column(planner, side)
    .findAll('[data-plan-row]')
    .map((item) => item.attributes('data-plan-row'));
}

function button(planner: Planner, label: string) {
  return planner.get(`button[aria-label="${label}"]`);
}

function submit(planner: Planner) {
  return planner.get('[data-plan-submit]');
}

function sent(requests: readonly SentRequest[], path: string) {
  return requests.filter((request) => request.path === path).map((request) => request.body);
}

beforeAll(() => {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) {
      this.open = true;
    },
    close(this: HTMLDialogElement) {
      this.open = false;
      this.dispatchEvent(new Event('close'));
    },
  });
});

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
  toasts.value = [];
});

describe('SprintPlanner', () => {
  it('starts the next sprint with the tasks moved to it, once KanbAI checked them and the warnings are accepted', async () => {
    const queued = row(1, 3, { nextSprint: true });
    const ready = row(2, 5, { priority: 'high' });
    const notReady = row(4, 2, {
      nextSprint: true,
      ready: false,
      readyReasons: [
        { code: 'missing-dod', message: 'The issue has no Definition of Done section.' },
      ],
    });
    const { planner, requests } = mountPlanner(
      board({ candidates: [queued, ready, notReady] }),
      (request) =>
        request.path === '/api/host/sprint/preview'
          ? jsonResponse({
              ...PREVIEW,
              totalPlannedSp: 7,
              warnings: [{ code: 'capacity-deviation', message: '7 SP planned, 50 % away.' }],
            })
          : request.path === '/api/host/sprint/start'
            ? jsonResponse({ sprint: 3, totalPlannedSp: 7 }, 201)
            : undefined,
    );
    await flushPromises();

    expect(planner.get('h2').text()).toBe('Plan Sprint 3');
    expect(refsIn(planner, 'sprint')).toEqual(['acme/api#1']);
    expect(button(planner, 'Add acme/api#4 to the sprint').attributes('disabled')).toBeDefined();
    expect(planner.text()).toContain('The issue has no Definition of Done section.');

    await button(planner, 'Add acme/api#2 to the sprint').trigger('click');
    await planner.get('input[aria-label="Planned story points of acme/api#2"]').setValue('4');
    expect(planner.get('[data-sprint-total]').text()).toBe('7');
    expect(planner.text()).toContain('Checking…');
    await vi.advanceTimersByTimeAsync(300);
    await flushPromises();

    const tasks = [
      { ref: 'acme/api#1', host: 'github.com', path: 'acme/api', number: 1, plannedSp: 3 },
      { ref: 'acme/api#2', host: 'github.com', path: 'acme/api', number: 2, plannedSp: 4 },
    ];
    expect(sent(requests, '/api/host/sprint/preview').at(-1)).toEqual({ tasks });
    expect(planner.text()).toContain('7 SP planned, 50 % away.');
    expect(submit(planner).text()).toBe('Start Sprint 3');
    expect(submit(planner).attributes('disabled')).toBeDefined();

    const accept = planner
      .findAll('label')
      .find((label) => label.text() === 'Start anyway')
      ?.get('input');
    await accept?.setValue(true);
    await submit(planner).trigger('click');
    await flushPromises();

    expect(sent(requests, '/api/host/sprint/start')).toEqual([
      { tasks, confirmations: ['capacity-deviation'] },
    ]);
    expect(toasts.value.map((item) => item.message)).toEqual(['Sprint 3 started: 7 SP.']);
    expect(planner.emitted('close')).toHaveLength(1);
  });

  it('offers to finish a start that stopped half way, with the same tasks and planned points', async () => {
    const first = row(1, 3, { nextSprint: true });
    const second = row(2, 5);
    const interrupted = board({
      active: { number: 3, name: 'Sprint 3' },
      members: [{ ...first, planned: false }],
      candidates: [second],
      interrupted: {
        number: 3,
        name: 'Sprint 3',
        tasks: [
          { ref: 'acme/api#1', plannedSp: 3 },
          { ref: 'acme/api#2', plannedSp: 4 },
        ],
      },
    });
    let reads = 0;
    let starts = 0;
    const { planner, requests } = mountPlanner(
      board({ candidates: [first, second] }),
      (request) => {
        if (request.path === '/api/host/sprint' && reads++ > 0) return jsonResponse(interrupted);
        if (request.path === '/api/host/sprint/preview') {
          return jsonResponse({ ...PREVIEW, totalPlannedSp: 7, warnings: [] });
        }
        if (request.path !== '/api/host/sprint/start') return undefined;
        return starts++ === 0
          ? jsonResponse(
              {
                error: {
                  code: 'sprint-start-incomplete',
                  message: 'Sprint 3 was only partly started.',
                },
              },
              502,
            )
          : jsonResponse({ sprint: 3, totalPlannedSp: 7 }, 201);
      },
    );
    await flushPromises();
    await button(planner, 'Add acme/api#2 to the sprint').trigger('click');
    await planner.get('input[aria-label="Planned story points of acme/api#2"]').setValue('4');
    await vi.advanceTimersByTimeAsync(300);
    await flushPromises();
    await submit(planner).trigger('click');
    await flushPromises();

    expect(planner.emitted('close')).toBeUndefined();
    expect(planner.get('h2').text()).toBe('Finish starting Sprint 3');
    expect(refsIn(planner, 'sprint')).toEqual(['acme/api#1', 'acme/api#2']);
    expect(
      planner.get<HTMLInputElement>('input[aria-label="Planned story points of acme/api#2"]')
        .element.value,
    ).toBe('4');
    expect(submit(planner).text()).toBe('Finish starting Sprint 3');

    await vi.advanceTimersByTimeAsync(300);
    await flushPromises();
    const tasks = [
      { ref: 'acme/api#1', host: 'github.com', path: 'acme/api', number: 1, plannedSp: 3 },
      { ref: 'acme/api#2', host: 'github.com', path: 'acme/api', number: 2, plannedSp: 4 },
    ];
    expect(sent(requests, '/api/host/sprint/preview').at(-1)).toEqual({ tasks, resume: 3 });
    await submit(planner).trigger('click');
    await flushPromises();

    expect(sent(requests, '/api/host/sprint/start')).toEqual([
      { tasks, confirmations: [] },
      { tasks, confirmations: [], resume: 3 },
    ]);
    expect(toasts.value.map((item) => item.message)).toEqual(['Sprint 3 started: 7 SP.']);
    expect(planner.emitted('close')).toHaveLength(1);
  });

  it('asks again to accept the warnings after a planned value changes', async () => {
    const { planner, requests } = mountPlanner(
      board({ candidates: [row(1, 3, { nextSprint: true })] }),
      (request) =>
        request.path === '/api/host/sprint/preview'
          ? jsonResponse({
              ...PREVIEW,
              totalPlannedSp: 3,
              warnings: [{ code: 'capacity-deviation', message: 'Far from the capacity.' }],
            })
          : undefined,
    );
    await flushPromises();
    await vi.advanceTimersByTimeAsync(300);
    await flushPromises();
    const accept = () =>
      planner
        .findAll('label')
        .find((label) => label.text() === 'Start anyway')
        ?.get<HTMLInputElement>('input');
    await accept()?.setValue(true);
    expect(submit(planner).attributes('disabled')).toBeUndefined();

    await planner.get('input[aria-label="Planned story points of acme/api#1"]').setValue('8');
    await vi.advanceTimersByTimeAsync(300);
    await flushPromises();

    expect(sent(requests, '/api/host/sprint/preview')).toHaveLength(2);
    expect(accept()?.element.checked).toBe(false);
    expect(submit(planner).attributes('disabled')).toBeDefined();
  });

  it('keeps the answer to the latest preview when an older one arrives after it', async () => {
    let releaseFirst = () => {};
    let previews = 0;
    const { planner } = mountPlanner(
      board({ candidates: [row(1, 3, { nextSprint: true })] }),
      (request) => {
        if (request.path !== '/api/host/sprint/preview') return undefined;
        previews += 1;
        const warning = (message: string) =>
          JSON.stringify({
            ...PREVIEW,
            totalPlannedSp: 3,
            warnings: [{ code: 'capacity-deviation', message }],
          });
        if (previews > 1) return jsonResponse(JSON.parse(warning('Latest preview.')));
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            releaseFirst = () => {
              controller.enqueue(new TextEncoder().encode(warning('Older preview.')));
              controller.close();
            };
          },
        });
        return new Response(body, { headers: { 'content-type': 'application/json' } });
      },
    );
    await flushPromises();
    await vi.advanceTimersByTimeAsync(300);
    await flushPromises();
    await planner.get('input[aria-label="Planned story points of acme/api#1"]').setValue('5');
    await vi.advanceTimersByTimeAsync(300);
    await flushPromises();
    releaseFirst();
    await flushPromises();
    await vi.advanceTimersByTimeAsync(0);
    await flushPromises();

    expect(planner.text()).toContain('Latest preview.');
    expect(planner.text()).not.toContain('Older preview.');
  });

  it('offers to read the sprints again when KanbAI could not be read', async () => {
    let reads = 0;
    const { planner } = mountPlanner(board({ candidates: [row(1, 3)] }), (request) => {
      if (request.path !== '/api/host/sprint' || reads++ > 0) return undefined;
      return jsonResponse({ error: { code: 'kanbai-unreachable', message: 'No KanbAI.' } }, 502);
    });
    await flushPromises();

    expect(planner.text()).toContain('The sprints could not be read from KanbAI.');
    const retry = planner.findAll('button').find((button) => button.text() === 'Try again');
    await retry?.trigger('click');
    await flushPromises();

    expect(planner.get('h2').text()).toBe('Plan Sprint 3');
    expect(refsIn(planner, 'backlog')).toEqual(['acme/api#1']);
  });

  it('marks a negative planned value as invalid', async () => {
    const { planner } = mountPlanner(board({ candidates: [row(1, 3, { nextSprint: true })] }));
    await flushPromises();

    const input = planner.get('input[aria-label="Planned story points of acme/api#1"]');
    await input.setValue('-2');

    expect(input.attributes('aria-invalid')).toBe('true');
    expect(submit(planner).attributes('disabled')).toBeDefined();
  });

  it('starts nothing while a planned value is not a number', async () => {
    const { planner, requests } = mountPlanner(
      board({ candidates: [row(1, 3, { nextSprint: true })] }),
      (request) =>
        request.path === '/api/host/sprint/preview'
          ? jsonResponse({ ...PREVIEW, totalPlannedSp: 3, warnings: [] })
          : undefined,
    );
    await flushPromises();

    await planner.get('input[aria-label="Planned story points of acme/api#1"]').setValue('lots');
    await vi.advanceTimersByTimeAsync(300);
    await flushPromises();

    expect(sent(requests, '/api/host/sprint/preview')).toEqual([]);
    expect(submit(planner).attributes('disabled')).toBeDefined();
  });

  it('stages additions and removals of the running sprint, and applies them on Apply', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const inProgress = row(1, 3, { status: 'in-progress', planned: true });
    const done = row(2, 5, { status: 'done', planned: true });
    const added = row(3, 2, { planned: false });
    const candidate = row(4, 8);
    const { planner, requests } = mountPlanner(
      board({
        active: { number: 2, name: 'Sprint 2' },
        members: [inProgress, done, added],
        candidates: [candidate],
      }),
      (request) =>
        request.path === '/api/host/sprint/apply'
          ? jsonResponse({
              applied: [
                { ref: 'acme/api#1', change: 'remove' },
                { ref: 'acme/api#4', change: 'add' },
              ],
              refused: [],
            })
          : undefined,
    );
    await flushPromises();

    expect(planner.get('h2').text()).toBe('Sprint 2');
    expect(planner.get('[data-sprint-total]').text()).toBe('10');
    expect(planner.text()).toContain('8 · 2 SP');
    expect(planner.get('[data-capacity]').text()).toContain('7 SP');
    expect(
      button(planner, 'Take acme/api#2 out of the sprint').attributes('disabled'),
    ).toBeDefined();
    expect(submit(planner).attributes('disabled')).toBeDefined();

    await button(planner, 'Take acme/api#1 out of the sprint').trigger('click');
    await button(planner, 'Add acme/api#4 to the sprint').trigger('click');

    expect(refsIn(planner, 'sprint')).toEqual(['acme/api#2', 'acme/api#3', 'acme/api#4']);
    expect(refsIn(planner, 'backlog')).toEqual(['acme/api#1']);
    expect(planner.get('[data-plan-changes]').text()).toBe('1 to add · 1 to take out');
    expect(planner.get('[data-sprint-total]').text()).toBe('15');
    expect(sent(requests, '/api/host/sprint/apply')).toEqual([]);

    await submit(planner).trigger('click');
    await flushPromises();

    expect(confirm.mock.calls[0]?.[0]).toMatch(/^acme\/api#1 is in progress/);
    expect(sent(requests, '/api/host/sprint/apply')).toEqual([
      {
        sprint: 2,
        add: [{ ref: 'acme/api#4', host: 'github.com', path: 'acme/api', number: 4 }],
        remove: [{ ref: 'acme/api#1', host: 'github.com', path: 'acme/api', number: 1 }],
      },
    ]);
    expect(toasts.value.map((item) => item.message)).toEqual(['Sprint 2: 1 added, 1 taken out.']);
    expect(planner.emitted('close')).toHaveLength(1);
  });

  it('keeps the changes KanbAI refused staged, with its message', async () => {
    const read = board({
      active: { number: 2, name: 'Sprint 2' },
      members: [row(1, 3, { planned: true })],
      candidates: [row(4, 8)],
    });
    const { planner } = mountPlanner(read, (request) =>
      request.path === '/api/host/sprint/apply'
        ? jsonResponse({
            applied: [],
            refused: [
              { ref: 'acme/api#4', change: 'add', message: 'The task belongs to the team web.' },
            ],
          })
        : undefined,
    );
    await flushPromises();

    await button(planner, 'Add acme/api#4 to the sprint').trigger('click');
    await submit(planner).trigger('click');
    await flushPromises();

    expect(planner.emitted('close')).toBeUndefined();
    expect(refsIn(planner, 'sprint')).toEqual(['acme/api#1', 'acme/api#4']);
    expect(column(planner, 'sprint').text()).toContain('The task belongs to the team web.');
  });

  it('moves a task dragged onto the other column', async () => {
    const { planner } = mountPlanner(board({ candidates: [row(1, 3), row(2, 5)] }));
    await flushPromises();

    await planner.get('[data-plan-row="acme/api#2"]').trigger('dragstart', {
      dataTransfer: { setData: vi.fn(), effectAllowed: 'all' },
    });
    await column(planner, 'sprint').trigger('dragover', { dataTransfer: { dropEffect: 'none' } });
    expect(column(planner, 'sprint').classes()).toContain('bg-accent-soft');
    await column(planner, 'sprint').trigger('drop');

    expect(refsIn(planner, 'sprint')).toEqual(['acme/api#2']);
    expect(refsIn(planner, 'backlog')).toEqual(['acme/api#1']);
  });

  it('filters the backlog to the tasks estimated in this session', async () => {
    const estimated = row(2, 5);
    const { planner } = mountPlanner(board({ candidates: [row(1, 3), estimated] }), undefined, [
      estimated,
    ]);
    await flushPromises();

    const only = planner
      .findAll('label')
      .find((label) => label.text() === 'Estimated now')
      ?.get('input');
    await only?.setValue(true);

    expect(refsIn(planner, 'backlog')).toEqual(['acme/api#2']);
  });
});
