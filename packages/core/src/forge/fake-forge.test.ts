import { describe, expect, it } from 'vitest';
import type { IssueSnapshot } from '../domain/types.js';
import { ForgeError, ForgeNotFoundError, ForgeUnknownAssigneeError } from './errors.js';
import { createFakeForge, FAKE_DEFAULT_LABEL_COLOR, type FakeForge } from './fake-forge.js';
import {
  FAKE_GITLAB_DEFAULT_STATUSES,
  type FakeForgeSeed,
  type FakeRepoSeed,
} from './fake-forge-seed.js';

const START = '2026-11-02T09:00:00.000Z';
const HOUR = 3_600_000;
const REPO = 'acme/api';

const alice = { login: 'alice', name: 'Alice Martin', avatarUrl: 'https://avatars.example/alice' };

function forgeWith(seed: FakeForgeSeed = {}): FakeForge {
  return createFakeForge({ currentUser: alice, repos: [{ path: REPO }], ...seed }, { now: START });
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error('expected a rejection');
    },
    (error: unknown) => error,
  );
}

async function expectNotFound(promise: Promise<unknown>, message: RegExp): Promise<void> {
  const error = await rejection(promise);
  expect(error).toBeInstanceOf(ForgeNotFoundError);
  expect(error).toMatchObject({ forge: 'github', host: 'github.com', status: 404 });
  expect((error as Error).message).toMatch(message);
}

describe('FakeForgeSeed', () => {
  it('rejects unknown keys, bad timestamps and bad colors, naming the field', () => {
    const invalid =
      (seed: unknown): (() => FakeForge) =>
      () =>
        createFakeForge(seed as FakeForgeSeed);
    expect(invalid({ repo: [] })).toThrow(/Invalid fake forge seed[\s\S]*repo/);
    expect(
      invalid({ repos: [{ path: REPO, issues: [{ title: 'x', createdAt: 'yesterday' }] }] }),
    ).toThrow(/repos\[0\]\.issues\[0\]\.createdAt/);
    expect(invalid({ repos: [{ path: REPO, labels: [{ name: 'x', color: 'red' }] }] })).toThrow(
      /#rrggbb/,
    );
  });

  it('rejects inconsistent seeds', () => {
    expect(() => forgeWith({ repos: [{ path: REPO }, { path: REPO }] })).toThrow(/listed twice/);
    expect(() =>
      forgeWith({
        repos: [
          {
            path: REPO,
            issues: [
              { number: 2, title: 'a' },
              { number: 2, title: 'b' },
            ],
          },
        ],
      }),
    ).toThrow(/number 2 is used twice/);
    expect(() =>
      forgeWith({ repos: [{ path: REPO, issues: [{ title: 'a', milestone: 'Sprint 9' }] }] }),
    ).toThrow(/milestone "Sprint 9" is not in milestones/);
  });
});

describe('clock', () => {
  it('starts at `now` and only moves with advance', () => {
    const forge = forgeWith();
    expect(forge.now()).toBe(START);
    forge.advance(HOUR);
    expect(forge.now()).toBe('2026-11-02T10:00:00.000Z');
    expect(() => forge.advance(-1)).toThrow(RangeError);
  });

  it('follows the system clock without `now`', () => {
    const forge = createFakeForge();
    const before = Date.now();
    const now = Date.parse(forge.now());
    expect(now).toBeGreaterThanOrEqual(before);
    forge.advance(10 * HOUR);
    expect(Date.parse(forge.now())).toBeGreaterThanOrEqual(before + 10 * HOUR);
  });
});

