import {
  ForgeAuthError,
  ForgeError,
  ForgeNotFoundError,
  ForgePermissionError,
  ForgeRateLimitError,
  ForgeUnknownAssigneeError,
} from '@kanbai/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fixtureFetch, type Interaction } from '../../test/fixture-fetch.js';
import { githubForgeWith, githubWorld, TEST_TOKEN } from '../../test/github-world.js';
import { createGitHubClient } from './client.js';

const REPO = 'acme/api';
const R = '/repos/acme/api';
const OPEN_ISSUES = `${R}/issues?state=open&per_page=100`;

async function rejection(promise: Promise<unknown>): Promise<Error> {
  return promise.then(
    () => {
      throw new Error('expected a rejection');
    },
    (error: unknown) => error as Error,
  );
}

/** A world issue in GitHub's shape, with some fields changed. */
function worldIssue(number: number, patch: Record<string, unknown> = {}): Record<string, unknown> {
  const recorded = githubWorld.find(
    (interaction) =>
      interaction.request.method === 'GET' &&
      interaction.request.path === `${R}/issues/${String(number)}`,
  );
  return { ...(recorded?.response.body as Record<string, unknown>), ...patch };
}

const get = (path: string, status: number, body: unknown, headers?: Record<string, string>) =>
  ({
    request: { method: 'GET', path },
    response: { status, body, ...(headers ? { headers } : {}) },
  }) satisfies Interaction;

describe('GitHub adapter requests', () => {
  it('sends the token, the API version and the KanbAI user agent', async () => {
    const { client, requests } = githubForgeWith();
    await client.getCurrentUser();
    const [request] = requests;
    expect(request?.url).toBe('https://api.github.com/user');
    expect(request?.headers.get('authorization')).toBe(`Bearer ${TEST_TOKEN}`);
    expect(request?.headers.get('x-github-api-version')).toBe('2022-11-28');
    expect(request?.headers.get('user-agent')).toBe('KanbAI');
    expect(request?.headers.get('accept')).toBe('application/vnd.github+json');
  });

  it('reads the token before every request, so a provider can refresh it', async () => {
    const tokens = ['first', 'second'];
    const mock = fixtureFetch(githubWorld);
    const client = createGitHubClient({
      host: 'github.com',
      token: () => Promise.resolve(tokens.shift() ?? 'none'),
      fetch: mock.fetch,
    });
    await client.getCurrentUser();
    await client.getCurrentUser();
    expect(mock.requests.map((request) => request.headers.get('authorization'))).toEqual([
      'Bearer first',
      'Bearer second',
    ]);
  });

  it('talks to /api/v3 and /api/graphql on GitHub Enterprise Server', async () => {
    const mock = fixtureFetch(
      githubWorld.map((interaction) => ({
        ...interaction,
        request: {
          ...interaction.request,
          path:
            interaction.request.path === '/graphql'
              ? '/api/graphql'
              : `/api/v3${interaction.request.path}`,
        },
      })),
      'https://ghe.example.com',
    );
    const client = createGitHubClient({
      host: 'GHE.example.com/',
      token: () => Promise.resolve('t'),
      fetch: mock.fetch,
    });
    expect(client.host).toBe('ghe.example.com');
    await client.getCurrentUser();
    await client.listLabelEvents(REPO, 2);
    expect(mock.requests.map((request) => request.url)).toEqual([
      'https://ghe.example.com/api/v3/user',
      'https://ghe.example.com/api/graphql',
    ]);
  });
});

