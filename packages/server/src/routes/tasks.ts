import type { CreateTaskRequest, Priority, TaskRef, TaskWritten } from '@kanbai/core';
import { Hono } from 'hono';
import { z } from 'zod';
import type { Services } from '@kanbai/forges';
import { validate } from '../validation.js';
import { followedRepo, successBody, TASK, taskParam, unwrap } from './shared.js';

type TaskParam = z.output<typeof taskParam>;

/** Body of a task creation, `POST /api/tasks` and `POST /api/sprints/active/tasks/new`. */
export const createBody = z.strictObject({
  repo: z.strictObject({ host: z.string().min(1), path: z.string().min(1) }),
  title: z.string(),
  type: z.string(),
  /** `critical`, `high`, `normal` or `low`. Default `normal`. */
  priority: z.string().optional(),
  description: z.string().optional(),
  /** Optional: without criteria, the issue gets no Definition of Done section. */
  definitionOfDone: z.array(z.string()).optional(),
  storyPoints: z.number().optional(),
  /** Team key of the repository's `.kanbai.yaml`. Default: the user's team when declared there. */
  team: z.string().optional(),
  /** Login of the single assignee. Default: nobody. */
  assignee: z.string().optional(),
});

/** The service request of a creation body, on the followed repository it names. */
export async function createRequest(
  services: Services,
  body: z.output<typeof createBody>,
): Promise<CreateTaskRequest> {
  return {
    repo: await followedRepo(services, body.repo.host, body.repo.path),
    title: body.title,
    type: body.type,
    definitionOfDone: body.definitionOfDone ?? [],
    // The service refuses a value outside `PRIORITIES` with `invalid-priority`.
    ...(body.priority === undefined ? {} : { priority: body.priority as Priority }),
    ...(body.description === undefined ? {} : { description: body.description }),
    ...(body.storyPoints === undefined ? {} : { storyPoints: body.storyPoints }),
    ...(body.team === undefined ? {} : { team: body.team }),
    ...(body.assignee === undefined ? {} : { assignee: body.assignee }),
  };
}

const contentBody = z.strictObject({
  title: z.string().optional(),
  description: z.string().optional(),
  definitionOfDone: z.array(z.string()).optional(),
  /** The content the edit started from: a field changed on the forge since then is refused. */
  base: z
    .strictObject({
      title: z.string().optional(),
      description: z.string().optional(),
      definitionOfDone: z.string().nullable().optional(),
    })
    .optional(),
});

const typeBody = z.strictObject({ type: z.string() });
const teamBody = z.strictObject({ team: z.string() });
const priorityBody = z.strictObject({ priority: z.string() });
const storyPointsBody = z.strictObject({ storyPoints: z.number().nullable() });
const startBody = z.strictObject({
  takeOver: z.boolean().optional(),
  keepAssignee: z.boolean().optional(),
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
        const result = await taskWrites.createTask(request);
        return c.json(written(unwrap(result)), 201);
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
        const body = c.req.valid('json');
        const result = await taskWrites.updateContent(ref, {
          ...(body.title === undefined ? {} : { title: body.title }),
          ...(body.description === undefined ? {} : { description: body.description }),
          ...(body.definitionOfDone === undefined
            ? {}
            : { definitionOfDone: body.definitionOfDone }),
          ...(body.base === undefined
            ? {}
            : {
                base: {
                  ...(body.base.title === undefined ? {} : { title: body.base.title }),
                  ...(body.base.description === undefined
                    ? {}
                    : { description: body.base.description }),
                  ...(body.base.definitionOfDone === undefined
                    ? {}
                    : { definitionOfDone: body.base.definitionOfDone }),
                },
              }),
        });
        return c.json(written(unwrap(result)));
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
          // The service refuses a value outside `PRIORITIES` with `invalid-priority`.
          return c.json(written(unwrap(await taskWrites.setPriority(ref, priority as Priority))));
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
          const { takeOver, keepAssignee } = c.req.valid('json');
          const options = {
            ...(takeOver === undefined ? {} : { takeOver }),
            ...(keepAssignee === undefined ? {} : { keepAssignee }),
          };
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