describe('users and repositories', () => {
  it('returns the current user, a default one without seed', async () => {
    expect(await forgeWith().getCurrentUser()).toEqual(alice);
    expect(await createFakeForge().getCurrentUser()).toMatchObject({ login: 'me' });
  });

  it('returns a repository with its default branch and web URL', async () => {
    const forge = forgeWith({ repos: [{ path: 'group/sub/web', defaultBranch: 'develop' }] });
    expect(await forge.getRepository('group/sub/web')).toEqual({
      path: 'group/sub/web',
      defaultBranch: 'develop',
      webUrl: 'https://github.com/group/sub/web',
    });
  });

  it('refuses an unknown repository in every method', async () => {
    const forge = forgeWith();
    await expectNotFound(forge.getRepository('acme/nope'), /Repository acme\/nope not found/);
    await expectNotFound(forge.listOpenIssues('acme/nope'), /acme\/nope/);
    await expectNotFound(
      forge.createIssue('acme/nope', { title: 't', body: '', labels: [] }),
      /acme\/nope/,
    );
    await expectNotFound(forge.listMilestones('acme/nope'), /acme\/nope/);
    await expectNotFound(forge.readFile('acme/nope', '.kanbai.yaml'), /acme\/nope/);
  });

  it('carries the forge and host of the seed in URLs and errors', async () => {
    const forge = createFakeForge({
      forge: 'gitlab',
      host: 'gitlab.example.com',
      repos: [{ path: 'group/web', issues: [{ title: 'a' }] }],
    });
    expect(forge).toMatchObject({ forge: 'gitlab', host: 'gitlab.example.com' });
    expect((await forge.getIssue('group/web', 1)).webUrl).toBe(
      'https://gitlab.example.com/group/web/-/issues/1',
    );
    expect(await rejection(forge.getRepository('group/nope'))).toMatchObject({
      forge: 'gitlab',
      host: 'gitlab.example.com',
    });
  });

  it('reads files of the default branch, null when absent', async () => {
    const forge = forgeWith({ repos: [{ path: REPO, files: { '.kanbai.yaml': 'version: 1\n' } }] });
    expect(await forge.readFile(REPO, '.kanbai.yaml')).toBe('version: 1\n');
    expect(await forge.readFile(REPO, 'missing.md')).toBeNull();
  });
});

