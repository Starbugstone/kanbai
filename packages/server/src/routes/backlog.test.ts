import { describe, expect, it } from 'vitest';
import { HOST, REPO, REPO_PATH, errorOf, jsonOf, testApi } from '../../test/api-harness.js';

interface Backlog {
  items: { number: number; repo: unknown; status: string; anomalies: unknown[] }[];
  warnings: unknown[];
}

async function numbers(query = ''): Promise<number[]> {
  const api = await testApi();
  const response = await api.get(`/api/backlog${query}`);
  expect(response.status).toBe(200);
  return (await jsonOf<Backlog>(response)).items.map((item) => item.number);
}

describe('GET /api/backlog', () => {
  it('lists the open tasks in backlog order: priority, then creation date', async () => {
    const api = await testApi();
    const response = await api.get('/api/backlog');
    expect(response.status).toBe(200);
    const backlog = await jsonOf<Backlog>(response);
    expect(backlog.items.map((item) => item.number)).toEqual([1, 2, 3]);
    expect(backlog.items[0]).toMatchObject({ repo: REPO, status: 'todo' });
    expect(backlog.warnings).toEqual([]);
  });

  it.each([
    ['?repo=group/sub/web', [1, 2, 3]],
    ['?repo=GitLab.example.com/Group/Sub/Web/', [1, 2, 3]],
    ['?type=bugfix', [1]],
    ['?type=', [3]],
    ['?type=bugfix&type=feature-development', [1, 2]],
    ['?priority=high', [1]],
    ['?priority=high&priority=normal', [1, 2, 3]],
    ['?status=todo', [1, 2, 3]],
    ['?status=in-progress', []],
    ['?assignee=alice', [2]],
    ['?assignee=', [1, 3]],
    ['?blocked=true', [3]],
    ['?blocked=false', [1, 2]],
    ['?ready=true', [1, 2]],
    ['?sprint=4', [2]],
    ['?anomalies=true', [3]],
    ['?anomalies=false', [1, 2, 3]],
    ['?priority=normal&assignee=', [3]],
  ])('filters with %s', async (query, expected) => {
    expect(await numbers(query)).toEqual(expected);
  });

  it.each([
    ['?sort=priority', [1, 2, 3]],
    ['?sort=newest', [3, 2, 1]],
    ['?sort=oldest', [1, 2, 3]],
    ['?sort=newest&type=bugfix&type=', [3, 1]],
  ])('sorts with %s', async (query, expected) => {
    expect(await numbers(query)).toEqual(expected);
  });

  it.each(['group/typo', 'gitlab.example.com/group/other', 'github.com/group/sub/web'])(
    'refuses the repository filter %s that is not followed with 409 not-followed',
    async (repo) => {
      const api = await testApi();
      const response = await api.get(`/api/backlog?repo=${REPO_PATH}&repo=${repo}`);
      expect(response.status).toBe(409);
      expect(await errorOf(response)).toEqual({
        code: 'not-followed',
        message: `${repo} is not followed. Follow it first.`,
        details: { repo },
      });
    },
  );

  it('refuses a repository filter that names no repository with 422 invalid-repo', async () => {
    const api = await testApi();
    const response = await api.get('/api/backlog?repo=/');
    expect(response.status).toBe(422);
    expect((await errorOf(response)).code).toBe('invalid-repo');
  });

  it('needs the host in the repository filter when two followed repositories share the path', async () => {
    const api = await testApi();
    const other = { forge: 'github', host: 'github.example.com', path: REPO_PATH } as const;
    await api.services.config.write({ version: 1, repos: [REPO, other] });

    const ambiguous = await api.get(`/api/backlog?repo=${REPO_PATH}`);
    expect(ambiguous.status).toBe(422);
    expect(await errorOf(ambiguous)).toMatchObject({
      code: 'ambiguous-repo',
      details: { candidates: [`${HOST}/${REPO_PATH}`, `github.example.com/${REPO_PATH}`] },
    });

    const withHost = await api.get(`/api/backlog?repo=${HOST}/${REPO_PATH}`);
    expect(withHost.status).toBe(200);
    expect((await jsonOf<Backlog>(withHost)).items.map((item) => item.number)).toEqual([1, 2, 3]);
  });

  it('refuses a sort it does not know with 400 invalid-request', async () => {
    const api = await testApi();
    const response = await api.get('/api/backlog?sort=title');
    expect(response.status).toBe(400);
    const error = await errorOf(response);
    expect(error.code).toBe('invalid-request');
    const { issues } = error.details as { issues: { path: string }[] };
    expect(issues.map((issue) => issue.path)).toEqual(['query.sort']);
  });

  it('refuses a value outside the allowed ones with 400 invalid-request', async () => {
    const api = await testApi();
    const response = await api.get('/api/backlog?priority=high&priority=urgent&sprint=0');
    expect(response.status).toBe(400);
    const error = await errorOf(response);
    expect(error.code).toBe('invalid-request');
    const { issues } = error.details as { issues: { path: string; message: string }[] };
    expect(issues.map((issue) => issue.path)).toEqual(['query.priority.1', 'query.sprint.0']);
    expect(issues[1]?.message).toBe('Expected a sprint number (1, 2, …).');
  });

  it('refuses a sprint number too large to be a safe integer with 400 invalid-request', async () => {
    const api = await testApi();
    const response = await api.get('/api/backlog?sprint=99999999999999999999');
    expect(response.status).toBe(400);
    const error = await errorOf(response);
    expect(error.code).toBe('invalid-request');
    const { issues } = error.details as { issues: { path: string; message: string }[] };
    expect(issues).toEqual([
      { path: 'query.sprint.0', message: 'The sprint number is too large.' },
    ]);
  });

  it.each(['done', 'abandoned'])(
    'refuses status=%s with 400 invalid-request: closed tasks are not in the backlog',
    async (status) => {
      const api = await testApi();
      const response = await api.get(`/api/backlog?status=todo&status=${status}`);
      expect(response.status).toBe(400);
      const error = await errorOf(response);
      expect(error.code).toBe('invalid-request');
      const { issues } = error.details as { issues: { path: string }[] };
      expect(issues.map((issue) => issue.path)).toEqual(['query.status.1']);
    },
  );

  it('refuses a query parameter it does not know, so a typo does not drop a filter', async () => {
    const api = await testApi();
    const response = await api.get('/api/backlog?sprint=4&assigne=me');
    expect(response.status).toBe(400);
    const error = await errorOf(response);
    expect(error.code).toBe('invalid-request');
    expect(error.message).toContain('assigne');
  });
});