describe('GitHub adapter issue listing', () => {
  it('follows the Link header over two pages of issues', async () => {
    const page2 = `https://api.github.com${R}/issues?state=open&per_page=100&page=2`;
    const { client, requests } = githubForgeWith([
      get(OPEN_ISSUES, 200, [worldIssue(1)], {
        link: `<${page2}>; rel="next", <${page2}>; rel="last"`,
      }),
      get(`${R}/issues?state=open&per_page=100&page=2`, 200, [worldIssue(2)], {
        link: `<https://api.github.com${R}/issues?state=open&per_page=100&page=1>; rel="prev"`,
      }),
    ]);
    const issues = await client.listOpenIssues(REPO);
    expect(issues.map((issue) => issue.number)).toEqual([1, 2]);
    expect(requests.map((request) => request.url)).toEqual([
      `https://api.github.com${OPEN_ISSUES}`,
      page2,
    ]);
  });

  it('never sends the token to a next page on another host, and fails instead of a partial list', async () => {
    const { client, requests } = githubForgeWith([
      get(OPEN_ISSUES, 200, [worldIssue(1)], {
        link: '<http://internal.example/steal?page=2>; rel="next"',
      }),
    ]);
    const error = await rejection(client.listOpenIssues(REPO));
    expect(error.constructor).toBe(ForgeError);
    expect(error.message).toContain('http://internal.example');
    expect(requests).toHaveLength(1);
  });

  it('leaves pull requests out of the open issues', async () => {
    const pullRequest = worldIssue(3, {
      number: 5,
      state: 'open',
      html_url: 'https://github.com/acme/api/pull/5',
    });
    const { client, requests } = githubForgeWith([
      get(OPEN_ISSUES, 200, [worldIssue(1), pullRequest, worldIssue(2)]),
      get(`${R}/issues/5`, 200, pullRequest),
      get(`${R}/issues/5/comments?per_page=100`, 200, []),
    ]);
    const issues = await client.listOpenIssues(REPO);
    expect(issues.map((issue) => issue.number)).toEqual([1, 2]);

    // Listed alongside the issues, the pull request is still checked before a write.
    await expect(client.createComment(REPO, 5, 'x')).rejects.toBeInstanceOf(ForgeNotFoundError);
    expect(requests.filter((request) => request.method !== 'GET')).toEqual([]);
    // Nor are its comments read as those of an issue.
    await expect(client.listComments(REPO, 5)).rejects.toBeInstanceOf(ForgeNotFoundError);
  });

  it('maps an issue to a snapshot', async () => {
    const { client } = githubForgeWith();
    expect(await client.getIssue(REPO, 1)).toEqual({
      number: 1,
      title: 'Add login rate limit',
      body: '<!-- kanbai:task v1 -->\n## Description\n\nLimit login attempts.\n\n## Definition of Done\n\n- [ ] Five attempts per minute\n',
      state: 'open',
      labels: ['type:bugfix', 'sp:3'],
      // The REST API gives no display name for assignees.
      assignees: [
        {
          login: 'alice',
          name: null,
          avatarUrl: 'https://avatars.githubusercontent.com/u/1002?v=4',
        },
      ],
      authorLogin: 'bob',
      createdAt: '2026-11-01T09:00:00Z',
      updatedAt: '2026-11-05T12:00:00Z',
      milestone: 'Sprint 2',
      webUrl: 'https://github.com/acme/api/issues/1',
      uploadsUrl: null,
    });
  });

  it('shows a deleted author as ghost and keeps every assignee the forge returns', async () => {
    // Assigned on the forge to alice and bob: KanbAI flags it, the adapter keeps both.
    const assignees = [...(worldIssue(1)['assignees'] as unknown[]), worldIssue(1)['user']];
    const { client } = githubForgeWith([
      get(`${R}/issues/1`, 200, worldIssue(1, { user: null, assignees })),
    ]);
    const issue = await client.getIssue(REPO, 1);
    expect(issue.authorLogin).toBe('ghost');
    expect(issue.assignees.map((user) => user.login)).toEqual(['alice', 'bob']);
  });
});

