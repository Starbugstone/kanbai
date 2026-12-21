import {
  MAX_QUEUE_LENGTH,
  type RoomSnapshot,
  type TaskSummary,
} from '@kanbai/poker-server/protocol';
import { flushPromises, mount } from '@vue/test-utils';
import { ref } from 'vue';
import { afterEach, describe, expect, it } from 'vitest';
import { fakeHost, jsonResponse } from '../fakeHost.js';
import { clockTime } from '../interactions.js';
import { provideRoom } from '../room.js';
import { testRoom, testSnapshot, testTask } from '../testRoom.js';
import SidePanel from './SidePanel.vue';

const ROOM = testSnapshot({ round: 4, autoReveal: true });

function mountPanel(
  snapshot: RoomSnapshot = ROOM,
  options: { queue?: TaskSummary[]; backlog?: TaskSummary[] } = {},
) {
  const isHost = ref(true);
  const { host, requests } = fakeHost((request) =>
    request.path === '/api/host/tasks' ? jsonResponse({ tasks: options.backlog ?? [] }) : undefined,
  );
  const room = testRoom({
    snapshot: ref(snapshot),
    queue: ref(options.queue ?? []),
    details: ref(null),
    isHost,
    host,
    copyTeamLink: () => Promise.resolve(),
  });
  const panel = mount(SidePanel, {
    attachTo: document.body,
    global: { plugins: [{ install: (app) => provideRoom(app, room) }] },
  });
  return { panel, isHost, requests };
}

