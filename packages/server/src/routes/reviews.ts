import { Hono } from 'hono';
import { z } from 'zod';
import type { Services } from '@kanbai/forges';
import { validate } from '../validation.js';
import { optionalBooleanFlag } from './shared.js';

const reviewsQuery = z.strictObject({
  hideApproved: optionalBooleanFlag,
});

/**
 * `/api/reviews`: open pull/merge requests of every followed repository the user has not
 * approved, drafts and the user's own left out, oldest first.
 */
export function reviewRoutes(services: Services) {
  return new Hono().get('/', validate('query', reviewsQuery), async (c) => {
    const { hideApproved } = c.req.valid('query');
    const { items, warnings } = await services.reviews.listPendingReviews({ hideApproved });
    return c.json({ items, warnings });
  });
}
