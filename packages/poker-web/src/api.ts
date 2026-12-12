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

export async function api<T = void>(
  method: 'GET' | 'POST',
  path: string,
  options: { body?: unknown } = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  if (method === 'POST') headers['x-poker-request'] = '1';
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
