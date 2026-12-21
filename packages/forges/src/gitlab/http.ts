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

/** A GraphQL error as GitLab returns it: a message, and the path of the field that failed. */
const graphqlErrorSchema = anyGraphqlErrorSchema.omit({ type: true });

const graphqlErrorsSchema = z.looseObject({
  errors: z.array(graphqlErrorSchema).optional(),
});

export interface GitLabHttpOptions {
  readonly host: string;
  /** REST API base, without a trailing slash (`https://gitlab.com/api/v4`). */
  readonly baseUrl: string;
  /** GraphQL endpoint (`https://gitlab.com/api/graphql`). */
  readonly graphqlUrl: string;
  readonly token: () => Promise<string>;
  readonly fetch: FetchLike;
  /** Retries of transient errors (rate limits, 502, 503). */
  readonly retry?: RetryOptions;
}

export type Query = Readonly<Record<string, string | number | undefined>>;

/** Items per page: the GitLab maximum. */
const PER_PAGE = 100;

/** Talks to the GitLab REST API: authentication, JSON, pagination and error mapping. */
export class GitLabHttp {
  readonly #options: GitLabHttpOptions;
  readonly #endpoint: ForgeEndpoint;

  constructor(options: GitLabHttpOptions) {
    this.#options = options;
    this.#endpoint = { forge: 'gitlab', host: options.host, fetch: options.fetch };
  }

  /** A JSON request, its response checked with `schema`. */
  async json<T>(
    method: 'GET' | 'POST' | 'PUT',
    path: string,
    schema: z.ZodType<T>,
    options: { query?: Query; body?: unknown } = {},
  ): Promise<T> {
    const response = await this.#send(method, path, options.query, options.body);
    return this.#parse(response, schema, path);
  }

  /** A `multipart/form-data` POST (a file upload), its JSON response checked with `schema`. */
  async form<T>(path: string, form: FormData, schema: z.ZodType<T>): Promise<T> {
    const response = await this.#send('POST', path, undefined, form);
    return this.#parse(response, schema, path);
  }

  /** The raw text of a GET response, null on 404. */
  async textOrNull(path: string, query?: Query): Promise<string | null> {
    try {
      const response = await this.#send('GET', path, query, undefined);
      return await response.text();
    } catch (error) {
      if (error instanceof ForgeNotFoundError) return null;
      throw error;
    }
  }

  /** Every item of a paginated GET, following `x-next-page`. */
  async all<T>(path: string, schema: z.ZodType<T>, query: Query = {}): Promise<T[]> {
    const items: T[] = [];
    let page: string | undefined = '1';
    while (page !== undefined) {
      const response = await this.#send(
        'GET',
        path,
        { ...query, per_page: PER_PAGE, page },
        undefined,
      );
      items.push(...(await this.#parse(response, schema.array(), path)));
      const next = response.headers.get('x-next-page')?.trim();
      page = next === undefined || next === '' ? undefined : next;
    }
    return items;
  }

  /**
   * Sends a GraphQL query to `/api/graphql` (GitLab Free), with the token, retries and error
   * mapping of REST requests, and gives its answer, `data` not validated yet. An HTTP error is
   * thrown; GraphQL `errors` are left to the caller, with their `path`.
   */
  async graphqlAnswer(query: string, variables: Record<string, unknown>): Promise<GraphqlAnswer> {
    const path = '/api/graphql';
    const response = await this.#request(
      this.#options.graphqlUrl,
      'POST',
      path,
      { query, variables },
      isIdempotentGraphql(query),
    );
    const json = await this.#readJson(response, path);
    const parsed = graphqlErrorsSchema.safeParse(json);
    if (!parsed.success) {
      throw new ForgeError(
        `GitLab at ${this.#options.host} returned unexpected GraphQL errors.`,
        this.context(response.status, parsed.error),
      );
    }
    return { data: graphqlData(json), errors: parsed.data.errors ?? [] };
  }

  /** The error of a GraphQL query GitLab answered with `errors`. */
  refused(errors: readonly GraphqlErrorEntry[]): ForgeError {
    const messages = errors.map((error) => error.message ?? 'unknown error');
    return new ForgeError(
      `GitLab at ${this.#options.host} refused the GraphQL query: ${messages.join('; ')}.`,
      this.context(200),
    );
  }

  /** Validates a GraphQL answer. A mismatch is a `ForgeError`, never a crash further on. */
  parseGraphql<T>(value: unknown, schema: z.ZodType<T>, what: string): T {
    return parseOr(
      value,
      schema,
      (detail, error) =>
        new ForgeError(
          `GitLab at ${this.#options.host} returned an unexpected GraphQL response for ${what}: ${detail}.`,
          this.context(200, error),
        ),
    );
  }