describe('GitHub adapter errors', () => {
  it('maps 401 to ForgeAuthError, with the login command and without the token', async () => {
    const { client } = githubForgeWith([
      get('/user', 401, {
        message: 'Bad credentials',
        documentation_url: 'https://docs.github.com/rest',
        status: '401',
      }),
    ]);
    const error = await rejection(client.getCurrentUser());
    expect(error).toBeInstanceOf(ForgeAuthError);
    expect(error).toMatchObject({ forge: 'github', host: 'github.com', status: 401 });
    expect(error.message).toContain('gh auth login --hostname github.com');
    expect(error.message).not.toContain(TEST_TOKEN);
  });

  it('maps 403 without rate limit headers to ForgePermissionError, not an auth error', async () => {
    const { client } = githubForgeWith([
      get(
        R,
        403,
        { message: 'Resource not accessible by personal access token' },
        {
          'x-ratelimit-remaining': '4999',
          'x-ratelimit-reset': '1795892400',
        },
      ),
    ]);
    const error = await rejection(client.getRepository(REPO));
    expect(error).toBeInstanceOf(ForgePermissionError);
    expect(error).not.toBeInstanceOf(ForgeAuthError);
    expect(error).toMatchObject({ forge: 'github', host: 'github.com', status: 403 });
    expect(error.message).toContain('permission');
    expect(error.message).not.toContain('gh auth login');
  });

  it('maps 404 to ForgeNotFoundError', async () => {
    const { client } = githubForgeWith();
    const error = await rejection(client.getIssue(REPO, 99));
    expect(error).toBeInstanceOf(ForgeNotFoundError);
    expect(error).toMatchObject({ forge: 'github', host: 'github.com', status: 404 });
    expect(error.message).toBe('Issue acme/api#99 not found on github.com.');
  });

  it('maps 403 with x-ratelimit-remaining 0 to ForgeRateLimitError with the reset time', async () => {
    const { client } = githubForgeWith([
      get(
        OPEN_ISSUES,
        403,
        {
          message: 'API rate limit exceeded for user ID 1001.',
          documentation_url: 'https://docs.github.com/rest/overview/rate-limits-for-the-rest-api',
        },
        {
          'x-ratelimit-limit': '5000',
          'x-ratelimit-remaining': '0',
          'x-ratelimit-reset': '1795892400',
        },
      ),
    ]);
    const error = await rejection(client.listOpenIssues(REPO));
    expect(error).toBeInstanceOf(ForgeRateLimitError);
    expect(error).toMatchObject({ status: 403, resetAt: '2026-11-28T19:00:00.000Z' });
    expect(error.message).toContain('2026-11-28T19:00:00.000Z');
  });

  it('maps 429 with retry-after (secondary rate limit) to ForgeRateLimitError', async () => {
    const { client } = githubForgeWith([
      get(
        '/user',
        429,
        { message: 'You have exceeded a secondary rate limit.' },
        {
          'retry-after': '60',
          // GitHub sends the primary window headers too; their reset is not the wait.
          'x-ratelimit-remaining': '4200',
          'x-ratelimit-reset': '1795892400',
        },
      ),
    ]);
    const before = Date.now();
    const error = await rejection(client.getCurrentUser());
    expect(error).toBeInstanceOf(ForgeRateLimitError);
    const resetAt = Date.parse((error as ForgeRateLimitError).resetAt ?? '');
    expect(resetAt).toBeGreaterThanOrEqual(before + 60_000);
    expect(resetAt).toBeLessThan(before + 120_000);
  });

  it('maps 403 with retry-after (secondary rate limit) to ForgeRateLimitError with that wait', async () => {
    const { client, requests } = githubForgeWith([
      get(
        R,
        403,
        { message: 'You have exceeded a secondary rate limit. Please wait a few minutes.' },
        {
          'retry-after': '120',
          'x-ratelimit-remaining': '4200',
          'x-ratelimit-reset': '1795892400',
        },
      ),
    ]);
    const before = Date.now();
    const error = await rejection(client.getRepository(REPO));
    expect(error).toBeInstanceOf(ForgeRateLimitError);
    expect(error).toMatchObject({ status: 403 });
    const resetAt = Date.parse((error as ForgeRateLimitError).resetAt ?? '');
    expect(resetAt).toBeGreaterThanOrEqual(before + 120_000);
    expect(resetAt).toBeLessThan(before + 180_000);
    // Two minutes is longer than KanbAI waits: the error comes at once.
    expect(requests).toHaveLength(1);
  });

  it('maps a GraphQL RATE_LIMITED error to ForgeRateLimitError', async () => {
    const { client } = githubForgeWith([
      {
        request: {
          method: 'POST',
          path: '/graphql',
          graphql: {
            operation: 'IssueTimeline',
            variables: { owner: 'acme', name: 'api', number: 1, cursor: null },
          },
        },
        response: {
          status: 200,
          headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1795892400' },
          body: {
            errors: [
              { type: 'RATE_LIMITED', message: 'API rate limit exceeded for user ID 1001.' },
            ],
          },
        },
      },
    ]);
    const error = await rejection(client.listLabelEvents(REPO, 1));
    expect(error).toBeInstanceOf(ForgeRateLimitError);
    expect(error).toMatchObject({ resetAt: '2026-11-28T19:00:00.000Z' });
  });

  it('maps a GraphQL NOT_FOUND error, such as a pull request number, to ForgeNotFoundError', async () => {
    const { client } = githubForgeWith([
      {
        request: {
          method: 'POST',
          path: '/graphql',
          graphql: {
            operation: 'IssueTimeline',
            variables: { owner: 'acme', name: 'api', number: 3, cursor: null },
          },
        },
        response: {
          status: 200,
          body: {
            data: { repository: { issue: null } },
            errors: [
              {
                type: 'NOT_FOUND',
                path: ['repository', 'issue'],
                message: 'Could not resolve to an Issue with the number of 3.',
              },
            ],
          },
        },
      },
    ]);
    await expect(client.listLabelEvents(REPO, 3)).rejects.toBeInstanceOf(ForgeNotFoundError);
  });

  it('maps other statuses to ForgeError with the forge message', async () => {
    const { client } = githubForgeWith([get('/user', 502, { message: 'Server Error' })]);
    const error = await rejection(client.getCurrentUser());
    expect(error.constructor).toBe(ForgeError);
    expect(error).toMatchObject({ status: 502 });
    expect(error.message).toContain('Server Error');
  });

  it('maps a network failure to ForgeError without status', async () => {
    const client = createGitHubClient({
      host: 'github.com',
      token: () => Promise.resolve(TEST_TOKEN),
      fetch: () => Promise.reject(new TypeError('fetch failed')),
    });
    const error = await rejection(client.getCurrentUser());
    expect(error.constructor).toBe(ForgeError);
    expect(error).toMatchObject({ status: null });
    expect(error.message).toBe('Cannot reach github.com: fetch failed.');
  });

  it('turns an unexpected payload into a ForgeError naming the field', async () => {
    const { client } = githubForgeWith([get('/user', 200, { name: 'Me' })]);
    const error = await rejection(client.getCurrentUser());
    expect(error.constructor).toBe(ForgeError);
    expect(error.message).toMatch(/unexpected response for The current user: .* at login/);
  });
});

