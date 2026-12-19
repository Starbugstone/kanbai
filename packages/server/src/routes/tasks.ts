import {
  successBody,
  unwrap,
  type CreateTaskRequest,
  type TaskRef,
  type TaskWritten,
} from '@kanbai/core';
import { Hono } from 'hono';
import { z } from 'zod';
import type { Services } from '@kanbai/forges';
import { validate } from '../validation.js';
import { followedRepo, repoHostPath, TASK, taskParam } from './shared.js';

type TaskParam = z.output<typeof taskParam>;

/** Body of a task creation, `POST /api/tasks` and `POST /api/sprints/active/tasks/new`. */
export const createBody = z.strictObject({
  repo: repoHostPath,
  title: z.string(),
  type: z.string(),
  /**
   * `critical`, `high`, `normal` or `low`. Default `normal`. The service refuses another value
   * with `invalid-priority`.
   */
  priority: z.string().exactOptional(),
  description: z.string().exactOptional(),
  /** Optional: without criteria, the issue gets no Definition of Done section. */
  definitionOfDone: z.array(z.string()).exactOptional(),
  storyPoints: z.number().exactOptional(),
  /** Team key of the repository's `.kanbai.yaml`. Default: the user's team when declared there. */
  team: z.string().exactOptional(),
  /** Login of the single assignee. Default: nobody. */
  assignee: z.string().exactOptional(),
});

/** The service request of a creation body, on the followed repository it names. */
export async function createRequest(
  services: Services,
  { repo, definitionOfDone, ...body }: z.output<typeof createBody>,
): Promise<CreateTaskRequest> {
  return {
    repo: await followedRepo(services, repo.host, repo.path),
    ...body,
    definitionOfDone: definitionOfDone ?? [],
  };
}

const contentBody = z.strictObject({
  title: z.string().exactOptional(),
  description: z.string().exactOptional(),
  definitionOfDone: z.array(z.string()).exactOptional(),
  /** The content the edit started from: a field changed on the forge since then is refused. */
  base: z
    .strictObject({
      title: z.string().exactOptional(),
      description: z.string().exactOptional(),
      definitionOfDone: z.string().nullable().exactOptional(),
    })
    .exactOptional(),
});

const typeBody = z.strictObject({ type: z.string() });
const teamBody = z.strictObject({ team: z.string() });
const priorityBody = z.strictObject({ priority: z.string() });
const storyPointsBody = z.strictObject({ storyPoints: z.number().nullable() });
const startBody = z.strictObject({
  takeOver: z.boolean().exactOptional(),
  keepAssignee: z.boolean().exactOptional(),
});
const assignBody = z.strictObject({ login: z.string().nullable() });
const reasonBody = z.strictObject({ reason: z.string() });
const commentBody = z.strictObject({ body: z.string() });

/** Body of every write: the task as read back after it, and the warnings of that read. */
function written(result: TaskWritten) {
  return { task: result.task, warnings: result.warnings };
}

