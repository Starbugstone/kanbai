import { describe, expect, it } from 'vitest';
import {
  GITHUB_BATCH_NODE_BUDGET,
  GITHUB_BATCH_REPOS,
  GITHUB_BATCH_SHAPES,
  GITHUB_OPEN_ISSUES_PAGE_QUERY,
  GITHUB_TASK_BUNDLE_QUERY,
  githubBatchQuery,
} from './github/queries.js';
import {
  GITLAB_BATCH_PROJECTS,
  GITLAB_BATCH_SHAPES,
  GITLAB_BATCH_SHAPES_WITH_STATUS,
  GITLAB_COMPLEXITY_BUDGET,
  GITLAB_ISSUE_STATUSES_QUERY,
  GITLAB_NATIVE_STATUSES_QUERY,
  GITLAB_OPEN_ISSUES_PAGE_QUERY,
  GITLAB_OPEN_ISSUES_PAGE_QUERY_WITH_STATUS,
  GITLAB_SET_STATUS_MUTATION,
  GITLAB_STATUS_SUPPORT_QUERY,
  GITLAB_TASK_BUNDLE_QUERY,
  GITLAB_TASK_BUNDLE_QUERY_WITH_STATUS,
  gitlabBatchQuery,
} from './gitlab/queries.js';
import {
  GITHUB_NODE_LIMIT,
  GITLAB_COMPLEXITY_LIMIT,
  compactQuery,
  githubNodeCount,
  gitlabComplexity,
} from './graphql-cost.js';

describe('githubNodeCount', () => {
  // The two examples of https://docs.github.com/en/graphql/overview/rate-limits-and-node-limits-for-the-graphql-api
  it('counts the nodes of the documented examples as GitHub does', () => {
    const first = `query {
      viewer {
        repositories(first: 50) {
          edges {
            repository:node {
              name
              issues(first: 10) {
                totalCount
                edges { node { title bodyHTML } }
              }
            }
          }
        }
      }
    }`;
    const second = `query {
      viewer {
        repositories(first: 50) {
          edges {
            repository:node {
              name
              pullRequests(first: 20) {
                edges {
                  pullRequest:node {
                    title
                    comments(first: 10) { edges { comment:node { bodyHTML } } }
                  }
                }
              }
              issues(first: 20) {
                totalCount
                edges {
                  issue:node {
                    title
                    bodyHTML
                    comments(first: 10) { edges { comment:node { bodyHTML } } }
                  }
                }
              }
            }
          }
        }
        followers(first: 10) { edges { follower:node { login } } }
      }
    }`;

    expect(githubNodeCount(first)).toBe(550);
    expect(githubNodeCount(second)).toBe(22_060);
  });

  it('counts fragments where they are spread, and page sizes given as variables', () => {
    const query = `query Q($n: Int!) {
      a: repository(owner: "o", name: "a") { ...R }
      b: repository(owner: "o", name: "b") { ...R }
    }
    fragment R on Repository {
      issues(first: $n) { nodes { ... on Issue { labels(first: 10) { nodes { name } } } } }
    }`;

    expect(githubNodeCount(query, { n: 20 })).toBe(2 * (20 + 200));
    // An unknown variable counts the largest page.
    expect(githubNodeCount(query)).toBe(2 * (100 + 1000));
  });
});

describe('gitlabComplexity', () => {
  it('scores each field 1, arguments 1 more, and a connection 1% more per item it asks', () => {
    // project(1 + 1 arg) > issues(first: 50): (1 + 1 arg + nodes(1 + iid 1)) * 1.5
    const query = 'query { project(fullPath: "g/p") { issues(first: 50) { nodes { iid } } } }';
    expect(gitlabComplexity(query)).toBe(Math.ceil(2 + 4 * 1.5));
    // Without `first`, GitLab's page of 100 items doubles the score.
    expect(
      gitlabComplexity('query { project(fullPath: "g/p") { labels { nodes { title } } } }'),
    ).toBe(2 + 3 * 2);
  });
});

