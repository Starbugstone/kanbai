import {
  ForgeAuthError,
  ForgeError,
  ForgeNotFoundError,
  ForgePermissionError,
  ForgeRateLimitError,
  type ForgeErrorContext,
} from '@kanbai/core';
import { z } from 'zod';
import { loginCommand } from '../errors.js';
import {
  forgeContext,
  graphqlData,
  parseOr,
  sendOnce,
  type FetchLike,
  type ForgeEndpoint,
} from '../forge-http.js';
import {
  graphqlErrorSchema as anyGraphqlErrorSchema,
  type GraphqlAnswer,
  type GraphqlErrorEntry,
} from '../graphql-batch.js';
import {
  isIdempotentGraphql,
  isIdempotentMethod,
  withRetries,
  type RetryOptions,
} from '../retry.js';

const validationFailureSchema = z.object({
  errors: z.array(z.object({ field: z.string().optional() })),
});

/**
 * Whether GitHub refused the request with HTTP 422 because of `field` (a validation error whose
 * `errors` name it).
 */
export function isInvalidField(error: unknown, field: string): boolean {
  if (!(error instanceof ForgeError) || error.status !== 422) return false;
  const parsed = validationFailureSchema.safeParse(error.cause);
  return parsed.success && parsed.data.errors.some((entry) => entry.field === field);
}

/** REST API version KanbAI is written against. */
export const GITHUB_API_VERSION = '2022-11-28';

/** The media type of every GitHub REST request. */
export const GITHUB_REST_ACCEPT = 'application/vnd.github+json';

export interface GitHubHttpOptions {
  readonly host: string;
  readonly restBaseUrl: string;
  readonly graphqlUrl: string;
  readonly token: () => Promise<string>;
  readonly fetch: FetchLike;
  /** Retries of transient errors (rate limits, 502, 503). */
  readonly retry?: RetryOptions;
}

export interface RestRequest {
  readonly method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  /** Path below the REST base, starting with `/`, query string included. */
  readonly path: string;
  readonly body?: unknown;
}

/** A GraphQL error as GitHub returns it (`type` is `NOT_FOUND`, `RATE_LIMITED`…). */
const graphqlErrorSchema = anyGraphqlErrorSchema.omit({ extensions: true });

/** The `errors` of a GraphQL answer, when it has some. `data` is checked by the caller. */
const graphqlErrorsSchema = z.looseObject({
  errors: z.array(graphqlErrorSchema).optional(),
});

const NEXT_LINK = /<([^>]+)>\s*;\s*rel="next"/;

/** URL of the next page in a `Link` header, null on the last page. */
function nextPageUrl(link: string | null): string | null {
  if (link === null) return null;
  for (const part of link.split(',')) {
    const match = NEXT_LINK.exec(part);
    if (match?.[1] !== undefined) return match[1];
  }
  return null;
}

/**
 * HTTP access to one GitHub host: authentication headers, error mapping, `Link` pagination and
 * GraphQL. Error messages never contain the token.
 */
export class GitHubHttp {
  readonly #options: GitHubHttpOptions;
  readonly #endpoint: ForgeEndpoint;
  readonly #origin: string;

  constructor(options: GitHubHttpOptions) {
    this.#options = options;
    this.#endpoint = { forge: 'github', host: options.host, fetch: options.fetch };
    this.#origin = new URL(options.restBaseUrl).origin;
  }

  /** The error context of this host. */
  context(status: number | null, cause?: unknown): ForgeErrorContext {
    return forgeContext(this.#endpoint, status, cause);
  }

  /** A `ForgeNotFoundError` for this host. */
  notFound(message: string): ForgeNotFoundError {
    return new ForgeNotFoundError(message, this.context(404));
  }

  /** Sends a request, again while the answer is transient (see `withRetries`). */
  async #send(
    url: string,
    method: string,
    body: unknown,
    idempotent = isIdempotentMethod(method),
  ): Promise<Response> {
    return withRetries(
      () => this.#sendOnce(url, method, body),
      idempotent,
      ({ status, headers }) => ({
        rateLimited: isRateLimited(status, headers),
        retryAt: rateLimitReset(headers),
      }),
      this.#options.retry,
    );
  }

