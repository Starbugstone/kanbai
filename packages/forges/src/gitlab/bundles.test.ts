import { ForgeError, ForgeNotFoundError, type UserConfig } from '@kanbai/core';
import { describe, expect, it } from 'vitest';
import { instantSleep } from '../../test/fixture-fetch.js';
import { aliasesOf, page, routeFetch, type RoutedRequest } from '../../test/route-fetch.js';
import { GITLAB_COMPLEXITY_LIMIT, gitlabComplexity } from '../graphql-cost.js';
import { createServices } from '../services.js';
import { createGitLabClient } from './client.js';

const RULES = 'version: 1\ntypes:\n  bugfix: { storyPoints: optional }\n';
const AT = '2026-11-02T09:00:00Z';
const WEB = 'group/sub/web';
const API = '/api/v4/projects/group%2Fsub%2Fweb';

function issue(iid: number, patch: Record<string, unknown> = {}) {
  return {
    iid: String(iid),
    title: `Task ${String(iid)}`,
    description: 'Details',
    state: 'opened',
    createdAt: AT,
    updatedAt: AT,
    webUrl: `https://gitlab.example.com/${WEB}/-/issues/${String(iid)}`,
    author: { username: 'bob' },
    milestone: null,
    labels: page([{ title: 'type:bugfix' }]),
    assignees: page([]),
    ...patch,
  };
}

function note(id: number, system = false) {
  return {
    id: `gid://gitlab/Note/${String(id)}`,
    system,
    author: { username: 'alice' },
    body: `Note ${String(id)}`,
    createdAt: AT,
    updatedAt: AT,
  };
}

function milestone(title: string, state: 'active' | 'closed', startDate: string | null = null) {
  return { title, state, description: '', startDate, dueDate: null };
}

function project(path: string, patch: Record<string, unknown> = {}) {
  return {
    id: 'gid://gitlab/Project/7',
    fullPath: path,
    webUrl: `https://gitlab.example.com/${path}`,
    repository: { rootRef: 'main', blobs: { nodes: [{ rawBlob: RULES }] } },
    ...patch,
  };
}

const restIssue = (iid: number) => ({
  iid,
  project_id: 7,
  title: `Task ${String(iid)}`,
  description: null,
  state: 'opened',
  labels: ['type:bugfix'],
  assignees: [],
  author: { id: 2, username: 'bob' },
  milestone: null,
  created_at: AT,
  updated_at: AT,
  web_url: `https://gitlab.example.com/${WEB}/-/issues/${String(iid)}`,
});

function gitlab(
  route: (request: RoutedRequest) => object | Response | undefined,
  { nativeStatuses = false }: { nativeStatuses?: boolean } = {},
) {
  const mock = routeFetch((request) => {
    // GitLab refuses a query over its complexity limit before running it.
    if (request.url.pathname === '/api/graphql') {
      const score = gitlabComplexity(request.query, request.variables);
      if (score > GITLAB_COMPLEXITY_LIMIT) {
        return { errors: [{ message: `Query has complexity of ${String(score)}` }] };
      }
    }
    return route(request);
  });
  const client = createGitLabClient({
    host: 'gitlab.example.com',
    token: () => Promise.resolve('glpat-test'),
    fetch: mock.fetch,
    retry: { sleep: instantSleep([]) },
    nativeStatuses,
  });
  return { client, requests: mock.requests };
}

const BACKLOG_OPTIONS = { rulesFile: '.kanbai.yaml', includeLabels: true, includeMilestones: true };

/** A backlog answer for every project of a batched query, `patch` deciding per path. */
function backlogAnswer(request: RoutedRequest, patch: (path: string) => unknown = () => ({})) {
  const data: Record<string, unknown> = {};
  for (const { alias, value } of aliasesOf(request, 'p')) {
    const path = String(value);
    const changed = patch(path);
    data[alias] =
      changed === null
        ? null
        : {
            ...project(path),
            labels: page([]),
            milestones: page([]),
            openIssues: page([issue(1)]),
            ...(changed as object),
          };
  }
  return data;
}

