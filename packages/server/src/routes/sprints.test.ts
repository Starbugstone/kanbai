import {
  ForgeError,
  formatClosingComment,
  formatMilestoneDescription,
  formatStartComment,
  type FakeForge,
  type FakeForgeSeed,
} from '@kanbai/core';
import { hc } from 'hono/client';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  BASE,
  HOST,
  ORIGIN,
  REPO,
  REPO_PATH,
  RULES_YAML,
  body,
  errorOf,
  jsonOf,
  testApi,
  type TestApi,
} from '../../test/api-harness.js';
import type { AppType } from '../app.js';

const START = '2026-11-02T09:00:00Z';

/** Values of the closed Sprint 1: issue 10, 5 SP planned and done. */
const SPRINT_1_CLOSING = {
  statusAtStart: 'todo',
  statusAtEnd: 'done',
  estimatedSpAtStart: 5,
  plannedSp: 5,
  doneSp: 5,
  remainingSp: 0,
  revisedTotal: 5,
} as const;

/**
 * Sprint 1 is closed, with 5 planned Done SP: the average capacity is 5. Issues 1 and 2 are Ready
 * bugfixes (story points optional), 3 is a feature without its definition of done, 4 a Ready feature.
 */
const SEED: FakeForgeSeed = {
  forge: 'gitlab',
  host: HOST,
  currentUser: { login: 'me', name: 'Me', avatarUrl: 'https://example.com/me.png' },
  repos: [
    {
      path: REPO_PATH,
      files: { '.kanbai.yaml': RULES_YAML },
      milestones: [
        {
          title: 'Sprint 1',
          state: 'closed',
          description: formatMilestoneDescription({
            startedOn: '2026-10-01',
            closedOn: '2026-10-15',
            summary: {
              sprint: 1,
              rows: [{ issue: 10, title: 'Old work', planned: true, ...SPRINT_1_CLOSING }],
            },
          }),
        },
      ],
      issues: [
        {
          number: 1,
          title: 'Fix the login',
          body: body(),
          author: 'carol',
          labels: ['type:bugfix', 'sp:3'],
          createdAt: START,
        },
        {
          number: 2,
          title: 'Fix the logout',
          body: body(),
          author: 'carol',
          labels: ['type:bugfix'],
          assignees: ['alice'],
          createdAt: START,
        },
        {
          number: 3,
          title: 'Add the export',
          body: body([]),
          author: 'carol',
          labels: ['type:feature-development', 'sp:2'],
          createdAt: START,
        },
        {
          number: 4,
          title: 'Add the import',
          body: body(),
          author: 'carol',
          labels: ['type:feature-development', 'sp:5'],
          createdAt: START,
        },
        {
          number: 10,
          title: 'Old work',
          body: body(),
          author: 'carol',
          labels: ['type:bugfix', 'sp:5'],
          state: 'closed',
          milestone: 'Sprint 1',
          createdAt: '2026-09-30T09:00:00Z',
          comments: [
            {
              author: 'me',
              createdAt: '2026-10-01T09:00:00Z',
              body: formatStartComment({
                sprint: 1,
                statusAtStart: 'todo',
                estimatedSp: 5,
                plannedSp: 5,
              }),
            },
            {
              author: 'me',
              createdAt: '2026-10-15T09:00:00Z',
              body: formatClosingComment({ sprint: 1, ...SPRINT_1_CLOSING, comment: null }),
            },
          ],
        },
      ],
    },
  ],
};

/** A repository in a request body: host and path, the forge kind comes from the configuration. */
const TASK_REPO = { host: HOST, path: REPO_PATH };

const pick = (number: number, plannedSp: number | null) => ({
  repo: TASK_REPO,
  number,
  plannedSp,
});
const entry = (
  number: number,
  doneSp: number | null,
  remainingSp: number | null,
  comment?: string,
) => ({
  repo: TASK_REPO,
  number,
  doneSp,
  remainingSp,
  ...(comment === undefined ? {} : { comment }),
});

const sprintApi = () => testApi({ seed: SEED });
const forgeOf = (api: TestApi) => api.services.forgeProvider('gitlab', HOST) as FakeForge;

/** Starts sprint 2 with issue 1 planned at 3 and issue 4 at 2: 5 SP, the average capacity. */
async function startSprint(api: TestApi): Promise<void> {
  const response = await api.send('POST', '/api/sprints', {
    selections: [pick(1, 3), pick(4, 2)],
  });
  expect(response.status).toBe(201);
}

interface Check {
  ref: { number: number };
  violations: { code: string }[];
  revisedTotal: number | null;
}

describe('GET /api/sprints', () => {
  it('lists the sprints, highest first, with their state and dates', async () => {
    const api = await sprintApi();
    await startSprint(api);
    const response = await api.get('/api/sprints');
    expect(response.status).toBe(200);
    const list = await jsonOf<{
      sprints: { number: number; state: string; startedOn: string | null; repos: unknown[] }[];
      warnings: unknown[];
      repoWarnings: unknown[];
    }>(response);
    expect(list.sprints.map((sprint) => [sprint.number, sprint.state])).toEqual([
      [2, 'active'],
      [1, 'closed'],
    ]);
    expect(list.sprints[1]).toMatchObject({ startedOn: '2026-10-01', repos: [{ repo: REPO }] });
    expect(list.warnings).toEqual([]);
    expect(list.repoWarnings).toEqual([]);
    // Without `totals=true`, the meeting reports are not read.
    expect(list).toMatchObject({ activeSprint: 2, sprints: [{ totals: null }, { totals: null }] });
  });

  it('adds the story points totals of each sprint with totals=true', async () => {
    const api = await sprintApi();
    await startSprint(api);
    const response = await api.get('/api/sprints?totals=true');
    expect(response.status).toBe(200);
    expect(await jsonOf(response)).toMatchObject({
      activeSprint: 2,
      sprints: [
        { number: 2, totals: { plannedSp: 5, doneSp: null, notPlannedDoneSp: 0 } },
        { number: 1, totals: { plannedSp: 5, doneSp: 5, notPlannedDoneSp: 0 } },
      ],
    });
  });

  it('names no active sprint when every sprint is closed', async () => {
    const api = await sprintApi();
    expect(await jsonOf(await api.get('/api/sprints'))).toMatchObject({ activeSprint: null });
  });
});