/** `/api/tasks`: task detail, creation, edits and workflow actions. */
export function taskRoutes(services: Services) {
  const { taskReads, taskWrites, taskWorkflow } = services;

  const taskRef = async (param: TaskParam): Promise<TaskRef> => ({
    repo: await followedRepo(services, param.host, param.path),
    number: param.number,
  });

  return (
    new Hono()
      .post('/', validate('json', createBody), async (c) => {
        const request = await createRequest(services, c.req.valid('json'));
        return c.json(written(unwrap(await taskWrites.createTask(request))), 201);
      })
      .get(
        TASK,
        validate('param', taskParam),
        validate('query', z.strictObject({ includeTypes: z.enum(['true', 'false']).optional() })),
        async (c) => {
          const ref = await taskRef(c.req.valid('param'));
          const { task, warnings } = unwrap(await taskReads.getTask(ref));
          if (c.req.valid('query').includeTypes === 'true') {
            const rules = await services.repositories.getRules(ref.repo);
            return c.json({
              task,
              warnings,
              types: rules.ok ? Object.keys(rules.rules.types) : [],
            });
          }
          return c.json({ task, warnings });
        },
      )
      // Reads the task from the forge again, past the repository's read cache.
      .post(`${TASK}/refresh`, validate('param', taskParam), async (c) => {
        const ref = await taskRef(c.req.valid('param'));
        taskReads.invalidate(ref.repo);
        const { task, warnings } = unwrap(await taskReads.getTask(ref));
        return c.json({ task, warnings });
      })
      // The active sprint, and whether the task is in it: work starts on the tasks of that sprint.
      .get(`${TASK}/sprint`, validate('param', taskParam), async (c) => {
        const ref = await taskRef(c.req.valid('param'));
        return c.json(successBody(await services.sprints.taskSprint(ref)));
      })
      .get(`${TASK}/assignees`, validate('param', taskParam), async (c) => {
        const ref = await taskRef(c.req.valid('param'));
        const { users } = unwrap(await taskWorkflow.listAssignableUsers(ref.repo));
        return c.json({ users });
      })
      .patch(TASK, validate('param', taskParam), validate('json', contentBody), async (c) => {
        const ref = await taskRef(c.req.valid('param'));
        return c.json(written(unwrap(await taskWrites.updateContent(ref, c.req.valid('json')))));
      })
      .put(`${TASK}/type`, validate('param', taskParam), validate('json', typeBody), async (c) => {
        const ref = await taskRef(c.req.valid('param'));
        const { type } = c.req.valid('json');
        return c.json(written(unwrap(await taskWrites.setType(ref, type))));
      })
      .put(`${TASK}/team`, validate('param', taskParam), validate('json', teamBody), async (c) => {
        const ref = await taskRef(c.req.valid('param'));
        const { team } = c.req.valid('json');
        return c.json(written(unwrap(await taskWrites.setTeam(ref, team))));
      })
      .put(
        `${TASK}/priority`,
        validate('param', taskParam),
        validate('json', priorityBody),
        async (c) => {
          const ref = await taskRef(c.req.valid('param'));
          const { priority } = c.req.valid('json');
          return c.json(written(unwrap(await taskWrites.setPriority(ref, priority))));
        },
      )
      .put(
        `${TASK}/story-points`,
        validate('param', taskParam),
        validate('json', storyPointsBody),
        async (c) => {
          const ref = await taskRef(c.req.valid('param'));
          const { storyPoints } = c.req.valid('json');
          return c.json(written(unwrap(await taskWrites.setStoryPoints(ref, storyPoints))));
        },
      )
      // Workflow actions.
      .post(
        `${TASK}/start`,
        validate('param', taskParam),
        validate('json', startBody),
        async (c) => {
          const ref = await taskRef(c.req.valid('param'));
          const options = c.req.valid('json');
          return c.json(written(unwrap(await taskWorkflow.start(ref, options))));
        },
      )
      .post(`${TASK}/pause`, validate('param', taskParam), async (c) => {
        const ref = await taskRef(c.req.valid('param'));
        return c.json(written(unwrap(await taskWorkflow.pause(ref))));
      })
      .post(`${TASK}/resume`, validate('param', taskParam), async (c) => {
        const ref = await taskRef(c.req.valid('param'));
        return c.json(written(unwrap(await taskWorkflow.resume(ref))));
      })
      .post(`${TASK}/todo`, validate('param', taskParam), async (c) => {
        const ref = await taskRef(c.req.valid('param'));
        return c.json(written(unwrap(await taskWorkflow.moveToTodo(ref))));
      })
      .post(`${TASK}/done`, validate('param', taskParam), async (c) => {
        const ref = await taskRef(c.req.valid('param'));
        return c.json(written(unwrap(await taskWorkflow.markDone(ref))));
      })
      .post(`${TASK}/reopen`, validate('param', taskParam), async (c) => {
        const ref = await taskRef(c.req.valid('param'));
        return c.json(written(unwrap(await taskWorkflow.reopen(ref))));
      })
      .post(
        `${TASK}/assign`,
        validate('param', taskParam),
        validate('json', assignBody),
        async (c) => {
          const ref = await taskRef(c.req.valid('param'));
          const { login } = c.req.valid('json');
          return c.json(written(unwrap(await taskWorkflow.assign(ref, login))));
        },
      )
      .post(
        `${TASK}/block`,
        validate('param', taskParam),
        validate('json', reasonBody),
        async (c) => {
          const ref = await taskRef(c.req.valid('param'));
          const { reason } = c.req.valid('json');
          return c.json(written(unwrap(await taskWorkflow.block(ref, reason))));
        },
      )
      .post(`${TASK}/unblock`, validate('param', taskParam), async (c) => {
        const ref = await taskRef(c.req.valid('param'));
        return c.json(written(unwrap(await taskWorkflow.unblock(ref))));
      })
      .post(
        `${TASK}/abandon`,
        validate('param', taskParam),
        validate('json', reasonBody),
        async (c) => {
          const ref = await taskRef(c.req.valid('param'));
          const { reason } = c.req.valid('json');
          return c.json(written(unwrap(await taskWorkflow.abandon(ref, reason))));
        },
      )
      .post(
        `${TASK}/comments`,
        validate('param', taskParam),
        validate('json', commentBody),
        async (c) => {
          const ref = await taskRef(c.req.valid('param'));
          const { body } = c.req.valid('json');
          return c.json(written(unwrap(await taskWorkflow.comment(ref, body))), 201);
        },
      )
  );
}
