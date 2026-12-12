import { MAX_QUEUED_AT_ONCE } from '@kanbai/poker-server/protocol';

/**
 * The tasks "Queue" sends: the selected ones, or every shown one when nothing is selected, cut to
 * what the server takes at once. `trimmed` says the cut dropped some.
 */
export function tasksToQueue<Task extends { readonly ref: string }>(
  shown: readonly Task[],
  selected: ReadonlySet<string>,
  eligible: readonly Task[] = shown,
  capacity = MAX_QUEUED_AT_ONCE,
): { tasks: Task[]; trimmed: boolean; full: boolean } {
  const source = selected.size ? eligible.filter((task) => selected.has(task.ref)) : shown;
  const tasks = source.slice(0, Math.max(0, capacity));
  return { tasks, full: capacity <= 0, trimmed: tasks.length < source.length };
}