describe('GET /api/sprints/active', () => {
  it('answers no sprint and no task when no sprint is active', async () => {
    const api = await sprintApi();
    const response = await api.get('/api/sprints/active');
    expect(response.status).toBe(200);
    expect(await jsonOf(response)).toEqual({
      sprint: null,
      tasks: [],
      sprintWarnings: [],
      warnings: [],
    });
  });

  it('lists the tasks of the active sprint with status, blocked, assignee and planned', async () => {
    const api = await sprintApi();
    await startSprint(api);
    expect(
      (await api.send('POST', '/api/sprints/active/tasks', { repo: TASK_REPO, number: 2 })).ok,
    ).toBe(true);
    await api.send('POST', `/api/tasks/${HOST}/${REPO_PATH}/4/block`, { reason: 'Waiting' });
    await api.send('POST', `/api/tasks/${HOST}/${REPO_PATH}/1/done`);

    const response = await api.get('/api/sprints/active');
    expect(response.status).toBe(200);
    const board = await jsonOf<{
      sprint: { number: number };
      tasks: {
        number: number;
        status: string;
        blocked: boolean;
        assignee: { login: string } | null;
        planned: boolean;
      }[];
    }>(response);
    expect(board.sprint.number).toBe(2);
    expect(
      board.tasks.map(({ number, status, blocked, assignee, planned }) => ({
        number,
        status,
        blocked,
        assignee: assignee?.login ?? null,
        planned,
      })),
    ).toEqual([
      { number: 1, status: 'done', blocked: false, assignee: null, planned: true },
      { number: 2, status: 'todo', blocked: false, assignee: 'alice', planned: false },
      { number: 4, status: 'todo', blocked: true, assignee: null, planned: true },
    ]);
  });

  it('applies the backlog filters', async () => {
    const api = await sprintApi();
    await startSprint(api);
    await api.send('POST', `/api/tasks/${HOST}/${REPO_PATH}/1/done`);
    const numbers = async (query: string) =>
      (
        await jsonOf<{ tasks: { number: number }[] }>(await api.get(`/api/sprints/active${query}`))
      ).tasks.map((task) => task.number);
    expect(await numbers('?status=done')).toEqual([1]);
    expect(await numbers('?type=feature-development')).toEqual([4]);
    expect(await numbers('?status=todo&status=in-progress')).toEqual([4]);
  });

  it('keeps the readiness warning of every task that could not be synced', async () => {
    const api = await sprintApi();
    await startSprint(api);
    const forge = forgeOf(api);
    vi.spyOn(forge, 'addLabels').mockRejectedValue(
      new ForgeError('Read-only token.', { forge: 'gitlab', host: HOST, status: 403 }),
    );
    const failing = await jsonOf<{ warnings: { code: string; message: string }[] }>(
      await api.get('/api/sprints/active'),
    );
    expect(failing.warnings.map((warning) => warning.code)).toEqual([
      'readiness-sync-failed',
      'readiness-sync-failed',
    ]);
    expect(failing.warnings[0]?.message).toContain('#1');
    expect(failing.warnings[1]?.message).toContain('#4');
  });

  it('refuses a repository filter that is not followed with 409 not-followed', async () => {
    const api = await sprintApi();
    await startSprint(api);
    const response = await api.get('/api/sprints/active?repo=group/typo');
    expect(response.status).toBe(409);
    expect(await errorOf(response)).toEqual({
      code: 'not-followed',
      message: 'group/typo is not followed. Follow it first.',
      details: { repo: 'group/typo' },
    });
    const followed = await api.get(`/api/sprints/active?repo=${REPO_PATH}`);
    expect(followed.status).toBe(200);
  });

  it('refuses an unknown filter with 400 invalid-request', async () => {
    const api = await sprintApi();
    const response = await api.get('/api/sprints/active?sprint=2');
    expect(response.status).toBe(400);
    expect((await errorOf(response)).code).toBe('invalid-request');
  });
});