  context(status: number | null, cause?: unknown): ForgeErrorContext {
    return forgeContext(this.#endpoint, status, cause);
  }

  /** A `ForgeNotFoundError` for this host. */
  notFound(message: string): ForgeNotFoundError {
    return new ForgeNotFoundError(message, this.context(404));
  }

  async #send(
    method: string,
    path: string,
    query: Query | undefined,
    body: unknown,
  ): Promise<Response> {
    const url = new URL(`${this.#options.baseUrl}${path}`);
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    return this.#request(url.toString(), method, path, body, isIdempotentMethod(method));
  }

  /**
   * Sends one request with the token, again while the answer is transient (see `withRetries`), and
   * throws the matching `ForgeError` for an HTTP error. `path` names the target in error messages.
   * A `FormData` body is sent as is, any other body as JSON.
   */
  async #request(
    url: string,
    method: string,
    path: string,
    body: unknown,
    idempotent: boolean,
  ): Promise<Response> {
    // The token is read once: every attempt sends the same one.
    const token = await this.#options.token();
    const response = await withRetries(
      () =>
        sendOnce(this.#endpoint, {
          url,
          method,
          token,
          accept: 'application/json',
          body,
          unreachable: `Could not reach GitLab at ${this.#options.host}`,
        }),
      idempotent,
      ({ status, headers }) => ({ rateLimited: status === 429, retryAt: rateLimitReset(headers) }),
      this.#options.retry,
    );
    if (!response.ok) throw await this.#error(response, method, path);
    return response;
  }

  /** The JSON body of `response`, a `ForgeError` when it is not JSON. */
  async #readJson(response: Response, path: string): Promise<unknown> {
    try {
      return await response.json();
    } catch (error) {
      throw new ForgeError(
        `GitLab at ${this.#options.host} returned invalid JSON for ${path}.`,
        this.context(response.status, error),
      );
    }
  }

  async #parse<T>(response: Response, schema: z.ZodType<T>, path: string): Promise<T> {
    return parseOr(
      await this.#readJson(response, path),
      schema,
      (detail, error) =>
        new ForgeError(
          `GitLab at ${this.#options.host} returned an unexpected response for ${path}: ${detail}.`,
          this.context(response.status, error),
        ),
    );
  }

  async #error(response: Response, method: string, path: string): Promise<ForgeError> {
    const { status } = response;
    const host = this.#options.host;
    const detail = await errorDetail(response);
    const suffix = detail === '' ? '' : ` GitLab said: ${detail}`;
    if (status === 429) {
      const resetAt = rateLimitReset(response.headers);
      return new ForgeRateLimitError(
        `GitLab rate limit reached on ${host}${resetAt === null ? '' : `, it resets at ${resetAt}`}.`,
        { ...this.context(status), resetAt },
      );
    }
    if (status === 401) {
      return new ForgeAuthError(
        `GitLab at ${host} refused the token (HTTP 401). Run: ${loginCommand('gitlab', host)}`,
        this.context(status),
      );
    }
    if (status === 403) {
      return new ForgePermissionError(
        `GitLab at ${host} refused ${method} ${path} (HTTP 403): your account lacks the permission for this action, or the token lacks the api scope.${suffix}`,
        this.context(status),
      );
    }
    if (status === 404) {
      return new ForgeNotFoundError(
        `Not found on GitLab at ${host}: ${path}.`,
        this.context(status),
      );
    }
    return new ForgeError(
      `GitLab at ${host} answered HTTP ${String(status)} to ${method} ${path}.${suffix}`,
      this.context(status),
    );
  }
}

/** `message` or `error` of a GitLab error body, flattened to one line. Empty when absent. */
async function errorDetail(response: Response): Promise<string> {
  let text: string;
  try {
    text = await response.text();
  } catch {
    return '';
  }
  try {
    const body: unknown = JSON.parse(text);
    if (typeof body !== 'object' || body === null) return '';
    const value =
      ('message' in body ? body.message : undefined) ?? ('error' in body ? body.error : undefined);
    if (value === undefined) return '';
    return (typeof value === 'string' ? value : JSON.stringify(value)).slice(0, 300);
  } catch {
    return '';
  }
}

/**
 * Reset time of the rate limit: `RateLimit-Reset` (Unix seconds), else `Retry-After` (seconds
 * from now). Null when GitLab sent neither.
 */
function rateLimitReset(headers: Headers, now: number = Date.now()): string | null {
  const reset = Number(headers.get('ratelimit-reset') ?? Number.NaN);
  if (Number.isFinite(reset) && reset > 0) return new Date(reset * 1000).toISOString();
  const retryAfter = Number(headers.get('retry-after') ?? Number.NaN);
  if (Number.isFinite(retryAfter) && retryAfter >= 0) {
    return new Date(now + retryAfter * 1000).toISOString();
  }
  return null;
}