describe('GitLab task bundle', () => {
  const taskAnswer = (issuePatch: Record<string, unknown> | null) => ({
    data: {
      project: {
        ...project(WEB),
        labels: page([
          { title: 'type:bugfix', color: '#1D76DB', description: 'Defined by the parent group' },
        ]),
        milestones: page([milestone('Sprint 4', 'active')]),
        issue:
          issuePatch === null
            ? null
            : { ...issue(1, issuePatch), notes: page([note(50), note(51, true)]) },
      },
    },
  });

  it('reads the task with its history events, its group labels and its group milestone', async () => {
    const { client, requests } = gitlab((request) => {
      const path = request.url.pathname;
      if (path === '/api/graphql') {
        return taskAnswer({ milestone: { title: 'Release 1', groupMilestone: true } });
      }
      if (path === `${API}/issues/1/resource_label_events`) {
        return [
          {
            action: 'add',
            label: { name: 'status:in-progress' },
            user: { id: 1, username: 'alice' },
            created_at: AT,
          },
        ];
      }
      if (path === `${API}/issues/1/resource_state_events`) {
        return [{ state: 'closed', user: { id: 2, username: 'bob' }, created_at: AT }];
      }
      if (path.endsWith('/closed_by') || path.endsWith('/related_merge_requests')) {
        return [
          {
            iid: 9,
            title: 'Fix the login',
            state: 'merged',
            web_url: `https://gitlab.example.com/${WEB}/-/merge_requests/9`,
            references: { full: `${WEB}!9` },
          },
        ];
      }
      return undefined;
    });

    const bundle = await client.readTaskBundle!(WEB, 1, {
      rulesFile: '.kanbai.yaml',
      includeLabels: true,
    });

    const graphql = requests.find((request) => request.url.pathname === '/api/graphql');
    expect(graphql?.query).toContain('includeAncestorGroups: true');
    expect(bundle.labels).toEqual([
      { name: 'type:bugfix', color: '#1d76db', description: 'Defined by the parent group' },
    ]);
    // As over REST, the issue keeps the title of its parent group's milestone.
    expect(bundle.issue?.milestone).toBe('Release 1');
    expect(bundle.comments.map((comment) => comment.id)).toEqual(['1:50']);
    expect(bundle.labelEvents).toEqual([
      { label: 'status:in-progress', action: 'added', actor: 'alice', createdAt: AT },
    ]);
    expect(bundle.stateEvents).toEqual([{ action: 'closed', actor: 'bob', createdAt: AT }]);
    expect(bundle.linkedChangeRequests).toEqual([
      {
        url: `https://gitlab.example.com/${WEB}/-/merge_requests/9`,
        path: WEB,
        number: 9,
        title: 'Fix the login',
        merged: true,
        closes: true,
      },
    ]);
    expect(bundle.file).toBe(RULES);
  });

  it('gives no issue for a merge request number, whatever the event reads answer', async () => {
    // A merge request iid is no issue iid: GraphQL answers null, the REST event reads 404.
    const { client } = gitlab((request) =>
      request.url.pathname === '/api/graphql'
        ? taskAnswer(null)
        : Response.json({ message: '404 Issue Not Found' }, { status: 404 }),
    );

    const bundle = await client.readTaskBundle!(WEB, 3, {
      rulesFile: '.kanbai.yaml',
      includeLabels: false,
    });

    expect(bundle.issue).toBeNull();
    expect(bundle.repository.path).toBe(WEB);
  });

  it('reads comments that did not fit over REST, every one of them', async () => {
    const notes = Array.from({ length: 120 }, (_, i) => ({
      id: i + 1,
      body: `Note ${String(i + 1)}`,
      author: { id: 1, username: 'alice' },
      created_at: AT,
      updated_at: AT,
      system: false,
    }));
    const { client } = gitlab((request) => {
      const path = request.url.pathname;
      if (path === '/api/graphql') {
        return {
          data: {
            project: {
              ...project(WEB),
              milestones: page([]),
              issue: { ...issue(1), notes: page([note(1)], true) },
            },
          },
        };
      }
      if (path === `${API}/issues/1/notes`) return notes;
      return [];
    });

    const bundle = await client.readTaskBundle!(WEB, 1, {
      rulesFile: '.kanbai.yaml',
      includeLabels: false,
    });

    expect(bundle.comments).toHaveLength(120);
  });

  it('fails with "not found" when GraphQL finds no project (renamed: read over REST by the caller)', async () => {
    const { client } = gitlab((request) =>
      request.url.pathname === '/api/graphql' ? { data: { project: null } } : [],
    );

    await expect(
      client.readTaskBundle!(WEB, 1, { rulesFile: '.kanbai.yaml', includeLabels: false }),
    ).rejects.toBeInstanceOf(ForgeNotFoundError);
  });
});