describe('POST /api/sprints/preview', () => {
  it('checks the selection, totals and capacity without writing anything', async () => {
    const api = await sprintApi();
    const response = await api.send('POST', '/api/sprints/preview', {
      selections: [pick(1, 4), pick(4, 2), pick(2, null)],
    });
    expect(response.status).toBe(200);
    const preview = await jsonOf<{
      sprint: number;
      selections: { ref: { number: number }; violations: { code: string }[] }[];
      totalPlannedSp: number;
      capacity: { sprints: { sprint: number; plannedDoneSp: number }[] };
      warnings: { code: string }[];
      errors: unknown[];
      canStart: boolean;
    }>(response);
    expect(preview.sprint).toBe(2);
    expect(
      preview.selections.map((check) => [
        check.ref.number,
        check.violations.map((violation) => violation.code),
      ]),
    ).toEqual([
      [1, ['planned-above-estimate']],
      [4, []],
      [2, []],
    ]);
    expect(preview.totalPlannedSp).toBe(6);
    expect(preview.capacity.sprints).toMatchObject([{ sprint: 1, plannedDoneSp: 5 }]);
    expect(preview.warnings.map((warning) => warning.code)).toEqual([
      'tasks-without-story-points',
      'capacity-deviation',
    ]);
    expect(preview.errors).toEqual([]);
    expect(preview.canStart).toBe(false);
    expect(await forgeOf(api).listMilestones(REPO_PATH)).toHaveLength(1);
  });

  it('refuses a selection that does not match the schema with 400 invalid-request', async () => {
    const api = await sprintApi();
    const response = await api.send('POST', '/api/sprints/preview', {
      selections: [{ ...pick(1, 3), plannedSp: '3' }],
    });
    expect(response.status).toBe(400);
    const error = await errorOf(response);
    expect(error.code).toBe('invalid-request');
    const { issues } = error.details as { issues: { path: string }[] };
    expect(issues.map((issue) => issue.path)).toEqual(['json.selections.0.plannedSp']);
  });
});

describe('POST /api/sprints', () => {
  it('starts the sprint without confirmation when the preview has no warning', async () => {
    const api = await sprintApi();
    const response = await api.send('POST', '/api/sprints', {
      selections: [pick(1, 3), pick(4, 2)],
    });
    expect(response.status).toBe(201);
    expect(await jsonOf(response)).toEqual({
      sprint: 2,
      team: null,
      totalPlannedSp: 5,
      repos: [
        {
          repo: REPO,
          selected: [1, 4],
          milestoneCreated: true,
          assigned: [1, 4],
          commented: [1, 4],
          complete: true,
        },
      ],
      warnings: [],
    });
    const forge = forgeOf(api);
    expect((await forge.getIssue(REPO_PATH, 1)).milestone).toBe('Sprint 2');
    expect((await forge.listComments(REPO_PATH, 4)).map((comment) => comment.body)).toEqual([
      formatStartComment({ sprint: 2, statusAtStart: 'todo', estimatedSp: 5, plannedSp: 2 }),
    ]);
  });

  it('refuses warnings that are not confirmed with 409 confirmation-required, then starts once they are', async () => {
    const api = await sprintApi();
    const selections = [pick(1, 3), pick(2, null)];

    const refused = await api.send('POST', '/api/sprints', {
      selections,
      confirmations: ['tasks-without-story-points'],
    });
    expect(refused.status).toBe(409);
    const error = await errorOf(refused);
    expect(error.code).toBe('confirmation-required');
    expect(
      (error.details as { warnings: { code: string }[] }).warnings.map((warning) => warning.code),
    ).toEqual(['capacity-deviation']);
    expect(await forgeOf(api).listMilestones(REPO_PATH)).toHaveLength(1);

    const started = await api.send('POST', '/api/sprints', {
      selections,
      confirmations: ['tasks-without-story-points', 'capacity-deviation'],
    });
    expect(started.status).toBe(201);
    expect(await jsonOf(started)).toMatchObject({ sprint: 2, totalPlannedSp: 3 });
  });

  it('refuses an invalid selection with 422 invalid-selection', async () => {
    const api = await sprintApi();
    const response = await api.send('POST', '/api/sprints', { selections: [pick(3, 9)] });
    expect(response.status).toBe(422);
    const error = await errorOf(response);
    expect(error.code).toBe('invalid-selection');
    expect(error.message).toContain('planned-above-estimate');
  });

  it('refuses an empty selection with 422 empty-selection', async () => {
    const api = await sprintApi();
    const response = await api.send('POST', '/api/sprints', { selections: [] });
    expect(response.status).toBe(422);
    expect((await errorOf(response)).code).toBe('empty-selection');
  });

  it('refuses a start while a sprint is active with 409 active-sprint-exists', async () => {
    const api = await sprintApi();
    await startSprint(api);
    const response = await api.send('POST', '/api/sprints', { selections: [pick(2, null)] });
    expect(response.status).toBe(409);
    const error = await errorOf(response);
    expect(error.code).toBe('active-sprint-exists');
    expect(error.details).toEqual({ sprint: 2 });
  });

  it('refuses a task of a repository that is not followed with 409 not-followed', async () => {
    const api = await sprintApi();
    const response = await api.send('POST', '/api/sprints', {
      selections: [{ ...pick(1, 3), repo: { host: HOST, path: 'group/other' } }],
    });
    expect(response.status).toBe(409);
    expect((await errorOf(response)).code).toBe('not-followed');
  });

  it('answers a start that stopped half way with 502 sprint-start-incomplete and its progress', async () => {
    const api = await sprintApi();
    vi.spyOn(forgeOf(api), 'createComment').mockRejectedValueOnce(
      new ForgeError('GitLab is down.', { forge: 'gitlab', host: HOST, status: 503 }),
    );
    const response = await api.send('POST', '/api/sprints', {
      selections: [pick(1, 3), pick(4, 2)],
    });
    expect(response.status).toBe(502);
    const error = await errorOf(response);
    expect(error.code).toBe('sprint-start-incomplete');
    expect(error.details).toEqual({
      forge: 'gitlab',
      host: HOST,
      status: 503,
      sprint: 2,
      progress: [
        {
          repo: REPO,
          selected: [1, 4],
          milestoneCreated: true,
          assigned: [1],
          commented: [],
          complete: false,
        },
      ],
    });

    const resumed = await api.send('POST', '/api/sprints', {
      selections: [pick(1, 3), pick(4, 2)],
      resume: 2,
    });
    expect(resumed.status).toBe(201);
    expect(await jsonOf(resumed)).toMatchObject({
      sprint: 2,
      repos: [{ milestoneCreated: false, assigned: [4], commented: [1, 4], complete: true }],
    });
  });
});