describe('GitHub adapter retries', () => {
  const COMMENTS = `${R}/issues/1/comments`;
  /** A comment of the contract world, as GitHub returns it. */
  const recordedComment = (
    githubWorld.find((interaction) => interaction.request.path === `${COMMENTS}?per_page=100`)
      ?.response.body as unknown[]
  )[0];
  const postComment = (status: number, body: unknown, headers?: Record<string, string>) =>
    ({
      request: { method: 'POST', path: COMMENTS },
      response: { status, body, ...(headers ? { headers } : {}) },
      once: true,
    }) satisfies Interaction;
  const timeline = (response: Interaction['response']): Interaction => ({
    request: {
      method: 'POST',
      path: '/graphql',
      graphql: {
        operation: 'IssueTimeline',
        variables: { owner: 'acme', name: 'api', number: 1, cursor: null },
      },
    },
    response,
    once: true,
  });

  it('retries a GET answered 503, after a backoff', async () => {
    const { client, requests, waits } = githubForgeWith([
      { ...get('/user', 503, { message: 'Service Unavailable' }), once: true },
    ]);
    const user = await client.getCurrentUser();
    expect(user.login).toBeTruthy();
    expect(requests.map((request) => request.url)).toEqual([
      'https://api.github.com/user',
      'https://api.github.com/user',
    ]);
    expect(waits).toEqual([1000]);
  });

  it('retries a secondary rate limit, waiting the Retry-After it gives', async () => {
    const { client, requests, waits } = githubForgeWith([
      {
        ...get(
          `${R}/issues/1`,
          403,
          { message: 'You have exceeded a secondary rate limit.' },
          { 'retry-after': '5', 'x-ratelimit-remaining': '4200' },
        ),
        once: true,
      },
    ]);
    const issue = await client.getIssue(REPO, 1);
    expect(issue.number).toBe(1);
    expect(requests).toHaveLength(2);
    expect(waits).toHaveLength(1);
    expect(waits[0]).toBeGreaterThan(4000);
    expect(waits[0]).toBeLessThanOrEqual(5000);
  });

  it('retries a POST refused by a rate limit, since GitHub did not act on it', async () => {
    const { client, requests } = githubForgeWith([
      postComment(429, { message: 'You have exceeded a secondary rate limit.' }),
      postComment(201, recordedComment),
    ]);
    await client.createComment(REPO, 1, 'Sprint started.');
    expect(requests.map((request) => request.method)).toEqual(['GET', 'POST', 'POST']);
  });

  it('never sends a POST again after a 502: GitHub may have created the comment', async () => {
    const { client, requests, waits } = githubForgeWith([
      postComment(502, { message: 'Server Error' }),
      postComment(201, recordedComment),
    ]);
    const error = await rejection(client.createComment(REPO, 1, 'Sprint started.'));
    expect(error).toMatchObject({ status: 502 });
    expect(requests.map((request) => request.method)).toEqual(['GET', 'POST']);
    expect(waits).toEqual([]);
  });

  it('retries a GraphQL query answered 502', async () => {
    const { client, requests } = githubForgeWith([
      timeline({ status: 502, body: { message: 'Server Error' } }),
    ]);
    expect(await client.listLabelEvents(REPO, 1)).not.toEqual([]);
    expect(requests).toHaveLength(2);
  });

  it('gives up after three attempts, with backoffs of 1 s then 2 s', async () => {
    const { client, requests, waits } = githubForgeWith([
      get('/user', 503, { message: 'Service Unavailable' }),
    ]);
    const error = await rejection(client.getCurrentUser());
    expect(error).toBeInstanceOf(ForgeError);
    expect(error).toMatchObject({ status: 503 });
    expect(requests).toHaveLength(3);
    expect(waits).toEqual([1000, 2000]);
  });

  it('does not wait for a rate limit that resets in more than a minute', async () => {
    const { client, requests, waits } = githubForgeWith([
      get(
        '/user',
        403,
        { message: 'API rate limit exceeded for user ID 1001.' },
        {
          'x-ratelimit-remaining': '0',
          'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 3600),
        },
      ),
    ]);
    await expect(client.getCurrentUser()).rejects.toBeInstanceOf(ForgeRateLimitError);
    expect(requests).toHaveLength(1);
    expect(waits).toEqual([]);
  });

  it('turns a malformed GraphQL error into a ForgeError, not a crash', async () => {
    const { client } = githubForgeWith([timeline({ status: 200, body: { errors: [null] } })]);
    const error = await rejection(client.listLabelEvents(REPO, 1));
    expect(error.constructor).toBe(ForgeError);
    expect(error.message).toContain('github.com returned an unexpected response');
    expect(error.message).toContain('errors.0');
  });
});

describe('GitHub adapter files', () => {
  it('throws ForgeNotFoundError for a file of a missing repository', async () => {
    const { client } = githubForgeWith([
      get('/repos/acme/missing/contents/.kanbai.yaml', 404, { message: 'Not Found' }),
    ]);
    await expect(client.readFile('acme/missing', '.kanbai.yaml')).rejects.toBeInstanceOf(
      ForgeNotFoundError,
    );
  });

  it('decodes UTF-8 content and encodes nested paths segment by segment', async () => {
    const text = 'title: Café ✓\n';
    const { client, requests } = githubForgeWith([
      get(`${R}/contents/docs/my%20notes.md`, 200, {
        type: 'file',
        encoding: 'base64',
        content: Buffer.from(text).toString('base64'),
      }),
    ]);
    expect(await client.readFile(REPO, 'docs/my notes.md')).toBe(text);
    expect(requests[0]?.url).toBe(`https://api.github.com${R}/contents/docs/my%20notes.md`);
  });

  it('returns null for a directory', async () => {
    const { client } = githubForgeWith([
      get(`${R}/contents/docs`, 200, [{ type: 'file', name: 'a.md', path: 'docs/a.md' }]),
    ]);
    expect(await client.readFile(REPO, 'docs')).toBeNull();
  });

  it('refuses a path that is not owner/name', async () => {
    const { client, requests } = githubForgeWith();
    await expect(client.getRepository('group/sub/web')).rejects.toBeInstanceOf(ForgeNotFoundError);
    expect(requests).toEqual([]);
  });
});

