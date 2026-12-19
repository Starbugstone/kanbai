import type { ApiClient } from '../../api.js';
import type { ApiResponse } from '../../composables/useApi.js';
import { createWriteQueue, useOptimisticField } from '../../composables/useOptimisticField.js';
import { taskEndpoint, taskParam, type Priority, type TaskBody, type TaskDetail } from './task.js';

/** Sends one write of a task: the caller shows its answer or its refusal, then rethrows it. */
export type TaskWrite = (
  request: (api: ApiClient) => Promise<ApiResponse<TaskBody>>,
) => Promise<void>;

/**
 * The priority, the type and the story points of a task, edited in place: each shows its new
 * value at once and is written meanwhile through `write` (`useOptimisticField`). The three share
 * `queue`, returned so that the other fields of the task write in the same one.
 */
export function useTaskFieldWrites(
  task: () => Pick<TaskDetail, 'repo' | 'number' | 'priority' | 'type' | 'estimate'>,
  write: TaskWrite,
) {
  const queue = createWriteQueue();
  const priority = useOptimisticField(
    () => task().priority,
    (value: Priority) =>
      write((api) =>
        taskEndpoint(api).priority.$put({ param: taskParam(task()), json: { priority: value } }),
      ),
    { queue },
  );

  const type = useOptimisticField(
    () => task().type,
    (value: string | null) =>
      write((api) =>
        taskEndpoint(api).type.$put({ param: taskParam(task()), json: { type: value ?? '' } }),
      ),
    { queue },
  );

  const storyPoints = useOptimisticField(
    () => task().estimate,
    (value: number | null) =>
      write((api) =>
        taskEndpoint(api)['story-points'].$put({
          param: taskParam(task()),
          json: { storyPoints: value },
        }),
      ),
    { queue },
  );

  return { priority, type, storyPoints, queue };
}