describe('POST /api/sprints/active/tasks/new', () => {
  const feature = {
    repo: { host: HOST, path: REPO_PATH },
    title: 'Export the report',
    type: 'feature-development',
    definitionOfDone: ['The report exports'],
  };

  it('creates a task in the active sprint and answers it read back', async () => {
    const api = await sprintApi();
    await startSprint(api);
    const response = await api.send('POST', '/api/sprints/active/tasks/new', {
      ...feature,
      storyPoints: 5,
    });
    expect(response.status).toBe(201);
    const created = await jsonOf<{
      sprint: number;
      milestoneCreated: boolean;
      task: { number: number; milestone: string; ready: boolean; estimate: number };
    }>(response);
    expect(created).toMatchObject({
      sprint: 2,
      milestoneCreated: false,
      task: { milestone: 'Sprint 2', ready: true, estimate: 5 },
    });
    const comments = await forgeOf(api).listComments(REPO_PATH, created.task.number);
    expect(comments.map((comment) => comment.body.split('\n')[0])).toEqual([
      '**KanbAI · Sprint 2 · added** (generated by KanbAI, do not edit)',
    ]);
  });

  it('refuses a type that requires story points without them, with 422 missing-story-points', async () => {
    const api = await sprintApi();
    await startSprint(api);
    const response = await api.send('POST', '/api/sprints/active/tasks/new', feature);
    expect(response.status).toBe(422);
    expect((await errorOf(response)).code).toBe('missing-story-points');
  });

  it('refuses without an active sprint with 409 no-active-sprint, and a bad body with 422', async () => {
    const api = await sprintApi();
    const response = await api.send('POST', '/api/sprints/active/tasks/new', {
      ...feature,
      storyPoints: 5,
    });
    expect(response.status).toBe(409);
    expect((await errorOf(response)).code).toBe('no-active-sprint');

    await startSprint(api);
    const untitled = await api.send('POST', '/api/sprints/active/tasks/new', {
      ...feature,
      title: ' ',
      storyPoints: 5,
    });
    expect(untitled.status).toBe(422);
    expect((await errorOf(untitled)).code).toBe('invalid-title');
  });

  it('answers 502 sprint-add-incomplete, naming the created task, when adding it fails', async () => {
    const api = await sprintApi();
    await startSprint(api);
    vi.spyOn(forgeOf(api), 'createComment').mockRejectedValueOnce(
      new ForgeError('GitLab is down.', { forge: 'gitlab', host: HOST, status: 503 }),
    );
    const response = await api.send('POST', '/api/sprints/active/tasks/new', {
      ...feature,
      storyPoints: 5,
    });
    expect(response.status).toBe(502);
    const error = await errorOf(response);
    expect(error.code).toBe('sprint-add-incomplete');
    expect(error.details).toMatchObject({
      status: 503,
      sprint: 2,
      task: { repo: REPO },
      step: 'attached',
    });
  });
});

describe('GET /api/tasks/:host/:path/:number/sprint', () => {
  it('names the active sprint and tells whether the task is in it', async () => {
    const api = await sprintApi();
    const none = await api.get(`/api/tasks/${HOST}/${REPO_PATH}/1/sprint`);
    expect(await jsonOf(none)).toEqual({ activeSprint: null, inActiveSprint: false, warnings: [] });

    await startSprint(api);
    expect(await jsonOf(await api.get(`/api/tasks/${HOST}/${REPO_PATH}/1/sprint`))).toMatchObject({
      activeSprint: { number: 2, name: 'Sprint 2' },
      inActiveSprint: true,
    });
    expect(await jsonOf(await api.get(`/api/tasks/${HOST}/${REPO_PATH}/2/sprint`))).toMatchObject({
      activeSprint: { number: 2 },
      inActiveSprint: false,
    });
  });
});

describe('POST /api/sprints/active/tasks', () => {
  it('adds a Ready task to the active sprint and answers it read back', async () => {
    const api = await sprintApi();
    await startSprint(api);
    const response = await api.send('POST', '/api/sprints/active/tasks', {
      repo: { host: HOST, path: REPO_PATH },
      number: 2,
    });
    expect(response.status).toBe(200);
    const added = await jsonOf<{
      sprint: number;
      milestoneCreated: boolean;
      task: { number: number; milestone: string };
      warnings: unknown[];
    }>(response);
    expect(added).toMatchObject({
      sprint: 2,
      milestoneCreated: false,
      task: { number: 2, milestone: 'Sprint 2' },
      warnings: [],
    });
  });

  it('adds a task that is not Ready', async () => {
    const api = await sprintApi();
    await startSprint(api);
    const response = await api.send('POST', '/api/sprints/active/tasks', {
      repo: TASK_REPO,
      number: 3,
    });
    expect(response.status).toBe(200);
    expect(await jsonOf(response)).toMatchObject({
      sprint: 2,
      task: { number: 3, milestone: 'Sprint 2', ready: false },
    });
  });

  it('refuses a task already in the sprint with 409 already-in-sprint', async () => {
    const api = await sprintApi();
    await startSprint(api);
    const response = await api.send('POST', '/api/sprints/active/tasks', {
      repo: TASK_REPO,
      number: 1,
    });
    expect(response.status).toBe(409);
    expect((await errorOf(response)).code).toBe('already-in-sprint');
  });

  it('refuses without an active sprint with 409 no-active-sprint', async () => {
    const api = await sprintApi();
    const response = await api.send('POST', '/api/sprints/active/tasks', {
      repo: TASK_REPO,
      number: 1,
    });
    expect(response.status).toBe(409);
    expect((await errorOf(response)).code).toBe('no-active-sprint');
  });
});