function tabButton(panel: ReturnType<typeof mountPanel>['panel'], label: string) {
  const button = panel.findAll('nav button').find((item) => item.text() === label);
  if (button === undefined) throw new Error(`No ${label} tab.`);
  return button;
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('SidePanel', () => {
  it('shows each saved estimate to the right of its issue in Done', async () => {
    const task = testTask(12, { estimate: 5, missingStoryPoints: false });
    const { panel } = mountPanel({
      ...ROOM,
      decisions: [
        { task, points: 0, at: '2026-12-17T10:01:00Z' },
        { task, points: 0.5, at: '2026-12-17T10:00:00Z' },
      ],
      decisionCount: 2,
    });

    await tabButton(panel, 'Done · 2').trigger('click');

    expect(panel.get('li a[target="_blank"]').text()).toContain('(new tab)');
    expect(panel.findAll('li a + span').map((badge) => badge.text())).toEqual(['0 SP', '½ SP']);
  });

  it('closes the backlog when the facilitation ends', async () => {
    const { panel, isHost } = mountPanel();
    await flushPromises();
    await tabButton(panel, 'Backlog').trigger('click');
    await flushPromises();
    expect(panel.find('input[placeholder="Filter"]').exists()).toBe(true);

    isHost.value = false;
    await flushPromises();

    expect(panel.findAll('nav button').map((button) => button.text())).not.toContain('Backlog');
    expect(panel.find('input[placeholder="Filter"]').exists()).toBe(false);
  });

  it('sends the round with Skip task', async () => {
    const { panel, requests } = mountPanel();
    await flushPromises();

    await panel
      .findAll('button')
      .find((button) => button.text() === 'Skip task')
      ?.trigger('click');
    await flushPromises();

    expect(requests).toContainEqual({ method: 'POST', path: '/api/host/next', body: { round: 4 } });
  });

  it('queues only what the facilitator queue still has room for', async () => {
    const queued = Array.from({ length: MAX_QUEUE_LENGTH - 1 }, (_, i) => testTask(i + 1));
    const backlog = [testTask(1), testTask(MAX_QUEUE_LENGTH), testTask(MAX_QUEUE_LENGTH + 1)];
    const { panel, requests } = mountPanel(ROOM, { queue: queued, backlog });
    await flushPromises();

    expect(panel.findAll('nav button').map((button) => button.text())).toContain(
      `Queue · ${String(MAX_QUEUE_LENGTH - 1)}`,
    );
    await tabButton(panel, 'Backlog').trigger('click');
    const queue = panel.findAll('button').find((button) => button.text() === 'Queue first 1');
    await queue?.trigger('click');
    await flushPromises();

    expect(requests).toContainEqual({
      method: 'POST',
      path: '/api/host/queue',
      body: { tasks: [testTask(MAX_QUEUE_LENGTH)] },
    });
  });

  it('tells a text filter that hides every task from a backlog with nothing left', async () => {
    const { panel } = mountPanel(ROOM, { backlog: [testTask(1)] });
    await flushPromises();
    await tabButton(panel, 'Backlog').trigger('click');

    expect(panel.findAll('li')).toHaveLength(1);
    await panel.get('input[placeholder="Filter"]').setValue('payments');

    expect(panel.findAll('li')).toHaveLength(0);
    expect(panel.text()).toContain('No task matches the filter.');
    expect(panel.text()).not.toContain('Nothing left to estimate here.');
  });

  it('counts "Without an estimate only" as a filter', async () => {
    const estimated = testTask(2, { estimate: 3, missingStoryPoints: false });
    const { panel } = mountPanel(ROOM, { backlog: [estimated] });
    await flushPromises();
    await tabButton(panel, 'Backlog').trigger('click');

    expect(panel.text()).toContain('No task matches the filter.');
    const unestimatedOnly = panel
      .findAll('label')
      .find((label) => label.text() === 'Without an estimate only')
      ?.get('input');
    await unestimatedOnly?.setValue(false);

    expect(panel.findAll('li')).toHaveLength(1);
  });

  it('says nothing is left to estimate when the whole backlog is queued or on the table', async () => {
    const { panel } = mountPanel(
      { ...ROOM, task: testTask(1) },
      { queue: [testTask(2)], backlog: [testTask(1), testTask(2)] },
    );
    await flushPromises();
    await tabButton(panel, 'Backlog').trigger('click');

    expect(panel.text()).toContain('Nothing left to estimate here.');
    expect(panel.text()).not.toContain('No task matches the filter.');
  });

  it('shows the priority of each backlog task', async () => {
    const backlog = [
      testTask(1, { priority: 'low' }),
      testTask(2, { priority: 'critical' }),
      testTask(3, { priority: 'high' }),
    ];
    const { panel } = mountPanel(ROOM, { backlog });
    await flushPromises();
    await tabButton(panel, 'Backlog').trigger('click');
    const listed = () =>
      panel.findAll('li').map((item) =>
        item
          .findAll('.font-mono > span')
          .map((part) => part.text())
          .join(' '),
      );

    expect(listed()).toEqual(['acme/api#1 low', 'acme/api#2 critical', 'acme/api#3 high']);
  });

  it('asks the room to sort the queue by priority', async () => {
    const { panel, requests } = mountPanel(ROOM, { queue: [testTask(1), testTask(2)] });
    await flushPromises();
    await tabButton(panel, 'Queue · 2').trigger('click');

    await panel
      .findAll('button')
      .find((button) => button.text() === 'Sort by priority')
      ?.trigger('click');
    await flushPromises();

    expect(requests).toContainEqual({
      method: 'POST',
      path: '/api/host/queue/sort',
      body: undefined,
    });
  });

  it('turns emotes and throws off, pauses them or turns them back on', async () => {
    const { panel, requests } = mountPanel();
    await flushPromises();
    const select = panel.get('select');

    for (const choice of ['off', '15', 'on']) await select.setValue(choice);
    await flushPromises();

    expect(
      requests.filter((request) => request.path === '/api/host/interactions').map((r) => r.body),
    ).toEqual([{ on: false }, { on: false, minutes: 15 }, { on: true }]);
  });

  it('shows when paused emotes and throws come back', async () => {
    const backAt = '2026-12-21T10:15:00Z';
    const { panel } = mountPanel({ ...ROOM, interactions: false, interactionsBackAt: backAt });
    await flushPromises();

    const select = panel.get('select');
    expect((select.element as HTMLSelectElement).value).toBe('paused');
    expect(select.find('option:checked').text()).toBe(`Off until ${clockTime(backAt)}`);
  });

  it('marks the open tab as pressed', async () => {
    const { panel } = mountPanel();
    await flushPromises();
    const pressed = () =>
      panel
        .findAll('nav button')
        .filter((button) => button.attributes('aria-pressed') === 'true')
        .map((button) => button.text());

    expect(pressed()).toEqual(['Issue']);
    await tabButton(panel, 'Scores').trigger('click');
    expect(pressed()).toEqual(['Scores']);
  });
});
