import type { PokerAppType } from '@kanbai/poker-server';
import { POKER_REQUEST_HEADER, type ErrorBody } from '@kanbai/poker-server/protocol';
import { hc } from 'hono/client';
import { z } from 'zod';

export type PokerClient = ReturnType<typeof hc<PokerAppType>>;

export type HostApi = PokerClient['api']['host'];

export function createPokerClient(baseUrl: string = location.origin): PokerClient {
  return hc<PokerAppType>(baseUrl, { headers: { [POKER_REQUEST_HEADER]: '1' } });
}

const errorBodySchema = z.object({
  error: z.object({ code: z.string(), message: z.string() }),
}) satisfies z.ZodType<ErrorBody>;

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface Answer {
  readonly ok: boolean;
  readonly status: number;
  json(): Promise<unknown>;
}

export type Success<R> = Exclude<R, { json(): Promise<ErrorBody> }>;

function succeeded<R extends Answer>(response: R): response is Success<R> {
  return response.ok;
}

export async function send<R extends Answer>(request: Promise<R>): Promise<Success<R>> {
  let response: R;
  try {
    response = await request;
  } catch {
    throw new ApiError(0, 'offline', 'The poker server does not answer.');
  }
  if (succeeded(response)) return response;
  const body = errorBodySchema.safeParse(await response.json().catch(() => null));
  throw body.success
    ? new ApiError(response.status, body.data.error.code, body.data.error.message)
    : new ApiError(response.status, 'error', `The server answered ${String(response.status)}.`);
}