describe('DELETE /api/sprints/active/tasks', () => {
  it('takes a task out of the active sprint and answers it read back', async () => {
    const api = await sprintApi();
    await startSprint(api);
    const response = await api.send('DELETE', '/api/sprints/active/tasks', {
      repo: TASK_REPO,
      number: 4,
    });
    expect(response.status).toBe(200);
    expect(await jsonOf(response)).toMatchObject({
      sprint: 2,
      task: { number: 4, milestone: null, sprintHistory: [{ sprint: 2, removed: true }] },
    });
  });

  it('refuses a task that is not in the sprint with 409 not-in-sprint', async () => {
    const api = await sprintApi();
    await startSprint(api);
    const response = await api.send('DELETE', '/api/sprints/active/tasks', {
      repo: TASK_REPO,
      number: 2,
    });
    expect(response.status).toBe(409);
    expect((await errorOf(response)).code).toBe('not-in-sprint');
  });
});

describe('/api/sprints/next/tasks', () => {
  it('queues a task for the next sprint, then takes it out', async () => {
    const api = await sprintApi();
    const body = { repo: TASK_REPO, number: 2 };
    const queued = await api.send('POST', '/api/sprints/next/tasks', body);
    expect(queued.status).toBe(200);
    expect(await jsonOf(queued)).toMatchObject({
      label: 'next-sprint',
      task: { number: 2, nextSprint: true },
    });

    const again = await api.send('POST', '/api/sprints/next/tasks', body);
    expect(again.status).toBe(409);
    expect((await errorOf(again)).code).toBe('already-in-next-sprint');

    const removed = await api.send('DELETE', '/api/sprints/next/tasks', body);
    expect(removed.status).toBe(200);
    expect(await jsonOf(removed)).toMatchObject({ task: { number: 2, nextSprint: false } });

    const twice = await api.send('DELETE', '/api/sprints/next/tasks', body);
    expect(twice.status).toBe(409);
    expect((await errorOf(twice)).code).toBe('not-in-next-sprint');
  });
});

