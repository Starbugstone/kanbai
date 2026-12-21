import { ForgeError } from '@kanbai/core';
import { describe, expect, it, vi } from 'vitest';
import { instantSleep } from '../../test/fixture-fetch.js';
import { page, routeFetch, type RoutedRequest } from '../../test/route-fetch.js';
import { createGitLabClient } from './client.js';

/*
 * Native statuses (GitLab work item status, 18.4 or later, Premium and Ultimate): read over
 * GraphQL, set with `workItemUpdate`, their history read from the system notes.
 */

const AT = '2026-11-02T09:00:00Z';
const WEB = 'group/sub/web';
const API = '/api/v4/projects/group%2Fsub%2Fweb';

const STATUS = (n: number) => `gid://gitlab/WorkItems::Statuses::Custom::Status/${String(n)}`;
const ALLOWED = [
  { id: STATUS(1), name: 'New', category: 'triage' },
  { id: STATUS(2), name: 'In dev', category: 'in_progress' },
  { id: STATUS(3), name: 'Complete', category: 'done' },
  { id: STATUS(4), name: "Won't do", category: 'canceled' },
  { id: STATUS(5), name: 'Odd', category: 'something_new' },
];

const restIssue = (iid: number, patch: Record<string, unknown> = {}) => ({
  id: 1000 + iid,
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
  ...patch,
});

const restNote = (id: number, body: string, system: boolean, createdAt = AT) => ({
  id,
  body,
  system,
  author: { id: 3, username: 'alice' },
  created_at: createdAt,
  updated_at: createdAt,
});

/**
 * GitLab's answer to `KanbaiSetStatus`: the work item with the status set, closed by a Done or
 * Canceled status. Refuses a mutation that does not set the status through `statusWidget`, as
 * GitLab does for an unknown argument.
 */
function workItemUpdate(request: RoutedRequest): object {
  if (
    !/workItemUpdate\(input: \{ id: \$id, statusWidget: \{ status: \$status \} \}\)/.test(
      request.query,
    )
  ) {
    return {
      errors: [
        {
          message: "Argument 'statusWidget' is missing",
          extensions: { code: 'missingRequiredArguments' },
        },
      ],
    };
  }
  const status = ALLOWED.find((candidate) => candidate.id === request.variables['status']);
  if (status === undefined) {
    return { data: { workItemUpdate: { errors: ['Status not found'], workItem: null } } };
  }
  const closed = status.category === 'done' || status.category === 'canceled';
  return {
    data: {
      workItemUpdate: {
        errors: [],
        workItem: {
          state: closed ? 'CLOSED' : 'OPEN',
          updatedAt: '2026-11-02T10:00:00Z',
          widgets: [{ type: 'LABELS' }, { type: 'STATUS', status }],
        },
      },
    },
  };
}

/** The answers of a GitLab 18.4 or later, Premium unless `free`. */
function premium(request: RoutedRequest, { free = false } = {}): object | undefined {
  switch (request.operation) {
    case 'KanbaiStatusSupport':
      return { data: { workItemAllowedStatuses: { nodes: [] } } };
    case 'KanbaiNativeStatuses':
      return {
        data: {
          project: {
            workItemTypes: {
              nodes: [
                {
                  widgetDefinitions: free
                    ? [{ type: 'LABELS' }]
                    : [{ type: 'LABELS' }, { type: 'STATUS', allowedStatuses: ALLOWED }],
                },
              ],
            },
          },
        },
      };
    case 'KanbaiIssueStatuses':
      return {
        data: {
          project: {
            issues: {
              nodes: (request.variables['iids'] as string[]).map((iid) => ({
                iid,
                status: free ? null : ALLOWED[1],
              })),
            },
          },
        },
      };
    default:
      return undefined;
  }
}