describe('Bundle queries of the adapters', () => {
  const githubVariables = { includeLabels: true, includeMilestones: true };

  it('keep every GitHub query of a full batch of repositories well under the node limit', () => {
    const counts = Object.fromEntries(
      Object.entries(GITHUB_BATCH_SHAPES).map(([name, shape]) => [
        name,
        githubNodeCount(githubBatchQuery(shape, GITHUB_BATCH_REPOS), githubVariables),
      ]),
    );
    const task = githubNodeCount(GITHUB_TASK_BUNDLE_QUERY, githubVariables);
    const openIssuesPage = githubNodeCount(GITHUB_OPEN_ISSUES_PAGE_QUERY, githubVariables);

    expect({ ...counts, task, openIssuesPage }).toEqual({
      backlog: 5 * (100 + 100 + 100 + 100 * (30 + 10)),
      sprintBoard: 5 * (100 + 100 + 2 + 2 * 100 + 2 * 100 * (30 + 10 + 40)),
      milestones: 5 * 100,
      rules: 0,
      task: 100 + 100 + 30 + 10 + 3 * 100,
      openIssuesPage: 100 + 100 * (30 + 10),
    });
    for (const count of [...Object.values(counts), task]) {
      expect(count).toBeLessThanOrEqual(GITHUB_BATCH_NODE_BUDGET);
      expect(count).toBeLessThan(GITHUB_NODE_LIMIT / 2);
    }
  });

  it('keep every GitLab query under the complexity limit, a batch split to fit the budget', () => {
    const variables = { includeLabels: true, includeMilestones: true };
    // With native statuses, issues carry their status: the queries grow a little.
    for (const query of [
      GITLAB_TASK_BUNDLE_QUERY,
      GITLAB_TASK_BUNDLE_QUERY_WITH_STATUS,
      GITLAB_OPEN_ISSUES_PAGE_QUERY,
      GITLAB_OPEN_ISSUES_PAGE_QUERY_WITH_STATUS,
      GITLAB_NATIVE_STATUSES_QUERY,
      GITLAB_ISSUE_STATUSES_QUERY,
    ]) {
      expect(gitlabComplexity(query, variables)).toBeLessThanOrEqual(GITLAB_COMPLEXITY_BUDGET);
    }
    for (const shape of [
      ...Object.values(GITLAB_BATCH_SHAPES),
      ...Object.values(GITLAB_BATCH_SHAPES_WITH_STATUS),
    ]) {
      const unit = gitlabComplexity(gitlabBatchQuery(shape, 1), variables);
      // The batch puts as many units in a query as the budget allows: a unit alone always fits.
      expect(unit, shape.operation).toBeLessThanOrEqual(GITLAB_COMPLEXITY_BUDGET);
      const perQuery = Math.max(
        1,
        Math.min(GITLAB_BATCH_PROJECTS, Math.floor(GITLAB_COMPLEXITY_BUDGET / unit)),
      );
      const full = gitlabComplexity(gitlabBatchQuery(shape, perQuery), variables);
      expect(full, shape.operation).toBeLessThanOrEqual(GITLAB_COMPLEXITY_BUDGET);
      expect(full).toBeLessThan(GITLAB_COMPLEXITY_LIMIT);
    }
  });

  it('send GitLab queries shorter than 10,000 characters, on one line', () => {
    const queries = [
      GITLAB_TASK_BUNDLE_QUERY,
      GITLAB_TASK_BUNDLE_QUERY_WITH_STATUS,
      GITLAB_OPEN_ISSUES_PAGE_QUERY,
      GITLAB_OPEN_ISSUES_PAGE_QUERY_WITH_STATUS,
      GITLAB_STATUS_SUPPORT_QUERY,
      GITLAB_NATIVE_STATUSES_QUERY,
      GITLAB_ISSUE_STATUSES_QUERY,
      GITLAB_SET_STATUS_MUTATION,
      ...[
        ...Object.values(GITLAB_BATCH_SHAPES),
        ...Object.values(GITLAB_BATCH_SHAPES_WITH_STATUS),
      ].map((shape) => gitlabBatchQuery(shape, GITLAB_BATCH_PROJECTS)),
    ];
    for (const query of queries) {
      const sent = compactQuery(query);
      expect(sent).not.toContain('\n');
      expect(sent.length).toBeLessThan(10_000);
    }
  });
});