describe('issues', () => {
  it('refuses to assign an unknown login, and writes nothing', async () => {
    const forge = forgeWith({ repos: [{ path: REPO, issues: [{ number: 1, title: 'Seeded' }] }] });

    const onCreate = await rejection(
      forge.createIssue(REPO, { title: 'New', body: '', labels: [], assignee: 'nobody' }),
    );
    expect(onCreate).toBeInstanceOf(ForgeUnknownAssigneeError);
    expect(onCreate).toMatchObject({ login: 'nobody', forge: 'github', status: 422 });
    expect((await forge.listOpenIssues(REPO)).map((issue) => issue.number)).toEqual([1]);

    const onUpdate = await rejection(
      forge.updateIssue(REPO, 1, { title: 'Renamed', assignee: 'Nobody' }),
    );
    expect(onUpdate).toBeInstanceOf(ForgeUnknownAssigneeError);
    expect(onUpdate).toMatchObject({ login: 'Nobody' });
    expect(await forge.getIssue(REPO, 1)).toMatchObject({ title: 'Seeded', assignees: [] });
  });

  it('answers 404 for an unknown assignee on GitLab', async () => {
    const forge = createFakeForge({
      forge: 'gitlab',
      host: 'gitlab.com',
      repos: [{ path: REPO, issues: [{ number: 1, title: 'Seeded' }] }],
    });
    expect(await rejection(forge.updateIssue(REPO, 1, { assignee: 'nobody' }))).toMatchObject({
      name: 'ForgeUnknownAssigneeError',
      forge: 'gitlab',
      status: 404,
    });
  });

  it('creates an issue assigned to a known login written in another case, spelled as known', async () => {
    const forge = forgeWith({
      users: [{ login: 'bob', name: 'Bob Stone', avatarUrl: 'https://avatars.example/bob' }],
    });
    const created = await forge.createIssue(REPO, {
      title: 'New',
      body: '',
      labels: [],
      assignee: 'BOB',
    });
    expect(created.assignees).toEqual([
      { login: 'bob', name: 'Bob Stone', avatarUrl: 'https://avatars.example/bob' },
    ]);
    expect((await forge.getIssue(REPO, created.number)).assignees.map((a) => a.login)).toEqual([
      'bob',
    ]);
  });

  it('creates issues with increasing numbers, after the seeded ones and pull requests', async () => {
    const forge = forgeWith({
      repos: [
        { path: REPO, issues: [{ number: 4, title: 'seeded' }], pullRequests: [{ number: 7 }] },
        { path: 'acme/web' },
      ],
    });
    const first = await forge.createIssue(REPO, {
      title: 'New',
      body: 'Body',
      labels: ['type:bugfix', 'type:bugfix'],
      assignee: 'alice',
    });
    const second = await forge.createIssue(REPO, { title: 'Next', body: '', labels: [] });
    const other = await forge.createIssue('acme/web', { title: 'Other', body: '', labels: [] });

    expect(first).toEqual<IssueSnapshot>({
      number: 8,
      title: 'New',
      body: 'Body',
      state: 'open',
      labels: ['type:bugfix'],
      assignees: [alice],
      authorLogin: 'alice',
      createdAt: START,
      updatedAt: START,
      milestone: null,
      webUrl: 'https://github.com/acme/api/issues/8',
      uploadsUrl: null,
    });
    expect(second.number).toBe(9);
    expect(other.number).toBe(1);
    expect(await forge.getIssue(REPO, 8)).toEqual(first);
  });

  it('numbers seeded issues without number after the explicit ones', async () => {
    const forge = forgeWith({
      repos: [{ path: REPO, issues: [{ title: 'a' }, { number: 1, title: 'b' }, { title: 'c' }] }],
    });
    const titles = (await forge.listOpenIssues(REPO)).map((issue) => [issue.number, issue.title]);
    expect(titles).toEqual([
      [3, 'c'],
      [2, 'a'],
      [1, 'b'],
    ]);
  });

  it('lists open issues only, newest first like the forges', async () => {
    const forge = forgeWith({
      repos: [
        {
          path: REPO,
          issues: [
            { number: 3, title: 'three' },
            { number: 1, title: 'one' },
            { number: 2, title: 'closed', state: 'closed' },
          ],
        },
      ],
    });
    expect((await forge.listOpenIssues(REPO)).map((issue) => issue.number)).toEqual([3, 1]);
  });

  it('never returns pull requests', async () => {
    const forge = forgeWith({
      repos: [
        {
          path: REPO,
          milestones: [{ title: 'Sprint 1' }],
          issues: [{ number: 1, title: 'issue', milestone: 'Sprint 1' }],
          pullRequests: [
            { number: 2, milestone: 'Sprint 1', closes: [1] },
            { number: 3, state: 'merged', milestone: 'Sprint 1' },
          ],
        },
      ],
    });
    expect((await forge.listOpenIssues(REPO)).map((issue) => issue.number)).toEqual([1]);
    expect((await forge.listIssuesByMilestone(REPO, 'Sprint 1')).map((i) => i.number)).toEqual([1]);
    await expectNotFound(forge.getIssue(REPO, 2), /Issue acme\/api#2 not found/);
    await expectNotFound(forge.listComments(REPO, 3), /acme\/api#3/);
  });

  it('refuses an unknown issue', async () => {
    const forge = forgeWith();
    await expectNotFound(forge.getIssue(REPO, 1), /Issue acme\/api#1 not found on github.com/);
    await expectNotFound(forge.updateIssue(REPO, 1, { title: 'x' }), /acme\/api#1/);
    await expectNotFound(forge.addLabels(REPO, 1, ['x']), /acme\/api#1/);
  });

  it('lists issues of a milestone, open and closed, newest first, empty for an unknown milestone', async () => {
    const forge = forgeWith({
      repos: [
        {
          path: REPO,
          milestones: [{ title: 'Sprint 1', state: 'closed' }, { title: 'Sprint 2' }],
          issues: [
            { number: 1, title: 'done', state: 'closed', milestone: 'Sprint 1' },
            { number: 2, title: 'open', milestone: 'Sprint 1' },
            { number: 3, title: 'other', milestone: 'Sprint 2' },
            { number: 4, title: 'none' },
          ],
        },
      ],
    });
    const sprint1 = await forge.listIssuesByMilestone(REPO, 'Sprint 1');
    expect(sprint1.map((issue) => [issue.number, issue.state])).toEqual([
      [2, 'open'],
      [1, 'closed'],
    ]);
    expect(await forge.listIssuesByMilestone(REPO, 'Sprint 9')).toEqual([]);
  });

  it('updates title, body, state, milestone and assignee', async () => {
    const forge = forgeWith({
      repos: [{ path: REPO, milestones: [{ title: 'Sprint 1' }], issues: [{ title: 'Old' }] }],
    });
    forge.advance(HOUR);
    const updated = await forge.updateIssue(REPO, 1, {
      title: 'New',
      body: 'Body',
      state: 'closed',
      closeAsNotPlanned: true,
      milestone: 'Sprint 1',
      assignee: 'alice',
    });
    expect(updated).toMatchObject({
      title: 'New',
      body: 'Body',
      state: 'closed',
      milestone: 'Sprint 1',
      assignees: [alice],
      createdAt: START,
      updatedAt: '2026-11-02T10:00:00.000Z',
    });

    const cleared = await forge.updateIssue(REPO, 1, {
      state: 'open',
      milestone: null,
      assignee: null,
    });
    expect(cleared).toMatchObject({ state: 'open', milestone: null, assignees: [] });
  });

  it('refuses a missing milestone and leaves the issue unchanged', async () => {
    const forge = forgeWith({ repos: [{ path: REPO, issues: [{ title: 'Old' }] }] });
    await expectNotFound(
      forge.updateIssue(REPO, 1, { title: 'New', milestone: 'Sprint 3' }),
      /Milestone "Sprint 3" not found in acme\/api/,
    );
    expect((await forge.getIssue(REPO, 1)).title).toBe('Old');
  });

  it('returns copies that callers cannot use to change the forge', async () => {
    const forge = forgeWith({ repos: [{ path: REPO, issues: [{ title: 'a', labels: ['x'] }] }] });
    const issue = await forge.getIssue(REPO, 1);
    (issue.labels as string[]).push('y');
    expect((await forge.getIssue(REPO, 1)).labels).toEqual(['x']);
  });
});

describe('labels', () => {
  it('lists and creates labels, refusing a duplicate', async () => {
    const forge = forgeWith({
      repos: [{ path: REPO, labels: [{ name: 'ready', color: '#2ea44f', description: 'Ready' }] }],
    });
    const created = await forge.createLabel(REPO, {
      name: 'blocked',
      color: '#e11d21',
      description: 'Blocked',
    });
    expect(created).toEqual({ name: 'blocked', color: '#e11d21', description: 'Blocked' });
    expect(await forge.listLabels(REPO)).toEqual([
      { name: 'ready', color: '#2ea44f', description: 'Ready' },
      created,
    ]);

    const error = await rejection(forge.createLabel(REPO, created));
    expect(error).toBeInstanceOf(ForgeError);
    expect(error).not.toBeInstanceOf(ForgeNotFoundError);
    expect(error).toMatchObject({ status: 422 });
    expect((error as Error).message).toMatch(/Label "blocked" already exists in acme\/api/);
  });

  it('treats label names as case-insensitive on GitHub, not on GitLab', async () => {
    const repos = [{ path: REPO, labels: [{ name: 'Blocked' }], issues: [{ title: 'a' }] }];
    const github = forgeWith({ repos });
    expect(
      await rejection(
        github.createLabel(REPO, { name: 'blocked', color: '#e11d21', description: '' }),
      ),
    ).toMatchObject({
      status: 422,
      message: expect.stringContaining('"Blocked" already exists') as unknown,
    });
    await github.addLabels(REPO, 1, ['blocked']);
    await github.addLabels(REPO, 1, ['BLOCKED']);
    expect((await github.getIssue(REPO, 1)).labels).toEqual(['Blocked']);
    await github.removeLabels(REPO, 1, ['blocked']);
    expect((await github.getIssue(REPO, 1)).labels).toEqual([]);
    expect(
      (await github.listLabelEvents(REPO, 1)).map((event) => [event.label, event.action]),
    ).toEqual([
      ['Blocked', 'added'],
      ['Blocked', 'removed'],
    ]);

    const created = await github.createIssue(REPO, { title: 'b', body: '', labels: ['BLOCKED'] });
    expect(created.labels).toEqual(['Blocked']);
    const seeded = forgeWith({
      repos: [
        {
          path: REPO,
          labels: [{ name: 'Blocked' }],
          issues: [{ title: 'a', labels: ['blocked', 'BLOCKED'] }],
        },
      ],
    });
    expect((await seeded.getIssue(REPO, 1)).labels).toEqual(['Blocked']);
    expect(await seeded.listLabels(REPO)).toHaveLength(1);

    const gitlab = createFakeForge({ forge: 'gitlab', repos });
    await gitlab.createLabel(REPO, { name: 'blocked', color: '#e11d21', description: '' });
    expect((await gitlab.listLabels(REPO)).map((label) => label.name)).toEqual([
      'Blocked',
      'blocked',
    ]);
  });

  it('creates a label added to an issue when the repository lacks it', async () => {
    const forge = forgeWith({
      repos: [{ path: REPO, issues: [{ title: 'a', labels: ['seeded'] }] }],
    });
    await forge.addLabels(REPO, 1, ['sp:3']);
    expect(await forge.listLabels(REPO)).toEqual([
      { name: 'seeded', color: FAKE_DEFAULT_LABEL_COLOR, description: '' },
      { name: 'sp:3', color: FAKE_DEFAULT_LABEL_COLOR, description: '' },
    ]);
  });

  it('records label events on add and remove, ignoring no-op changes', async () => {
    const forge = forgeWith({
      repos: [{ path: REPO, issues: [{ title: 'a', labels: ['type:bugfix'] }] }],
    });
    forge.advance(HOUR);
    await forge.addLabels(REPO, 1, ['blocked', 'type:bugfix']);
    forge.advance(HOUR);
    await forge.removeLabels(REPO, 1, ['blocked', 'missing']);
    forge.advance(HOUR);
    await forge.editAsUser(REPO, 1, 'bob', { addLabels: ['ready'], removeLabels: ['type:bugfix'] });

    expect(await forge.listLabelEvents(REPO, 1)).toEqual([
      { label: 'type:bugfix', action: 'added', actor: 'alice', createdAt: START },
      { label: 'blocked', action: 'added', actor: 'alice', createdAt: '2026-11-02T10:00:00.000Z' },
      {
        label: 'blocked',
        action: 'removed',
        actor: 'alice',
        createdAt: '2026-11-02T11:00:00.000Z',
      },
      {
        label: 'type:bugfix',
        action: 'removed',
        actor: 'bob',
        createdAt: '2026-11-02T12:00:00.000Z',
      },
      { label: 'ready', action: 'added', actor: 'bob', createdAt: '2026-11-02T12:00:00.000Z' },
    ]);
    expect((await forge.getIssue(REPO, 1)).labels).toEqual(['ready']);
  });

  it('records the labels of a created issue as added by the current user', async () => {
    const forge = forgeWith();
    await forge.createIssue(REPO, { title: 't', body: '', labels: ['type:bugfix', 'sp:2'] });
    expect(await forge.listLabelEvents(REPO, 1)).toEqual([
      { label: 'type:bugfix', action: 'added', actor: 'alice', createdAt: START },
      { label: 'sp:2', action: 'added', actor: 'alice', createdAt: START },
    ]);
  });
});

describe('last update', () => {
  it('moves on every write, by KanbAI or someone else', async () => {
    const forge = forgeWith({
      users: [{ login: 'bob', name: 'Bob Stone', avatarUrl: 'https://avatars.example/bob' }],
      repos: [{ path: REPO, milestones: [{ title: 'Sprint 1' }] }],
    });
    await forge.createIssue(REPO, { title: 'Title', body: 'Body', labels: ['type:bugfix'] });
    expect((await forge.getIssue(REPO, 1)).updatedAt).toBe(START);
    forge.advance(HOUR);
    await forge.addLabels(REPO, 1, ['blocked']);
    await forge.commentAsUser(REPO, 1, 'bob', 'A comment');
    await forge.updateIssue(REPO, 1, { state: 'closed', milestone: 'Sprint 1', assignee: 'bob' });
    expect((await forge.getIssue(REPO, 1)).updatedAt).toBe(
      new Date(Date.parse(START) + HOUR).toISOString(),
    );
  });

  it('is, in a seed, the latest event of the issue', async () => {
    const forge = forgeWith({
      repos: [
        {
          path: REPO,
          issues: [
            {
              title: 'a',
              labels: ['sp:3', 'blocked'],
              createdAt: '2026-10-01T09:00:00Z',
              labelEvents: [
                { label: 'sp:3', action: 'added', actor: 'bob', createdAt: '2026-10-03T09:00:00Z' },
                {
                  label: 'blocked',
                  action: 'added',
                  actor: 'bob',
                  createdAt: '2026-10-05T09:00:00Z',
                },
              ],
            },
          ],
        },
      ],
    });
    expect((await forge.getIssue(REPO, 1)).updatedAt).toBe('2026-10-05T09:00:00Z');
  });
});

describe('comments', () => {
  it('creates and lists comments, and edits one as someone did it on the forge', async () => {
    const forge = forgeWith({
      repos: [
        {
          path: REPO,
          issues: [
            {
              title: 'a',
              comments: [
                { id: '1', author: 'bob', body: 'Seeded', createdAt: '2026-10-01T09:00:00Z' },
              ],
            },
          ],
        },
      ],
    });
    forge.advance(HOUR);
    const mine = await forge.createComment(REPO, 1, 'Mine');
    forge.advance(HOUR);
    const carols = await forge.commentAsUser(REPO, 1, 'carol', 'Carol');
    expect(mine).toEqual({
      id: '2',
      author: 'alice',
      body: 'Mine',
      createdAt: '2026-11-02T10:00:00.000Z',
      updatedAt: '2026-11-02T10:00:00.000Z',
    });
    expect(carols.id).not.toBe(mine.id);

    forge.advance(HOUR);
    const updated = await forge.editCommentAsUser(REPO, mine.id, 'Mine, edited');
    expect(updated).toEqual({
      ...mine,
      body: 'Mine, edited',
      updatedAt: '2026-11-02T12:00:00.000Z',
    });
    expect((await forge.listComments(REPO, 1)).map((comment) => comment.body)).toEqual([
      'Seeded',
      'Mine, edited',
      'Carol',
    ]);
    expect((await forge.getIssue(REPO, 1)).updatedAt).toBe('2026-11-02T12:00:00.000Z');
  });

  it('refuses an unknown comment', async () => {
    const forge = forgeWith({ repos: [{ path: REPO, issues: [{ title: 'a' }] }] });
    await expectNotFound(
      forge.editCommentAsUser(REPO, '42', 'x'),
      /Comment 42 not found in acme\/api/,
    );
  });

  it('deletes a comment as someone did it on the forge', async () => {
    const forge = forgeWith({
      repos: [
        { path: REPO, issues: [{ title: 'a', comments: [{ id: '7', author: 'bob', body: 'x' }] }] },
      ],
    });
    await forge.createComment(REPO, 1, 'Kept');
    await forge.deleteCommentAsUser(REPO, '7');
    expect((await forge.listComments(REPO, 1)).map((comment) => comment.body)).toEqual(['Kept']);
    await expectNotFound(forge.deleteCommentAsUser(REPO, '7'), /Comment 7 not found in acme\/api/);
  });

  it('refuses a comment id used twice in a seed', () => {
    const comment = { id: '7', author: 'bob', body: 'x' };
    expect(() =>
      forgeWith({
        repos: [{ path: REPO, issues: [{ title: 'a', comments: [comment, comment] }] }],
      }),
    ).toThrow(/comment id "7" is used twice/);
  });
});

describe('milestones', () => {
  it('lists milestones with their state, open and closed', async () => {
    const forge = forgeWith({
      repos: [
        {
          path: REPO,
          milestones: [
            { title: 'Sprint 1', state: 'closed', description: 'Done', dueDate: '2026-11-16' },
            { title: 'Sprint 2', description: 'Started on 2026-11-16.' },
          ],
        },
      ],
    });
    expect(await forge.listMilestones(REPO)).toEqual([
      { title: 'Sprint 1', state: 'closed', description: 'Done', dueDate: '2026-11-16' },
      { title: 'Sprint 2', state: 'open', description: 'Started on 2026-11-16.' },
    ]);
  });

  it('creates and updates a milestone, refusing a duplicate title and an unknown one', async () => {
    const forge = forgeWith();
    const created = await forge.createMilestone(REPO, {
      title: 'Sprint 3',
      description: 'Started on 2026-11-30.',
      startDate: '2026-11-30',
    });
    // GitHub milestones have no start date.
    expect(created).toEqual({
      title: 'Sprint 3',
      state: 'open',
      description: 'Started on 2026-11-30.',
    });
    expect(await rejection(forge.createMilestone(REPO, created))).toMatchObject({ status: 422 });

    const closed = await forge.updateMilestone(REPO, 'Sprint 3', {
      description: 'Summary',
      dueDate: '2026-12-14',
      state: 'closed',
    });
    expect(closed).toEqual({
      title: 'Sprint 3',
      state: 'closed',
      description: 'Summary',
      dueDate: '2026-12-14',
    });
    expect(await forge.updateMilestone(REPO, 'Sprint 3', { dueDate: null })).not.toHaveProperty(
      'dueDate',
    );
    expect(await forge.listMilestones(REPO)).toHaveLength(1);
    await expectNotFound(forge.updateMilestone(REPO, 'Sprint 4', { state: 'closed' }), /Sprint 4/);
  });

  it('keeps the start date when it mimics GitLab', async () => {
    const forge = createFakeForge({
      forge: 'gitlab',
      host: 'gitlab.com',
      repos: [{ path: 'g/web' }],
    });
    expect(
      await forge.createMilestone('g/web', {
        title: 'Sprint 1',
        description: '',
        startDate: '2026-11-30',
      }),
    ).toEqual({ title: 'Sprint 1', state: 'open', description: '', startDate: '2026-11-30' });
  });
});

describe('getLinkedChangeRequests', () => {
  it('returns the open and merged pull requests that close or mention the issue, closing ones first', async () => {
    const forge = forgeWith({
      repos: [
        {
          path: REPO,
          issues: [
            { number: 1, title: 'a' },
            { number: 2, title: 'b' },
          ],
          pullRequests: [
            { number: 4, state: 'merged', closes: [1, 2], title: 'Fix a and b' },
            { number: 3, mentions: [1] },
            { number: 6, closes: [1] },
            { number: 5, state: 'closed', closes: [2], mentions: [1] },
          ],
        },
      ],
    });
    expect(await forge.getLinkedChangeRequests(REPO, 1)).toEqual([
      {
        url: 'https://github.com/acme/api/pull/4',
        path: 'acme/api',
        number: 4,
        title: 'Fix a and b',
        merged: true,
        closes: true,
      },
      {
        url: 'https://github.com/acme/api/pull/6',
        path: 'acme/api',
        number: 6,
        title: 'Pull request 6',
        merged: false,
        closes: true,
      },
      {
        url: 'https://github.com/acme/api/pull/3',
        path: 'acme/api',
        number: 3,
        title: 'Pull request 3',
        merged: false,
        closes: false,
      },
    ]);
    // #5 was closed without being merged: it will never close #2.
    expect(await forge.getLinkedChangeRequests(REPO, 2)).toEqual([
      {
        url: 'https://github.com/acme/api/pull/4',
        path: 'acme/api',
        number: 4,
        title: 'Fix a and b',
        merged: true,
        closes: true,
      },
    ]);
    await expectNotFound(forge.getLinkedChangeRequests(REPO, 9), /acme\/api#9/);
  });

  it('numbers merge requests apart and uses merge request URLs when it mimics GitLab', async () => {
    const forge = createFakeForge({
      forge: 'gitlab',
      host: 'gitlab.com',
      repos: [
        {
          path: 'g/web',
          issues: [{ number: 1, title: 'a' }],
          pullRequests: [{ number: 1, closes: [1] }, { mentions: [1] }],
        },
      ],
    });
    expect(await forge.getLinkedChangeRequests('g/web', 1)).toEqual([
      {
        url: 'https://gitlab.com/g/web/-/merge_requests/1',
        path: 'g/web',
        number: 1,
        title: 'Pull request 1',
        merged: false,
        closes: true,
      },
      {
        url: 'https://gitlab.com/g/web/-/merge_requests/2',
        path: 'g/web',
        number: 2,
        title: 'Pull request 2',
        merged: false,
        closes: false,
      },
    ]);
    expect((await forge.createIssue('g/web', { title: 'b', body: '', labels: [] })).number).toBe(2);
  });
});

describe('native statuses', () => {
  const gitlab = (repo: Omit<FakeRepoSeed, 'path'> = {}): FakeForge =>
    createFakeForge(
      {
        forge: 'gitlab',
        host: 'gitlab.com',
        currentUser: alice,
        repos: [{ path: REPO, statuses: FAKE_GITLAB_DEFAULT_STATUSES, ...repo }],
      },
      { now: START },
    );
  const statusId = async (forge: FakeForge, name: string): Promise<string> => {
    const found = (await forge.listNativeStatuses?.(REPO))?.find((status) => status.name === name);
    if (found === undefined) throw new Error(`No status ${name}`);
    return found.id;
  };

  it('rejects statuses on a fake GitHub, and an issue status the repository does not have', () => {
    expect(() => forgeWith({ repos: [{ path: REPO, statuses: [] }] })).toThrow(
      /statuses are only for a fake GitLab/,
    );
    expect(() => gitlab({ issues: [{ title: 'a', status: 'Doing' }] })).toThrow(
      /status "Doing" is not in statuses/,
    );
    expect(() => gitlab({ statuses: [], issues: [{ title: 'a', status: 'To do' }] })).toThrow(
      /status "To do" is not in statuses/,
    );
  });

  it('gives new and seeded issues the default status of their state', async () => {
    const forge = gitlab({ issues: [{ title: 'open' }, { title: 'closed', state: 'closed' }] });
    const created = await forge.createIssue(REPO, { title: 'new', body: '', labels: [] });

    expect((await forge.getIssue(REPO, 1)).status?.name).toBe('To do');
    expect((await forge.getIssue(REPO, 2)).status?.name).toBe('Done');
    expect(created.status).toMatchObject({ name: 'To do', category: 'to-do' });
    expect(await forge.listStatusEvents?.(REPO, created.number)).toEqual([
      { status: 'To do', category: 'to-do', actor: 'alice', createdAt: START },
    ]);
  });

  it('closes or reopens with the category of the status set, and records it', async () => {
    const forge = gitlab({ issues: [{ title: 'a' }] });

    forge.advance(HOUR);
    const done = await forge.updateIssue(REPO, 1, { status: await statusId(forge, 'Done') });
    forge.advance(HOUR);
    const reopened = await forge.updateIssue(REPO, 1, {
      status: await statusId(forge, 'In progress'),
    });

    expect(done).toMatchObject({ state: 'closed', status: { name: 'Done' } });
    expect(reopened).toMatchObject({ state: 'open', status: { name: 'In progress' } });
    expect((await forge.listStateEvents(REPO, 1)).map((event) => event.action)).toEqual([
      'closed',
      'reopened',
    ]);
    expect((await forge.listStatusEvents?.(REPO, 1))?.map((event) => event.status)).toEqual([
      'Done',
      'In progress',
    ]);
  });

  it('sets the default status when the issue is closed or reopened without one', async () => {
    const forge = gitlab({ issues: [{ title: 'a', status: 'In progress' }] });

    expect(await forge.updateIssue(REPO, 1, { state: 'closed' })).toMatchObject({
      status: { name: 'Done' },
    });
    expect(await forge.updateIssue(REPO, 1, { state: 'open' })).toMatchObject({
      status: { name: 'To do' },
    });
  });

  it('refuses an unknown status, and a status where the repository has none', async () => {
    const forge = gitlab({ issues: [{ title: 'a' }] });
    await expect(forge.updateIssue(REPO, 1, { status: 'nope' })).rejects.toThrow(
      ForgeNotFoundError,
    );

    const free = gitlab({ statuses: [], issues: [{ title: 'a' }] });
    expect(await free.listNativeStatuses?.(REPO)).toBeNull();
    expect((await free.getIssue(REPO, 1)).status).toBeNull();
    await expect(free.updateIssue(REPO, 1, { status: 'nope' })).rejects.toThrow(ForgeError);
  });

  it('reads no status where the seed gives the repository none, as on GitHub', async () => {
    const forge = forgeWith({ repos: [{ path: REPO, issues: [{ title: 'a' }] }] });
    expect(await forge.listNativeStatuses?.(REPO)).toBeNull();
    expect(await forge.getIssue(REPO, 1)).not.toHaveProperty('status');
  });

  it('gives a status event the category of the status of that name now, null when gone', async () => {
    const forge = gitlab({
      issues: [
        {
          title: 'a',
          statusEvents: [
            { status: 'in progress', actor: 'bob', createdAt: START },
            { status: 'Doing', actor: 'bob', createdAt: START },
          ],
        },
      ],
    });
    expect(
      (await forge.listStatusEvents?.(REPO, 1))?.map((event) => [event.status, event.category]),
    ).toEqual([
      ['in progress', 'in-progress'],
      ['Doing', null],
    ]);
  });
});
