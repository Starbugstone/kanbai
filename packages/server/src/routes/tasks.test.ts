import { hc } from 'hono/client';
import { describe, expect, it } from 'vitest';
import {
  BASE,
  HOST,
  ORIGIN,
  REPO,
  REPO_PATH,
  TASKS,
  errorOf,
  jsonOf,
  testApi,
} from '../../test/api-harness.js';
import type { AppType } from '../app.js';

interface Task {
  number: number;
  repo: unknown;
  title: string;
  description: string;
  status: string;
  blocked: boolean;
  paused: boolean;
  timeTracking: { running: boolean };
  type: string | null;
  priority: string;
  estimate: number | null;
  assignee: { login: string } | null;
  definitionOfDone: { criteria: { text: string }[] };
  comments: { body: string }[];
}

async function taskOf(response: Response): Promise<Task> {
  return (await jsonOf<{ task: Task }>(response)).task;
}

describe('GET /api/tasks/:host/:path/:number', () => {
  it('answers the task detail of a repository of a nested group', async () => {
    const api = await testApi();
    const response = await api.get(`${TASKS}/1`);
    expect(response.status).toBe(200);
    const body = await jsonOf<{ task: Task; warnings: unknown[] }>(response);
    expect(body.task).toMatchObject({
      number: 1,
      repo: REPO,
      title: 'Fix the login',
      description: 'Some context.',
      type: 'bugfix',
      priority: 'high',
    });
    expect(body.task.definitionOfDone.criteria.map((criterion) => criterion.text)).toEqual([
      'It works',
    ]);
    expect(body.warnings).toEqual([]);
  });

  it('answers the task types only when asked with includeTypes=true', async () => {
    const api = await testApi();
    for (const query of ['', '?includeTypes=false']) {
      const body = await jsonOf(await api.get(`${TASKS}/1${query}`));
      expect(Object.keys(body).sort()).toEqual(['task', 'warnings']);
    }
    const withTypes = await jsonOf(await api.get(`${TASKS}/1?includeTypes=true`));
    expect(Object.keys(withTypes).sort()).toEqual(['task', 'types', 'warnings']);
  });

  it('refuses an issue that does not exist with 404 task-not-found', async () => {
    const api = await testApi();
    const response = await api.get(`${TASKS}/99`);
    expect(response.status).toBe(404);
    expect((await errorOf(response)).code).toBe('task-not-found');
  });

  it('refuses a repository that is not followed with 409 not-followed', async () => {
    const api = await testApi();
    const response = await api.get(`/api/tasks/${HOST}/group/other/1`);
    expect(response.status).toBe(409);
    expect((await errorOf(response)).code).toBe('not-followed');
  });

  it('answers 404 for a number that is not an issue number', async () => {
    const api = await testApi();
    for (const number of ['0', 'abc']) {
      const response = await api.get(`${TASKS}/${number}`);
      expect(response.status).toBe(404);
      expect((await errorOf(response)).code).toBe('not-found');
    }
  });

  it('is reachable with the typed client, the repository path given as is', async () => {
    const api = await testApi();
    const client = hc<AppType>(BASE, {
      fetch: (input: string | URL | Request, init?: RequestInit) => api.app.request(input, init),
      headers: { origin: ORIGIN },
    });
    const task = client.api.tasks[':host'][':path{.+}'][':number{[1-9][0-9]*}'];
    const param = { host: HOST, path: REPO_PATH, number: '2' };
    const read = await task.$get({ param, query: { includeTypes: 'true' } });
    expect(read.status).toBe(200);
    if (read.status === 200) {
      const body = await read.json();
      expect(body.task.title).toBe('Add the export');
      expect('types' in body && body.types).toContain('feature-development');
    }
    const started = await task.start.$post({ param, json: { takeOver: true } });
    expect(started.status).toBe(200);
    if (started.status === 200) {
      expect((await started.json()).task.assignee?.login).toBe('me');
    }
  });
});

