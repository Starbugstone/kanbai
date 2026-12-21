import {
  ForgeAuthError,
  ForgeError,
  ForgeRateLimitError,
  isPlainObject,
  type RepoBatchItem,
} from '@kanbai/core';
import { z } from 'zod';

/**
 * One entry of the `errors` of a GraphQL answer, with what either forge gives. Each adapter reads
 * its own part: GitHub a `type` (`NOT_FOUND`, `RATE_LIMITED`…), GitLab `extensions`.
 */
export const graphqlErrorSchema = z.looseObject({
  type: z.string().optional(),
  message: z.string().optional(),
  path: z.array(z.union([z.string(), z.number()])).optional(),
  /** `code` names the kind of error on GitLab (`undefinedField` for a field the host lacks). */
  extensions: z.looseObject({ code: z.string().optional() }).optional(),
});
export type GraphqlErrorEntry = z.output<typeof graphqlErrorSchema>;

/** A page of a connection: `hasNextPage` tells that the list goes on, to read over REST. */
export const page = <T extends z.ZodType>(node: T) =>
  z.object({
    pageInfo: z.object({ hasNextPage: z.boolean() }),
    nodes: z.array(node),
  });

/** A page of a connection read on by cursor (`endCursor`) when it has a next page. */
export const cursorPage = <T extends z.ZodType>(node: T) =>
  z.object({
    pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullish() }),
    nodes: z.array(node),
  });

/** A page of a connection as `graphqlPages` reads it. */
export interface PageOfNodes<N> {
  readonly pageInfo: {
    readonly hasNextPage: boolean;
    readonly endCursor?: string | null | undefined;
  };
  readonly nodes: readonly N[];
}

/**
 * The nodes of a connection read by cursor: `first` (or the page `readPage(null)` gives), then the
 * page after its `endCursor`, and so on while GraphQL says there is a next page. `complete` is
 * false when a page says there is a next page but gives no cursor: reading stops there.
 */
export async function graphqlPages<N>(
  readPage: (cursor: string | null) => Promise<PageOfNodes<N>>,
  first?: PageOfNodes<N>,
): Promise<{ nodes: N[]; complete: boolean }> {
  let page = first ?? (await readPage(null));
  const nodes = [...page.nodes];
  while (page.pageInfo.hasNextPage) {
    const cursor = page.pageInfo.endCursor;
    if (cursor === null || cursor === undefined) return { nodes, complete: false };
    page = await readPage(cursor);
    nodes.push(...page.nodes);
  }
  return { nodes, complete: true };
}

/** A GraphQL answer whose HTTP status was a success: `data` as sent, not validated yet. */
export interface GraphqlAnswer {
  readonly data: unknown;
  readonly errors: readonly GraphqlErrorEntry[];
}

/** The alias of the unit at `index` in a batched query. */
export const batchAlias = (index: number): string => `a${String(index)}`;

/** What a batched query reads of each unit, the same for every unit. */
export interface BatchShape {
  readonly operation: string;
  /** Variables of each unit besides those of its root field, `<i>` standing for its index. */
  readonly unitVariables?: string;
  /** Variables shared by every unit, declared once. */
  readonly sharedVariables: string;
  /** Selection of each unit, `<i>` standing for its index. */
  readonly fields: string;
  readonly fragments: readonly string[];
}

/** The root field of the unit at index `i` of a batched query, and the variables it takes. */
export interface BatchRoot {
  /** Declarations of the root field's variables (`$p0: ID!`). */
  readonly variables: string;
  /** The root field with its arguments (`project(fullPath: $p0)`). */
  readonly field: string;
}

/**
 * The batched query of `shape` for `count` units, the i-th under `batchAlias(i)`, its root field
 * given by `root` (a repository on GitHub, a project on GitLab).
 */
export function batchQuery(
  shape: BatchShape,
  count: number,
  root: (i: string) => BatchRoot,
): string {
  const variables: string[] = [];
  const selections: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const i = String(index);
    const unit = root(i);
    variables.push(unit.variables);
    if (shape.unitVariables !== undefined && shape.unitVariables !== '') {
      variables.push(shape.unitVariables.replaceAll('<i>', i));
    }
    selections.push(
      `${batchAlias(index)}: ${unit.field} {\n    ${shape.fields.replaceAll('<i>', i)}\n  }`,
    );
  }
  if (shape.sharedVariables !== '') variables.push(shape.sharedVariables);
  return `query ${shape.operation}(${variables.join(', ')}) {\n  ${selections.join('\n  ')}\n}\n${shape.fragments.join('\n')}`;
}

