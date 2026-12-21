import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { emptyUserConfig, type UserConfig, type UserConfigStore } from '../config/user-config.js';
import { formatIssueBody, parseIssueBody } from '../domain/issue-body.js';
import type { Priority, RepoRef, TaskRef } from '../domain/types.js';
import { createFakeForge, type FakeForge } from '../forge/fake-forge.js';
import type { FakeForgeSeed } from '../forge/fake-forge-seed.js';
import { LabelCaseConflictError, MANAGED_LABEL_DESCRIPTION } from './labels.js';
import { createRepositoryService } from './repositories.js';
import { CREATED_HINT_MS, createTaskReadService } from './tasks-read.js';
import { BACKLOG_SORTS } from '../domain/backlog.js';
import { MAX_UPLOAD_BYTES, createTaskWriteService } from './tasks-write.js';

const RULES_YAML = `version: 1
types:
  bugfix: { storyPoints: required }
  documentation: { storyPoints: optional }
`;

const API: RepoRef = { forge: 'github', host: 'github.com', path: 'acme/api' };
const BROKEN: RepoRef = { forge: 'github', host: 'github.com', path: 'acme/broken' };
const BARE: RepoRef = { forge: 'github', host: 'github.com', path: 'acme/bare' };
const OTHER: RepoRef = { forge: 'github', host: 'github.com', path: 'acme/other' };
const SHARED: RepoRef = { forge: 'github', host: 'github.com', path: 'acme/shared' };

const START = '2026-11-02T12:00:00.000Z';
const HOUR = 3_600_000;
const BODY = formatIssueBody({ description: 'Limit login attempts.', definitionOfDone: ['Done'] });

const seed: FakeForgeSeed = {
  users: [{ login: 'Bob', name: 'Bob Martin', avatarUrl: 'https://github.com/avatars/Bob' }],
  repos: [
    {
      path: 'acme/api',
      files: { '.kanbai.yaml': RULES_YAML },
      issues: [
        {
          number: 1,
          title: 'Add login rate limit',
          body: BODY,
          author: 'carol',
          labels: ['type:bugfix', 'priority:high', 'sp:3', 'sp:5'],
          createdAt: START,
        },
      ],
    },
    { path: 'acme/broken', files: { '.kanbai.yaml': 'version: 2\n' } },
    { path: 'acme/bare' },
    { path: 'acme/other', files: { '.kanbai.yaml': RULES_YAML } },
    {
      path: 'acme/shared',
      files: {
        '.kanbai.yaml': `${RULES_YAML}teams: [api, web]
`,
      },
      issues: [
        {
          number: 1,
          title: 'Shared task',
          body: BODY,
          author: 'carol',
          labels: ['type:documentation', 'team:api'],
          createdAt: START,
        },
      ],
    },
  ],
};

function memoryStore(initial: UserConfig): UserConfigStore {
  let current = initial;
  return {
    read: () => Promise.resolve(current),
    write: (config) => {
      current = config;
      return Promise.resolve();
    },
  };
}

function setup(team?: string) {
  const forge: FakeForge = createFakeForge(seed, { now: START });
  forge.advance(HOUR);
  const config = memoryStore({
    ...emptyUserConfig(),
    repos: [API, BROKEN, BARE, SHARED],
    ...(team === undefined ? {} : { team }),
  });
  const forgeProvider = () => forge;
  const repositories = createRepositoryService({
    config,
    forgeProvider,
    provisionLabels: () => Promise.resolve({ created: [], caseConflicts: [] }),
  });
  const taskReads = createTaskReadService({ config, forgeProvider, repositories });
  const invalidate = vi.spyOn(taskReads, 'invalidate');
  const service = createTaskWriteService({ config, repositories, forgeProvider, taskReads });
  return { forge, service, taskReads, invalidate };
}

const ISSUE_1: TaskRef = { repo: API, number: 1 };

const valid = {
  repo: API,
  title: 'Document the rate limit',
  type: 'documentation',
  definitionOfDone: ['The README explains the limit'],
};