describe('POST /api/tasks', () => {
  const request = {
    repo: { host: HOST, path: REPO_PATH },
    title: 'New task',
    type: 'feature-development',
    priority: 'low',
    description: 'Why.',
    definitionOfDone: ['Done when done'],
    storyPoints: 2,
  };

  it('creates the issue and answers 201 with the task', async () => {
    const api = await testApi();
    const response = await api.send('POST', '/api/tasks', request);
    expect(response.status).toBe(201);
    expect(await taskOf(response)).toMatchObject({
      number: 4,
      title: 'New task',
      type: 'feature-development',
      priority: 'low',
      estimate: 2,
      description: 'Why.',
      status: 'todo',
    });
  });

  it('creates the issue assigned to the login given', async () => {
    const api = await testApi();
    const response = await api.send('POST', '/api/tasks', { ...request, assignee: 'me' });
    expect(response.status).toBe(201);
    expect((await taskOf(response)).assignee?.login).toBe('me');
  });

  it('refuses a blank assignee with 422 invalid-assignee', async () => {
    const api = await testApi();
    const response = await api.send('POST', '/api/tasks', { ...request, assignee: ' ' });
    expect(response.status).toBe(422);
    expect((await errorOf(response)).code).toBe('invalid-assignee');
  });

  it('refuses a type the rules do not define with 422 unknown-type', async () => {
    const api = await testApi();
    const response = await api.send('POST', '/api/tasks', { ...request, type: 'chore' });
    expect(response.status).toBe(422);
    expect(await errorOf(response)).toMatchObject({
      code: 'unknown-type',
      details: { type: 'chore', knownTypes: ['bugfix', 'feature-development'] },
    });
  });

  it('refuses a repository that is not followed with 409 not-followed', async () => {
    const api = await testApi({ followed: false });
    const response = await api.send('POST', '/api/tasks', request);
    expect(response.status).toBe(409);
    expect((await errorOf(response)).code).toBe('not-followed');
  });

  it('creates a task without Definition of Done: it needs attention', async () => {
    const api = await testApi();
    const incomplete: Partial<typeof request> = { ...request };
    delete incomplete.definitionOfDone;
    const response = await api.send('POST', '/api/tasks', incomplete);
    expect(response.status).toBe(201);
    const body = await jsonOf<{ task: { anomalies: { code: string }[] } }>(response);
    expect(body.task.anomalies.map((anomaly) => anomaly.code)).toContain('missing-dod');
  });
});

describe('PATCH /api/tasks/:host/:path/:number', () => {
  it('changes the title and the Definition of Done', async () => {
    const api = await testApi();
    const response = await api.send('PATCH', `${TASKS}/1`, {
      title: 'Fix the login page',
      definitionOfDone: ['It works', 'It is tested'],
    });
    expect(response.status).toBe(200);
    const task = await taskOf(response);
    expect(task.title).toBe('Fix the login page');
    expect(task.description).toBe('Some context.');
    expect(task.definitionOfDone.criteria.map((criterion) => criterion.text)).toEqual([
      'It works',
      'It is tested',
    ]);
  });

  it('refuses with 409 content-changed a section changed on the forge since its base', async () => {
    const api = await testApi();
    const base = { title: 'Fix the login', description: 'Some context.' };
    // Someone else edits the description after the task was read.
    await api.send('PATCH', `${TASKS}/1`, { description: 'Other context.' });

    const response = await api.send('PATCH', `${TASKS}/1`, {
      title: 'Fix the login page',
      description: 'My context.',
      base,
    });

    expect(response.status).toBe(409);
    const error = await errorOf(response);
    expect(error.code).toBe('content-changed');
    expect(error.details).toMatchObject({ fields: ['description'] });
    const task = await taskOf(await api.get(`${TASKS}/1`));
    expect(task.title).toBe('Fix the login');
    expect(task.description).toBe('Other context.');
  });

  it('refuses an empty title with 422 invalid-title', async () => {
    const api = await testApi();
    const response = await api.send('PATCH', `${TASKS}/1`, { title: '  ' });
    expect(response.status).toBe(422);
    expect((await errorOf(response)).code).toBe('invalid-title');
  });
});