export interface AliasedBatch<U, T> {
  readonly units: readonly U[];
  /** Key of a unit in the result map. */
  keyOf(unit: U): string;
  /** Most units in one query. */
  readonly maxUnits: number;
  /** Cost of the unit alone (nodes on GitHub, complexity on GitLab): costs add up per query. */
  costOf(unit: U): number;
  /** Highest cost of one query. A unit over it alone is still sent alone. */
  readonly budget: number;
  /** Sends the units as one query, unit `i` under `batchAlias(i)`. */
  send(units: readonly U[]): Promise<GraphqlAnswer>;
  /**
   * The value of one unit from its part of the answer (`raw`, possibly null) and the errors whose
   * path starts with its alias. Throws to make that unit fail alone.
   */
  read(unit: U, raw: unknown, errors: readonly GraphqlErrorEntry[]): Promise<T>;
  /** The error of a query whose errors cannot be traced to one unit. */
  refused(errors: readonly GraphqlErrorEntry[]): Error;
  /** Called with the outcome of each unit as soon as it is known, before the others are. */
  settled?(unit: U, item: RepoBatchItem<T>): void;
}

/** Splits `units` into queries of at most `maxUnits` units and `budget` cost, in order. */
function chunksOf<U, T>(batch: AliasedBatch<U, T>): U[][] {
  const chunks: U[][] = [];
  let current: U[] = [];
  let cost = 0;
  for (const unit of batch.units) {
    const unitCost = batch.costOf(unit);
    if (
      current.length > 0 &&
      (current.length >= batch.maxUnits || cost + unitCost > batch.budget)
    ) {
      chunks.push(current);
      current = [];
      cost = 0;
    }
    current.push(unit);
    cost += unitCost;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

/** Whether a failed query is worth sending again one unit at a time. */
function worthSplitting(error: unknown): boolean {
  return (
    !(error instanceof ForgeRateLimitError) &&
    !(error instanceof ForgeAuthError) &&
    // No HTTP answer: the forge could not be reached, one unit at a time would not reach it either.
    !(error instanceof ForgeError && error.status === null)
  );
}

/**
 * Reads many units (repositories, or milestones of repositories) with as few GraphQL queries as the
 * forge's cost limit allows, each unit under its own alias. The outcome of each unit stands alone:
 * an error whose path starts with the alias of a unit, or a part of the answer that fails
 * validation, fails that unit only. A query that fails as a whole (an error without such a path,
 * an HTTP error) is sent again one unit at a time, so that one unit cannot hide the others; a rate
 * limit or an authentication error fails every unit of the query at once. Queries run at the same
 * time, and the failure of one never rejects the others.
 */
export async function runAliasedBatch<U, T>(
  batch: AliasedBatch<U, T>,
): Promise<Map<string, RepoBatchItem<T>>> {
  const results = new Map<string, RepoBatchItem<T>>();
  const settle = (unit: U, item: RepoBatchItem<T>): void => {
    results.set(batch.keyOf(unit), item);
    batch.settled?.(unit, item);
  };
  const fail = (units: readonly U[], error: unknown): void => {
    for (const unit of units) settle(unit, { ok: false, error });
  };

  const run = async (units: readonly U[]): Promise<void> => {
    let answer: GraphqlAnswer;
    try {
      answer = await batch.send(units);
      const aliases = new Set(units.map((_, index) => batchAlias(index)));
      const stray = answer.errors.filter((error) => {
        const head = error.path?.[0];
        return typeof head !== 'string' || !aliases.has(head);
      });
      if (stray.length > 0) throw batch.refused(stray);
    } catch (error) {
      if (units.length > 1 && worthSplitting(error)) {
        await Promise.all(units.map((unit) => run([unit])));
      } else {
        fail(units, error);
      }
      return;
    }
    const data = isPlainObject(answer.data) ? answer.data : {};
    await Promise.all(
      units.map(async (unit, index) => {
        const alias = batchAlias(index);
        const errors = answer.errors.filter((error) => error.path?.[0] === alias);
        try {
          const value = await batch.read(unit, data[alias] ?? null, errors);
          settle(unit, { ok: true, value });
        } catch (error) {
          settle(unit, { ok: false, error });
        }
      }),
    );
  };

  await Promise.all(chunksOf(batch).map((units) => run(units)));
  return results;
}

/** Whether a GraphQL issue bundle includes every label and assignee without truncation. */
export function gqlIssueComplete(issue: {
  readonly labels: { readonly pageInfo: { readonly hasNextPage: boolean } };
  readonly assignees: { readonly pageInfo: { readonly hasNextPage: boolean } };
}): boolean {
  return !issue.labels.pageInfo.hasNextPage && !issue.assignees.pageInfo.hasNextPage;
}
