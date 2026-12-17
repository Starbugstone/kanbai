import {
  MAX_QUEUE_LENGTH,
  type RoomSnapshot,
  type TaskSummary,
} from '@kanbai/poker-server/protocol';
import { flushPromises, mount } from '@vue/test-utils';
import { ref } from 'vue';
import { afterEach, describe, expect, it } from 'vitest';
import { fakeHost, jsonResponse } from '../fakeHost.js';
import { provideRoom } from '../room.js';
import { testRoom } from '../testRoom.js';
import SidePanel from './SidePanel.vue';

const ROOM: RoomSnapshot = {
  open: true,
  name: 'Refinement',
  phase: 'voting',
  round: 4,
  autoReveal: true,
  task: null,
  players: [],
  decisions: [],
  decisionCount: 0,
  queueVersion: 0,
  timerEndsAt: null,
};

function task(number: number): TaskSummary {
  return {
    ref: `acme/api#${String(number)}`,
    host: 'github.com',
    path: 'acme/api',
    number,
    title: `Task ${String(number)}`,
    url: `https://github.com/acme/api/issues/${String(number)}`,
    type: 'feature',
    priority: 'normal',
    estimate: null,
    missingStoryPoints: true,
  };
}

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
    const task = {
      ref: 'acme/api#12',
      host: 'github.com',
      path: 'acme/api',
      number: 12,
      title: 'Export invoices',
      url: 'https://github.com/acme/api/issues/12',
      type: 'feature',
      priority: 'normal',
      estimate: 5,
      missingStoryPoints: false,
    };
    const { panel } = mountPanel({
      ...ROOM,
      decisions: [
        { task, points: 0, at: '2026-12-17T10:01:00Z' },
        { task, points: 0.5, at: '2026-12-17T10:00:00Z' },
      ],
      decisionCount: 2,
    });

    const done = panel.findAll('nav button').find((button) => button.text() === 'Done · 2');
    await done?.trigger('click');

    expect(panel.get('li a[target="_blank"]').text()).toContain('(new tab)');
    expect(panel.findAll('li a + span').map((badge) => badge.text())).toEqual(['0 SP', '½ SP']);
  });

  it('closes the backlog when the facilitation ends', async () => {
    const { panel, isHost } = mountPanel();
    await flushPromises();
    const backlog = panel.findAll('nav button').find((button) => button.text() === 'Backlog');
    await backlog?.trigger('click');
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
    const queued = Array.from({ length: MAX_QUEUE_LENGTH - 1 }, (_, i) => task(i + 1));
    const backlog = [task(1), task(MAX_QUEUE_LENGTH), task(MAX_QUEUE_LENGTH + 1)];
    const { panel, requests } = mountPanel(ROOM, { queue: queued, backlog });
    await flushPromises();

    expect(panel.findAll('nav button').map((button) => button.text())).toContain(
      `Queue · ${String(MAX_QUEUE_LENGTH - 1)}`,
    );
    await panel
      .findAll('nav button')
      .find((button) => button.text() === 'Backlog')
      ?.trigger('click');
    const queue = panel.findAll('button').find((button) => button.text() === 'Queue first 1');
    await queue?.trigger('click');
    await flushPromises();

    expect(requests).toContainEqual({
      method: 'POST',
      path: '/api/host/queue',
      body: { tasks: [task(MAX_QUEUE_LENGTH)] },
    });
  });

  it('tells a text filter that hides every task from a backlog with nothing left', async () => {
    const { panel } = mountPanel(ROOM, { backlog: [task(1)] });
    await flushPromises();
    await tabButton(panel, 'Backlog').trigger('click');

    expect(panel.findAll('li')).toHaveLength(1);
    await panel.get('input[placeholder="Filter"]').setValue('payments');

    expect(panel.findAll('li')).toHaveLength(0);
    expect(panel.text()).toContain('No task matches the filter.');
    expect(panel.text()).not.toContain('Nothing left to estimate here.');
  });

  it('counts "Without an estimate only" as a filter', async () => {
    const estimated = { ...task(2), estimate: 3, missingStoryPoints: false };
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
      { ...ROOM, task: task(1) },
      { queue: [task(2)], backlog: [task(1), task(2)] },
    );
    await flushPromises();
    await tabButton(panel, 'Backlog').trigger('click');

    expect(panel.text()).toContain('Nothing left to estimate here.');
    expect(panel.text()).not.toContain('No task matches the filter.');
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
