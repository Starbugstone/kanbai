import {
  REPORT_EXPORT_COLUMNS,
  SPRINT_START_WARNING_CODES,
  STATUSES,
  activeSprintOf,
  formatReportForConfluence,
  repoName,
  successBody,
  type MeetingReportFilters,
  type SprintCloseRequest,
  type SprintsWithTotalsResult,
  type TaskRef,
} from '@kanbai/core';
import { Hono } from 'hono';
import { z } from 'zod';
import type { Services } from '@kanbai/forges';
import { validate } from '../validation.js';
import { taskFilterShape, taskFilters } from './backlog.js';
import {
  filterRepos,
  followedRepo,
  optionalBooleanFlag,
  orNone,
  positiveNumberParam,
  repoHostPath,
} from './shared.js';
import { createBody, createRequest } from './tasks.js';

/** A sprint in a URL: its number, a positive integer. */
const SPRINT = '/:number{[1-9][0-9]*}';

const sprintParam = z.strictObject({ number: positiveNumberParam('sprint') });

const sprintNumber = z.number().int().positive();
const taskBody = { repo: repoHostPath, number: z.number().int().positive() };

const startBody = z.strictObject({
  selections: z.array(z.strictObject({ ...taskBody, plannedSp: z.number().nullable() })),
  /** Continue a start that stopped half way (`sprint-start-incomplete`). */
  resume: sprintNumber.exactOptional(),
});

const confirmedStartBody = startBody.extend({
  /** Codes of the preview warnings the user confirmed. */
  confirmations: z.array(z.enum(SPRINT_START_WARNING_CODES)).exactOptional(),
});

const taskRefBody = z.strictObject(taskBody);

const closeBody = z.strictObject({
  entries: z.array(
    z.strictObject({
      ...taskBody,
      doneSp: z.number().nullable(),
      remainingSp: z.number().nullable(),
      comment: z.string().nullable().exactOptional(),
    }),
  ),
  /** Hours spent on tasks, replacing the hours tracked (a pause forgotten). */
  hours: z.array(z.strictObject({ ...taskBody, hours: z.number() })).exactOptional(),
  /** The sprint the entries were made for. Refused with `sprint-mismatch` when another is active. */
  sprint: sprintNumber.exactOptional(),
  acceptCorruptedRecords: z.literal(true).exactOptional(),
});

const activeQuery = z.strictObject(taskFilterShape);

/** `?totals=true` adds the story points totals of each sprint, read from its meeting report. */
const listQuery = z.strictObject({ totals: optionalBooleanFlag });

/** An empty `type` or `assignee` stands for "none": `?assignee=` keeps the unassigned tasks. */
const reportQuery = z.strictObject({
  repo: z.string().min(1).optional(),
  type: orNone.optional(),
  assignee: orNone.optional(),
  status: z.enum(STATUSES).optional(),
});

/** The report filters, and the column the exported rows are sorted on (`order=desc` to reverse). */
const exportQuery = reportQuery.extend({
  sort: z.enum(REPORT_EXPORT_COLUMNS).optional(),
  order: z.enum(['asc', 'desc']).optional(),
});

/**
 * `/api/sprints`: sprints, the start, the addition, removal and closing of the active sprint, the
 * next sprint queue, reports.
 */