describe('GitHub adapter milestones', () => {
  it('resolves milestone titles once per repository', async () => {
    const { client, requests } = githubForgeWith();
    await client.updateIssue(REPO, 2, { milestone: 'Sprint 2' });
    await client.listIssuesByMilestone(REPO, 'Sprint 2');
    const milestoneLoads = requests.filter((request) => request.url.includes('/milestones?'));
    expect(milestoneLoads).toHaveLength(1);
  });

  it('reloads the milestones when a title is missing from a list no longer fresh', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const recorded = githubWorld.find(
      (interaction) => interaction.request.path === `${R}/milestones?state=all&per_page=100`,
    );
    const milestones = recorded?.response.body as Record<string, unknown>[];
    const sprint3 = { ...milestones[1], number: 3, title: 'Sprint 3' };
    let loads = 0;
    const mock = fixtureFetch([
      get(`${R}/issues?milestone=3&state=all&per_page=100`, 200, []),
      ...githubWorld,
    ]);
    const client = createGitHubClient({
      host: 'github.com',
      token: () => Promise.resolve(TEST_TOKEN),
      fetch: (input, init) => {
        if (input.includes('/milestones?')) {
          loads += 1;
          // Sprint 3 is created on the forge between the two loads.
          return Promise.resolve(
            Response.json(loads === 1 ? milestones : [...milestones, sprint3]),
          );
        }
        return mock.fetch(input, init);
      },
    });
    expect(await client.listIssuesByMilestone(REPO, 'Sprint 1')).toHaveLength(1);
    vi.setSystemTime(Date.now() + 5_000);
    expect(await client.listIssuesByMilestone(REPO, 'Sprint 3')).toEqual([]);
    vi.useRealTimers();
    expect(loads).toBe(2);
    expect(mock.requests.map((request) => request.url)).toContain(
      `https://api.github.com${R}/issues?milestone=3&state=all&per_page=100`,
    );
  });

  describe('when a cached milestone was renamed and replaced on the forge', () => {
    const MILESTONES = `${R}/milestones?state=all&per_page=100`;
    const recorded = githubWorld.find((interaction) => interaction.request.path === MILESTONES);
    const [sprint1, sprint2] = recorded?.response.body as Record<string, unknown>[];
    const renamed = { ...sprint2, title: 'Sprint 2 (old)' };
    const replacement = { ...sprint2, number: 3, title: 'Sprint 2', description: 'Replacement.' };

    /** The cache holds Sprint 2 as #2, then #2 is renamed and a new Sprint 2 (#3) is created. */
    async function renamedForge(extra: Interaction[] = []) {
      const forge = githubForgeWith([
        { ...get(MILESTONES, 200, [sprint1, sprint2]), once: true },
        get(MILESTONES, 200, [sprint1, renamed, replacement]),
        get(`${R}/milestones/2`, 200, renamed),
        get(`${R}/milestones/3`, 200, replacement),
        ...extra,
      ]);
      await forge.client.listMilestones(REPO);
      return forge;
    }

    afterEach(() => {
      vi.useRealTimers();
    });

    it('lists the issues of the new milestone once the list is no longer fresh', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const { client, requests } = await renamedForge([
        get(`${R}/issues?milestone=3&state=all&per_page=100`, 200, [worldIssue(1)]),
      ]);
      vi.setSystemTime(Date.now() + 5_000);
      expect(await client.listIssuesByMilestone(REPO, 'Sprint 2')).toHaveLength(1);
      expect(requests.map((request) => request.url)).not.toContain(
        `https://api.github.com${R}/issues?milestone=2&state=all&per_page=100`,
      );
    });

    it('assigns the new milestone', async () => {
      const { client, requests } = await renamedForge([
        {
          request: { method: 'PATCH', path: `${R}/issues/2`, body: { milestone: 3 } },
          response: { status: 200, body: worldIssue(2, { milestone: replacement }) },
        },
      ]);
      const updated = await client.updateIssue(REPO, 2, { milestone: 'Sprint 2' });
      expect(updated.milestone).toBe('Sprint 2');
      expect(requests.at(-1)?.body).toEqual({ milestone: 3 });
    });

    it('closes the new milestone, not the renamed one', async () => {
      const { client, requests } = await renamedForge([
        {
          request: { method: 'PATCH', path: `${R}/milestones/3`, body: { state: 'closed' } },
          response: { status: 200, body: { ...replacement, state: 'closed' } },
        },
      ]);
      const closed = await client.updateMilestone(REPO, 'Sprint 2', { state: 'closed' });
      expect(closed).toMatchObject({ title: 'Sprint 2', state: 'closed' });
      expect(requests.filter((request) => request.method === 'PATCH').map((r) => r.url)).toEqual([
        `https://api.github.com${R}/milestones/3`,
      ]);
    });
  });

  it('reloads the milestones when a cached milestone was deleted on the forge', async () => {
    const MILESTONES = `${R}/milestones?state=all&per_page=100`;
    const recorded = githubWorld.find((interaction) => interaction.request.path === MILESTONES);
    const [sprint1, sprint2] = recorded?.response.body as Record<string, unknown>[];
    const { client } = githubForgeWith([
      { ...get(MILESTONES, 200, [sprint1, sprint2]), once: true },
      get(MILESTONES, 200, [sprint1]),
      get(`${R}/milestones/2`, 404, { message: 'Not Found' }),
    ]);
    await client.listMilestones(REPO);
    await expect(client.updateIssue(REPO, 2, { milestone: 'Sprint 2' })).rejects.toBeInstanceOf(
      ForgeNotFoundError,
    );
    expect(await client.listIssuesByMilestone(REPO, 'Sprint 2')).toEqual([]);
  });

  it('lists no issue of a milestone missing from a list read moments ago, without reading again', async () => {
    const MILESTONES = `${R}/milestones?state=all&per_page=100`;
    const recorded = githubWorld.find((interaction) => interaction.request.path === MILESTONES);
    const [sprint1] = recorded?.response.body as Record<string, unknown>[];
    const { client, requests } = githubForgeWith([get(MILESTONES, 200, [sprint1])]);
    await client.listMilestones(REPO);
    expect(await client.listIssuesByMilestone(REPO, 'Sprint 9')).toEqual([]);
    expect(requests.map((request) => request.url)).toEqual([`https://api.github.com${MILESTONES}`]);
  });

  it('lists the issues of a milestone listed moments ago without reading it again', async () => {
    const MILESTONES = `${R}/milestones?state=all&per_page=100`;
    const recorded = githubWorld.find((interaction) => interaction.request.path === MILESTONES);
    const [sprint1, sprint2] = recorded?.response.body as Record<string, unknown>[];
    const { client, requests } = githubForgeWith([
      get(MILESTONES, 200, [sprint1, sprint2]),
      get(`${R}/issues?milestone=2&state=all&per_page=100`, 200, [worldIssue(1)]),
    ]);
    await client.listMilestones(REPO);
    expect(await client.listIssuesByMilestone(REPO, 'Sprint 2')).toHaveLength(1);
    expect(requests.map((request) => request.url)).toEqual([
      `https://api.github.com${MILESTONES}`,
      `https://api.github.com${R}/issues?milestone=2&state=all&per_page=100`,
    ]);
  });

  it('removes a due date with due_on null', async () => {
    const { client, requests } = githubForgeWith([
      {
        request: { method: 'PATCH', path: `${R}/milestones/1`, body: { due_on: null } },
        response: {
          status: 200,
          body: {
            number: 1,
            title: 'Sprint 1',
            state: 'closed',
            description: 'Started on 2026-11-02. Closed on 2026-11-16.',
            due_on: null,
          },
        },
      },
    ]);
    const updated = await client.updateMilestone(REPO, 'Sprint 1', { dueDate: null });
    expect(updated).toEqual({
      title: 'Sprint 1',
      state: 'closed',
      description: 'Started on 2026-11-02. Closed on 2026-11-16.',
    });
    expect(requests.at(-1)?.body).toEqual({ due_on: null });
  });
});

