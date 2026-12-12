import { MAX_QUEUED_AT_ONCE } from '@kanbai/poker-server/protocol';
import { describe, expect, it } from 'vitest';
import { tasksToQueue } from './queueing.js';

const tasks = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ ref: `acme/web#${String(index + 1)}` }));

describe('tasksToQueue', () => {
  it('queues only the selected tasks, without saying anything was cut', () => {
    const shown = tasks(6);
    const queued = tasksToQueue(shown, new Set(['acme/web#2', 'acme/web#5']));
    expect(queued.tasks.map((task) => task.ref)).toEqual(['acme/web#2', 'acme/web#5']);
    expect(queued.trimmed).toBe(false);
  });

  it('queues every shown task when nothing is selected', () => {
    const queued = tasksToQueue(tasks(6), new Set());
    expect(queued.tasks).toHaveLength(6);
    expect(queued.trimmed).toBe(false);
  });

  it('cuts to what the server takes at once and says so', () => {
    const queued = tasksToQueue(tasks(MAX_QUEUED_AT_ONCE + 5), new Set());
    expect(queued.tasks).toHaveLength(MAX_QUEUED_AT_ONCE);
    expect(queued.trimmed).toBe(true);
  });
});

it('keeps hidden selections and never falls back to unrelated visible tasks', () => {
  const all = tasks(4);
  const selected = new Set(['acme/web#1']);
  expect(tasksToQueue(all.slice(1), selected, all).tasks).toEqual(all.slice(0, 1));
  expect(tasksToQueue(all.slice(1), selected).tasks).toEqual([]);
  expect(tasksToQueue(all, new Set(), all, 1).tasks).toEqual(all.slice(0, 1));
});