  /** Sends a request once; the token is read again for each attempt. */
  async #sendOnce(url: string, method: string, body: unknown): Promise<Response> {
    return sendOnce(this.#endpoint, {
      url,
      method,
      token: await this.#options.token(),
      accept: GITHUB_REST_ACCEPT,
      headers: { 'X-GitHub-Api-Version': GITHUB_API_VERSION },
      body,
      unreachable: `Cannot reach ${this.#options.host}`,
    });
  }

  async #readJson(response: Response): Promise<unknown> {
    const text = await response.text();
    if (text === '') return null;
    try {
      return JSON.parse(text) as unknown;
    } catch (error) {
      throw new ForgeError(
        `${this.#options.host} answered HTTP ${String(response.status)} with a body that is not JSON.`,
        this.context(response.status, error),
      );
    }
  }

  /** Maps a non-2xx response to the matching `ForgeError`. */
  #errorOf(response: Response, json: unknown, what: string): ForgeError {
    const { status, headers } = response;
    const host = this.#options.host;
    const forgeMessage =
      typeof json === 'object' && json !== null && 'message' in json
        ? String(json.message)
        : `HTTP ${String(status)}`;
    if (isRateLimited(status, headers) || (status === 403 && /rate limit/i.test(forgeMessage))) {
      return this.#rateLimitError(status, headers);
    }
    if (status === 401) {
      return new ForgeAuthError(
        `${host} refused the token (${forgeMessage}). Run: ${loginCommand('github', host)}`,
        this.context(status),
      );
    }
    if (status === 403) {
      return new ForgePermissionError(
        `${host} refused access to ${what} (${forgeMessage}): your account lacks the permission for this action. If it should have it, check that your token has the repo scope: gh auth refresh --hostname ${host} --scopes repo`,
        this.context(status),
      );
    }
    if (status === 404 || status === 410) {
      return new ForgeNotFoundError(`${what} not found on ${host}.`, this.context(status));
    }
    // The body is kept as the cause: a 422 names the refused fields in `errors`.
    return new ForgeError(
      `${host} refused the request on ${what}: HTTP ${String(status)} (${forgeMessage}).`,
      this.context(status, json ?? undefined),
    );
  }

  #rateLimitError(status: number, headers: Headers): ForgeRateLimitError {
    const resetAt = rateLimitReset(headers);
    return new ForgeRateLimitError(
      `The ${this.#options.host} rate limit is reached${resetAt === null ? '' : ` until ${resetAt}`}. Try again later.`,
      { ...this.context(status), resetAt },
    );
  }

  /**
   * Sends a REST request and returns the parsed body of a 2xx response. `what` names the target
   * in error messages (`Issue acme/api#12`).
   */
  async rest(request: RestRequest, what: string): Promise<unknown> {
    const url = `${this.#options.restBaseUrl}${request.path}`;
    const response = await this.#send(url, request.method ?? 'GET', request.body);
    const json = await this.#readJson(response);
    if (!response.ok) throw this.#errorOf(response, json, what);
    return json;
  }

  /** Like `rest`, with the body checked by `schema`. */
  async restParsed<T>(request: RestRequest, what: string, schema: z.ZodType<T>): Promise<T> {
    return this.parse(await this.rest(request, what), schema, what);
  }

  /** Every item of a paginated GET (`per_page=100`), following the `Link` header. */
  async restAll<T>(path: string, what: string, item: z.ZodType<T>): Promise<T[]> {
    const items: T[] = [];
    let url: string | null = `${this.#options.restBaseUrl}${path}`;
    while (url !== null) {
      const response = await this.#send(url, 'GET', undefined);
      const json = await this.#readJson(response);
      if (!response.ok) throw this.#errorOf(response, json, what);
      if (!Array.isArray(json)) {
        throw this.#invalid(what, 'expected a list');
      }
      for (const element of json) items.push(this.parse(element, item, what));
      url = nextPageUrl(response.headers.get('link'));
      // The token is only ever sent to the API host. Stopping there would return a partial list
      // as if it were complete, so the listing fails instead.
      if (url !== null && new URL(url).origin !== this.#origin) {
        throw new ForgeError(
          `${this.#options.host} pointed the next page of ${what} to another host (${new URL(url).origin}); KanbAI only sends the token to ${this.#origin}.`,
          this.context(response.status),
        );
      }
    }
    return items;
  }

  /**
   * Sends a GraphQL query and gives its answer, `data` not validated yet. An HTTP error or a reached
   * rate limit (`RATE_LIMITED`) is thrown; every other GraphQL error is left to the caller, with
   * its `path`, so that a batched query can tell which of its parts failed.
   */
  async graphqlAnswer(
    query: string,
    variables: Record<string, unknown>,
    what: string,
  ): Promise<GraphqlAnswer> {
    const response = await this.#send(
      this.#options.graphqlUrl,
      'POST',
      { query, variables },
      isIdempotentGraphql(query),
    );
    const json = await this.#readJson(response);
    if (!response.ok) throw this.#errorOf(response, json, what);
    const errors = this.parse(json, graphqlErrorsSchema, what).errors ?? [];
    if (errors.some((error) => error.type === 'RATE_LIMITED')) {
      throw this.#rateLimitError(response.status, response.headers);
    }
    return { data: graphqlData(json), errors };
  }

  /**
   * Runs a GraphQL query. GitHub answers HTTP 200 with `errors` for a missing repository or
   * issue (`NOT_FOUND`) and for a reached rate limit (`RATE_LIMITED`).
   */
  async graphql<T>(
    query: string,
    variables: Record<string, unknown>,
    what: string,
    schema: z.ZodType<T>,
  ): Promise<T> {
    const { data, errors } = await this.graphqlAnswer(query, variables, what);
    if (errors.some((error) => error.type === 'NOT_FOUND')) {
      throw new ForgeNotFoundError(
        `${what} not found on ${this.#options.host}.`,
        this.context(404),
      );
    }
    if (errors.length > 0) throw this.refused(what, errors);
    return this.parse(data, schema, what);
  }

  /** The error of a GraphQL query GitHub answered with `errors`. */
  refused(what: string, errors: readonly GraphqlErrorEntry[]): ForgeError {
    const messages = errors.map((error) => error.message ?? error.type ?? 'unknown error');
    return new ForgeError(
      `${this.#options.host} refused the GraphQL query on ${what}: ${messages.join('; ')}.`,
      this.context(200),
    );
  }

  #invalid(what: string, detail: string, cause?: unknown): ForgeError {
    return new ForgeError(
      `${this.#options.host} returned an unexpected response for ${what}: ${detail}.`,
      this.context(null, cause),
    );
  }

  /** Validates a forge response. A mismatch is a `ForgeError`, never a crash further on. */
  parse<T>(value: unknown, schema: z.ZodType<T>, what: string): T {
    return parseOr(value, schema, (detail, error) => this.#invalid(what, detail, error));
  }
}

