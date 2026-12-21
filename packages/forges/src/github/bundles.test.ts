import { ForgeAuthError, ForgeError, ForgeNotFoundError } from '@kanbai/core';
import { describe, expect, it } from 'vitest';
import { instantSleep } from '../../test/fixture-fetch.js';
import { aliasesOf, page, routeFetch, type RoutedRequest } from '../../test/route-fetch.js';
import { GITHUB_NODE_LIMIT, githubNodeCount } from '../graphql-cost.js';
import { createGitHubClient } from './client.js';

const RULES = 'version: 1\ntypes:\n  bugfix: { storyPoints: optional }\n';
const AT = '2026-11-02T09:00:00Z';

function issue(number: number, patch: Record<string, unknown> = {}) {
  return {
    number,
    title: `Task ${String(number)}`,
    body: 'Details',
    state: 'OPEN',
    createdAt: AT,
    updatedAt: AT,
    url: `https://github.com/acme/api/issues/${String(number)}`,
    author: { __typename: 'User', login: 'bob' },
    milestone: null,
    labels: page([{ name: 'type:bugfix' }]),
    assignees: page([]),
    ...patch,
  };
}

function comment(id: number) {
  return {
    databaseId: id,
    author: { __typename: 'User', login: 'alice' },
    body: `Comment ${String(id)}`,
    createdAt: AT,
    updatedAt: AT,
  };
}

function repository(path: string, patch: Record<string, unknown> = {}) {
  return {
    nameWithOwner: path,
    url: `https://github.com/${path}`,
    defaultBranchRef: { name: 'main' },
    rulesFile: { text: RULES },
    ...patch,
  };
}

const restIssue = (number: number) => ({
  number,
  title: `Task ${String(number)}`,
  body: null,
  state: 'open',
  labels: [{ name: 'type:bugfix' }],
  assignees: [],
  user: { login: 'bob' },
  milestone: null,
  created_at: AT,
  updated_at: AT,
  html_url: `https://github.com/acme/api/issues/${String(number)}`,
});

const restComment = (id: number) => ({
  id,
  user: { login: 'alice' },
  body: `Comment ${String(id)}`,
  created_at: AT,
  updated_at: AT,
});

function forge(route: (request: RoutedRequest) => object | Response | undefined) {
  const mock = routeFetch((request) => {
    // GitHub refuses a query over its node limit before running it.
    if (request.url.pathname === '/graphql') {
      const nodes = githubNodeCount(request.query, request.variables);
      if (nodes > GITHUB_NODE_LIMIT) {
        return { errors: [{ type: 'MAX_NODE_LIMIT_EXCEEDED', message: `${String(nodes)} nodes` }] };
      }
    }
    return route(request);
  });
  const client = createGitHubClient({
    host: 'github.com',
    token: () => Promise.resolve('ghp_test'),
    fetch: mock.fetch,
    retry: { sleep: instantSleep([]) },
  });
  return { client, requests: mock.requests };
}

const BACKLOG_OPTIONS = {
  rulesFile: '.kanbai.yaml',
  includeLabels: false,
  includeMilestones: false,
};

/** A backlog answer for every repository of a batched query, `patch` deciding per path. */
function backlogAnswer(request: RoutedRequest, patch: (path: string) => unknown = () => ({})) {
  const data: Record<string, unknown> = {};
  for (const { alias, index } of aliasesOf(request, 'o')) {
    const path = `${String(request.variables[`o${String(index)}`])}/${String(request.variables[`n${String(index)}`])}`;
    const changed = patch(path);
    data[alias] =
      changed === null
        ? null
        : { ...repository(path), openIssues: page([issue(1)]), ...(changed as object) };
  }
  return data;
}

