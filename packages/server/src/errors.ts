import { describeError, redactSecrets } from '@kanbai/forges';
import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';

/** Body of every error response: `{ error: { code, message, details } }`. */
export interface ErrorBody {
  readonly error: {
    /** Stable, kebab-case. Business refusals keep the code of the service. */
    readonly code: string;
    /** English, actionable, shown as is to the user. Never contains a token. */
    readonly message: string;
    readonly details: unknown;
  };
}

/** An error response: the HTTP status, the body and extra headers. */
export interface ErrorResponse {
  readonly status: ContentfulStatusCode;
  readonly body: ErrorBody;
  readonly headers?: Readonly<Record<string, string>>;
}

/**
 * Refusals answered with 422: the request cannot be carried out as written (a forge kind missing
 * or wrong, a repository that does not exist or cannot be followed, a field the service refused).
 */
const UNPROCESSABLE_REFUSALS: ReadonlySet<string> = new Set([
  'invalid-host',
  'forge-required',
  'forge-mismatch',
  'repo-not-found',
  'missing-rules',
  'invalid-rules',
  'invalid-repo-url',
  'invalid-title',
  'unknown-type',
  'unknown-team',
  'invalid-team',
  'dod-required',
  'invalid-story-points',
  'invalid-priority',
  'invalid-assignee',
  'reason-required',
  'empty-comment',
  'conflicting-start-options',
  'empty-selection',
  'invalid-selection',
  'task-unavailable',
  'missing-story-points',
  'invalid-entries',
  'invalid-hours',
  'ambiguous-repo',
  'invalid-repo',
  'uploads-unsupported',
  'invalid-file',
  'file-too-large',
]);

/** Refusals answered with 404: the task or sprint named in the URL does not exist. */
const NOT_FOUND_REFUSALS: ReadonlySet<string> = new Set(['task-not-found', 'sprint-not-found']);

/**
 * Status of a business refusal: 404 or 422 for the codes above, 409 for every other one (the
 * request conflicts with the current state: not followed, already blocked, assigned to someone
 * else).
 */
function refusalStatus(code: string): 404 | 409 | 422 {
  if (NOT_FOUND_REFUSALS.has(code)) return 404;
  return UNPROCESSABLE_REFUSALS.has(code) ? 422 : 409;
}

/** One problem of a request that failed validation. */
export interface RequestIssue {
  /** Where: `json.title`, `query.priority.0`, `param.number`. */
  readonly path: string;
  readonly message: string;
}

/** A request whose params, query or body do not match the route schema. Answered with 400. */
export class RequestValidationError extends Error {
  override readonly name = 'RequestValidationError';
  readonly issues: readonly RequestIssue[];

  constructor(issues: readonly RequestIssue[]) {
    super(
      `Invalid request: ${issues.map((issue) => `${issue.path}: ${issue.message}`).join('; ')}.`,
    );
    this.issues = issues;
  }
}

/** Message of an unexpected error. The detail goes to the server log only. */
export const INTERNAL_ERROR_MESSAGE = 'Unexpected server error. The server log has the details.';

/**
 * Maps an error to its response. `log` receives the detail of unexpected errors (500), with
 * anything that looks like a token redacted.
 */
export function errorResponse(error: unknown, log: (message: string) => void): ErrorResponse {
  if (error instanceof RequestValidationError) {
    return {
      status: 400,
      body: errorBody('invalid-request', error.message, { issues: error.issues }),
    };
  }
  if (error instanceof HTTPException) {
    return {
      status: error.status,
      body: errorBody('bad-request', error.message || 'Bad request.', null),
    };
  }
  const described = describeError(error);
  if (described === null) {
    log(`Unexpected error: ${redactSecrets(describe(error))}`);
    return { status: 500, body: errorBody('internal-error', INTERNAL_ERROR_MESSAGE, null) };
  }
  const { code, message, details } = described;
  const body = errorBody(code, message, details);
  if (code === 'forge-rate-limit') {
    const retryAfter = secondsUntil(resetAt(details));
    return {
      status: 429,
      body,
      ...(retryAfter === null ? {} : { headers: { 'Retry-After': String(retryAfter) } }),
    };
  }
  return { status: statusOf(described.category, code), body };
}

/** Status of a known error other than a rate limit. */
function statusOf(category: 'refusal' | 'forge' | 'config', code: string): ContentfulStatusCode {
  if (category === 'refusal') return refusalStatus(code);
  if (category === 'config') return 500;
  if (code === 'forge-auth') return 401;
  if (code === 'forge-forbidden') return 403;
  if (code === 'forge-not-found') return 404;
  // Forge errors, and sprint starts or closings that stopped half way.
  return 502;
}

function resetAt(details: unknown): string | null {
  if (typeof details !== 'object' || details === null || !('resetAt' in details)) return null;
  return typeof details.resetAt === 'string' ? details.resetAt : null;
}

export function errorBody(code: string, message: string, details: unknown = null): ErrorBody {
  return { error: { code, message, details } };
}

function secondsUntil(time: string | null): number | null {
  if (time === null) return null;
  const ms = Date.parse(time) - Date.now();
  return Number.isNaN(ms) ? null : Math.max(0, Math.ceil(ms / 1000));
}

function describe(error: unknown): string {
  if (error instanceof Error) {
    return error.stack ?? `${error.name}: ${error.message}`;
  }
  return String(error);
}