/**
 * Whether an answer is a rate limit: a 429, or a 403 with these headers (a secondary limit, or
 * the primary one spent). Any other 403 is a refusal.
 */
function isRateLimited(status: number, headers: Headers): boolean {
  return (
    status === 429 ||
    (status === 403 && (headers.has('retry-after') || headers.get('x-ratelimit-remaining') === '0'))
  );
}

/**
 * Reset time of a rate limit, ISO 8601. `retry-after` (seconds from now) wins: GitHub sends it on
 * secondary limits, along with `x-ratelimit-*` headers that describe the primary hourly window.
 * `x-ratelimit-reset` (epoch seconds) counts only when the primary limit is spent
 * (`x-ratelimit-remaining: 0`). Null when neither applies.
 */
function rateLimitReset(headers: Headers): string | null {
  const retryAfter = Number(headers.get('retry-after') ?? Number.NaN);
  if (Number.isFinite(retryAfter) && retryAfter >= 0) {
    return new Date(Date.now() + retryAfter * 1000).toISOString();
  }
  const reset = Number(headers.get('x-ratelimit-reset') ?? Number.NaN);
  if (headers.get('x-ratelimit-remaining') === '0' && Number.isFinite(reset) && reset > 0) {
    return new Date(reset * 1000).toISOString();
  }
  return null;
}
