import type { InferResponseType } from 'hono/client';
import { z } from 'zod';
import type { ApiClient } from '../../api.js';
import type { BacklogItem } from '../backlog/backlog.js';
import { repoKey, repoRefSchema } from '../repositories/repositories.js';

/** `POST /api/sprints/preview`: the checks of a sprint start, nothing written. */
export type StartPreview = InferResponseType<ApiClient['api']['sprints']['preview']['$post'], 200>;
export type StartWarning = StartPreview['warnings'][number];

const startWarningSchema = z.discriminatedUnion('code', [
  z.object({
    code: z.literal('tasks-without-story-points'),
    tasks: z.array(z.object({ repo: repoRefSchema, number: z.number() })),
    message: z.string(),
  }),
  z.object({
    code: z.literal('capacity-deviation'),
    plannedSp: z.number(),
    averageSp: z.number(),
    deviation: z.number(),
    sprints: z.array(z.number()),
    message: z.string(),
  }),
]);

export const startWarningsSchema = z.array(startWarningSchema);

/**
 * `details.warnings` of a 409 `confirmation-required`: the warnings the start still needs
 * confirmed. Null when they cannot be read (an unknown code, a field missing), so that the error
 * message is shown instead.
 */
export function startWarningsOf(details: unknown): StartWarning[] | null {
  const parsed = z.object({ warnings: startWarningsSchema }).safeParse(details);
  return parsed.success ? parsed.data.warnings : null;
}

/** `GET /api/capacity`: Done SP of the last closed sprints. */
export type CapacityHistory = InferResponseType<ApiClient['api']['capacity']['$get'], 200>;
/** `POST /api/sprints`: what the start wrote in each repository. */
export type StartedSprint = InferResponseType<ApiClient['api']['sprints']['$post'], 201>;

/** The task body of the sprint routes: `{ repo: { host, path }, number }`. */
export function taskBody(item: {
  readonly repo: Pick<BacklogItem['repo'], 'host' | 'path'>;
  readonly number: number;
}) {
  return { repo: { host: item.repo.host, path: item.repo.path }, number: item.number };
}

/** Same task, whatever the case of the host and path. */
export function sameTask(
  a: { readonly repo: { readonly host: string; readonly path: string }; readonly number: number },
  b: { readonly repo: { readonly host: string; readonly path: string }; readonly number: number },
): boolean {
  return a.number === b.number && repoKey(a.repo) === repoKey(b.repo);
}