function gitlab(
  route: (request: RoutedRequest) => object | Response | undefined,
  options: { nativeStatuses?: boolean } = {},
) {
  const mock = routeFetch(route);
  const client = createGitLabClient({
    host: 'gitlab.example.com',
    token: () => Promise.resolve('glpat-test'),
    fetch: mock.fetch,
    retry: { sleep: instantSleep([]) },
    ...options,
  });
  const graphql = (operation: string) =>
    mock.requests.filter((request) => request.operation === operation);
  return { client, requests: mock.requests, graphql };
}

describe('GitLab native status support', () => {
  it('asks the host once, and reads the status of issues read over REST', async () => {
    const { client, graphql } = gitlab((request) => {
      if (request.url.pathname === `${API}/issues/1`) return restIssue(1);
      return premium(request);
    });

    const first = await client.getIssue(WEB, 1);
    await client.getIssue(WEB, 1);

    expect(first.status).toEqual({ id: STATUS(2), name: 'In dev', category: 'in-progress' });
    expect(graphql('KanbaiStatusSupport')).toHaveLength(1);
    expect(graphql('KanbaiIssueStatuses')[0]?.variables).toEqual({ fullPath: WEB, iids: ['1'] });
  });

  it('reads no status from a GitLab older than 18.4, which refuses the field', async () => {
    const { client, requests } = gitlab((request) => {
      if (request.url.pathname === `${API}/issues/1`) return restIssue(1);
      if (request.operation === 'KanbaiStatusSupport') {
        return {
          errors: [
            {
              message: "Field 'workItemAllowedStatuses' doesn't exist on type 'Query'",
              extensions: { code: 'undefinedField' },
            },
          ],
        };
      }
      return undefined;
    });

    const graphqlRequests = () =>
      requests.filter((request) => request.url.pathname === '/api/graphql').length;

    const issue = await client.getIssue(WEB, 1);
    // The first read asks the statuses with the question, and ignores the refused answers.
    const asked = graphqlRequests();

    expect(issue).not.toHaveProperty('status');
    expect(await client.listNativeStatuses?.(WEB)).toBeNull();
    expect(await client.getIssue(WEB, 1)).not.toHaveProperty('status');
    // Once the host said it has none, nothing more is asked.
    expect(graphqlRequests()).toBe(asked);
  });

  it('asks the issue, the host, the statuses and the issue status at the same time', async () => {
    let pending = 0;
    let most = 0;
    const { client } = gitlab((request) => {
      pending += 1;
      most = Math.max(most, pending);
      queueMicrotask(() => (pending -= 1));
      if (request.url.pathname === `${API}/issues/1`) return restIssue(1);
      return premium(request);
    });

    expect((await client.getIssue(WEB, 1)).status?.name).toBe('In dev');
    // Each request answered before the next one was asked would leave one pending at a time.
    expect(most).toBe(4);
  });

  it.each([
    ['an HTTP error', () => Response.json({ message: 'down' }, { status: 500 })],
    ['another GraphQL error', () => ({ errors: [{ message: 'Internal server error' }] })],
    ['an answer without the field', () => ({ data: {} })],
  ])(
    'fails the read when the question fails with %s, and asks again next time',
    async (_, failure) => {
      let fail = true;
      const { client, graphql } = gitlab((request) => {
        if (request.url.pathname === `${API}/issues/1`) return restIssue(1);
        if (request.operation === 'KanbaiStatusSupport' && fail) {
          fail = false;
          return failure();
        }
        return premium(request);
      });

      // Read without its status, an In progress task would show To do: the read fails instead.
      await expect(client.getIssue(WEB, 1)).rejects.toThrow(ForgeError);
      expect((await client.getIssue(WEB, 1)).status?.name).toBe('In dev');
      expect(graphql('KanbaiStatusSupport')).toHaveLength(2);
    },
  );
});