describe('request validation', () => {
  it('refuses a body sent without a JSON Content-Type, instead of reading it as {}', async () => {
    const api = await testApi();
    const response = await api.app.request(`${BASE}${TASKS}/1`, {
      method: 'PATCH',
      headers: { origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded' },
      body: 'title=x',
    });
    expect(response.status).toBe(400);
    const error = await errorOf(response);
    expect(error.code).toBe('invalid-request');
    expect(error.details).toEqual({
      issues: [
        {
          path: 'json',
          message: expect.stringContaining('application/x-www-form-urlencoded') as string,
        },
      ],
    });
    expect((await taskOf(await api.get(`${TASKS}/1`))).title).toBe('Fix the login');
  });

  it('refuses start without a body', async () => {
    const api = await testApi();
    const response = await api.app.request(`${BASE}${TASKS}/1/start`, {
      method: 'POST',
      headers: { origin: ORIGIN },
    });
    expect(response.status).toBe(400);
    expect((await errorOf(response)).code).toBe('invalid-request');
  });

  it('accepts a JSON media type with parameters', async () => {
    const api = await testApi();
    const response = await api.app.request(`${BASE}${TASKS}/1`, {
      method: 'PATCH',
      headers: { origin: ORIGIN, 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ title: 'Renamed' }),
    });
    expect(response.status).toBe(200);
    expect((await taskOf(response)).title).toBe('Renamed');
  });

  it('refuses a body field it does not know, so a typo writes nothing', async () => {
    const api = await testApi();
    const response = await api.send('PATCH', `${TASKS}/1`, { titel: 'Typo' });
    expect(response.status).toBe(400);
    const error = await errorOf(response);
    expect(error.code).toBe('invalid-request');
    expect(error.message).toContain('titel');
  });
});

describe('PUT /api/tasks/…/type, /priority, /story-points', () => {
  it('sets the type', async () => {
    const api = await testApi();
    const response = await api.send('PUT', `${TASKS}/3/type`, { type: 'bugfix' });
    expect(response.status).toBe(200);
    expect((await taskOf(response)).type).toBe('bugfix');
  });

  it('refuses an unknown type with 422 unknown-type', async () => {
    const api = await testApi();
    const response = await api.send('PUT', `${TASKS}/3/type`, { type: 'chore' });
    expect(response.status).toBe(422);
    expect((await errorOf(response)).code).toBe('unknown-type');
  });

  it('sets the priority', async () => {
    const api = await testApi();
    const response = await api.send('PUT', `${TASKS}/1/priority`, { priority: 'critical' });
    expect(response.status).toBe(200);
    expect((await taskOf(response)).priority).toBe('critical');
  });

  it('refuses an unknown priority with 422 invalid-priority', async () => {
    const api = await testApi();
    const response = await api.send('PUT', `${TASKS}/1/priority`, { priority: 'urgent' });
    expect(response.status).toBe(422);
    expect((await errorOf(response)).code).toBe('invalid-priority');
  });

  it('sets and removes the estimate', async () => {
    const api = await testApi();
    const set = await api.send('PUT', `${TASKS}/1/story-points`, { storyPoints: 0.5 });
    expect(set.status).toBe(200);
    expect((await taskOf(set)).estimate).toBe(0.5);
    const removed = await api.send('PUT', `${TASKS}/1/story-points`, { storyPoints: null });
    expect(removed.status).toBe(200);
    expect((await taskOf(removed)).estimate).toBeNull();
  });

  it('refuses negative story points with 422 invalid-story-points', async () => {
    const api = await testApi();
    const response = await api.send('PUT', `${TASKS}/1/story-points`, { storyPoints: -1 });
    expect(response.status).toBe(422);
    expect((await errorOf(response)).code).toBe('invalid-story-points');
  });
});