describe('GitHub adapter labels and comments', () => {
  it('throws ForgeNotFoundError when removing a label from a missing issue', async () => {
    const { client } = githubForgeWith();
    await expect(client.removeLabels(REPO, 99, ['blocked'])).rejects.toBeInstanceOf(
      ForgeNotFoundError,
    );
  });

  it('removes only the labels the issue has, compared case-insensitively', async () => {
    const { client, requests } = githubForgeWith([
      {
        request: { method: 'DELETE', path: `${R}/issues/1/labels/sp%3A3` },
        response: { status: 200, body: [] },
      },
      {
        // Removed by someone else between the read and the delete.
        request: { method: 'DELETE', path: `${R}/issues/1/labels/type%3Abugfix` },
        response: { status: 404, body: { message: 'Label does not exist' } },
      },
    ]);
    await client.removeLabels(REPO, 1, ['SP:3', 'type:bugfix', 'blocked']);
    expect(requests.map((request) => `${request.method} ${request.url}`)).toEqual([
      `GET https://api.github.com${R}/issues/1`,
      `DELETE https://api.github.com${R}/issues/1/labels/type%3Abugfix`,
      `DELETE https://api.github.com${R}/issues/1/labels/sp%3A3`,
    ]);
  });

  it('writes nothing to a pull request', async () => {
    const { client, requests } = githubForgeWith();
    await expect(client.updateIssue(REPO, 3, { state: 'open' })).rejects.toBeInstanceOf(
      ForgeNotFoundError,
    );
    await expect(client.addLabels(REPO, 3, ['blocked'])).rejects.toBeInstanceOf(ForgeNotFoundError);
    await expect(client.createComment(REPO, 3, 'x')).rejects.toBeInstanceOf(ForgeNotFoundError);
    expect(requests.map((request) => request.method)).toEqual(['GET', 'GET', 'GET']);
  });

  it('sends nothing when adding no label', async () => {
    const { client, requests } = githubForgeWith();
    await client.addLabels(REPO, 1, []);
    expect(requests).toEqual([]);
  });

  it('closes an issue as completed unless asked otherwise', async () => {
    const { client, requests } = githubForgeWith([
      {
        request: { method: 'PATCH', path: `${R}/issues/2`, body: { state: 'closed' } },
        response: { status: 200, body: worldIssue(2, { state: 'closed' }) },
      },
    ]);
    expect((await client.updateIssue(REPO, 2, { state: 'closed' })).state).toBe('closed');
    expect(requests.at(-1)?.body).toEqual({ state: 'closed' });
  });

  it('sends the close reason when it is given', async () => {
    const { client, requests } = githubForgeWith([
      {
        request: {
          method: 'PATCH',
          path: `${R}/issues/2`,
          body: { state: 'closed', state_reason: 'not_planned' },
        },
        response: { status: 200, body: worldIssue(2, { state: 'closed' }) },
      },
      {
        request: {
          method: 'PATCH',
          path: `${R}/issues/2`,
          body: { state: 'closed', state_reason: 'completed' },
        },
        response: { status: 200, body: worldIssue(2, { state: 'closed' }) },
      },
    ]);
    await client.updateIssue(REPO, 2, { state: 'closed', closeAsNotPlanned: true });
    await client.updateIssue(REPO, 2, { state: 'closed', closeAsNotPlanned: false });
    const patches = requests.filter((request) => request.method === 'PATCH');
    expect(patches.map((request) => request.body)).toEqual([
      { state: 'closed', state_reason: 'not_planned' },
      { state: 'closed', state_reason: 'completed' },
    ]);
  });
});