describe('GitLab batched reads', () => {
  it('reads the labels of parent groups and keeps the title of a group milestone', async () => {
    const { client, requests } = gitlab((request) => ({
      data: backlogAnswer(request, () => ({
        openIssues: page([issue(1, { milestone: { title: 'Release 1', groupMilestone: true } })]),
      })),
    }));

    const batch = await client.readMultiRepoBacklog!([WEB], BACKLOG_OPTIONS);

    expect(requests[0]?.query).toContain('includeAncestorGroups: true');
    const web = batch.get(WEB);
    expect(web?.ok === true && web.value.openIssues[0]?.milestone).toBe('Release 1');
  });

  it('gives the uploaded avatar of an assignee as an absolute URL, as REST does', async () => {
    const { client } = gitlab((request) => ({
      data: backlogAnswer(request, () => ({
        openIssues: page([
          issue(1, {
            assignees: page([
              {
                username: 'alice',
                name: 'Alice',
                avatarUrl: '/uploads/-/system/user/avatar/12/avatar.png',
              },
              {
                username: 'bob',
                name: null,
                avatarUrl: 'https://secure.gravatar.com/avatar/bob?s=80&d=identicon',
              },
            ]),
          }),
        ]),
      })),
    }));

    const batch = await client.readMultiRepoBacklog!([WEB], BACKLOG_OPTIONS);

    const web = batch.get(WEB);
    expect(web?.ok === true && web.value.openIssues[0]?.assignees).toEqual([
      {
        login: 'alice',
        name: 'Alice',
        avatarUrl: 'https://gitlab.example.com/uploads/-/system/user/avatar/12/avatar.png',
      },
      {
        login: 'bob',
        name: null,
        avatarUrl: 'https://secure.gravatar.com/avatar/bob?s=80&d=identicon',
      },
    ]);
  });

  it('leaves the other projects readable when one is missing or answers an error', async () => {
    const { client } = gitlab((request) => {
      const data = backlogAnswer(request, (path) =>
        path === 'group/missing' || path === 'group/broken' ? null : {},
      );
      const broken = aliasesOf(request, 'p').find(({ value }) => value === 'group/broken');
      return {
        data,
        ...(broken === undefined
          ? {}
          : { errors: [{ message: 'Internal server error', path: [broken.alias] }] }),
      };
    });

    const batch = await client.readMultiRepoBacklog!(
      [WEB, 'group/missing', 'group/broken', 'group/api'],
      BACKLOG_OPTIONS,
    );

    expect(batch.get(WEB)?.ok).toBe(true);
    expect(batch.get('group/api')?.ok).toBe(true);
    const missing = batch.get('group/missing');
    expect(missing?.ok === false && missing.error).toBeInstanceOf(ForgeNotFoundError);
    const broken = batch.get('group/broken');
    expect(broken?.ok === false && broken.error).toBeInstanceOf(ForgeError);
    expect(broken?.ok === false && broken.error).not.toBeInstanceOf(ForgeNotFoundError);
  });

  it('splits a batch into queries GitLab accepts, and returns every project', async () => {
    const paths = Array.from({ length: 7 }, (_, i) => `group/repo-${String(i)}`);
    const { client, requests } = gitlab((request) => ({ data: backlogAnswer(request) }));

    const batch = await client.listMultiRepoMilestones!(paths);
    const backlog = await client.readMultiRepoBacklog!(paths, BACKLOG_OPTIONS);

    expect([...batch.keys()].sort()).toEqual(paths);
    expect([...backlog.values()].every((item) => item.ok)).toBe(true);
    expect([...backlog.keys()].sort()).toEqual(paths);
    // Every query stayed under the limit: the route answers an error otherwise.
    for (const request of requests) {
      expect(gitlabComplexity(request.query, request.variables)).toBeLessThanOrEqual(
        GITLAB_COMPLEXITY_LIMIT,
      );
      expect(aliasesOf(request, 'p').length).toBeLessThanOrEqual(5);
    }
  });

  it('reads the open issues after those of the bundle by cursor, and labels that did not fit over REST', async () => {
    const numbers = Array.from({ length: 260 }, (_, i) => i + 1);
    const labels = Array.from({ length: 130 }, (_, i) => ({
      name: `label-${String(i)}`,
      color: '#FFFFFF',
      description: null,
    }));
    const { client, requests } = gitlab((request) => {
      const path = request.url.pathname;
      if (request.operation === 'KanbaiBacklog') {
        return {
          data: backlogAnswer(request, () => ({
            labels: page([], true),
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
          data: { project: { issues: page(nodes, last < numbers.length, `c${String(last)}`) } },
        };
      }
      if (path === `${API}/labels`) return labels;
      return undefined;
    });

    const batch = await client.readMultiRepoBacklog!([WEB], BACKLOG_OPTIONS);

    const web = batch.get(WEB);
    expect(web?.ok === true && web.value.openIssues.map((i) => i.number)).toEqual(numbers);
    expect(web?.ok === true && web.value.labels).toHaveLength(130);
    const pages = requests.filter((request) => request.operation === 'KanbaiOpenIssues');
    expect(pages.map((request) => request.variables)).toEqual([
      { fullPath: WEB, cursor: 'c100' },
      { fullPath: WEB, cursor: 'c200' },
    ]);
    // The issues of the bundle are kept: none is read again over REST.
    expect(requests.some((request) => request.url.pathname === `${API}/issues`)).toBe(false);
  });

  it('reads the open issues over REST when a page gives no cursor to go on with', async () => {
    const issues = Array.from({ length: 150 }, (_, i) => restIssue(i + 1));
    const { client } = gitlab((request) => {
      if (request.operation === 'KanbaiBacklog') {
        return {
          data: backlogAnswer(request, () => ({
            openIssues: page(
              issues.slice(0, 100).map((i) => issue(i.iid)),
              true,
            ),
          })),
        };
      }
      if (request.url.pathname === `${API}/issues`) return issues;
      return undefined;
    });

    const batch = await client.readMultiRepoBacklog!([WEB], BACKLOG_OPTIONS);

    const web = batch.get(WEB);
    expect(web?.ok === true && web.value.openIssues).toHaveLength(150);
  });

  it('reads the issues of open milestones only, without those of a group milestone', async () => {
    const { client, requests } = gitlab((request) => {
      if (request.operation === 'KanbaiSprintBoard') {
        const data: Record<string, unknown> = {};
        for (const { alias, value } of aliasesOf(request, 'p')) {
          data[alias] = {
            ...project(String(value)),
            milestones: page([
              milestone('Sprint 3', 'closed', '2026-10-19'),
              milestone('Sprint 4', 'active', '2026-11-02'),
            ]),
          };
        }
        return { data };
      }
      if (request.operation === 'KanbaiSprintIssues') {
        const data: Record<string, unknown> = {};
        for (const { alias } of aliasesOf(request, 'p')) {
          data[alias] = {
            id: 'gid://gitlab/Project/7',
            issues: page([
              {
                ...issue(1, { milestone: { title: 'Sprint 4', groupMilestone: false } }),
                notes: page([note(50)]),
              },
              {
                ...issue(2, { milestone: { title: 'Sprint 4', groupMilestone: false } }),
                notes: page([note(60)], true),
              },
              {
                ...issue(3, { milestone: { title: 'Sprint 4', groupMilestone: true } }),
                notes: page([]),
              },
            ]),
          };
        }
        return { data };
      }
      return undefined;
    });

    const batch = await client.readMultiRepoSprintBoard!([WEB], {
      rulesFile: '.kanbai.yaml',
      includeLabels: false,
      team: null,
    });

    const issueReads = requests.filter((request) => request.operation === 'KanbaiSprintIssues');
    expect(issueReads.map((request) => request.variables['t0'])).toEqual(['Sprint 4']);
    const web = batch.get(WEB);
    expect(web?.ok).toBe(true);
    if (web?.ok === true) {
      expect(web.value.milestones.map((m) => m.title)).toEqual(['Sprint 3', 'Sprint 4']);
      expect(Object.keys(web.value.milestoneIssues)).toEqual(['Sprint 4']);
      // Comments that did not fit are left to the caller (null).
      expect(
        web.value.milestoneIssues['Sprint 4']?.map((entry) => [
          entry.issue.number,
          entry.comments?.map((comment) => comment.id) ?? null,
        ]),
      ).toEqual([
        [1, ['1:50']],
        [2, null],
      ]);
    }
  });
});

describe('GitLab batched rules read', () => {
  it('gives each project, its default branch and its rules file, null when it has none', async () => {
    const { client, requests } = gitlab((request) => {
      const data: Record<string, unknown> = {};
      for (const { alias, value } of aliasesOf(request, 'p')) {
        const path = String(value);
        data[alias] =
          path === 'group/bare'
            ? project(path, { repository: { rootRef: 'develop', blobs: { nodes: [] } } })
            : project(path);
      }
      return { data };
    });

    const batch = await client.readMultiRepoRules!([WEB, 'group/bare'], '.kanbai.yaml');

    expect(requests).toHaveLength(1);
    expect(requests[0]?.variables['rulesPaths']).toEqual(['.kanbai.yaml']);
    expect(batch.get(WEB)).toEqual({
      ok: true,
      value: {
        repository: {
          path: WEB,
          defaultBranch: 'main',
          webUrl: `https://gitlab.example.com/${WEB}`,
        },
        file: RULES,
      },
    });
    expect(batch.get('group/bare')).toEqual({
      ok: true,
      value: {
        repository: {
          path: 'group/bare',
          defaultBranch: 'develop',
          webUrl: 'https://gitlab.example.com/group/bare',
        },
        file: null,
      },
    });
  });
});

describe('GitLab sprint board bundle of a long sprint', () => {
  it('leaves out a milestone whose issues go on past the page, to be read over REST', async () => {
    const inSprint = (iid: number, title: string) => ({
      ...issue(iid, { milestone: { title, groupMilestone: false } }),
      notes: page([]),
    });
    const { client } = gitlab((request) => {
      if (request.operation === 'KanbaiSprintBoard') {
        const data: Record<string, unknown> = {};
        for (const { alias, value } of aliasesOf(request, 'p')) {
          data[alias] = {
            ...project(String(value)),
            milestones: page([milestone('Sprint 5', 'active', '2026-11-16')]),
          };
        }
        return { data };
      }
      if (request.operation === 'KanbaiSprintIssues') {
        const data: Record<string, unknown> = {};
        for (const { alias, index } of aliasesOf(request, 'p')) {
          const title = String(request.variables[`t${String(index)}`]);
          data[alias] = {
            id: 'gid://gitlab/Project/7',
            issues: page(
              Array.from({ length: 100 }, (_, i) => inSprint(i + 10, title)),
              true,
            ),
          };
        }
        return { data };
      }
      return undefined;
    });

    const batch = await client.readMultiRepoSprintBoard!([WEB], {
      rulesFile: '.kanbai.yaml',
      includeLabels: false,
      team: null,
    });

    const web = batch.get(WEB);
    expect(web?.ok === true && web.value.milestoneIssues).toEqual({});
  });
});

describe('GitLab sprint board bundle of the active sprint', () => {
  const inSprint = (iid: number, title: string, patch: Record<string, unknown> = {}) => ({
    ...issue(iid, { milestone: { title, groupMilestone: false }, ...patch }),
    notes: page([]),
  });

  /** A GitLab whose projects have `milestones`, each issue of a milestone made by `issuesOf`. */
  function sprintGitlab(
    milestones: (path: string) => unknown[],
    issuesOf: (title: string) => unknown[] = (title) => [inSprint(1, title)],
    hold: (paths: readonly string[]) => Promise<void> = () => Promise.resolve(),
  ) {
    return gitlab(async (request) => {
      const data: Record<string, unknown> = {};
      if (request.operation === 'KanbaiSprintBoard') {
        const paths = aliasesOf(request, 'p').map(({ value }) => String(value));
        await hold(paths);
        for (const { alias, value } of aliasesOf(request, 'p')) {
          data[alias] = { ...project(String(value)), milestones: page(milestones(String(value))) };
        }
        return { data };
      }
      if (request.operation === 'KanbaiSprintIssues') {
        for (const { alias, index } of aliasesOf(request, 'p')) {
          const title = String(request.variables[`t${String(index)}`]);
          data[alias] = { id: 'gid://gitlab/Project/7', issues: page(issuesOf(title)) };
        }
        return { data };
      }
      return undefined;
    });
  }

  const asked = (requests: readonly RoutedRequest[]) =>
    requests
      .filter((request) => request.operation === 'KanbaiSprintIssues')
      .flatMap((request) =>
        aliasesOf(request, 'p').map(
          ({ value, index }) =>
            `${String(value)} ${String(request.variables[`t${String(index)}`])}`,
        ),
      );

  it('reads the issues of the active sprint of the team only, not those of other teams', async () => {
    const { client, requests } = sprintGitlab(() => [
      milestone('Sprint 3 · api', 'closed', '2026-10-19'),
      milestone('Sprint 4 · api', 'active', '2026-11-02'),
      milestone('Sprint 7 · web', 'active', '2026-11-09'),
      milestone('Sprint 9', 'active', '2026-11-09'),
    ]);

    const batch = await client.readMultiRepoSprintBoard!([WEB], {
      rulesFile: '.kanbai.yaml',
      includeLabels: false,
      team: 'api',
    });

    expect(asked(requests)).toEqual([`${WEB} Sprint 4 · api`]);
    const web = batch.get(WEB);
    expect(web?.ok === true && Object.keys(web.value.milestoneIssues)).toEqual(['Sprint 4 · api']);
  });

  it('leaves out a sprint with an issue whose labels do not fit, to be read over REST', async () => {
    const { client } = sprintGitlab(
      () => [milestone('Sprint 4', 'active', '2026-11-02')],
      (title) => [
        inSprint(1, title),
        inSprint(2, title, { labels: page([{ title: 'type:bugfix' }], true) }),
      ],
    );

    const batch = await client.readMultiRepoSprintBoard!([WEB], {
      rulesFile: '.kanbai.yaml',
      includeLabels: false,
      team: null,
    });
    const alone = await client.readMultiRepoMilestoneIssues!([WEB], 'Sprint 4');

    const web = batch.get(WEB);
    expect(web?.ok === true && web.value.milestoneIssues).toEqual({});
    expect(alone.get(WEB)).toEqual({ ok: true, value: null });
  });

  it('leaves out a sprint with an issue whose assignees do not fit, to be read over REST', async () => {
    const { client } = sprintGitlab(
      () => [milestone('Sprint 4', 'active', '2026-11-02')],
      (title) => [
        inSprint(1, title),
        inSprint(2, title, {
          assignees: page([{ username: 'alice', name: 'Alice', avatarUrl: null }], true),
        }),
      ],
    );

    const batch = await client.readMultiRepoSprintBoard!([WEB], {
      rulesFile: '.kanbai.yaml',
      includeLabels: false,
      team: null,
    });
    const alone = await client.readMultiRepoMilestoneIssues!([WEB], 'Sprint 4');

    const web = batch.get(WEB);
    expect(web?.ok === true && web.value.milestoneIssues).toEqual({});
    expect(alone.get(WEB)).toEqual({ ok: true, value: null });
  });

  it('reads the issues of a known milestone in one query, without the projects and milestones', async () => {
    const { client, requests } = sprintGitlab(
      () => [],
      (title) => [
        inSprint(1, title),
        { ...issue(3, { milestone: { title, groupMilestone: true } }), notes: page([]) },
      ],
    );

    const batch = await client.readMultiRepoMilestoneIssues!([WEB, 'group/api'], 'Sprint 4');

    expect(requests.map((request) => request.operation)).toEqual(['KanbaiSprintIssues']);
    expect(asked(requests)).toEqual([`${WEB} Sprint 4`, 'group/api Sprint 4']);
    const web = batch.get(WEB);
    // The issue of a parent group's milestone of that title is not in the project's sprint.
    expect(web?.ok === true && web.value?.map((entry) => entry.issue.number)).toEqual([1]);
  });

  it('asks the issues of the projects of a query as it answers, again when the active sprint is another', async () => {
    // Six projects: two queries. The second answers only once the first one's issues are asked:
    // waiting for both queries before asking any issue would never end.
    const paths = ['g/p1', 'g/p2', 'g/p3', 'g/p4', 'g/p5', 'g/p6'];
    let release = (): void => undefined;
    const second = new Promise<void>((resolve) => (release = resolve));
    const { client, requests } = sprintGitlab(
      (path) =>
        path === 'g/p6'
          ? [milestone('Sprint 5', 'active', '2026-11-16')]
          : [milestone('Sprint 4', 'active', '2026-11-02')],
      (title) => {
        release();
        return [inSprint(1, title)];
      },
      (asking) => (asking.includes('g/p6') ? second : Promise.resolve()),
    );

    const batch = await client.readMultiRepoSprintBoard!(paths, {
      rulesFile: '.kanbai.yaml',
      includeLabels: false,
      team: null,
    });

    // Those of the first query without waiting for the second (which waits for them), then g/p6.
    const first = requests[0] === undefined ? [] : aliasesOf(requests[0], 'p');
    expect(first.length).toBeGreaterThan(0);
    expect(asked(requests)).toEqual([
      ...first.map(({ value }) => `${String(value)} Sprint 4`),
      'g/p6 Sprint 5',
    ]);
    // Sprint 5 is the active sprint: Sprint 4, read before it was known, is not given.
    const given = paths.map((path) => {
      const item = batch.get(path);
      return item?.ok === true ? Object.keys(item.value.milestoneIssues) : 'failed';
    });
    expect(given).toEqual([[], [], [], [], [], ['Sprint 5']]);
  });
});

describe('GitLab batched reads on a host with native statuses', () => {
  const IN_DEV = {
    id: 'gid://gitlab/WorkItems::Statuses::Custom::Status/2',
    name: 'In dev',
    category: 'in_progress',
  };

  it('reads the status of the open issues of every page, without the label', async () => {
    const numbers = Array.from({ length: 150 }, (_, i) => i + 1);
    const { client, requests } = gitlab(
      (request) => {
        if (request.operation === 'KanbaiBacklog') {
          return {
            data: backlogAnswer(request, () => ({
              openIssues: page(
                numbers.slice(0, 100).map((n) => issue(n, { status: IN_DEV })),
                true,
                'c100',
              ),
            })),
          };
        }
        if (request.operation === 'KanbaiOpenIssues') {
          const nodes = numbers.slice(100).map((n) => issue(n, { status: IN_DEV }));
          return { data: { project: { issues: page(nodes) } } };
        }
        return undefined;
      },
      { nativeStatuses: true },
    );

    const batch = await client.readMultiRepoBacklog!([WEB], BACKLOG_OPTIONS);

    const web = batch.get(WEB);
    const issues = web?.ok === true ? web.value.openIssues : [];
    expect(issues).toHaveLength(150);
    expect(issues.every((read) => read.status?.category === 'in-progress')).toBe(true);
    const pages = requests.filter((request) => request.operation === 'KanbaiOpenIssues');
    expect(pages.map((request) => request.query.includes('status {'))).toEqual([true]);
  });

  it('reads the status of the issues of the active sprint', async () => {
    const { client } = gitlab(
      (request) => {
        const data: Record<string, unknown> = {};
        if (request.operation === 'KanbaiSprintBoard') {
          for (const { alias, value } of aliasesOf(request, 'p')) {
            data[alias] = {
              ...project(String(value)),
              milestones: page([milestone('Sprint 4', 'active', '2026-11-02')]),
            };
          }
          return { data };
        }
        if (request.operation === 'KanbaiSprintIssues') {
          for (const { alias } of aliasesOf(request, 'p')) {
            data[alias] = {
              id: 'gid://gitlab/Project/7',
              issues: page([
                {
                  ...issue(1, {
                    milestone: { title: 'Sprint 4', groupMilestone: false },
                    status: IN_DEV,
                  }),
                  notes: page([]),
                },
              ]),
            };
          }
          return { data };
        }
        return undefined;
      },
      { nativeStatuses: true },
    );

    const batch = await client.readMultiRepoSprintBoard!([WEB], {
      rulesFile: '.kanbai.yaml',
      includeLabels: false,
      team: null,
    });

    const web = batch.get(WEB);
    const read = web?.ok === true ? web.value.milestoneIssues['Sprint 4']?.[0]?.issue : undefined;
    expect(read?.labels).toEqual(['type:bugfix']);
    expect(read?.status).toEqual({
      id: IN_DEV.id,
      name: 'In dev',
      category: 'in-progress',
    });
  });

  it('leaves the status events out of a task bundle whose notes go on past the page', async () => {
    const { client } = gitlab(
      (request) => {
        if (request.operation === 'KanbaiTask') {
          return {
            data: {
              project: {
                ...project(WEB),
                milestones: page([]),
                issue: { ...issue(1, { status: IN_DEV }), notes: page([note(1, true)], true) },
              },
            },
          };
        }
        if (request.operation === 'KanbaiNativeStatuses') {
          return {
            data: {
              project: {
                workItemTypes: {
                  nodes: [{ widgetDefinitions: [{ type: 'STATUS', allowedStatuses: [IN_DEV] }] }],
                },
              },
            },
          };
        }
        if (request.url.pathname === `${API}/issues/1/notes`) {
          return Array.from({ length: 120 }, (_, i) => ({
            id: i + 1,
            body: i === 110 ? 'set status to **In dev**' : `Note ${String(i + 1)}`,
            author: { id: 1, username: 'alice' },
            created_at: AT,
            updated_at: AT,
            system: i === 110,
          }));
        }
        return [];
      },
      { nativeStatuses: true },
    );

    const bundle = await client.readTaskBundle!(WEB, 1, {
      rulesFile: '.kanbai.yaml',
      includeLabels: false,
    });

    // The caller reads them with `listStatusEvents`, which reads every note.
    expect(bundle).not.toHaveProperty('statusEvents');
    expect(await client.listStatusEvents?.(WEB, 1)).toEqual([
      { status: 'In dev', category: 'in-progress', actor: 'alice', createdAt: AT },
    ]);
  });
});

describe('GitLab backlog read through the bundle', () => {
  it('gives each task the status, priority and assignee of its labels, sorted and filtered', async () => {
    const labelled = (titles: readonly string[]) => page(titles.map((title) => ({ title })));
    const mock = routeFetch((request) => {
      // A GitLab older than 18.4: no native status, the label says In progress.
      if (request.operation === 'KanbaiStatusSupport') {
        return { errors: [{ message: 'no field', extensions: { code: 'undefinedField' } }] };
      }
      if (request.operation !== 'KanbaiBacklog') return undefined;
      return {
        data: backlogAnswer(request, () => ({
          openIssues: page([
            issue(1, { labels: labelled(['type:bugfix', 'priority:low']) }),
            issue(2, {
              labels: labelled(['type:bugfix', 'status:in-progress', 'priority:high']),
              assignees: page([{ username: 'alice', name: 'Alice', avatarUrl: null }]),
            }),
            issue(3, { labels: labelled(['type:bugfix', 'priority:critical']) }),
          ]),
        })),
      };
    });
    const config: UserConfig = {
      version: 1,
      repos: [{ forge: 'gitlab', host: 'gitlab.example.com', path: WEB }],
    };
    const services = await createServices({
      forge: 'real',
      config: { read: () => Promise.resolve(config), write: () => Promise.resolve() },
      env: { KANBAI_TOKEN_GITLAB_EXAMPLE_COM: 'glpat-test' },
      fetch: mock.fetch,
    });

    const all = await services.taskReads.listBacklog();
    const todo = await services.taskReads.listBacklog({ status: ['todo'] });

    expect(
      all.items.map((item) => [item.number, item.status, item.priority, item.assignee?.login]),
    ).toEqual([
      [3, 'todo', 'critical', undefined],
      [2, 'in-progress', 'high', 'alice'],
      [1, 'todo', 'low', undefined],
    ]);
    expect(todo.items.map((item) => item.number)).toEqual([3, 1]);
    // One query read the backlog: no issue was listed again over REST.
    expect(mock.requests.some((request) => request.url.pathname === `${API}/issues`)).toBe(false);
  });
});
