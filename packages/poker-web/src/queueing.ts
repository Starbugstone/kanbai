import { MAX_QUEUE_LENGTH } from '@kanbai/poker-server/protocol';

export function tasksToQueue<Task extends { readonly ref: string }>(
  shown: readonly Task[],
  selected: ReadonlySet<string>,
  eligible: readonly Task[] = shown,
  freeSlots = MAX_QUEUE_LENGTH,
): { tasks: Task[]; trimmed: boolean; full: boolean } {
  const source = selected.size ? eligible.filter((task) => selected.has(task.ref)) : shown;
  const tasks = source.slice(0, Math.max(0, freeSlots));
  return { tasks, full: freeSlots <= 0, trimmed: tasks.length < source.length };
}