export function sprintRoutes(services: Services) {
  const { sprints } = services;

  const taskRef = async (task: z.output<typeof taskRefBody>): Promise<TaskRef> => ({
    repo: await followedRepo(services, task.repo.host, task.repo.path),
    number: task.number,
  });

  /** A body item naming a task, with its `repo` and `number` replaced by the task's ref. */
  const withRef = async <Item extends z.output<typeof taskRefBody>>({
    repo,
    number,
    ...rest
  }: Item) => ({ ref: await taskRef({ repo, number }), ...rest });

  const closeRequest = async ({
    entries,
    hours,
    ...rest
  }: z.output<typeof closeBody>): Promise<SprintCloseRequest> => ({
    entries: await Promise.all(entries.map(withRef)),
    ...(hours === undefined ? {} : { hours: await Promise.all(hours.map(withRef)) }),
    ...rest,
  });

  return new Hono()
    .get('/', validate('query', listQuery), async (c) => {
      let read: SprintsWithTotalsResult;
      if (c.req.valid('query').totals) {
        read = await sprints.listSprintsWithTotals();
      } else {
        const list = await sprints.listSprints();
        read = { ...list, sprints: list.sprints.map((sprint) => ({ ...sprint, totals: null })) };
      }
      return c.json({
        sprints: read.sprints,
        activeSprint: activeSprintOf(read.sprints)?.number ?? null,
        warnings: read.warnings,
        repoWarnings: read.repoWarnings,
      });
    })
    .get('/active', validate('query', activeQuery), async (c) => {
      const filters = await taskFilters(services, c.req.valid('query'));
      return c.json(successBody(await sprints.sprintBoard(undefined, filters)));
    })
    .post('/preview', validate('json', startBody), async (c) => {
      const body = c.req.valid('json');
      const selections = await Promise.all(body.selections.map(withRef));
      return c.json(await sprints.previewStart({ ...body, selections }));
    })
    .post('/', validate('json', confirmedStartBody), async (c) => {
      const body = c.req.valid('json');
      const selections = await Promise.all(body.selections.map(withRef));
      return c.json(successBody(await sprints.start({ ...body, selections })), 201);
    })
    .post('/active/tasks', validate('json', taskRefBody), async (c) => {
      const ref = await taskRef(c.req.valid('json'));
      return c.json(successBody(await sprints.addToActiveSprint(ref)));
    })
    .delete('/active/tasks', validate('json', taskRefBody), async (c) => {
      const ref = await taskRef(c.req.valid('json'));
      return c.json(successBody(await sprints.removeFromActiveSprint(ref)));
    })
    .post('/next/tasks', validate('json', taskRefBody), async (c) => {
      const ref = await taskRef(c.req.valid('json'));
      return c.json(successBody(await sprints.addToNextSprint(ref)));
    })
    .delete('/next/tasks', validate('json', taskRefBody), async (c) => {
      const ref = await taskRef(c.req.valid('json'));
      return c.json(successBody(await sprints.removeFromNextSprint(ref)));
    })
    .post('/active/tasks/new', validate('json', createBody), async (c) => {
      const request = await createRequest(services, c.req.valid('json'));
      return c.json(successBody(await sprints.createInActiveSprint(request)), 201);
    })
    .get('/active/closing', async (c) => {
      return c.json(successBody(await sprints.prepareClosing()));
    })
    .post('/active/closing/validate', validate('json', closeBody), async (c) => {
      const request = await closeRequest(c.req.valid('json'));
      return c.json(successBody(await sprints.validateClosing(request)));
    })
    .post('/active/close', validate('json', closeBody), async (c) => {
      const request = await closeRequest(c.req.valid('json'));
      return c.json(successBody(await sprints.close(request)));
    })
    .get(`${SPRINT}/time`, validate('param', sprintParam), async (c) => {
      const { number } = c.req.valid('param');
      return c.json(successBody(await sprints.timeReport(number)));
    })
    .get(`${SPRINT}/consistency`, validate('param', sprintParam), async (c) => {
      const { number } = c.req.valid('param');
      return c.json(successBody(await sprints.checkConsistency(number)));
    })
    .get(
      `${SPRINT}/report`,
      validate('param', sprintParam),
      validate('query', reportQuery),
      async (c) => {
        const { number } = c.req.valid('param');
        const filters = await reportFilters(services, c.req.valid('query'));
        return c.json(successBody(await sprints.meetingReport(number, filters)));
      },
    )
    .get(
      `${SPRINT}/report/confluence`,
      validate('param', sprintParam),
      validate('query', exportQuery),
      async (c) => {
        const { number } = c.req.valid('param');
        const query = c.req.valid('query');
        const filters = await reportFilters(services, query);
        const report = successBody(await sprints.meetingReport(number, filters));
        const config = await services.config.read();
        const html = formatReportForConfluence(report.rows, {
          nameOf: (repo) => repoName(config, repo),
          ...(query.sort === undefined
            ? {}
            : { sort: { column: query.sort, descending: query.order === 'desc' } }),
        });
        return c.json({ sprint: report.sprint, team: report.team, html });
      },
    );
}

/** The meeting report filters of a report query. */
async function reportFilters(
  services: Services,
  query: z.output<typeof reportQuery>,
): Promise<MeetingReportFilters> {
  const [repo] = await filterRepos(services, query.repo === undefined ? [] : [query.repo]);
  return {
    ...(repo === undefined ? {} : { repo }),
    ...(query.type === undefined ? {} : { type: query.type }),
    ...(query.assignee === undefined ? {} : { assignee: query.assignee }),
    ...(query.status === undefined ? {} : { statusAtEnd: query.status }),
  };
}

/** `/api/capacity`: Done SP of the last closed sprints, planned and Not planned apart. */
export function capacityRoutes(services: Services) {
  return new Hono().get('/', async (c) => c.json(await services.sprints.capacityHistory()));
}
