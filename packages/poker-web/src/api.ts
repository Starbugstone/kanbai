import type { ErrorBody } from '@kanbai/poker-server/protocol';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface Credentials {
  readonly player?: string | null;
  readonly host?: string | null;
}

export async function api<T = void>(
  method: 'GET' | 'POST',
  path: string,
  options: { body?: unknown; credentials?: Credentials } = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  if (options.credentials?.player) headers['x-poker-player'] = options.credentials.player;
  if (options.credentials?.host) headers['x-poker-host'] = options.credentials.host;

  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers,
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    });
  } catch {
    throw new ApiError(0, 'offline', 'The poker server does not answer.');
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as ErrorBody | null;
    throw new ApiError(
      response.status,
      body?.error.code ?? 'error',
      body?.error.message ?? `The server answered ${String(response.status)}.`,
    );
  }
  return (response.status === 204 ? undefined : await response.json()) as T;
}