describe('GitHub task bundle', () => {
  it('reads a task, its comments, events, pull requests and milestones in one GraphQL query', async () => {
    const { client, requests } = forge((request) =>
      request.operation === 'KanbaiTask'
        ? {
            data: {
              repository: {
                ...repository('acme/api'),
                labels: page([{ name: 'type:bugfix', color: '1d76db', description: 'Bug' }]),
                milestones: page([
                  { number: 1, title: 'Sprint 2', state: 'OPEN', description: null, dueOn: null },
                ]),
                issue: {
                  ...issue(1, { milestone: { title: 'Sprint 2' } }),
                  comments: page([comment(42)]),
                  timelineItems: page([
                    {
                      __typename: 'LabeledEvent',
                      createdAt: AT,
                      actor: { __typename: 'User', login: 'alice' },
                      label: { name: 'status:in-progress' },
                    },
                    {
                      __typename: 'ClosedEvent',
                      createdAt: AT,
                      actor: { __typename: 'User', login: 'bob' },
                    },
                  ]),
                  closedByPullRequestsReferences: page([
                    {
                      url: 'https://github.com/acme/api/pull/9',
                      number: 9,
                      title: 'Fix it',
                      merged: false,
                      state: 'OPEN',
                      repository: { nameWithOwner: 'acme/api' },
                    },
                  ]),
                },
              },
            },
          }
        : undefined,
    );

    const bundle = await client.readTaskBundle!('acme/api', 1, {
      rulesFile: '.kanbai.yaml',
      includeLabels: true,
    });

    expect(requests).toHaveLength(1);
    expect(bundle.repository.path).toBe('acme/api');
    expect(bundle.file).toBe(RULES);
    expect(bundle.labels).toEqual([{ name: 'type:bugfix', color: '#1d76db', description: 'Bug' }]);
    expect(bundle.issue).toMatchObject({
      number: 1,
      milestone: 'Sprint 2',
      labels: ['type:bugfix'],
    });
    expect(bundle.comments.map((c) => c.id)).toEqual(['42']);
    expect(bundle.labelEvents).toEqual([
      { label: 'status:in-progress', action: 'added', actor: 'alice', createdAt: AT },
    ]);
    expect(bundle.stateEvents).toEqual([{ action: 'closed', actor: 'bob', createdAt: AT }]);
    expect(bundle.linkedChangeRequests.map((pr) => pr.number)).toEqual([9]);
  });

  it('gives a bot the login REST gives, with its [bot] suffix', async () => {
    // GraphQL gives a bot's login without the suffix that REST gives it.
    const bot = { __typename: 'Bot', login: 'github-actions' };
    const { client } = forge((request) => {
      const path = request.url.pathname;
      if (request.operation === 'KanbaiTask') {
        return {
          data: {
            repository: {
              ...repository('acme/api'),
              milestones: page([]),
              issue: {
                ...issue(1, { author: bot }),
                comments: page([{ ...comment(42), author: bot }]),
                timelineItems: page([
                  {
                    __typename: 'LabeledEvent',
                    createdAt: AT,
                    actor: bot,
                    label: { name: 'status:in-progress' },
                  },
                  { __typename: 'ClosedEvent', createdAt: AT, actor: bot },
                ]),
                closedByPullRequestsReferences: page([]),
              },
            },
          },
        };
      }
      const restBot = { login: 'github-actions[bot]' };
      if (path === '/repos/acme/api/issues/1') return { ...restIssue(1), user: restBot };
      if (path === '/repos/acme/api/issues/1/comments') {
        return [{ ...restComment(42), user: restBot }];
      }
      return undefined;
    });

    const bundle = await client.readTaskBundle!('acme/api', 1, {
      rulesFile: '.kanbai.yaml',
      includeLabels: false,
    });
    const restIssueRead = await client.getIssue('acme/api', 1);
    const restComments = await client.listComments('acme/api', 1);

    expect(restIssueRead?.authorLogin).toBe('github-actions[bot]');
    expect(bundle.issue?.authorLogin).toBe(restIssueRead?.authorLogin);
    expect(bundle.comments.map((c) => c.author)).toEqual(restComments.map((c) => c.author));
    expect(bundle.labelEvents.map((e) => e.actor)).toEqual(['github-actions[bot]']);
    expect(bundle.stateEvents.map((e) => e.actor)).toEqual(['github-actions[bot]']);
  });

  it('gives no issue for a pull request number, without any other request', async () => {
    // GitHub answers a pull request number given to `issue(number:)` as a missing issue.
    const { client, requests } = forge(() => ({
      data: {
        repository: {
          ...repository('acme/api'),
          milestones: page([]),
          issue: null,
        },
      },
      errors: [
        {
          type: 'NOT_FOUND',
          path: ['repository', 'issue'],
          message: 'Could not resolve to an Issue with the number of 7.',
        },
      ],
    }));

    const bundle = await client.readTaskBundle!('acme/api', 7, {
      rulesFile: '.kanbai.yaml',
      includeLabels: false,
    });

    expect(bundle.issue).toBeNull();
    expect(bundle.repository.path).toBe('acme/api');
    expect(requests).toHaveLength(1);
  });

  it('fails with "not found" for a missing repository, and with the error for any other', async () => {
    const missing = forge(() => ({
      data: { repository: null },
      errors: [{ type: 'NOT_FOUND', path: ['repository'], message: 'Could not resolve.' }],
    }));
    const forbidden = forge(() => ({
      data: { repository: null },
      errors: [{ type: 'FORBIDDEN', path: ['repository'], message: 'SAML enforcement.' }],
    }));
    const options = { rulesFile: '.kanbai.yaml', includeLabels: false, team: null };

    await expect(missing.client.readTaskBundle!('acme/api', 1, options)).rejects.toBeInstanceOf(
      ForgeNotFoundError,
    );
    const error = await forbidden.client.readTaskBundle!('acme/api', 1, options).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ForgeError);
    expect(error).not.toBeInstanceOf(ForgeNotFoundError);
    expect((error as Error).message).toContain('SAML enforcement');
  });

  it.each([
    ['timeline events', 'timelineItems'] as const,
    ['closing pull requests', 'closing'] as const,
  ])(
    'reads the whole history again when its %s go on past the page',
    async (_name, overflowing) => {
      const AT2 = '2026-11-03T09:00:00Z';
      const pullRequest = (number: number) => ({
        url: `https://github.com/acme/api/pull/${String(number)}`,
        number,
        title: `Fix ${String(number)}`,
        merged: false,
        state: 'OPEN',
        repository: { nameWithOwner: 'acme/api' },
      });
      const labelEvents = [
        {
          __typename: 'LabeledEvent',
          createdAt: AT,
          actor: { __typename: 'User', login: 'alice' },
          label: { name: 'status:in-progress' },
        },
        {
          __typename: 'UnlabeledEvent',
          createdAt: AT2,
          actor: { __typename: 'User', login: 'bob' },
          label: { name: 'status:in-progress' },
        },
      ];
      const stateEvents = [
        { __typename: 'ClosedEvent', createdAt: AT2, actor: { __typename: 'User', login: 'bob' } },
      ];
      const pullRequests = [pullRequest(9), pullRequest(10)];
      // The first page of the bundle holds part of the overflowing list, all of the other one.
      const timelineItems =
        overflowing === 'timelineItems'
          ? page(labelEvents.slice(0, 1), true)
          : page([...labelEvents, ...stateEvents]);
      const closing =
        overflowing === 'closing' ? page(pullRequests.slice(0, 1), true) : page(pullRequests);
      const issueOf = (data: object) => ({ data: { repository: { issue: data } } });
      const { client, requests } = forge((request) => {
        switch (request.operation) {
          case 'KanbaiTask':
            return {
              data: {
                repository: {
                  ...repository('acme/api'),
                  milestones: page([]),
                  issue: {
                    ...issue(1),
                    comments: page([]),
                    timelineItems,
                    closedByPullRequestsReferences: closing,
                  },
                },
              },
            };
          case 'IssueTimeline':
            return issueOf({ timelineItems: page(labelEvents, false, '') });
          case 'IssueStateEvents':
            return issueOf({ timelineItems: page(stateEvents, false, '') });
          case 'ClosingPullRequests':
            return issueOf({ closedByPullRequestsReferences: page(pullRequests, false, '') });
          case 'ReferencingPullRequests':
            return issueOf({ timelineItems: page([], false, '') });
          default:
            return undefined;
        }
      });

      const bundle = await client.readTaskBundle!('acme/api', 1, {
        rulesFile: '.kanbai.yaml',
        includeLabels: false,
      });
      // The bundle query, then the reads of the whole history.
      const bundleRequests = requests.length;

      expect(bundle.labelEvents).toEqual(await client.listLabelEvents('acme/api', 1));
      expect(bundle.stateEvents).toEqual(await client.listStateEvents('acme/api', 1));
      expect(bundle.linkedChangeRequests).toEqual(
        await client.getLinkedChangeRequests('acme/api', 1),
      );
      expect(bundle.labelEvents).toHaveLength(2);
      expect(bundle.stateEvents).toHaveLength(1);
      expect(bundle.linkedChangeRequests.map((pr) => pr.number)).toEqual([9, 10]);
      expect(bundleRequests).toBeGreaterThan(1);
    },
  );

  it('reads comments and labels that did not fit over REST, every one of them', async () => {
    const comments = Array.from({ length: 120 }, (_, i) => restComment(i + 1));
    const labels = Array.from({ length: 130 }, (_, i) => ({
      name: `label-${String(i)}`,
      color: 'ffffff',
      description: null,
    }));
    const { client } = forge((request) => {
      const path = request.url.pathname;
      if (path === '/graphql') {
        return {
          data: {
            repository: {
              ...repository('acme/api'),
              labels: page(labels.slice(0, 100), true),
              milestones: page([]),
              issue: {
                ...issue(1),
                comments: page(
                  comments.slice(0, 100).map((c) => comment(c.id)),
                  true,
                ),
                timelineItems: page([]),
                closedByPullRequestsReferences: page([]),
              },
            },
          },
        };
      }
      if (path === '/repos/acme/api/labels') return labels;
      if (path === '/repos/acme/api/issues/1/comments') return comments;
      return undefined;
    });

    const bundle = await client.readTaskBundle!('acme/api', 1, {
      rulesFile: '.kanbai.yaml',
      includeLabels: true,
    });

    expect(bundle.comments).toHaveLength(120);
    expect(bundle.labels).toHaveLength(130);
  });
});