describe('GitLab native statuses of a project', () => {
  it('lists the statuses of the Issue type by category, an unknown category as null', async () => {
    const { client, graphql } = gitlab((request) => premium(request));

    const statuses = await client.listNativeStatuses?.(WEB);
    await client.listNativeStatuses?.(WEB);

    expect(statuses).toEqual([
      { id: STATUS(1), name: 'New', category: 'triage' },
      { id: STATUS(2), name: 'In dev', category: 'in-progress' },
      { id: STATUS(3), name: 'Complete', category: 'done' },
      { id: STATUS(4), name: "Won't do", category: 'canceled' },
      { id: STATUS(5), name: 'Odd', category: null },
    ]);
    // Kept a minute: one read for both.
    expect(graphql('KanbaiNativeStatuses')).toHaveLength(1);
  });

  it('reads the statuses again once a minute has passed, so that a changed lifecycle shows', async () => {
    vi.useFakeTimers({ now: new Date(AT) });
    try {
      let allowed = ALLOWED.slice(0, 2);
      const { client, graphql } = gitlab((request) =>
        request.operation === 'KanbaiNativeStatuses'
          ? {
              data: {
                project: {
                  workItemTypes: {
                    nodes: [{ widgetDefinitions: [{ type: 'STATUS', allowedStatuses: allowed }] }],
                  },
                },
              },
            }
          : premium(request),
      );

      expect((await client.listNativeStatuses?.(WEB))?.map((status) => status.name)).toEqual([
        'New',
        'In dev',
      ]);
      allowed = [
        ...ALLOWED.slice(0, 2),
        { id: STATUS(6), name: 'In review', category: 'in_progress' },
      ];
      vi.advanceTimersByTime(59_000);
      expect(await client.listNativeStatuses?.(WEB)).toHaveLength(2);
      vi.advanceTimersByTime(1_000);
      expect((await client.listNativeStatuses?.(WEB))?.map((status) => status.name)).toEqual([
        'New',
        'In dev',
        'In review',
      ]);
      expect(graphql('KanbaiNativeStatuses')).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('has none on GitLab Free, where the issue type has no status widget', async () => {
    const { client, graphql } = gitlab((request) => {
      if (request.url.pathname === `${API}/issues/1`) return restIssue(1);
      return premium(request, { free: true });
    });

    expect(await client.listNativeStatuses?.(WEB)).toBeNull();
    expect((await client.getIssue(WEB, 1)).status).toBeNull();
    // The project has no status: its issues' are not asked for.
    expect(graphql('KanbaiIssueStatuses')).toHaveLength(0);
  });

  it('gives a copy of the statuses it keeps, and no category for an unknown one', async () => {
    const { client } = gitlab((request) => {
      if (request.operation === 'KanbaiNativeStatuses') {
        return {
          data: {
            project: {
              workItemTypes: {
                nodes: [
                  {
                    widgetDefinitions: [
                      {
                        type: 'STATUS',
                        allowedStatuses: [
                          ...ALLOWED.slice(0, 2),
                          { id: STATUS(6), name: 'Odd', category: 'constructor' },
                        ],
                      },
                    ],
                  },
                ],
              },
            },
          },
        };
      }
      return premium(request);
    });

    const first = await client.listNativeStatuses?.(WEB);
    first?.splice(0, 3);
    const second = await client.listNativeStatuses?.(WEB);

    expect(second?.map((status) => [status.name, status.category])).toEqual([
      ['New', 'triage'],
      ['In dev', 'in-progress'],
      ['Odd', null],
    ]);
  });
});

describe('GitLab status writes', () => {
  it('writes the other fields over REST, then the status on the work item, without state_event', async () => {
    const puts: unknown[] = [];
    let mutation: RoutedRequest | undefined;
    const { client } = gitlab((request) => {
      const path = request.url.pathname;
      if (path === '/api/v4/users') return [{ id: 9, username: 'alice' }];
      if (path === `${API}/issues/4` && request.method === 'PUT') {
        puts.push(request.body);
        return restIssue(4);
      }
      if (path === `${API}/issues/4`) return restIssue(4);
      if (request.query.startsWith('mutation KanbaiSetStatus')) {
        mutation = request;
        return workItemUpdate(request);
      }
      return premium(request);
    });

    const updated = await client.updateIssue(WEB, 4, {
      state: 'open',
      assignee: 'alice',
      status: STATUS(3),
    });

    expect(puts).toEqual([{ assignee_ids: [9] }]);
    expect(mutation?.variables).toEqual({ id: 'gid://gitlab/WorkItem/1004', status: STATUS(3) });
    // The issue as the mutation left it: Complete closed it, without another read.
    expect(updated).toMatchObject({
      number: 4,
      state: 'closed',
      updatedAt: '2026-11-02T10:00:00Z',
      status: { id: STATUS(3), name: 'Complete', category: 'done' },
    });
  });

  it('reads the work item id when nothing else is written, and reports a refused status', async () => {
    const { client } = gitlab((request) => {
      if (request.url.pathname === `${API}/issues/4`) return restIssue(4);
      if (request.query.startsWith('mutation KanbaiSetStatus')) {
        return {
          data: {
            workItemUpdate: { errors: ['Status is not allowed for this type'], workItem: null },
          },
        };
      }
      return premium(request);
    });

    const refused = client.updateIssue(WEB, 4, { status: STATUS(9) });

    await expect(refused).rejects.toThrow(ForgeError);
    await expect(refused).rejects.toThrow(/Status is not allowed for this type/);
  });

  it.each([
    ['without a status widget', [{ type: 'LABELS' }]],
    ['with another status', [{ type: 'STATUS', status: ALLOWED[0] }]],
  ])(
    'fails a status write that GitLab answers %s, so that the label is not removed',
    async (_case, widgets) => {
      const { client } = gitlab((request) => {
        if (request.url.pathname === `${API}/issues/4`) return restIssue(4);
        if (request.query.startsWith('mutation KanbaiSetStatus')) {
          return {
            data: {
              workItemUpdate: {
                errors: [],
                workItem: { state: 'OPEN', updatedAt: '2026-11-02T10:00:00Z', widgets },
              },
            },
          };
        }
        return premium(request);
      });

      await expect(client.updateIssue(WEB, 4, { status: STATUS(2) })).rejects.toThrow(
        /did not confirm the status of issue 4/,
      );
    },
  );

  it('says a write is saved when only the status read after it fails, and does not write it again', async () => {
    const puts: unknown[] = [];
    const { client } = gitlab((request) => {
      if (request.url.pathname === `${API}/issues/4` && request.method === 'PUT') {
        puts.push(request.body);
        return restIssue(4, { title: 'Renamed' });
      }
      if (request.operation === 'KanbaiIssueStatuses') {
        return Response.json({ message: 'down' }, { status: 500 });
      }
      return premium(request);
    });

    await expect(client.updateIssue(WEB, 4, { title: 'Renamed' })).rejects.toThrow(
      /Issue 4 of group\/sub\/web is saved on GitLab at gitlab\.example\.com, but its status could not be read/,
    );
    expect(puts).toEqual([{ title: 'Renamed' }]);
  });

  it('gives the created issue when its status cannot be read, so that it is not created twice', async () => {
    const posts: unknown[] = [];
    const { client } = gitlab((request) => {
      if (request.url.pathname === `${API}/issues` && request.method === 'POST') {
        posts.push(request.body);
        return restIssue(8);
      }
      if (request.operation === 'KanbaiIssueStatuses') {
        return Response.json({ message: 'down' }, { status: 500 });
      }
      return premium(request);
    });

    const created = await client.createIssue(WEB, { title: 'Task 8', body: '', labels: [] });

    expect(created).toMatchObject({ number: 8, state: 'open' });
    expect(posts).toHaveLength(1);
  });
});

describe('GitLab status events', () => {
  it('reads the statuses set from the system notes, with the category of that name now', async () => {
    const { client } = gitlab((request) => {
      if (request.url.pathname === `${API}/issues/1/notes`) {
        return [
          restNote(1, 'set status to **New**', true, '2026-11-02T09:00:00Z'),
          restNote(2, 'set status to **in dev**', true, '2026-11-02T10:00:00Z'),
          restNote(3, 'set status to **In dev**', false, '2026-11-02T10:30:00Z'),
          restNote(4, 'added ~"type:bugfix" label', true, '2026-11-02T11:00:00Z'),
          restNote(5, 'set status to **Renamed since**', true, '2026-11-02T12:00:00Z'),
        ];
      }
      return premium(request);
    });

    expect(await client.listStatusEvents?.(WEB, 1)).toEqual([
      { status: 'New', category: 'triage', actor: 'alice', createdAt: '2026-11-02T09:00:00Z' },
      {
        status: 'in dev',
        category: 'in-progress',
        actor: 'alice',
        createdAt: '2026-11-02T10:00:00Z',
      },
      {
        status: 'Renamed since',
        category: null,
        actor: 'alice',
        createdAt: '2026-11-02T12:00:00Z',
      },
    ]);
  });

  it('reads the notes once for the comments and the status events of a task, again after a comment', async () => {
    const { client, requests } = gitlab((request) => {
      const path = request.url.pathname;
      if (path === `${API}/issues/1/notes` && request.method === 'POST') {
        return restNote(3, 'Done.', false);
      }
      if (path === `${API}/issues/1/notes`) {
        return [restNote(1, 'Hello', false), restNote(2, 'set status to **In dev**', true)];
      }
      return premium(request);
    });
    const noteReads = () =>
      requests.filter(
        (request) => request.method === 'GET' && request.url.pathname === `${API}/issues/1/notes`,
      ).length;

    expect(await client.listComments(WEB, 1)).toHaveLength(1);
    expect(await client.listStatusEvents?.(WEB, 1)).toHaveLength(1);
    expect(noteReads()).toBe(1);

    await client.createComment(WEB, 1, 'Done.');
    await client.listComments(WEB, 1);
    expect(noteReads()).toBe(2);
  });

  it('reads the comments again at each read, so that one posted on GitLab shows at once', async () => {
    let notes = [restNote(1, 'Hello', false)];
    const { client } = gitlab((request) =>
      request.url.pathname === `${API}/issues/1/notes` ? notes : premium(request),
    );

    expect(await client.listComments(WEB, 1)).toHaveLength(1);
    notes = [...notes, restNote(2, 'Posted on GitLab', false)];

    expect((await client.listComments(WEB, 1)).map((comment) => comment.body)).toEqual([
      'Hello',
      'Posted on GitLab',
    ]);
  });

  it('reads the notes again after a status write, so that the new status event is seen', async () => {
    let notes = [restNote(1, 'set status to **New**', true, '2026-11-02T09:00:00Z')];
    const { client } = gitlab((request) => {
      if (request.url.pathname === `${API}/issues/1/notes`) return notes;
      if (request.url.pathname === `${API}/issues/1`) return restIssue(1);
      if (request.query.startsWith('mutation KanbaiSetStatus')) {
        notes = [...notes, restNote(2, 'set status to **In dev**', true, '2026-11-02T10:00:00Z')];
        return workItemUpdate(request);
      }
      return premium(request);
    });

    expect(await client.listStatusEvents?.(WEB, 1)).toHaveLength(1);
    await client.updateIssue(WEB, 1, { status: STATUS(2) });

    expect((await client.listStatusEvents?.(WEB, 1))?.map((event) => event.status)).toEqual([
      'New',
      'In dev',
    ]);
  });

  it('reads the status of every issue of a long REST list, by chunks of 100', async () => {
    const { client, graphql } = gitlab((request) => {
      if (request.url.pathname === `${API}/issues`) {
        return Array.from({ length: 150 }, (_, i) => restIssue(i + 1));
      }
      if (request.operation === 'KanbaiIssueStatuses') {
        // In another order than the REST list: even issues In dev, odd ones New, every third none.
        const iids = [...(request.variables['iids'] as string[])].reverse();
        const nodes = iids.map((iid) => ({
          iid,
          status: Number(iid) % 3 === 0 ? null : ALLOWED[Number(iid) % 2 === 0 ? 1 : 0],
        }));
        return { data: { project: { issues: { nodes } } } };
      }
      return premium(request);
    });

    const issues = await client.listOpenIssues(WEB);

    expect(issues).toHaveLength(150);
    for (const issue of issues) {
      const expected =
        issue.number % 3 === 0 ? undefined : issue.number % 2 === 0 ? 'In dev' : 'New';
      expect(issue.status?.name, `issue ${String(issue.number)}`).toBe(expected);
    }
    expect(
      graphql('KanbaiIssueStatuses').map(
        (request) => (request.variables['iids'] as string[]).length,
      ),
    ).toEqual([100, 50]);
  });

  it('reads the status and its events in the task bundle on a host with native statuses', async () => {
    const { client, graphql } = gitlab((request) => {
      const path = request.url.pathname;
      if (request.operation === 'KanbaiTask') {
        return {
          data: {
            project: {
              id: 'gid://gitlab/Project/7',
              fullPath: WEB,
              webUrl: `https://gitlab.example.com/${WEB}`,
              repository: { rootRef: 'main', blobs: { nodes: [{ rawBlob: 'version: 1' }] } },
              milestones: page([]),
              issue: {
                iid: '1',
                title: 'Task 1',
                description: '',
                state: 'opened',
                createdAt: AT,
                updatedAt: AT,
                webUrl: `https://gitlab.example.com/${WEB}/-/issues/1`,
                author: { username: 'bob' },
                milestone: null,
                labels: page([]),
                assignees: page([]),
                status: ALLOWED[1],
                notes: page([
                  {
                    id: 'gid://gitlab/Note/1',
                    system: true,
                    author: { username: 'alice' },
                    body: 'set status to **In dev**',
                    createdAt: AT,
                    updatedAt: AT,
                  },
                ]),
              },
            },
          },
        };
      }
      if (path.endsWith('/resource_label_events') || path.endsWith('/resource_state_events')) {
        return [];
      }
      if (path.endsWith('/closed_by') || path.endsWith('/related_merge_requests')) return [];
      return premium(request);
    });

    const bundle = await client.readTaskBundle?.(WEB, 1, {
      rulesFile: '.kanbai.yaml',
      includeLabels: false,
    });

    expect(graphql('KanbaiTask')[0]?.query).toContain('status { id name category }');
    expect(bundle?.issue?.status).toEqual({
      id: STATUS(2),
      name: 'In dev',
      category: 'in-progress',
    });
    expect(bundle?.statusEvents).toEqual([
      { status: 'In dev', category: 'in-progress', actor: 'alice', createdAt: AT },
    ]);
    expect(bundle?.comments).toEqual([]);
  });

  it('asks the REST reads of a task without waiting for the answer on native statuses', async () => {
    const { client, requests } = gitlab((request) =>
      request.operation === 'KanbaiStatusSupport'
        ? Response.json({ message: 'down' }, { status: 500 })
        : undefined,
    );

    await expect(
      client.readTaskBundle?.(WEB, 1, { rulesFile: '.kanbai.yaml', includeLabels: false }),
    ).rejects.toThrow();
    // Started before the detection failed the read.
    const paths = requests.map((request) => request.url.pathname);
    expect(paths).toContain(`${API}/issues/1/resource_label_events`);
    expect(paths).toContain(`${API}/issues/1/resource_state_events`);
  });

  it('asks no status in the bundles of a host without native statuses', async () => {
    const { client, graphql } = gitlab(
      (request) =>
        request.operation === 'KanbaiTask' ? { data: { project: null } } : premium(request),
      { nativeStatuses: false },
    );

    await expect(
      client.readTaskBundle?.(WEB, 1, { rulesFile: '.kanbai.yaml', includeLabels: false }),
    ).rejects.toThrow();
    expect(graphql('KanbaiTask')[0]?.query).not.toContain('status {');
    expect(graphql('KanbaiStatusSupport')).toHaveLength(0);
  });
});