describe('workflow actions', () => {
  it('starts a task: In progress, assigned to the current user', async () => {
    const api = await testApi();
    const response = await api.send('POST', `${TASKS}/1/start`, {});
    expect(response.status).toBe(200);
    expect(await taskOf(response)).toMatchObject({
      status: 'in-progress',
      assignee: { login: 'me' },
    });
  });

  it('refuses to start a task assigned to someone else with 409, unless taking it over', async () => {
    const api = await testApi();
    const refused = await api.send('POST', `${TASKS}/2/start`, {});
    expect(refused.status).toBe(409);
    expect(await errorOf(refused)).toMatchObject({
      code: 'assigned-to-someone-else',
      details: { currentUser: 'me', assignees: [{ login: 'alice' }] },
    });
    const takenOver = await api.send('POST', `${TASKS}/2/start`, { takeOver: true });
    expect(takenOver.status).toBe(200);
    expect((await taskOf(takenOver)).assignee?.login).toBe('me');
  });

  it('assigns the current user when keepAssignee finds nobody assigned', async () => {
    const api = await testApi();
    const started = await api.send('POST', `${TASKS}/1/start`, { keepAssignee: true });
    expect(started.status).toBe(200);
    expect((await taskOf(started)).assignee?.login).toBe('me');
  });

  it('refuses a start body whose keepAssignee is not a boolean', async () => {
    const api = await testApi();
    const response = await api.send('POST', `${TASKS}/2/start`, { keepAssignee: 'yes' });
    expect(response.status).toBe(400);
    expect((await errorOf(response)).code).toBe('invalid-request');
  });

  it('refuses a start with both takeOver and keepAssignee with 422', async () => {
    const api = await testApi();
    const response = await api.send('POST', `${TASKS}/2/start`, {
      takeOver: true,
      keepAssignee: true,
    });
    expect(response.status).toBe(422);
    expect((await errorOf(response)).code).toBe('conflicting-start-options');
    const read = await api.send('GET', `${TASKS}/2`);
    expect(await taskOf(read)).toMatchObject({ status: 'todo', assignee: { login: 'alice' } });
  });

  it('starts a task assigned to someone else and keeps its assignee when asked', async () => {
    const api = await testApi();
    const started = await api.send('POST', `${TASKS}/2/start`, { keepAssignee: true });
    expect(started.status).toBe(200);
    expect(await taskOf(started)).toMatchObject({
      status: 'in-progress',
      assignee: { login: 'alice' },
    });
  });

  it('moves a task to To do, Done, and reopens it', async () => {
    const api = await testApi();
    await api.send('POST', `${TASKS}/1/start`, {});
    const todo = await api.send('POST', `${TASKS}/1/todo`);
    expect(todo.status).toBe(200);
    expect((await taskOf(todo)).status).toBe('todo');
    const done = await api.send('POST', `${TASKS}/1/done`);
    expect(done.status).toBe(200);
    expect((await taskOf(done)).status).toBe('done');
    const reopened = await api.send('POST', `${TASKS}/1/reopen`);
    expect(reopened.status).toBe(200);
    expect((await taskOf(reopened)).status).toBe('todo');
  });

  it('refuses an action on an issue that does not exist with 404 task-not-found', async () => {
    const api = await testApi();
    for (const action of ['todo', 'done', 'reopen', 'unblock']) {
      const response = await api.send('POST', `${TASKS}/99/${action}`);
      expect(response.status).toBe(404);
      expect((await errorOf(response)).code).toBe('task-not-found');
    }
  });

  it('assigns a user, and removes the assignee with null', async () => {
    const api = await testApi();
    const assigned = await api.send('POST', `${TASKS}/1/assign`, { login: 'me' });
    expect(assigned.status).toBe(200);
    expect((await taskOf(assigned)).assignee?.login).toBe('me');
    const unassigned = await api.send('POST', `${TASKS}/1/assign`, { login: null });
    expect(unassigned.status).toBe(200);
    expect((await taskOf(unassigned)).assignee).toBeNull();
  });

  it.each([' ', 'nobody'])('refuses the login %j with 422 invalid-assignee', async (login) => {
    const api = await testApi();
    const response = await api.send('POST', `${TASKS}/1/assign`, { login });
    expect(response.status).toBe(422);
    expect((await errorOf(response)).code).toBe('invalid-assignee');
  });

  it('blocks a task with a reason, and unblocks it', async () => {
    const api = await testApi();
    const blocked = await api.send('POST', `${TASKS}/1/block`, { reason: 'Waiting for the API' });
    expect(blocked.status).toBe(200);
    const task = await taskOf(blocked);
    expect(task.blocked).toBe(true);
    expect(task.comments.at(-1)?.body).toContain('Waiting for the API');
    const unblocked = await api.send('POST', `${TASKS}/1/unblock`);
    expect(unblocked.status).toBe(200);
    expect((await taskOf(unblocked)).blocked).toBe(false);
  });

  it.each([
    ['blocking without reason', '1/block', { reason: '' }, 422, 'reason-required'],
    ['blocking a blocked task', '3/block', { reason: 'Again' }, 409, 'already-blocked'],
    ['unblocking a task that is not blocked', '1/unblock', undefined, 409, 'not-blocked'],
    ['pausing a task that is not in progress', '1/pause', undefined, 409, 'not-in-progress'],
    ['resuming a task that is not paused', '1/resume', undefined, 409, 'not-paused'],
    ['abandoning without reason', '1/abandon', { reason: ' ' }, 422, 'reason-required'],
    ['an empty comment', '1/comments', { body: '' }, 422, 'empty-comment'],
  ])('refuses %s', async (_, action, json, status, code) => {
    const api = await testApi();
    const response = await api.send('POST', `${TASKS}/${action}`, json);
    expect(response.status).toBe(status);
    expect((await errorOf(response)).code).toBe(code);
  });

  it('pauses the time tracking of a started task, and resumes it', async () => {
    const api = await testApi();
    await api.send('POST', `${TASKS}/1/start`, {});
    const paused = await api.send('POST', `${TASKS}/1/pause`);
    expect(paused.status).toBe(200);
    const task = await taskOf(paused);
    expect(task).toMatchObject({ status: 'in-progress', paused: true });
    expect(task.timeTracking.running).toBe(false);
    const resumed = await api.send('POST', `${TASKS}/1/resume`);
    expect(resumed.status).toBe(200);
    expect(await taskOf(resumed)).toMatchObject({
      paused: false,
      timeTracking: { running: true },
    });
  });

  it('abandons a task with a reason', async () => {
    const api = await testApi();
    const response = await api.send('POST', `${TASKS}/1/abandon`, { reason: 'Not needed' });
    expect(response.status).toBe(200);
    const task = await taskOf(response);
    expect(task.status).toBe('abandoned');
    expect(task.comments.at(-1)?.body).toContain('Not needed');
  });

  it('posts a comment and answers 201', async () => {
    const api = await testApi();
    const response = await api.send('POST', `${TASKS}/1/comments`, { body: 'Looks **good**.' });
    expect(response.status).toBe(201);
    expect((await taskOf(response)).comments.at(-1)?.body).toBe('Looks **good**.');
  });

  it('does not mistake a repository segment named like an action for the action', async () => {
    const api = await testApi();
    await api.services.config.write({
      version: 1,
      repos: [REPO, { forge: 'gitlab', host: HOST, path: 'group/start' }],
    });
    const response = await api.send('POST', `/api/tasks/${HOST}/group/start/1/start`, {});
    // The repository is followed but absent from the fake forge: the request reached `start`
    // for `group/start#1`, not the detail of `group#…`.
    expect(response.status).toBe(422);
    expect(await errorOf(response)).toMatchObject({
      code: 'repo-not-found',
      details: { repo: { path: 'group/start' } },
    });
  });
});

describe('assignees and refresh', () => {
  interface Commented {
    comments: { body: string }[];
  }

  it('lists the users who can be assigned', async () => {
    const api = await testApi();
    const response = await api.get(`${TASKS}/1/assignees`);
    expect(response.status).toBe(200);
    expect(await jsonOf(response)).toMatchObject({ users: [{ login: 'me' }] });
  });

  it('reads the task again past the cache', async () => {
    const api = await testApi();
    await api.get(`${TASKS}/2`);
    const forge = api.services.fakeForges?.('gitlab', HOST);
    await forge?.commentAsUser(REPO_PATH, 2, 'bob', 'Changed on the forge.');
    const cached = (await jsonOf<{ task: Commented }>(await api.get(`${TASKS}/2`))).task;
    expect(cached.comments.map((comment) => comment.body)).not.toContain('Changed on the forge.');
    const fresh = await api.send('POST', `${TASKS}/2/refresh`);
    expect(
      (await jsonOf<{ task: Commented }>(fresh)).task.comments.map((comment) => comment.body),
    ).toContain('Changed on the forge.');
  });
});
