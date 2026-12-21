/*
 * A mocked `fetch` that answers with a function of the request, for tests whose answers depend on
 * what was asked (the repositories of a batched GraphQL query). It never touches the network.
 */

import { selectAnswer } from './select-answer.js';

export interface RoutedRequest {
  readonly method: string;
  readonly url: URL;
  /** The JSON body, undefined when there is none. */
  readonly body: unknown;
  /** For a GraphQL request: its query, operation name and variables. */
  readonly query: string;
  readonly operation: string;
  readonly variables: Readonly<Record<string, unknown>>;
}

/**
 * What a route answers: a `Response`, a JSON body sent with HTTP 200, or nothing (HTTP 501). The
 * `data` of a GraphQL answer is cut down to what the query selects (`selectAnswer`), as a forge
 * answers: a field the query does not ask is not in the answer, whatever the route gives.
 */
export type RouteAnswer = Response | object | undefined;

export function routeFetch(route: (request: RoutedRequest) => RouteAnswer | Promise<RouteAnswer>) {
  const requests: RoutedRequest[] = [];
  const fetch = async (input: string, init: RequestInit): Promise<Response> => {
    const body: unknown = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    const graphql =
      typeof body === 'object' && body !== null
        ? (body as { query?: unknown; variables?: unknown })
        : {};
    const query = typeof graphql.query === 'string' ? graphql.query : '';
    const request: RoutedRequest = {
      method: init.method ?? 'GET',
      url: new URL(input),
      body,
      query,
      operation: /^\s*query\s+(\w+)/.exec(query)?.[1] ?? '',
      variables:
        typeof graphql.variables === 'object' && graphql.variables !== null
          ? (graphql.variables as Record<string, unknown>)
          : {},
    };
    requests.push(request);
    const answer = await route(request);
    if (answer instanceof Response) return answer;
    if (answer === undefined) {
      return Response.json({ message: `No route for ${request.method} ${input}` }, { status: 501 });
    }
    if (query !== '' && 'data' in answer) {
      const { data } = answer;
      return Response.json({ ...answer, data: selectAnswer(query, request.variables, data) });
    }
    return Response.json(answer);
  };
  return { fetch, requests };
}

/** A page of a GraphQL connection, with the cursor of its end when given. */
export const page = <T>(nodes: readonly T[], hasNextPage = false, endCursor?: string) => ({
  pageInfo: endCursor === undefined ? { hasNextPage } : { hasNextPage, endCursor },
  nodes,
});

/** The aliases of a batched query (`a0`, `a1`…) with the value of their variable `prefix<i>`. */
export function aliasesOf(
  request: RoutedRequest,
  prefix: string,
): { alias: string; value: unknown; index: number }[] {
  const aliases: { alias: string; value: unknown; index: number }[] = [];
  for (let index = 0; `${prefix}${String(index)}` in request.variables; index += 1) {
    aliases.push({
      alias: `a${String(index)}`,
      value: request.variables[`${prefix}${String(index)}`],
      index,
    });
  }
  return aliases;
}