describe('createTask', () => {
  it('creates a missing sp label as a managed label', async () => {
    const { forge, service } = setup();

    expect(await service.createTask({ ...valid, storyPoints: 13 })).toMatchObject({ ok: true });

    expect((await forge.listLabels('acme/api')).find((label) => label.name === 'sp:13')).toEqual({
      name: 'sp:13',
      color: '#5319e7',
      description: MANAGED_LABEL_DESCRIPTION,
    });
  });

  it('refuses an sp label that GitHub has only under another case, creating no issue', async () => {
    const { forge, service } = setup();
    await forge.createLabel('acme/api', { name: 'SP:13', color: '#000000', description: '' });

    const error: unknown = await service
      .createTask({ ...valid, storyPoints: 13 })
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(LabelCaseConflictError);
    expect(error).toMatchObject({ expected: 'sp:13', existing: 'SP:13' });
    await expect(forge.getIssue('acme/api', 2)).rejects.toThrow(/not found/i);
  });

  it('creates the issue with the template body and exactly the expected labels', async () => {
    const { forge, service, invalidate } = setup();
    const result = await service.createTask({
      repo: API,
      title: '  Rate limit login  ',
      type: 'bugfix',
      priority: 'critical',
      description: 'Per IP, 5 per minute.',
      definitionOfDone: ['Requests above 5/min get a 429', 'The limit is documented'],
      storyPoints: 0.5,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const issue = await forge.getIssue('acme/api', result.task.number);
    expect(issue.title).toBe('Rate limit login');
    expect(issue.body).toBe(
      formatIssueBody({
        description: 'Per IP, 5 per minute.',
        definitionOfDone: ['Requests above 5/min get a 429', 'The limit is documented'],
      }),
    );
    // `ready` comes from the readiness sync of the read that follows the creation.
    expect([...issue.labels].sort()).toEqual([
      'priority:critical',
      'ready',
      'sp:0.5',
      'type:bugfix',
    ]);
    expect(result.task).toMatchObject({
      repo: API,
      title: 'Rate limit login',
      type: 'bugfix',
      priority: 'critical',
      estimate: 0.5,
      description: 'Per IP, 5 per minute.',
      ready: true,
    });
    expect(invalidate).toHaveBeenCalledWith(API);
  });

  it('defaults to normal priority, an empty description and no estimate', async () => {
    const { forge, service } = setup();
    const result = await service.createTask(valid);
    if (!result.ok) throw new Error(result.message);
    const issue = await forge.getIssue('acme/api', result.task.number);
    expect(issue.body).toBe(
      formatIssueBody({ description: '', definitionOfDone: valid.definitionOfDone }),
    );
    // The readiness sync adds `ready` right after the creation.
    expect([...issue.labels].sort()).toEqual(['priority:normal', 'ready', 'type:documentation']);
    expect(result.task.ready).toBe(true);
  });

  it('creates a task without Definition of Done: it needs attention and is not Ready', async () => {
    const { service } = setup();
    const result = await service.createTask({ ...valid, definitionOfDone: ['', '- [ ]  '] });
    if (!result.ok) throw new Error(result.message);
    expect(result.task.definitionOfDone.text).toBeNull();
    expect(result.task.anomalies.map((anomaly) => anomaly.code)).toContain('missing-dod');
    expect(result.task.ready).toBe(false);
  });

  it.each([
    ['invalid-title', { title: ' ​ ' }],
    ['unknown-repo', { repo: OTHER }],
    ['invalid-rules', { repo: BROKEN }],
    ['invalid-rules', { repo: BARE }],
    ['unknown-type', { type: 'feature' }],
    ['invalid-story-points', { storyPoints: -1 }],
    ['invalid-story-points', { storyPoints: Number.NaN }],
    ['invalid-story-points', { storyPoints: 1e300 }],
    ['invalid-assignee', { assignee: '  ' }],
    ['invalid-assignee', { assignee: 'nobody' }],
  ])('refuses with %s and creates nothing', async (code, overrides) => {
    const { forge, service, invalidate } = setup();
    const result = await service.createTask({ ...valid, ...overrides });
    expect(result).toMatchObject({ ok: false, code });
    expect(await forge.listOpenIssues('acme/api')).toHaveLength(1);
    expect(invalidate).not.toHaveBeenCalled();
  });

  it('drops cached reads of the repository, so that reads show the write', async () => {
    const { service, taskReads } = setup();
    const before = await taskReads.listBacklog({ repo: ['acme/api'] });
    expect(before.items).toHaveLength(1);

    await service.createTask(valid);
    await service.setPriority(ISSUE_1, 'low');

    const after = await taskReads.listBacklog({ repo: ['acme/api'] });
    expect(after.items.map((item) => [item.title, item.priority])).toEqual([
      ['Document the rate limit', 'normal'],
      ['Add login rate limit', 'low'],
    ]);
  });

  it('creates the issue assigned to the user given, as the forge spells the login', async () => {
    const { forge, service } = setup();
    const result = await service.createTask({ ...valid, assignee: ' bob ' });
    if (!result.ok) throw new Error(result.message);
    expect(result.task.assignee).toMatchObject({ login: 'Bob', name: 'Bob Martin' });
    const issue = await forge.getIssue('acme/api', result.task.number);
    expect(issue.assignees.map((user) => user.login)).toEqual(['Bob']);
  });

  it('creates the issue unassigned without an assignee', async () => {
    const { service } = setup();
    const result = await service.createTask(valid);
    expect(result.ok && result.task.assignee).toBeNull();
  });

  it('accepts zero story points', async () => {
    const { service } = setup();
    const result = await service.createTask({ ...valid, storyPoints: 0 });
    expect(result.ok && result.task.estimate).toBe(0);
  });

  describe('when the forge lists the new issue late', () => {
    /** The forge leaves `hidden` out of its listing of open issues, as GitHub does for a moment. */
    function lagging(forge: FakeForge, hidden: Set<number>) {
      const list = forge.listOpenIssues.bind(forge);
      return vi
        .spyOn(forge, 'listOpenIssues')
        .mockImplementation(async (path) =>
          (await list(path)).filter((issue) => !hidden.has(issue.number)),
        );
    }

    it('lists it in every backlog order and filter as it will be once listed, ties included', async () => {
      const { forge, service, taskReads } = setup();
      const create = async (priority: Priority) => {
        const result = await service.createTask({ ...valid, priority });
        if (!result.ok) throw new Error(result.message);
        return result.task.number;
      };
      // #2 and #3 tie on the creation date, #3 and #4 on priority.
      await create('high');
      await create('high');
      forge.advance(HOUR);
      await create('high');
      await create('low');
      // The forge lists none of them yet, the last one created included.
      const hidden = new Set([2, 3, 4, 5]);
      const listing = lagging(forge, hidden);
      // Changed after creation: the update dates no longer follow the creation dates.
      forge.advance(HOUR);
      await service.setPriority({ repo: API, number: 2 }, 'critical');
      await forge.updateIssue('acme/api', 1, { title: 'Add a login rate limit' });

      const repo = ['github.com/acme/api'];
      const filters = [{ repo }, { repo, priority: ['high' as const] }];
      const lagged = [];
      for (const sort of BACKLOG_SORTS) {
        for (const filter of filters) {
          lagged.push((await taskReads.listBacklog(filter, sort)).items.map((item) => item.ref));
        }
      }
      expect(listing).toHaveBeenCalled();

      listing.mockRestore();
      taskReads.invalidate(API);
      const listed = [];
      for (const sort of BACKLOG_SORTS) {
        for (const filter of filters) {
          listed.push((await taskReads.listBacklog(filter, sort)).items.map((item) => item.ref));
        }
      }
      expect(lagged).toEqual(listed);
      expect(listed[0]).toEqual([
        'acme/api#2',
        'acme/api#1',
        'acme/api#3',
        'acme/api#4',
        'acme/api#5',
      ]);
    });

    it('stops reading it by number once closed', async () => {
      const { forge, service, taskReads } = setup();
      const result = await service.createTask(valid);
      if (!result.ok) throw new Error(result.message);
      lagging(forge, new Set([result.task.number]));
      await forge.updateIssue('acme/api', result.task.number, { state: 'closed' });
      taskReads.invalidate(API);

      const backlog = await taskReads.listBacklog({ repo: ['github.com/acme/api'] });
      expect(backlog.items.map((item) => item.ref)).toEqual(['acme/api#1']);

      const getIssue = vi.spyOn(forge, 'getIssue');
      taskReads.invalidate(API);
      await taskReads.listBacklog({ repo: ['github.com/acme/api'] });
      expect(getIssue).not.toHaveBeenCalledWith('acme/api', result.task.number);
    });

    it('forgets it after CREATED_HINT_MS', async () => {
      const { forge, service, taskReads } = setup();
      const result = await service.createTask(valid);
      if (!result.ok) throw new Error(result.message);
      lagging(forge, new Set([result.task.number]));
      const now = Date.now();
      onTestFinished(() => {
        vi.restoreAllMocks();
      });
      vi.spyOn(Date, 'now').mockReturnValue(now + CREATED_HINT_MS + 1);
      taskReads.invalidate(API);

      const backlog = await taskReads.listBacklog({ repo: ['github.com/acme/api'] });
      expect(backlog.items.map((item) => item.ref)).toEqual(['acme/api#1']);
    });
  });
});

describe('updateContent', () => {
  it('rewrites the body with the template and keeps a section added on the forge', async () => {
    const { forge, service } = setup();
    await forge.editAsUser('acme/api', 1, 'carol', {
      body: `${BODY}\n## Notes\n\nSee the incident of 2026-10-30.\n\n\`\`\`sh\n\ncurl -i /login\n\`\`\`\n`,
    });

    const result = await service.updateContent(ISSUE_1, {
      title: 'Rate limit the login',
      description: 'Per IP.',
      definitionOfDone: ['- [x] Requests are limited', 'The limit is documented'],
    });

    expect(result.ok).toBe(true);
    const issue = await forge.getIssue('acme/api', 1);
    expect(issue.title).toBe('Rate limit the login');
    expect(issue.body).toBe(
      [
        '<!-- kanbai:task v1 -->',
        '## Description',
        '',
        'Per IP.',
        '',
        '## Definition of Done',
        '',
        '- [x] Requests are limited',
        '- [ ] The limit is documented',
        '',
        '## Notes',
        '',
        'See the incident of 2026-10-30.',
        '',
        '```sh',
        '',
        'curl -i /login',
        '```',
        '',
      ].join('\n'),
    );
  });

  it('keeps the parts it is not given', async () => {
    const { forge, service } = setup();
    const edited = BODY.replace('- [ ] Done', '- [x] Done\n\nChecked by Carol.');
    await forge.editAsUser('acme/api', 1, 'carol', { body: edited });

    await service.updateContent(ISSUE_1, { description: 'New description.' });

    const parsed = parseIssueBody((await forge.getIssue('acme/api', 1)).body);
    expect(parsed.description).toBe('New description.');
    expect(parsed.definitionOfDone).toBe('- [x] Done\n\nChecked by Carol.');
  });

  it('keeps the whole description of a headless body when the edit adds a Description heading', async () => {
    const { forge, service } = setup();
    await forge.editAsUser('acme/api', 1, 'carol', {
      body: 'Introduction.\n\n## Context\nSome context.\n\n## Definition of Done\n- [x] Done\n',
    });
    const description = 'Introduction.\n\n## Context\nSome context.\n\n## Description\nAppendix.';

    expect((await service.updateContent(ISSUE_1, { description })).ok).toBe(true);

    const parsed = parseIssueBody((await forge.getIssue('acme/api', 1)).body);
    expect(parsed.description).toBe(description.replace('## Description', '### Description'));
    expect(parsed.criteria).toEqual([{ text: 'Done', checked: true }]);
  });

  it('writes nothing when the content does not change', async () => {
    const { forge, service } = setup();
    const update = vi.spyOn(forge, 'updateIssue');
    const result = await service.updateContent(ISSUE_1, {
      title: 'Add login rate limit',
      description: 'Limit login attempts.',
    });
    expect(result.ok).toBe(true);
    expect(update).not.toHaveBeenCalled();
  });

  it('writes nothing when only the form of the body differs from the template', async () => {
    const { forge, service } = setup();
    // The GitHub web editor saves CRLF line endings.
    await forge.editAsUser('acme/api', 1, 'carol', { body: BODY.replace(/\n/g, '\r\n') });
    const update = vi.spyOn(forge, 'updateIssue');

    await service.updateContent(ISSUE_1, {
      description: 'Limit login attempts.',
      definitionOfDone: ['Done'],
    });

    expect(update).not.toHaveBeenCalled();
  });

  describe('with the content the edit started from', () => {
    const base = {
      title: 'Add login rate limit',
      description: 'Limit login attempts.',
      definitionOfDone: '- [ ] Done',
    };

    it('refuses a section the forge changed since, writing nothing', async () => {
      const { forge, service } = setup();
      await forge.editAsUser('acme/api', 1, 'carol', {
        body: BODY.replace('Limit login attempts.', 'Limit login attempts per IP.'),
      });

      const result = await service.updateContent(ISSUE_1, {
        title: 'Rate limit the login',
        description: 'Limit login attempts per account.',
        base,
      });

      expect(result).toEqual({
        ok: false,
        code: 'content-changed',
        message:
          'The description of acme/api#1 changed on the forge since you read it. Read the task again, then make your change on what it has now.',
        details: { task: ISSUE_1, fields: ['description'] },
      });
      const issue = await forge.getIssue('acme/api', 1);
      expect(issue.title).toBe('Add login rate limit');
      expect(parseIssueBody(issue.body).description).toBe('Limit login attempts per IP.');
    });

    it('names every conflicting field', async () => {
      const { forge, service } = setup();
      await forge.editAsUser('acme/api', 1, 'carol', {
        title: 'Login rate limit',
        body: BODY.replace('- [ ] Done', '- [x] Done'),
      });

      const result = await service.updateContent(ISSUE_1, {
        title: 'Rate limit the login',
        definitionOfDone: ['Done', 'Tested'],
        base,
      });

      expect(result).toMatchObject({
        code: 'content-changed',
        message: expect.stringMatching(
          /^The title and Definition of Done of acme\/api#1 /,
        ) as string,
        details: { fields: ['title', 'definitionOfDone'] },
      });
    });

    it('keeps a section the forge changed when the update does not change it', async () => {
      const { forge, service } = setup();
      await forge.editAsUser('acme/api', 1, 'carol', {
        body: BODY.replace('- [ ] Done', '- [x] Done'),
      });

      const result = await service.updateContent(ISSUE_1, {
        description: 'Limit login attempts per account.',
        base,
      });

      expect(result.ok).toBe(true);
      const parsed = parseIssueBody((await forge.getIssue('acme/api', 1)).body);
      expect(parsed.description).toBe('Limit login attempts per account.');
      expect(parsed.criteria).toEqual([{ text: 'Done', checked: true }]);
    });

    it('accepts a section the forge already changed to the same value', async () => {
      const { forge, service } = setup();
      await forge.editAsUser('acme/api', 1, 'carol', { title: 'Rate limit the login' });

      const result = await service.updateContent(ISSUE_1, {
        title: 'Rate limit the login',
        base,
      });

      expect(result).toMatchObject({ ok: true, task: { title: 'Rate limit the login' } });
    });

    it('without a base, writes the section over what the forge has', async () => {
      const { forge, service } = setup();
      await forge.editAsUser('acme/api', 1, 'carol', {
        body: BODY.replace('Limit login attempts.', 'Limit login attempts per IP.'),
      });

      const result = await service.updateContent(ISSUE_1, { description: 'Per account.' });

      expect(result.ok).toBe(true);
      const parsed = parseIssueBody((await forge.getIssue('acme/api', 1)).body);
      expect(parsed.description).toBe('Per account.');
    });
  });

  it.each([
    ['invalid-title', ISSUE_1, { title: '   ' }],
    ['dod-required', ISSUE_1, { definitionOfDone: [' '] }],
    ['unknown-repo', { repo: OTHER, number: 1 }, { title: 'New' }],
    ['task-not-found', { repo: API, number: 99 }, { title: 'New' }],
  ])('refuses with %s', async (code, ref, update) => {
    const { forge, service } = setup();
    const result = await service.updateContent(ref, update);
    expect(result).toMatchObject({ ok: false, code });
    expect((await forge.getIssue('acme/api', 1)).title).toBe('Add login rate limit');
  });
});

describe('label setters', () => {
  it('setStoryPoints creates a missing sp label as a managed label', async () => {
    const { forge, service } = setup();

    expect(await service.setStoryPoints(ISSUE_1, 8)).toMatchObject({ ok: true });

    expect((await forge.listLabels('acme/api')).find((label) => label.name === 'sp:8')).toEqual({
      name: 'sp:8',
      color: '#5319e7',
      description: MANAGED_LABEL_DESCRIPTION,
    });
  });

  it('setStoryPoints refuses an sp label that GitHub has only under another case', async () => {
    const { forge, service } = setup();
    await forge.createLabel('acme/api', { name: 'SP:8', color: '#000000', description: '' });

    const error: unknown = await service.setStoryPoints(ISSUE_1, 8).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(LabelCaseConflictError);
    expect(error).toMatchObject({ expected: 'sp:8', existing: 'SP:8' });
    const issue = await forge.getIssue('acme/api', 1);
    expect(issue.labels.filter((label) => label.toLowerCase().startsWith('sp:'))).toEqual([
      'sp:3',
      'sp:5',
    ]);
  });

  it('setStoryPoints leaves exactly one sp:* label and posts no comment', async () => {
    const { forge, service } = setup();

    const result = await service.setStoryPoints(ISSUE_1, 8);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const issue = await forge.getIssue('acme/api', 1);
    expect(issue.labels.filter((label) => label.startsWith('sp:'))).toEqual(['sp:8']);
    expect(result.task.estimate).toBe(8);
    expect(await forge.listComments('acme/api', 1)).toEqual([]);
  });

  it('setStoryPoints null removes the estimate; an invalid value is refused', async () => {
    const { forge, service } = setup();
    expect(await service.setStoryPoints(ISSUE_1, -2)).toMatchObject({
      ok: false,
      code: 'invalid-story-points',
    });
    await service.setStoryPoints(ISSUE_1, null);
    const issue = await forge.getIssue('acme/api', 1);
    expect(issue.labels.some((label) => label.startsWith('sp:'))).toBe(false);
  });

  it('setType replaces every type label and refuses an unknown type', async () => {
    const { forge, service } = setup();
    await forge.editAsUser('acme/api', 1, 'carol', { addLabels: ['type:migration'] });
    expect(await service.setType(ISSUE_1, 'migration')).toMatchObject({
      ok: false,
      code: 'unknown-type',
    });

    const result = await service.setType(ISSUE_1, 'documentation');

    expect(result.ok).toBe(true);
    const issue = await forge.getIssue('acme/api', 1);
    expect(issue.labels.filter((label) => label.startsWith('type:'))).toEqual([
      'type:documentation',
    ]);
    // With a Definition of Done, the task became Ready.
    expect(issue.labels).toContain('ready');
  });

  it('a replacement whose add fails after the remove leaves reads on what the forge has', async () => {
    const { forge, service, taskReads } = setup();
    // Both reads are cached with the bugfix type before the change.
    expect(await taskReads.getTask(ISSUE_1)).toMatchObject({ ok: true, task: { type: 'bugfix' } });
    const before = await taskReads.listBacklog();
    expect(before.items.find((item) => item.number === 1)?.type).toBe('bugfix');
    vi.spyOn(forge, 'addLabels').mockRejectedValueOnce(new Error('The forge refused the labels.'));

    await expect(service.setType(ISSUE_1, 'documentation')).rejects.toThrow(
      'The forge refused the labels.',
    );

    const issue = await forge.getIssue('acme/api', 1);
    expect(issue.labels.filter((label) => label.startsWith('type:'))).toEqual([]);
    expect(await taskReads.getTask(ISSUE_1)).toMatchObject({ ok: true, task: { type: null } });
    const after = await taskReads.listBacklog();
    expect(after.items.find((item) => item.number === 1)?.type).toBeNull();
  });

  it('setPriority replaces every priority label', async () => {
    const { forge, service, invalidate } = setup();
    await forge.editAsUser('acme/api', 1, 'carol', { addLabels: ['priority:low'] });

    const result = await service.setPriority(ISSUE_1, 'critical');

    expect(result.ok && result.task.priority).toBe('critical');
    const issue = await forge.getIssue('acme/api', 1);
    expect(issue.labels.filter((label) => label.startsWith('priority:'))).toEqual([
      'priority:critical',
    ]);
    expect(invalidate).toHaveBeenCalledWith(API);
  });

  it('setPriority refuses an unknown priority', async () => {
    const { service } = setup();
    const result = await service.setPriority(ISSUE_1, 'urgent');
    expect(result).toMatchObject({ ok: false, code: 'invalid-priority' });
  });
});

describe('teams', () => {
  const shared = { ...valid, repo: SHARED };
  const teamLabels = (labels: readonly string[]): string[] =>
    labels.filter((label) => label.startsWith('team:'));

  it('creates a task of a shared repository with the team of the user', async () => {
    const { forge, service } = setup('web');
    const result = await service.createTask(shared);
    expect(result).toMatchObject({ ok: true, task: { team: 'web', ready: true } });
    if (!result.ok) return;
    expect(teamLabels((await forge.getIssue('acme/shared', result.task.number)).labels)).toEqual([
      'team:web',
    ]);
  });

  it('creates a task with the team asked, and refuses a team the repository does not declare', async () => {
    const { forge, service } = setup('web');
    const result = await service.createTask({ ...shared, team: 'api' });
    expect(result).toMatchObject({ ok: true, task: { team: 'api' } });
    expect(await service.createTask({ ...shared, team: 'mobile' })).toMatchObject({
      ok: false,
      code: 'unknown-team',
      details: { team: 'mobile', knownTeams: ['api', 'web'] },
    });
    expect(await service.createTask({ ...valid, team: 'api' })).toMatchObject({
      ok: false,
      code: 'unknown-team',
      details: { knownTeams: [] },
    });
    expect((await forge.listOpenIssues('acme/shared')).length).toBe(2);
  });

  it('creates a task without team when the user has none, or a team the repository lacks', async () => {
    for (const team of [undefined, 'mobile']) {
      const { service } = setup(team);
      const result = await service.createTask(shared);
      expect(result).toMatchObject({ ok: true, task: { team: null, ready: false } });
      expect(result.ok && result.task.anomalies.map((anomaly) => anomaly.code)).toEqual([
        'missing-team',
      ]);
    }
    // A repository without teams gets no team label.
    const { forge, service } = setup('web');
    const result = await service.createTask(valid);
    expect(
      result.ok && teamLabels((await forge.getIssue('acme/api', result.task.number)).labels),
    ).toEqual([]);
  });

  it('setTeam replaces every team label and refuses an unknown team', async () => {
    const { forge, service } = setup();
    const ref: TaskRef = { repo: SHARED, number: 1 };
    await forge.editAsUser('acme/shared', 1, 'carol', { addLabels: ['team:web'] });
    expect(await service.setTeam(ref, 'mobile')).toMatchObject({ ok: false, code: 'unknown-team' });

    expect(await service.setTeam(ref, 'web')).toMatchObject({ ok: true, task: { team: 'web' } });
    expect(teamLabels((await forge.getIssue('acme/shared', 1)).labels)).toEqual(['team:web']);
  });
});

describe('files', () => {
  const WEB: RepoRef = { forge: 'gitlab', host: 'gitlab.com', path: 'acme/web' };
  const WEB_1: TaskRef = { repo: WEB, number: 1 };
  const bytes = (text: string) => new TextEncoder().encode(text);
  const png = { name: 'login screen.png', content: bytes('png'), contentType: 'image/png' };

  function gitlabSetup(description = 'Limit login attempts.') {
    const forge = createFakeForge(
      {
        forge: 'gitlab',
        host: 'gitlab.com',
        repos: [
          {
            path: 'acme/web',
            files: { '.kanbai.yaml': RULES_YAML },
            issues: [
              {
                number: 1,
                title: 'Login page',
                body: formatIssueBody({ description, definitionOfDone: ['Done'] }),
                author: 'carol',
                labels: ['type:documentation'],
                createdAt: START,
              },
            ],
          },
        ],
      },
      { now: START },
    );
    forge.advance(HOUR);
    const config = memoryStore({ ...emptyUserConfig(), repos: [WEB] });
    const forgeProvider = () => forge;
    const repositories = createRepositoryService({
      config,
      forgeProvider,
      provisionLabels: () => Promise.resolve({ created: [], caseConflicts: [] }),
    });
    const taskReads = createTaskReadService({
      config,
      forgeProvider,
      repositories,
    });
    const service = createTaskWriteService({ config, repositories, forgeProvider, taskReads });
    return { forge, service };
  }

  it('uploadFile stores the file on GitLab and gives the Markdown that links it, without touching issues', async () => {
    const { forge, service } = gitlabSetup();
    const result = await service.uploadFile(WEB, png);

    expect(result).toEqual({
      ok: true,
      file: {
        name: 'login_screen.png',
        url: 'https://gitlab.com/-/project/1/uploads/00000000000000000000000000000001/login_screen.png',
        uploadsUrl: 'https://gitlab.com/-/project/1',
        markdown: '![login_screen](/uploads/00000000000000000000000000000001/login_screen.png)',
      },
    });
    const [stored] = forge.listUploads('acme/web');
    expect(stored?.content).toEqual(bytes('png'));
    expect(stored?.contentType).toBe('image/png');
    expect((await forge.getIssue('acme/web', 1)).body).toBe(
      formatIssueBody({ description: 'Limit login attempts.', definitionOfDone: ['Done'] }),
    );
  });

  it('uploadFile links a file that is not an image', async () => {
    const { service } = gitlabSetup();
    const result = await service.uploadFile(WEB, { name: 'spec.pdf', content: bytes('%PDF') });
    expect(result.ok && result.file.markdown).toBe(
      '[spec.pdf](/uploads/00000000000000000000000000000001/spec.pdf)',
    );
  });

  it('uploadFile refuses GitHub, which has no upload API, without calling the forge', async () => {
    const { forge, service } = setup();
    const upload = vi.spyOn(forge, 'uploadFile');
    expect(await service.uploadFile(API, png)).toMatchObject({
      ok: false,
      code: 'uploads-unsupported',
      details: { repo: API, forge: 'github' },
    });
    expect(upload).not.toHaveBeenCalled();
  });

  it('refuses an empty file, a file without name and a file over the limit', async () => {
    const { forge, service } = gitlabSetup();
    expect(
      await service.uploadFile(WEB, { name: 'empty.txt', content: new Uint8Array() }),
    ).toMatchObject({
      ok: false,
      code: 'invalid-file',
      details: { name: 'empty.txt', size: 0 },
    });
    expect(await service.uploadFile(WEB, { name: '  ', content: bytes('x') })).toMatchObject({
      ok: false,
      code: 'invalid-file',
    });
    const huge = { name: 'huge.bin', content: new Uint8Array(MAX_UPLOAD_BYTES + 1) };
    expect(await service.uploadFile(WEB, huge)).toMatchObject({
      ok: false,
      code: 'file-too-large',
      message: 'The file "huge.bin" is 100 MB: files are limited to 100 MB.',
      details: { size: MAX_UPLOAD_BYTES + 1, maxSize: MAX_UPLOAD_BYTES },
    });
    expect(await service.attachFile(WEB_1, huge)).toMatchObject({ code: 'file-too-large' });
    expect(forge.listUploads('acme/web')).toEqual([]);
  });

  it('uploadFile refuses a repository that is not followed', async () => {
    const { service } = gitlabSetup();
    expect(await service.uploadFile({ ...WEB, path: 'acme/unknown' }, png)).toMatchObject({
      ok: false,
      code: 'unknown-repo',
    });
  });

  it('attachFile adds the Markdown at the end of the description, in a paragraph of its own', async () => {
    const { forge, service } = gitlabSetup();
    const result = await service.attachFile(WEB_1, png);

    const markdown = '![login_screen](/uploads/00000000000000000000000000000001/login_screen.png)';
    expect(result).toMatchObject({ ok: true, file: { markdown } });
    expect(result.ok && result.task.description).toBe(`Limit login attempts.\n\n${markdown}`);
    const parsed = parseIssueBody((await forge.getIssue('acme/web', 1)).body);
    expect(parsed.description).toBe(`Limit login attempts.\n\n${markdown}`);
    expect(parsed.criteria).toEqual([{ text: 'Done', checked: false }]);
  });

  it('attachFile closes a code block left open at the end of the description before the Markdown', async () => {
    const { forge, service } = gitlabSetup();
    // Written on the forge: nothing follows the description, so its code block is never closed.
    await forge.updateIssue('acme/web', 1, { body: '## Description\n\nLog:\n```\nerror 42\n' });
    const result = await service.attachFile(WEB_1, { name: 'shot.png', content: bytes('png') });

    const markdown = '![shot](/uploads/00000000000000000000000000000001/shot.png)';
    const description = `Log:\n\`\`\`\nerror 42\n\`\`\`\n\n${markdown}`;
    expect(result.ok && result.task.description).toBe(description);
    expect(parseIssueBody((await forge.getIssue('acme/web', 1)).body).description).toBe(
      description,
    );
  });

  it('attachFile keeps an edit made on the forge while the file was uploading', async () => {
    const { forge, service } = gitlabSetup();
    const upload = forge.uploadFile.bind(forge);
    vi.spyOn(forge, 'uploadFile').mockImplementation(async (path, file) => {
      await forge.editAsUser('acme/web', 1, 'carol', {
        body: formatIssueBody({
          description: 'Limit login attempts per IP.',
          definitionOfDone: ['- [x] Done', 'Documented'],
        }),
      });
      return upload(path, file);
    });

    const result = await service.attachFile(WEB_1, png);

    const markdown = '![login_screen](/uploads/00000000000000000000000000000001/login_screen.png)';
    expect(result.ok && result.task.description).toBe(`Limit login attempts per IP.

${markdown}`);
    const parsed = parseIssueBody((await forge.getIssue('acme/web', 1)).body);
    expect(parsed.description).toBe(`Limit login attempts per IP.

${markdown}`);
    expect(parsed.criteria).toEqual([
      { text: 'Done', checked: true },
      { text: 'Documented', checked: false },
    ]);
  });

  it('attachFile makes the Markdown the whole description when there was none', async () => {
    const { service } = gitlabSetup('');
    const result = await service.attachFile(WEB_1, { name: 'notes.txt', content: bytes('n') });
    expect(result.ok && result.task.description).toBe(
      '[notes.txt](/uploads/00000000000000000000000000000001/notes.txt)',
    );
  });

  it('attachFile refuses a missing task and GitHub, uploading nothing', async () => {
    const { forge, service } = gitlabSetup();
    expect(await service.attachFile({ repo: WEB, number: 9 }, png)).toMatchObject({
      code: 'task-not-found',
    });
    expect(forge.listUploads('acme/web')).toEqual([]);
    const github = setup();
    expect(await github.service.attachFile(ISSUE_1, png)).toMatchObject({
      code: 'uploads-unsupported',
    });
  });
});

describe('editTask', () => {
  it('writes every part given, in order, and names them', async () => {
    const { forge, service } = setup();

    const result = await service.editTask(ISSUE_1, {
      storyPoints: 8,
      priority: 'low',
      type: 'documentation',
      content: { title: 'Rate limit the login' },
    });

    expect(result).toMatchObject({
      ok: true,
      changed: ['content', 'type', 'priority', 'story points'],
      task: { title: 'Rate limit the login', type: 'documentation', priority: 'low', estimate: 8 },
    });
    const issue = await forge.getIssue('acme/api', 1);
    expect(issue.title).toBe('Rate limit the login');
    expect(issue.labels).toEqual(
      expect.arrayContaining(['type:documentation', 'priority:low', 'sp:8']),
    );
  });

  it('stops at a refusal, and names the parts already written', async () => {
    const { forge, service } = setup();

    const result = await service.editTask(ISSUE_1, {
      content: { title: 'Rate limit the login' },
      type: 'migration',
      priority: 'low',
    });

    expect(result).toMatchObject({ ok: false, code: 'unknown-type' });
    expect(!result.ok && result.message).toMatch(/ Already written: content\.$/);
    const issue = await forge.getIssue('acme/api', 1);
    expect(issue.title).toBe('Rate limit the login');
    // The priority, after the refusal, is not written.
    expect(issue.labels).toContain('priority:high');
  });

  it('keeps the refusal as it is when nothing was written, and refuses an empty edit', async () => {
    const { service } = setup();

    const refused = await service.editTask(ISSUE_1, { type: 'migration' });
    expect(refused).toMatchObject({ ok: false, code: 'unknown-type' });
    expect(!refused.ok && refused.message).not.toContain('Already written');

    expect(await service.editTask(ISSUE_1, { content: {} })).toMatchObject({
      ok: false,
      code: 'nothing-to-change',
    });
  });
});