describe('GitHub adapter assignees', () => {
  // GitHub's answer to a login it cannot assign to the repository's issues.
  const invalidAssignee = (login: string) => ({
    status: 422,
    body: {
      message: 'Validation Failed',
      errors: [{ value: login, resource: 'Issue', field: 'assignees', code: 'invalid' }],
      documentation_url: 'https://docs.github.com/rest/issues/issues#update-an-issue',
    },
  });

  it('maps a 422 on assignees to ForgeUnknownAssigneeError, on update and on create', async () => {
    const { client } = githubForgeWith([
      {
        request: { method: 'PATCH', path: `${R}/issues/2`, body: { assignees: ['ghost'] } },
        response: invalidAssignee('ghost'),
      },
      {
        request: {
          method: 'POST',
          path: `${R}/issues`,
          body: { title: 'New', body: '', labels: [], assignees: ['ghost'] },
        },
        response: invalidAssignee('ghost'),
      },
    ]);
    const onUpdate = await rejection(client.updateIssue(REPO, 2, { assignee: 'ghost' }));
    expect(onUpdate).toBeInstanceOf(ForgeUnknownAssigneeError);
    expect(onUpdate).toMatchObject({ login: 'ghost', forge: 'github', status: 422 });
    const onCreate = await rejection(
      client.createIssue(REPO, { title: 'New', body: '', labels: [], assignee: 'ghost' }),
    );
    expect(onCreate).toBeInstanceOf(ForgeUnknownAssigneeError);
  });

  it('keeps any other 422 a ForgeError', async () => {
    const { client } = githubForgeWith([
      {
        request: {
          method: 'PATCH',
          path: `${R}/issues/2`,
          body: { title: '', assignees: ['bob'] },
        },
        response: {
          status: 422,
          body: {
            message: 'Validation Failed',
            errors: [{ resource: 'Issue', field: 'title', code: 'missing_field' }],
          },
        },
      },
    ]);
    const error = await rejection(client.updateIssue(REPO, 2, { title: '', assignee: 'bob' }));
    expect(error).toBeInstanceOf(ForgeError);
    expect(error).not.toBeInstanceOf(ForgeUnknownAssigneeError);
  });
});

describe('GitHub adapter timelines', () => {
  const timelinePage = (cursor: string | null, page: Record<string, unknown>): Interaction => ({
    request: {
      method: 'POST',
      path: '/graphql',
      graphql: {
        operation: 'IssueTimeline',
        variables: { owner: 'acme', name: 'api', number: 7, cursor },
      },
    },
    response: { status: 200, body: { data: { repository: { issue: page } } } },
  });
  const event = (typename: string, label: string, createdAt: string) => ({
    __typename: typename,
    createdAt,
    actor: { __typename: 'User', login: 'alice' },
    label: { name: label },
  });

  const paged = githubForgeWith([
    timelinePage(null, {
      timelineItems: {
        pageInfo: { hasNextPage: true, endCursor: 'Y3Vyc29yOjEwMA==' },
        nodes: [event('LabeledEvent', 'sp:2', '2026-11-02T09:00:00Z')],
      },
    }),
    timelinePage('Y3Vyc29yOjEwMA==', {
      timelineItems: {
        pageInfo: { hasNextPage: false, endCursor: 'Y3Vyc29yOjEwMQ==' },
        nodes: [
          event('UnlabeledEvent', 'sp:2', '2026-11-05T09:00:00Z'),
          // A deleted user is shown as ghost.
          { ...event('LabeledEvent', 'ready', '2026-11-07T09:00:00Z'), actor: null },
        ],
      },
    }),
  ]);

  it('reads the timeline over several pages', async () => {
    expect(await paged.client.listLabelEvents(REPO, 7)).toEqual([
      { label: 'sp:2', action: 'added', actor: 'alice', createdAt: '2026-11-02T09:00:00Z' },
      { label: 'sp:2', action: 'removed', actor: 'alice', createdAt: '2026-11-05T09:00:00Z' },
      { label: 'ready', action: 'added', actor: 'ghost', createdAt: '2026-11-07T09:00:00Z' },
    ]);
  });
});

