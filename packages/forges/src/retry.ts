/**
 * Retries of transient forge errors, shared by the GitHub and GitLab adapters.
 *
 * A rate limit answer (429, or GitHub's 403 secondary limit) means the forge refused the request
 * before acting on it, so it is retried whatever the method. A 502 or 503 may come after the
 * forge acted, so it is retried only for idempotent requests (GET, PUT, DELETE, GraphQL queries):
 * replaying a POST could create a second comment.
 */

/** How the adapters retry. Every field has a default; tests replace `sleep`. */
export interface RetryOptions {
  /** Total attempts, the first one included. Default 3. */
  readonly attempts?: number;
  /** Wait before the first retry when the forge gives no time, doubled at each retry. Default 1 s. */
  readonly baseDelayMs?: number;
  /**
   * Longest wait KanbAI accepts before a retry. A forge asking for more (a primary rate limit
   * spent for the hour) gets no retry: the error goes to the user at once. Default 60 s.
   */
  readonly maxDelayMs?: number;
  /** Waits `ms` milliseconds. Default: a timer. */
  readonly sleep?: (ms: number) => Promise<void>;
}

const DEFAULTS = {
  attempts: 3,
  baseDelayMs: 1000,
  maxDelayMs: 60_000,
  sleep: (ms: number) =>
    new Promise<void>((resolve) => {
      setTimeout(resolve, ms);
    }),
} as const;

/** Statuses retried for idempotent requests only. */
const UNAVAILABLE = new Set([502, 503]);

/** Methods whose replay leaves the forge as one call would. */
const IDEMPOTENT_METHODS = new Set(['GET', 'HEAD', 'PUT', 'DELETE']);

export function isIdempotentMethod(method: string): boolean {
  return IDEMPOTENT_METHODS.has(method.toUpperCase());
}

/** A GraphQL query reads only, so it is as safe to send again as a GET; a mutation is not. */
export function isIdempotentGraphql(query: string): boolean {
  return !/^\s*mutation\b/.test(query);
}

/** What the adapter says about one failed answer. */
export interface TransientCheck {
  /** The answer is a rate limit: the forge did not act on the request. */
  readonly rateLimited: boolean;
  /** When the forge says the request may be sent again (ISO 8601), null when it does not say. */
  readonly retryAt: string | null;
}

/**
 * Sends a request with `send` and sends it again while the answer is transient, waiting between
 * attempts. Returns the last answer, retried or not: the caller maps it to an error as usual.
 * `check` is called on non-2xx answers only.
 */
export async function withRetries(
  send: () => Promise<Response>,
  idempotent: boolean,
  check: (response: Response) => TransientCheck,
  options: RetryOptions = {},
): Promise<Response> {
  const attempts = options.attempts ?? DEFAULTS.attempts;
  const baseDelayMs = options.baseDelayMs ?? DEFAULTS.baseDelayMs;
  const maxDelayMs = options.maxDelayMs ?? DEFAULTS.maxDelayMs;
  const sleep = options.sleep ?? DEFAULTS.sleep;
  for (let attempt = 1; ; attempt++) {
    const response = await send();
    if (response.ok || attempt >= attempts) return response;
    const { rateLimited, retryAt } = check(response);
    if (!rateLimited && !(idempotent && UNAVAILABLE.has(response.status))) return response;
    const asked = retryAt === null ? Number.NaN : Date.parse(retryAt) - Date.now();
    const delay = asked > 0 ? asked : baseDelayMs * 2 ** (attempt - 1);
    if (delay > maxDelayMs) return response;
    // Free the connection of the answer that is dropped.
    await response.body?.cancel().catch(() => undefined);
    await sleep(delay);
  }
}