describe('closing', () => {
  /** Sprint 2 with issue 1 Done (estimate 3), issue 4 To do (estimate 5), issue 2 added. */
  async function activeSprint(): Promise<TestApi> {
    const api = await sprintApi();
    await startSprint(api);
    await api.send('POST', '/api/sprints/active/tasks', { repo: TASK_REPO, number: 2 });
    await api.send('POST', `/api/tasks/${HOST}/${REPO_PATH}/1/done`);
    return api;
  }

  it('GET /api/sprints/active/closing lists the tasks with their start values', async () => {
    const api = await activeSprint();
    const response = await api.get('/api/sprints/active/closing');
    expect(response.status).toBe(200);
    const preparation = await jsonOf<{
      sprint: number;
      tasks: {
        ref: { number: number };
        status: string;
        planned: boolean;
        estimateAtStart: number | null;
        plannedSp: number | null;
      }[];
      warnings: unknown[];
    }>(response);
    expect(preparation.sprint).toBe(2);
    expect(
      preparation.tasks.map((task) => ({
        number: task.ref.number,
        status: task.status,
        planned: task.planned,
        estimateAtStart: task.estimateAtStart,
        plannedSp: task.plannedSp,
      })),
    ).toEqual([
      { number: 1, status: 'done', planned: true, estimateAtStart: 3, plannedSp: 3 },
      { number: 2, status: 'todo', planned: false, estimateAtStart: null, plannedSp: null },
      { number: 4, status: 'todo', planned: true, estimateAtStart: 5, plannedSp: 2 },
    ]);
  });

  it('refuses to prepare a closing without an active sprint with 409 no-active-sprint', async () => {
    const api = await sprintApi();
    const response = await api.get('/api/sprints/active/closing');
    expect(response.status).toBe(409);
    expect((await errorOf(response)).code).toBe('no-active-sprint');
  });

  it('POST /api/sprints/active/closing/validate answers the violations and revised totals, without writing', async () => {
    const api = await activeSprint();
    const response = await api.send('POST', '/api/sprints/active/closing/validate', {
      sprint: 2,
      entries: [entry(1, 3, 0), entry(4, 2, 4)],
    });
    expect(response.status).toBe(200);
    const validation = await jsonOf<{ sprint: number; checks: Check[]; canClose: boolean }>(
      response,
    );
    expect(validation.sprint).toBe(2);
    expect(validation.canClose).toBe(false);
    expect(
      validation.checks.map((check) => ({
        number: check.ref.number,
        codes: check.violations.map((violation) => violation.code),
        revisedTotal: check.revisedTotal,
      })),
    ).toEqual([
      { number: 1, codes: [], revisedTotal: 3 },
      { number: 2, codes: ['missing-entry'], revisedTotal: null },
      { number: 4, codes: ['comment-required'], revisedTotal: 6 },
    ]);
    expect((await forgeOf(api).listComments(REPO_PATH, 1)).length).toBe(1);
  });

  it('counts an Abandoned task for nothing: Done and Remaining 0, no comment', async () => {
    const api = await activeSprint();
    await api.send('POST', `/api/tasks/${HOST}/${REPO_PATH}/4/abandon`, { reason: 'Not needed' });
    const validate = async (doneSp: number | null, remainingSp: number | null) => {
      const response = await api.send('POST', '/api/sprints/active/closing/validate', {
        sprint: 2,
        entries: [entry(4, doneSp, remainingSp)],
      });
      const { checks } = await jsonOf<{ checks: Check[] }>(response);
      const check = checks.find((item) => item.ref.number === 4);
      return [check?.violations.map((violation) => violation.code), check?.revisedTotal];
    };

    // The estimate at start is 5: a revised total of 0 asks no comment.
    expect(await validate(0, 0)).toEqual([[], 0]);
    expect(await validate(1, 2)).toEqual([['done-must-be-zero', 'remaining-must-be-zero'], null]);
    expect(await validate(null, null)).toEqual([
      ['done-must-be-zero', 'remaining-must-be-zero'],
      null,
    ]);
  });

  it('refuses entries made for another sprint with 409 sprint-mismatch', async () => {
    const api = await activeSprint();
    const response = await api.send('POST', '/api/sprints/active/closing/validate', {
      sprint: 1,
      entries: [],
    });
    expect(response.status).toBe(409);
    expect((await errorOf(response)).details).toEqual({ requested: 1, active: 2 });
  });

  it('POST /api/sprints/active/close refuses entries with violations with 422 invalid-entries', async () => {
    const api = await activeSprint();
    const response = await api.send('POST', '/api/sprints/active/close', {
      sprint: 2,
      entries: [entry(1, 3, 0), entry(2, 1, 0), entry(4, 2, 4)],
    });
    expect(response.status).toBe(422);
    const error = await errorOf(response);
    expect(error.code).toBe('invalid-entries');
    const { checks } = error.details as { checks: Check[] };
    expect(
      checks
        .filter((check) => check.violations.length > 0)
        .map((check) => [check.ref.number, check.violations.map((violation) => violation.code)]),
    ).toEqual([
      [2, ['remaining-must-be-positive']],
      [4, ['comment-required']],
    ]);
    const milestones = await forgeOf(api).listMilestones(REPO_PATH);
    expect(milestones.find((milestone) => milestone.title === 'Sprint 2')?.state).toBe('open');
  });

  it('POST /api/sprints/active/close closes the sprint, then the reports read it back', async () => {
    const api = await activeSprint();
    const entries = [entry(1, 3, 0), entry(2, 1, 1, 'Bigger than it looked.'), entry(4, 2, 3)];
    const response = await api.send('POST', '/api/sprints/active/close', { sprint: 2, entries });
    expect(response.status).toBe(200);
    const closed = await jsonOf<{ sprint: number; closedOn: string; repos: unknown[] }>(response);
    expect(closed).toMatchObject({
      sprint: 2,
      repos: [{ repo: REPO, commented: [1, 2, 4], milestoneClosed: true, complete: true }],
    });
    expect(closed.closedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    const sprints = await jsonOf<{ sprints: { number: number; state: string }[] }>(
      await api.get('/api/sprints'),
    );
    expect(sprints.sprints.map((sprint) => sprint.state)).toEqual(['closed', 'closed']);

    const consistency = await api.get('/api/sprints/2/consistency');
    expect(consistency.status).toBe(200);
    expect(await jsonOf(consistency)).toEqual({
      sprint: 2,
      team: null,
      mismatches: [],
      repoWarnings: [],
    });

    const capacity = await api.get('/api/capacity');
    expect(capacity.status).toBe(200);
    expect(await jsonOf(capacity)).toMatchObject({
      sprints: [
        { sprint: 2, plannedDoneSp: 5, notPlannedDoneSp: 1 },
        { sprint: 1, plannedDoneSp: 5, notPlannedDoneSp: 0 },
      ],
      warnings: [],
    });
  });

  it('tracks the time of a started task, takes the corrected hours at closing and reports them', async () => {
    // The fake forge and the services both read the system clock: move it for both.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-01T09:00:00Z') });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
    const api = await activeSprint();
    // The time of the sprint counts from its start comments.
    later(60_000);
    await api.send('POST', `/api/tasks/${HOST}/${REPO_PATH}/2/start`, { takeOver: true });
    later(2 * 3_600_000);
    const paused = await api.send('POST', `/api/tasks/${HOST}/${REPO_PATH}/2/pause`);
    expect(paused.status).toBe(200);
    later(5 * 3_600_000);

    const live = await api.get('/api/sprints/2/time');
    expect(live.status).toBe(200);
    expect(await jsonOf(live)).toMatchObject({
      sprint: 2,
      source: 'live',
      users: [{ login: 'me', trackedHours: 2 }],
      groups: [{ repo: REPO, trackedHours: 2 }],
    });

    const entries = [entry(1, 3, 0), entry(2, 1, 1, 'Bigger than it looked.'), entry(4, 2, 3)];
    const refused = await api.send('POST', '/api/sprints/active/close', {
      entries,
      hours: [{ repo: { host: HOST, path: REPO_PATH }, number: 99, hours: 4 }],
    });
    expect(refused.status).toBe(422);
    expect(await errorOf(refused)).toMatchObject({
      code: 'invalid-hours',
      details: { checks: [{ ref: { number: 99 }, violations: [{ code: 'hours-not-in-sprint' }] }] },
    });

    const closed = await api.send('POST', '/api/sprints/active/close', {
      entries,
      // The pause came half an hour late.
      hours: [{ repo: { host: HOST, path: REPO_PATH }, number: 2, hours: 1.5 }],
    });
    expect(closed.status).toBe(200);
    const report = await api.get('/api/sprints/2/time');
    expect(await jsonOf(report)).toMatchObject({
      source: 'closing',
      users: [{ login: 'me', trackedHours: 1.5 }],
      groups: [{ repo: REPO, trackedHours: 1.5 }],
      tasks: [{ ref: { number: 2 }, assignee: 'me', trackedHours: 1.5 }],
      warnings: [],
    });
    expect((await api.get('/api/sprints/9/time')).status).toBe(404);
  });

  it('answers a closing that stopped half way with 502 sprint-close-incomplete and its progress', async () => {
    const api = await activeSprint();
    vi.spyOn(forgeOf(api), 'updateMilestone').mockRejectedValueOnce(
      new ForgeError('GitLab is down.', { forge: 'gitlab', host: HOST, status: 503 }),
    );
    const response = await api.send('POST', '/api/sprints/active/close', {
      entries: [entry(1, 3, 0), entry(2, 1, 1, 'Bigger.'), entry(4, 2, 3)],
    });
    expect(response.status).toBe(502);
    const error = await errorOf(response);
    expect(error.code).toBe('sprint-close-incomplete');
    expect(error.details).toMatchObject({
      sprint: 2,
      progress: [{ repo: REPO, commented: [1, 2, 4], milestoneClosed: false, complete: false }],
    });
  });
});

describe('GET /api/sprints/:number/consistency', () => {
  it('reports a closing comment that disagrees with the milestone summary', async () => {
    const api = await sprintApi();
    await startSprint(api);
    await api.send('POST', `/api/tasks/${HOST}/${REPO_PATH}/1/done`);
    await api.send('POST', '/api/sprints/active/close', {
      entries: [entry(1, 3, 0), entry(4, 2, 3)],
    });
    // Someone edits the summary on the forge.
    const forge = forgeOf(api);
    const milestone = (await forge.listMilestones(REPO_PATH)).find(
      (candidate) => candidate.title === 'Sprint 2',
    );
    await forge.updateMilestone(REPO_PATH, 'Sprint 2', {
      description: (milestone?.description ?? '').replace('| 3 | 3 | 0 | 3 |', '| 3 | 2 | 0 | 2 |'),
    });

    const response = await api.get('/api/sprints/2/consistency');
    expect(response.status).toBe(200);
    const consistency = await jsonOf<{ mismatches: { code: string; task: { number: number } }[] }>(
      response,
    );
    expect(consistency.mismatches).toMatchObject([
      { code: 'differing-values', task: { number: 1 } },
    ]);
  });

  it('refuses a sprint no repository has with 404 sprint-not-found', async () => {
    const api = await sprintApi();
    const response = await api.get('/api/sprints/9/consistency');
    expect(response.status).toBe(404);
    expect((await errorOf(response)).code).toBe('sprint-not-found');
  });

  it('answers 404 not-found for a sprint number that is not a positive integer', async () => {
    const api = await sprintApi();
    const response = await api.get('/api/sprints/0/consistency');
    expect(response.status).toBe(404);
    expect((await errorOf(response)).code).toBe('not-found');
  });
});

describe('GET /api/capacity', () => {
  it('answers the capacity of the closed sprints', async () => {
    const api = await sprintApi();
    const response = await api.get('/api/capacity');
    expect(response.status).toBe(200);
    expect(await jsonOf(response)).toEqual({
      sprints: [{ sprint: 1, closedOn: '2026-10-15', plannedDoneSp: 5, notPlannedDoneSp: 0 }],
      warnings: [],
    });
  });
});

describe('GET /api/sprints/:number/report', () => {
  interface Report {
    sprint: number;
    state: string;
    rows: {
      ref: { number: number };
      assignee: string | null;
      statusAtEnd: string | null;
      expectedStatus: string;
      doneSp: number | null;
    }[];
  }

  async function reportOf(api: TestApi, query = ''): Promise<Report> {
    const response = await api.get(`/api/sprints/2/report${query}`);
    expect(response.status).toBe(200);
    return jsonOf<Report>(response);
  }

  it('answers the active sprint with empty end values', async () => {
    const api = await sprintApi();
    await startSprint(api);
    await api.send('POST', '/api/sprints/active/tasks', { repo: TASK_REPO, number: 2 });
    const report = await reportOf(api);
    expect(report).toMatchObject({ sprint: 2, state: 'active' });
    expect(
      report.rows.map((row) => [row.ref.number, row.statusAtEnd, row.expectedStatus, row.doneSp]),
    ).toEqual([
      [1, null, 'done', null],
      [2, null, 'not-planned', null],
      [4, null, 'in-progress', null],
    ]);
  });

  it.each([
    ['?repo=group/sub/web', [1, 2, 4]],
    [`?repo=${HOST}/GROUP/sub/web`, [1, 2, 4]],
    ['?type=feature-development', [4]],
    ['?assignee=alice', [2]],
    ['?assignee=', [1, 4]],
    ['?status=done', [1]],
    ['?status=todo&type=bugfix', [2]],
  ])('filters with %s', async (query, expected) => {
    const api = await sprintApi();
    await startSprint(api);
    await api.send('POST', '/api/sprints/active/tasks', { repo: TASK_REPO, number: 2 });
    await api.send('POST', `/api/tasks/${HOST}/${REPO_PATH}/1/done`);
    expect((await reportOf(api, query)).rows.map((row) => row.ref.number)).toEqual(expected);
  });

  it('refuses a repository filter that is not followed with 409 not-followed', async () => {
    const api = await sprintApi();
    await startSprint(api);
    for (const repo of ['group/other', 'nope']) {
      const response = await api.get(`/api/sprints/2/report?repo=${repo}`);
      expect(response.status).toBe(409);
      expect(await errorOf(response)).toEqual({
        code: 'not-followed',
        message: `${repo} is not followed. Follow it first.`,
        details: { repo },
      });
    }
  });

  it('needs the host when two followed repositories share the path', async () => {
    const api = await sprintApi();
    await startSprint(api);
    const other = { forge: 'github', host: 'github.example.com', path: REPO_PATH } as const;
    await api.services.config.write({ version: 1, repos: [REPO, other] });

    const ambiguous = await api.get(`/api/sprints/2/report?repo=${REPO_PATH}`);
    expect(ambiguous.status).toBe(422);
    const error = await errorOf(ambiguous);
    expect(error.code).toBe('ambiguous-repo');
    expect(error.details).toEqual({
      candidates: [`${HOST}/${REPO_PATH}`, `github.example.com/${REPO_PATH}`],
    });

    const withHost = await jsonOf<Report>(
      await api.get(`/api/sprints/2/report?repo=${HOST}/${REPO_PATH}`),
    );
    expect(withHost.rows.map((row) => row.ref.number)).toEqual([1, 4]);
    const otherHost = await jsonOf<Report>(
      await api.get(`/api/sprints/2/report?repo=github.example.com/${REPO_PATH}`),
    );
    expect(otherHost.rows).toEqual([]);
  });

  it('refuses a status outside the known ones with 400 invalid-request', async () => {
    const api = await sprintApi();
    const response = await api.get('/api/sprints/2/report?status=closed');
    expect(response.status).toBe(400);
    expect((await errorOf(response)).code).toBe('invalid-request');
  });

  it('refuses a sprint no repository has with 404 sprint-not-found', async () => {
    const api = await sprintApi();
    const response = await api.get('/api/sprints/2/report');
    expect(response.status).toBe(404);
    expect((await errorOf(response)).code).toBe('sprint-not-found');
  });
});

describe('GET /api/sprints/:number/report/confluence', () => {
  interface Export {
    sprint: number;
    team: string | null;
    html: string;
  }

  /** The issue numbers of the exported rows, in order. */
  const issues = (html: string) => [...html.matchAll(/>#(\d+)</g)].map(([, n]) => Number(n));

  it('answers the filtered report as a Confluence table, with the display names', async () => {
    const api = await sprintApi();
    await startSprint(api);
    await api.send('POST', '/api/sprints/active/tasks', { repo: TASK_REPO, number: 2 });
    await api.send('PATCH', `/api/repos/${HOST}/${REPO_PATH}`, { name: 'Web' });

    const response = await api.get('/api/sprints/2/report/confluence');
    expect(response.status).toBe(200);
    const exported = await jsonOf<Export>(response);
    expect(exported).toMatchObject({ sprint: 2, team: null });
    expect(exported.html).toMatch(/^<table><tbody><tr><th>Project<\/th>/);
    expect(exported.html).toContain('<td>Web</td>');
    expect(exported.html).toContain('<td>Fix the login</td>');
    expect(issues(exported.html)).toEqual([1, 2, 4]);

    const filtered = await jsonOf<Export>(
      await api.get('/api/sprints/2/report/confluence?type=bugfix'),
    );
    expect(issues(filtered.html)).toEqual([1, 2]);
  });

  it('sorts the rows on the column asked for', async () => {
    const api = await sprintApi();
    await startSprint(api);
    await api.send('POST', '/api/sprints/active/tasks', { repo: TASK_REPO, number: 2 });
    const sorted = await jsonOf<Export>(
      await api.get('/api/sprints/2/report/confluence?sort=issue&order=desc'),
    );
    expect(issues(sorted.html)).toEqual([4, 2, 1]);
  });

  it('refuses an unknown sort column with 400 invalid-request', async () => {
    const api = await sprintApi();
    await startSprint(api);
    const response = await api.get('/api/sprints/2/report/confluence?sort=plannedSp');
    expect(response.status).toBe(400);
    expect((await errorOf(response)).code).toBe('invalid-request');
  });

  it('refuses a sprint no repository has with 404 sprint-not-found', async () => {
    const api = await sprintApi();
    const response = await api.get('/api/sprints/2/report/confluence');
    expect(response.status).toBe(404);
    expect((await errorOf(response)).code).toBe('sprint-not-found');
  });
});

describe('typed client', () => {
  it('reaches the sprint routes next to the task routes', async () => {
    const api = await sprintApi();
    const client = hc<AppType>(BASE, {
      fetch: (input: string | URL | Request, init?: RequestInit) => api.app.request(input, init),
      headers: { origin: ORIGIN },
    });
    const started = await client.api.sprints.$post({
      json: { selections: [pick(1, 3), pick(4, 2)] },
    });
    expect(started.status).toBe(201);
    const task = client.api.tasks[':host'][':path{.+}'][':number{[1-9][0-9]*}'];
    const done = await task.done.$post({ param: { host: HOST, path: REPO_PATH, number: '1' } });
    expect(done.status).toBe(200);
    const report = await client.api.sprints[':number{[1-9][0-9]*}'].report.$get({
      param: { number: '2' },
      query: { status: 'done' },
    });
    expect(report.status).toBe(200);
    if (report.status === 200) {
      expect((await report.json()).rows.map((row) => row.ref.number)).toEqual([1]);
    }
    const board = await client.api.sprints.active.$get({ query: {} });
    expect(board.status).toBe(200);
    if (board.status === 200) {
      expect((await board.json()).sprint?.number).toBe(2);
    }
  });
});