describe('GitHub batched reads', () => {
  it('reads every repository of the backlog in one query', async () => {
    const { client, requests } = forge((request) => ({ data: backlogAnswer(request) }));

    const batch = await client.readMultiRepoBacklog!(['acme/api', 'acme/web'], BACKLOG_OPTIONS);

    expect(requests).toHaveLength(1);
    expect(batch.get('acme/api')).toMatchObject({
      ok: true,
      value: { openIssues: [{ number: 1 }] },
    });
    expect(batch.get('acme/web')).toMatchObject({ ok: true });
  });

  it('fails only the repository GitHub answers an error for, "not found" or another', async () => {
    const { client } = forge((request) => ({
      data: { ...backlogAnswer(request), a1: null, a2: null },
      errors: [
        { type: 'NOT_FOUND', path: ['a1'], message: 'Could not resolve.' },
        { type: 'FORBIDDEN', path: ['a2'], message: 'SAML enforcement.' },
      ],
    }));

    const batch = await client.readMultiRepoBacklog!(
      ['acme/api', 'acme/missing', 'acme/sso'],
      BACKLOG_OPTIONS,
    );

    expect(batch.get('acme/api')?.ok).toBe(true);
    const missing = batch.get('acme/missing');
    expect(missing?.ok === false && missing.error).toBeInstanceOf(ForgeNotFoundError);
    const sso = batch.get('acme/sso');
    expect(sso?.ok === false && sso.error).toBeInstanceOf(ForgeError);
    expect(sso?.ok === false && sso.error).not.toBeInstanceOf(ForgeNotFoundError);
  });

  it('fails only the repository whose part of the answer is invalid', async () => {
    const { client } = forge((request) => ({
      data: backlogAnswer(request, (path) => (path === 'acme/web' ? { nameWithOwner: 42 } : {})),
    }));

    const batch = await client.readMultiRepoBacklog!(['acme/api', 'acme/web'], BACKLOG_OPTIONS);

    expect(batch.get('acme/api')?.ok).toBe(true);
    const web = batch.get('acme/web');
    expect(web?.ok === false && web.error).toBeInstanceOf(ForgeError);
  });

  it('reads each repository alone when GitHub refuses the whole query', async () => {
    const { client, requests } = forge((request) =>
      aliasesOf(request, 'o').length > 1
        ? { errors: [{ type: 'SOMETHING_WENT_WRONG', message: 'Timeout.' }] }
        : { data: backlogAnswer(request) },
    );

    const batch = await client.readMultiRepoBacklog!(['acme/api', 'acme/web'], BACKLOG_OPTIONS);

    expect([...batch.values()].every((item) => item.ok)).toBe(true);
    expect(requests).toHaveLength(3);
  });

  it('splits more than 5 repositories, and returns every one even when a query fails', async () => {
    const paths = Array.from({ length: 7 }, (_, i) => `acme/repo-${String(i)}`);
    const { client, requests } = forge((request) =>
      // The first query fails as a whole, with an error that reading alone would not help.
      request.variables['n0'] === 'repo-0'
        ? Response.json({ message: 'Bad credentials' }, { status: 401 })
        : { data: backlogAnswer(request) },
    );

    const batch = await client.readMultiRepoBacklog!(paths, BACKLOG_OPTIONS);

    expect(requests.map((request) => aliasesOf(request, 'o').length)).toEqual([5, 2]);
    expect([...batch.keys()].sort()).toEqual(paths);
    expect(paths.map((path) => batch.get(path)?.ok)).toEqual([
      false,
      false,
      false,
      false,
      false,
      true,
      true,
    ]);
    const first = batch.get('acme/repo-0');
    expect(first?.ok === false && first.error).toBeInstanceOf(ForgeAuthError);
  });

  it('reads the open issues after those of the bundle by cursor, and labels that did not fit over REST', async () => {
    const numbers = Array.from({ length: 260 }, (_, i) => i + 1);
    const labels = Array.from({ length: 130 }, (_, i) => ({
      name: `label-${String(i)}`,
      color: 'ffffff',
      description: null,
    }));
    const { client, requests } = forge((request) => {
      const path = request.url.pathname;
      if (request.operation === 'KanbaiBacklog') {
        return {
          data: backlogAnswer(request, () => ({
            labels: page(labels.slice(0, 100), true),
            openIssues: page(
              numbers.slice(0, 100).map((n) => issue(n)),
              true,
              'c100',
            ),
          })),
        };
      }
      if (request.operation === 'KanbaiOpenIssues') {
        const after = Number(String(request.variables['cursor']).slice(1));
        const nodes = numbers.slice(after, after + 100).map((n) => issue(n));
        const last = after + nodes.length;
        return {
          data: {
            repository: { issues: page(nodes, last < numbers.length, `c${String(last)}`) },
          },
        };
      }
      if (path === '/repos/acme/api/labels') return labels;
      return undefined;
    });

    const batch = await client.readMultiRepoBacklog!(['acme/api'], {
      ...BACKLOG_OPTIONS,
      includeLabels: true,
    });

    const api = batch.get('acme/api');
    expect(api?.ok === true && api.value.openIssues.map((i) => i.number)).toEqual(numbers);
    expect(api?.ok === true && api.value.labels).toHaveLength(130);
    const pages = requests.filter((request) => request.operation === 'KanbaiOpenIssues');
    expect(pages.map((request) => request.variables)).toEqual([
      { owner: 'acme', name: 'api', cursor: 'c100' },
      { owner: 'acme', name: 'api', cursor: 'c200' },
    ]);
    // The issues of the bundle are kept: none is read again over REST.
    expect(requests.some((request) => request.url.pathname === '/repos/acme/api/issues')).toBe(
      false,
    );
  });

  it('reads the open issues over REST when one has more labels than the bundle reads', async () => {
    const issues = Array.from({ length: 3 }, (_, i) => restIssue(i + 1));
    const { client } = forge((request) => {
      if (request.operation === 'KanbaiBacklog') {
        return {
          data: backlogAnswer(request, () => ({
            openIssues: page([issue(1), issue(2, { labels: page([{ name: 'a' }], true) })]),
          })),
        };
      }
      if (request.url.pathname === '/repos/acme/api/issues') return issues;
      return undefined;
    });

    const batch = await client.readMultiRepoBacklog!(['acme/api'], BACKLOG_OPTIONS);

    const api = batch.get('acme/api');
    expect(api?.ok === true && api.value.openIssues).toHaveLength(3);
  });

  it('reads the open issues over REST when one has more assignees than the bundle reads', async () => {
    const issues = Array.from({ length: 3 }, (_, i) => restIssue(i + 1));
    const { client } = forge((request) => {
      if (request.operation === 'KanbaiBacklog') {
        return {
          data: backlogAnswer(request, () => ({
            openIssues: page([
              issue(1),
              issue(2, {
                assignees: page([{ login: 'alice', name: 'Alice', avatarUrl: 'https://a' }], true),
              }),
            ]),
          })),
        };
      }
      if (request.url.pathname === '/repos/acme/api/issues') return issues;
      return undefined;
    });

    const batch = await client.readMultiRepoBacklog!(['acme/api'], BACKLOG_OPTIONS);

    const api = batch.get('acme/api');
    expect(api?.ok === true && api.value.openIssues).toHaveLength(3);
  });

  it('reads the sprint board of open milestones, leaving comments that did not fit to the caller', async () => {
    const { client, requests } = forge((request) => {
      const data: Record<string, unknown> = {};
      for (const { alias } of aliasesOf(request, 'o')) {
        data[alias] = {
          ...repository('acme/api'),
          milestones: page([
            { number: 2, title: 'Sprint 2', state: 'OPEN', description: '', dueOn: null },
            { number: 1, title: 'Sprint 1', state: 'CLOSED', description: '', dueOn: null },
          ]),
          openMilestones: {
            nodes: [
              {
                title: 'Sprint 2',
                issues: page([
                  { ...issue(1), comments: page([comment(1)]) },
                  { ...issue(2), comments: page([comment(2)], true) },
                ]),
              },
            ],
          },
        };
      }
      return { data };
    });

    const batch = await client.readMultiRepoSprintBoard!(['acme/api'], {
      rulesFile: '.kanbai.yaml',
      includeLabels: false,
      team: null,
    });

    expect(requests).toHaveLength(1);
    expect(requests[0]?.query).toContain('states: [OPEN]');
    const api = batch.get('acme/api');
    expect(api?.ok).toBe(true);
    if (api?.ok === true) {
      expect(api.value.milestones.map((m) => m.title)).toEqual(['Sprint 2', 'Sprint 1']);
      const sprint = api.value.milestoneIssues['Sprint 2'];
      expect(sprint?.map((entry) => entry.comments?.map((c) => c.id) ?? null)).toEqual([
        ['1'],
        null,
      ]);
      expect(Object.keys(api.value.milestoneIssues)).toEqual(['Sprint 2']);
    }
  });

  it('leaves out a sprint milestone whose issues go on past the page, to be read over REST', async () => {
    const { client } = forge((request) => {
      const data: Record<string, unknown> = {};
      for (const { alias } of aliasesOf(request, 'o')) {
        data[alias] = {
          ...repository('acme/api'),
          milestones: page([
            { number: 3, title: 'Sprint 3', state: 'OPEN', description: '', dueOn: null },
            { number: 2, title: 'Sprint 2', state: 'OPEN', description: '', dueOn: null },
          ]),
          openMilestones: {
            nodes: [
              {
                title: 'Sprint 3',
                issues: page(
                  Array.from({ length: 100 }, (_, i) => ({
                    ...issue(i + 10),
                    comments: page([]),
                  })),
                  true,
                ),
              },
              { title: 'Sprint 2', issues: page([{ ...issue(1), comments: page([]) }]) },
            ],
          },
        };
      }
      return { data };
    });

    const batch = await client.readMultiRepoSprintBoard!(['acme/api'], {
      rulesFile: '.kanbai.yaml',
      includeLabels: false,
      team: null,
    });

    const api = batch.get('acme/api');
    expect(api?.ok === true && Object.keys(api.value.milestoneIssues)).toEqual(['Sprint 2']);
  });

  it('reads the sprints of the team only, those of other teams left out', async () => {
    const { client, requests } = forge((request) => {
      const data: Record<string, unknown> = {};
      for (const { alias } of aliasesOf(request, 'o')) {
        data[alias] = {
          ...repository('acme/api'),
          milestones: page([
            { number: 3, title: 'Sprint 7 · web', state: 'OPEN', description: '', dueOn: null },
            { number: 2, title: 'Sprint 4 · api', state: 'OPEN', description: '', dueOn: null },
          ]),
          // GitHub keeps the titles that contain the query: the team key is in both.
          openMilestones: {
            nodes: [
              {
                title: 'Sprint 7 · web',
                issues: page([{ ...issue(9), comments: page([]) }]),
              },
              {
                title: 'Sprint 4 · api',
                issues: page([{ ...issue(1), comments: page([]) }]),
              },
            ],
          },
        };
      }
      return { data };
    });

    const batch = await client.readMultiRepoSprintBoard!(['acme/api'], {
      rulesFile: '.kanbai.yaml',
      includeLabels: false,
      team: 'api',
    });

    expect(requests[0]?.query).toContain('query: $sprints');
    expect(requests[0]?.variables['sprints']).toBe('api');
    const api = batch.get('acme/api');
    expect(api?.ok === true && Object.keys(api.value.milestoneIssues)).toEqual(['Sprint 4 · api']);
  });

  it('leaves out a sprint milestone with an issue whose labels do not fit, to be read over REST', async () => {
    const { client } = forge((request) => {
      const data: Record<string, unknown> = {};
      for (const { alias } of aliasesOf(request, 'o')) {
        data[alias] = {
          ...repository('acme/api'),
          milestones: page([
            { number: 2, title: 'Sprint 2', state: 'OPEN', description: '', dueOn: null },
          ]),
          openMilestones: {
            nodes: [
              {
                title: 'Sprint 2',
                issues: page([
                  { ...issue(1), comments: page([]) },
                  {
                    ...issue(2, { labels: page([{ name: 'type:bugfix' }], true) }),
                    comments: page([]),
                  },
                ]),
              },
            ],
          },
        };
      }
      return { data };
    });

    const batch = await client.readMultiRepoSprintBoard!(['acme/api'], {
      rulesFile: '.kanbai.yaml',
      includeLabels: false,
      team: null,
    });

    const api = batch.get('acme/api');
    expect(api?.ok === true && api.value.milestoneIssues).toEqual({});
  });

  it('reads each repository, its default branch and its rules file, null when it has none', async () => {
    const { client, requests } = forge((request) => {
      const data: Record<string, unknown> = {};
      for (const { alias, index } of aliasesOf(request, 'o')) {
        const path = `${String(request.variables[`o${String(index)}`])}/${String(request.variables[`n${String(index)}`])}`;
        data[alias] =
          path === 'acme/bare'
            ? repository(path, { defaultBranchRef: { name: 'develop' }, rulesFile: null })
            : repository(path);
      }
      return { data };
    });

    const batch = await client.readMultiRepoRules!(['acme/api', 'acme/bare'], '.kanbai.yaml');

    expect(requests).toHaveLength(1);
    expect(requests[0]?.variables['rulesExpr']).toBe('HEAD:.kanbai.yaml');
    expect(batch.get('acme/api')).toEqual({
      ok: true,
      value: {
        repository: {
          path: 'acme/api',
          defaultBranch: 'main',
          webUrl: 'https://github.com/acme/api',
        },
        file: RULES,
      },
    });
    expect(batch.get('acme/bare')).toEqual({
      ok: true,
      value: {
        repository: {
          path: 'acme/bare',
          defaultBranch: 'develop',
          webUrl: 'https://github.com/acme/bare',
        },
        file: null,
      },
    });
  });

  it('reads the milestones of each repository in one query', async () => {
    const { client, requests } = forge((request) => {
      const data: Record<string, unknown> = {};
      for (const { alias, index } of aliasesOf(request, 'o')) {
        const name = String(request.variables[`n${String(index)}`]);
        data[alias] = {
          milestones: page(
            name === 'api'
              ? [
                  {
                    number: 2,
                    title: 'Sprint 2',
                    state: 'OPEN',
                    description: 'Start: 2026-11-02',
                    dueOn: '2026-11-13T12:00:00Z',
                  },
                  { number: 1, title: 'Sprint 1', state: 'CLOSED', description: null, dueOn: null },
                ]
              : [],
          ),
        };
      }
      return { data };
    });

    const batch = await client.listMultiRepoMilestones!(['acme/api', 'acme/web']);

    expect(requests).toHaveLength(1);
    const api = batch.get('acme/api');
    expect(api?.ok === true && api.value.map((m) => [m.title, m.state])).toEqual([
      ['Sprint 2', 'open'],
      ['Sprint 1', 'closed'],
    ]);
    expect(api?.ok === true && api.value[0]).toEqual(
      expect.objectContaining({ title: 'Sprint 2', state: 'open', dueDate: '2026-11-13' }),
    );
    expect(batch.get('acme/web')).toEqual({ ok: true, value: [] });
  });
});
