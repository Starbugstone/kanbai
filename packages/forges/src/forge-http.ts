import { ForgeError, PRODUCT_NAME, type ForgeErrorContext, type ForgeKind } from '@kanbai/core';
import type { z } from 'zod';

/*
 * What the GitHub and GitLab HTTP layers do the same way. Each forge keeps its own headers,
 * rate-limit detection, error mapping, pagination and messages.
 */

/** The subset of the global `fetch` the adapters use, so tests can replace it. */
export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

/** The forge and host an HTTP layer talks to, and how. */
export interface ForgeEndpoint {
  readonly forge: ForgeKind;
  readonly host: string;
  readonly fetch: FetchLike;
}

/** Oldest first: the order of comments and events on both forges. */
export const byCreation = (a: { createdAt: string }, b: { createdAt: string }): number =>
  Date.parse(a.createdAt) - Date.parse(b.createdAt);

/** Case-insensitive cache key for one issue of a repository (`owner/name#12`). */
export const issueKey = (path: string, number: number): string =>
  `${path.toLowerCase()}#${String(number)}`;

/** The context of a `ForgeError` about `endpoint`. */
export function forgeContext(
  endpoint: Pick<ForgeEndpoint, 'forge' | 'host'>,
  status: number | null,
  cause?: unknown,
): ForgeErrorContext {
  return {
    forge: endpoint.forge,
    host: endpoint.host,
    status,
    ...(cause === undefined ? {} : { cause }),
  };
}

export interface OneRequest {
  readonly url: string;
  readonly method: string;
  readonly token: string;
  readonly accept: string;
  /** Headers of the forge, sent after `Accept`, `Authorization` and `User-Agent`. */
  readonly headers?: Readonly<Record<string, string>>;
  /** A `FormData` is sent as is, any other body as JSON. */
  readonly body: unknown;
  /** Start of the message of a request that did not reach the forge (`Cannot reach <host>`). */
  readonly unreachable: string;
}

/**
 * Sends one request with the token, no retry. A fetch failure (network, DNS, TLS) is a
 * `ForgeError` without status; its message never contains the token.
 */
export async function sendOnce(endpoint: ForgeEndpoint, request: OneRequest): Promise<Response> {
  const headers: Record<string, string> = {
    Accept: request.accept,
    Authorization: `Bearer ${request.token}`,
    'User-Agent': PRODUCT_NAME,
    ...request.headers,
  };
  const { body } = request;
  // `fetch` writes the multipart Content-Type itself, with its boundary.
  const isForm = body instanceof FormData;
  if (body !== undefined && !isForm) headers['Content-Type'] = 'application/json';
  try {
    return await endpoint.fetch(request.url, {
      method: request.method,
      headers,
      ...(body === undefined ? {} : { body: isForm ? body : JSON.stringify(body) }),
    });
  } catch (error) {
    throw new ForgeError(
      `${request.unreachable}: ${error instanceof Error ? error.message : String(error)}.`,
      forgeContext(endpoint, null, error),
    );
  }
}

/**
 * `value` checked with `schema`. A mismatch is the error `invalid` makes, never a crash further
 * on: `detail` is the first issue and where it is (`Invalid input at items.0.id`).
 */
export function parseOr<T>(
  value: unknown,
  schema: z.ZodType<T>,
  invalid: (detail: string, error: z.ZodError) => Error,
): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    const issue = result.error.issues[0];
    const where = issue === undefined ? '' : ` at ${issue.path.join('.') || '(root)'}`;
    throw invalid(`${issue?.message ?? 'invalid'}${where}`, result.error);
  }
  return result.data;
}

/** The `data` of a GraphQL answer, null when it has none. */
export function graphqlData(json: unknown): unknown {
  return typeof json === 'object' && json !== null && 'data' in json ? json.data : null;
}
