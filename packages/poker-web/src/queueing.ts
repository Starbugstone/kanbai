import { MAX_QUEUED_AT_ONCE } from '@kanbai/poker-server/protocol';

/**
 * The tasks "Queue" sends: the selected ones, or every shown one when nothing is selected, cut to
 * what the server takes at once. `trimmed` says the cut dropped some.
 */
export function tasksToQueue<Task extends { readonly ref: string }>(
  shown: readonly Task[],
  selected: ReadonlySet<string>,
): { tasks: Task[]; trimmed: boolean } {
  const chosen = shown.filter((task) => selected.has(task.ref));
  const source = chosen.length > 0 ? chosen : shown;
  const tasks = source.slice(0, MAX_QUEUED_AT_ONCE);
  return { tasks, trimmed: tasks.length < source.length };
}
