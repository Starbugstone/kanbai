import { Hono } from 'hono';
import { z } from 'zod';
import { unwrap } from '@kanbai/core';
import type { Services } from '@kanbai/forges';
import { validate } from '../validation.js';

/**
 * A team key of the `teams` of a `.kanbai.yaml`, or one found in the sprints of repositories
 * without `teams`; a blank key or null removes the team.
 */
const teamBody = z.strictObject({ team: z.string().nullable() });

/**
 * `/api/team`: the team of the user, whose tasks and sprints the screens show, and the teams found
 * in the sprints of repositories without `teams`.
 */
export function teamRoutes(services: Services) {
  return new Hono()
    .get('/', async (c) => c.json({ team: await services.repositories.getUserTeam() }))
    .get('/sprint-teams', async (c) => c.json(await services.sprints.sprintTeams()))
    .put('/', validate('json', teamBody), async (c) => {
      const { team } = unwrap(await services.repositories.setUserTeam(c.req.valid('json').team));
      return c.json({ team });
    });
}
