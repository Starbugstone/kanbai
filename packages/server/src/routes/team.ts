import { Hono } from 'hono';
import { z } from 'zod';
import { unwrap } from '@kanbai/core';
import type { Services } from '@kanbai/forges';
import { validate } from '../validation.js';

/** A team key of `.kanbai.yaml`; a blank key or null removes the team. */
const teamBody = z.strictObject({ team: z.string().nullable() });

/** `/api/team`: the team of the user, whose tasks and sprints the screens show. */
export function teamRoutes(services: Services) {
  return new Hono()
    .get('/', async (c) => c.json({ team: await services.repositories.getUserTeam() }))
    .put('/', validate('json', teamBody), async (c) => {
      const { team } = unwrap(await services.repositories.setUserTeam(c.req.valid('json').team));
      return c.json({ team });
    });
}