describe('GitHub adapter linked pull requests', () => {
  const pullRequest = (url: string, title: string, state: 'OPEN' | 'CLOSED' | 'MERGED') => ({
    url,
    number: Number(url.split('/').at(-1)),
    title,
    merged: state === 'MERGED',
    state,
    repository: { nameWithOwner: url.split('/').slice(3, 5).join('/') },
  });
  const graphql = (operation: string, cursor: string | null, data: unknown) => ({
    request: {
      method: 'POST' as const,
      path: '/graphql',
      graphql: { operation, variables: { owner: 'acme', name: 'api', number: 1, cursor } },
    },
    response: { status: 200, body: { data: { repository: { issue: data } } } },
  });
  const timeline = (nodes: unknown[], endCursor: string | null) => ({
    timelineItems: { pageInfo: { hasNextPage: endCursor !== null, endCursor }, nodes },
  });

  it('adds the pull requests that mention the issue to the closing ones, each once, every page read', async () => {
    const { client } = githubForgeWith([
      graphql('ClosingPullRequests', null, {
        closedByPullRequestsReferences: {
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: [
            pullRequest('https://github.com/acme/api/pull/8', 'Abandoned fix', 'CLOSED'),
            pullRequest('https://github.com/acme/api/pull/9', 'Fix it', 'OPEN'),
          ],
        },
      }),
      graphql(
        'ReferencingPullRequests',
        null,
        timeline(
          [
            {
              source: {
                __typename: 'PullRequest',
                ...pullRequest('https://github.com/acme/api/pull/9', 'Fix it', 'OPEN'),
              },
            },
            { source: { __typename: 'Issue' } },
            {
              source: {
                __typename: 'PullRequest',
                ...pullRequest('https://github.com/acme/api/pull/12', 'Old try', 'CLOSED'),
              },
            },
          ],
          'page-2',
        ),
      ),
      graphql(
        'ReferencingPullRequests',
        'page-2',
        timeline(
          [
            {
              source: {
                __typename: 'PullRequest',
                ...pullRequest(
                  'https://github.com/acme/web/pull/10',
                  'Use the new endpoint',
                  'OPEN',
                ),
              },
            },
            {
              source: {
                __typename: 'PullRequest',
                ...pullRequest('https://github.com/acme/api/pull/11', 'Prepare the fix', 'MERGED'),
              },
            },
          ],
          null,
        ),
      ),
    ]);
    expect(await client.getLinkedChangeRequests(REPO, 1)).toEqual([
      {
        url: 'https://github.com/acme/api/pull/9',
        path: 'acme/api',
        number: 9,
        title: 'Fix it',
        merged: false,
        closes: true,
      },
      {
        url: 'https://github.com/acme/web/pull/10',
        path: 'acme/web',
        number: 10,
        title: 'Use the new endpoint',
        merged: false,
        closes: false,
      },
      {
        url: 'https://github.com/acme/api/pull/11',
        path: 'acme/api',
        number: 11,
        title: 'Prepare the fix',
        merged: true,
        closes: false,
      },
    ]);
  });
});

describe('GitHub assignees', () => {
  it('lists the assignees of the repository, sorted by login', async () => {
    const { client } = githubForgeWith([
      get(`${R}/assignees?per_page=100`, 200, [
        { login: 'zoe', avatar_url: 'https://avatars/zoe' },
        { login: 'alice', name: 'Alice', avatar_url: 'https://avatars/alice' },
      ]),
    ]);
    expect(await client.listAssignableUsers(REPO)).toEqual([
      { login: 'alice', name: 'Alice', avatarUrl: 'https://avatars/alice' },
      { login: 'zoe', name: null, avatarUrl: 'https://avatars/zoe' },
    ]);
  });
});

describe('GitHub issue checks', () => {
  it('skips the redundant GET /issues/:n inside listComments once an issue is already known', async () => {
    const { client, requests } = githubForgeWith();
    await client.getIssue(REPO, 1);
    const before = requests.length;
    const comments = await client.listComments(REPO, 1);
    expect(comments).toHaveLength(2);
    const added = requests.slice(before).map((r) => new URL(r.url).pathname);
    expect(added).toEqual([`${R}/issues/1/comments`]);
  });
  it('knows the issues of a list: their comments are read without GET /issues/:n', async () => {
    const { client, requests } = githubForgeWith();
    await client.listOpenIssues(REPO);
    const before = requests.length;
    await client.listComments(REPO, 1);
    const added = requests.slice(before).map((r) => new URL(r.url).pathname);
    expect(added).toEqual([`${R}/issues/1/comments`]);
  });
  it('matches known issues regardless of repository path case', async () => {
    const { client, requests } = githubForgeWith([
      get('/repos/Acme/API/issues/1', 200, worldIssue(1)),
      get('/repos/Acme/API/issues/1/comments?per_page=100', 200, []),
    ]);
    await client.getIssue(REPO, 1);
    const before = requests.length;
    await client.listComments('Acme/API', 1);
    const added = requests.slice(before).map((r) => new URL(r.url).pathname);
    expect(added).toEqual(['/repos/Acme/API/issues/1/comments']);
  });
});
