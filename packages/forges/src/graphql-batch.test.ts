import { describe, expect, it } from 'vitest';
import {
  GITHUB_BATCH_NODE_BUDGET,
  GITHUB_BATCH_REPOS,
  GITHUB_BATCH_SHAPES,
  githubBatchQuery,
} from './github/queries.js';
import {
  GITLAB_BATCH_PROJECTS,
  GITLAB_BATCH_SHAPES,
  GITLAB_BATCH_SHAPES_WITH_STATUS,
  GITLAB_COMPLEXITY_BUDGET,
  gitlabBatchQuery,
} from './gitlab/queries.js';
import {
  graphqlPages,
  runAliasedBatch,
  type BatchShape,
  type PageOfNodes,
} from './graphql-batch.js';
import { githubNodeCount, gitlabComplexity } from './graphql-cost.js';

type Variables = Readonly<Record<string, unknown>>;

/** How a forge's adapter sizes its batched reads of repositories. */
interface BatchLimits {
  query(shape: BatchShape, count: number): string;
  cost(query: string, variables: Variables): number;
  readonly maxUnits: number;
  readonly budget: number;
}

const GITHUB: BatchLimits = {
  query: githubBatchQuery,
  cost: githubNodeCount,
  maxUnits: GITHUB_BATCH_REPOS,
  budget: GITHUB_BATCH_NODE_BUDGET,
};

const GITLAB: BatchLimits = {
  query: gitlabBatchQuery,
  cost: gitlabComplexity,
  maxUnits: GITLAB_BATCH_PROJECTS,
  budget: GITLAB_COMPLEXITY_BUDGET,
};

/** The variables a batched backlog read shares. */
const SHARED_VARIABLES: Variables = {
  rulesExpr: 'HEAD:.kanbai.yaml',
  rulesPaths: ['.kanbai.yaml'],
  sprints: 'Sprint',
  includeLabels: true,
  includeMilestones: true,
};

/**
 * The repositories of each query sent for `count` repositories of `shape`, each costing what its
 * query for one repository costs, as both adapters measure it.
 */
async function sentSizes(
  forge: BatchLimits,
  shape: BatchShape,
  count: number,
  sharedVariables: Variables,
): Promise<number[]> {
  const sizes: number[] = [];
  const unitCost = forge.cost(forge.query(shape, 1), sharedVariables);
  await runAliasedBatch<string, null>({
    units: Array.from({ length: count }, (_, i) => `acme/repo-${String(i)}`),
    keyOf: (path) => path,
    maxUnits: forge.maxUnits,
    costOf: () => unitCost,
    budget: forge.budget,
    send: (paths) => {
      sizes.push(paths.length);
      return Promise.resolve({ data: {}, errors: [] });
    },
    read: () => Promise.resolve(null),
    refused: () => new Error('refused'),
  });
  return sizes;
}

describe('batched reads of repositories', () => {
  it('put as many repositories in a query as each shape allows', async () => {
    const perQuery = async (forge: BatchLimits, shapes: Readonly<Record<string, BatchShape>>) =>
      Object.fromEntries(
        await Promise.all(
          Object.entries(shapes).map(
            async ([name, shape]): Promise<[string, number | undefined]> => [
              name,
              (await sentSizes(forge, shape, 12, SHARED_VARIABLES))[0],
            ],
          ),
        ),
      );

    // GitHub stays far under its node budget: only the number of repositories splits a batch.
    expect(await perQuery(GITHUB, GITHUB_BATCH_SHAPES)).toEqual({
      backlog: 5,
      sprintBoard: 5,
      milestones: 5,
      rules: 5,
    });
    expect(await perQuery(GITLAB, GITLAB_BATCH_SHAPES)).toEqual({
      backlog: 1,
      sprintBoard: 3,
      sprintIssues: 2,
      milestones: 5,
      rules: 5,
    });
    expect(await perQuery(GITLAB, GITLAB_BATCH_SHAPES_WITH_STATUS)).toEqual({
      backlog: 1,
      sprintBoard: 3,
      sprintIssues: 1,
      milestones: 5,
      rules: 5,
    });
  });
});

describe('graphqlPages', () => {
  /** A reader of the pages after each cursor, that records the cursors it was asked for. */
  function pages(after: Readonly<Record<string, PageOfNodes<number>>>) {
    const cursors: (string | null)[] = [];
    const readPage = (cursor: string | null): Promise<PageOfNodes<number>> => {
      cursors.push(cursor);
      const page = after[String(cursor)];
      return page === undefined ? Promise.reject(new Error('no such page')) : Promise.resolve(page);
    };
    return { cursors, readPage };
  }

  it('reads the first page without a cursor, then each next page by its cursor', async () => {
    const { cursors, readPage } = pages({
      null: { pageInfo: { hasNextPage: true, endCursor: 'c1' }, nodes: [1, 2] },
      c1: { pageInfo: { hasNextPage: true, endCursor: 'c2' }, nodes: [3] },
      c2: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [4] },
    });
    expect(await graphqlPages(readPage)).toEqual({ nodes: [1, 2, 3, 4], complete: true });
    expect(cursors).toEqual([null, 'c1', 'c2']);
  });

  it('goes on from a page already read', async () => {
    const { cursors, readPage } = pages({
      c1: { pageInfo: { hasNextPage: false }, nodes: [3] },
    });
    const first = { pageInfo: { hasNextPage: true, endCursor: 'c1' }, nodes: [1, 2] };
    expect(await graphqlPages(readPage, first)).toEqual({ nodes: [1, 2, 3], complete: true });
    expect(cursors).toEqual(['c1']);
  });

  it('stops, incomplete, at a page that has a next page but no cursor', async () => {
    const { cursors, readPage } = pages({
      null: { pageInfo: { hasNextPage: true, endCursor: 'c1' }, nodes: [1] },
      c1: { pageInfo: { hasNextPage: true, endCursor: null }, nodes: [2] },
    });
    expect(await graphqlPages(readPage)).toEqual({ nodes: [1, 2], complete: false });
    expect(cursors).toEqual([null, 'c1']);
  });
});
