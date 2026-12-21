import { describe, expect, it, vi } from 'vitest';
import { emptyUserConfig, type UserConfig, type UserConfigStore } from '../config/user-config.js';
import { formatIssueBody } from '../domain/issue-body.js';
import { formatAddedComment, formatStartComment } from '../domain/sprint-records.js';
import type { RepoRef, TaskRef } from '../domain/types.js';
import { ForgeError } from '../forge/errors.js';
import { createFakeForge, type FakeForge } from '../forge/fake-forge.js';
import type { FakeIssueSeed, FakeMilestoneSeed, FakeRepoSeed } from '../forge/fake-forge-seed.js';
import { createRepositoryService } from './repositories.js';
import type { SprintClosingEntry } from './sprint-closing-checks.js';
import { SprintCloseIncompleteError } from './sprint-closing.js';
import { createSprintService } from './sprints.js';
import { createTaskReadService } from './tasks-read.js';

// ---------------------------------------------------------------------------------------------
// Service

const RULES_YAML = `version: 1
types:
  bugfix: { storyPoints: required }
`;

const API: RepoRef = { forge: 'github', host: 'github.com', path: 'acme/api' };
const WEB: RepoRef = { forge: 'github', host: 'github.com', path: 'acme/web' };
const APP: RepoRef = { forge: 'gitlab', host: 'gitlab.com', path: 'group/app' };

const START = '2026-11-02T09:00:00.000Z';
const NOW = '2026-11-16T12:00:00.000Z';
const BODY = formatIssueBody({ description: '', definitionOfDone: ['Done'] });
const SPRINT: FakeMilestoneSeed = {
  title: 'Sprint 4',
  description: 'Started on 2026-11-02.',
};

function issue(
  number: number,
  title: string,
  labels: string[],
  extra: Partial<FakeIssueSeed> = {},
): FakeIssueSeed {
  return {
    number,
    title,
    body: BODY,
    author: 'carol',
    labels: ['type:bugfix', ...labels],
    createdAt: START,
    milestone: 'Sprint 4',
    ...extra,
  };
}

function started(
  status: 'todo' | 'in-progress',
  estimatedSp: number | null,
  plannedSp: number | null,
) {
  return {
    author: 'me',
    createdAt: START,
    body: formatStartComment({ sprint: 4, statusAtStart: status, estimatedSp, plannedSp }),
  };
}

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

/**
 * Sprint 4, active since 2026-11-02, in acme/api (GitHub) and group/app (GitLab). acme/web is
 * followed but not in the sprint.
 */
function setup(
  overrides: { api?: FakeIssueSeed[]; app?: FakeIssueSeed[]; unknownStart?: boolean } = {},
) {
  const undated: FakeMilestoneSeed = { title: 'Sprint 4', description: '' };
  const repoSeed = (path: string, issues: FakeIssueSeed[], milestones: FakeMilestoneSeed[]) =>
    ({ path, files: { '.kanbai.yaml': RULES_YAML }, issues, milestones }) satisfies FakeRepoSeed;
  const github: FakeForge = createFakeForge(
    {
      repos: [
        repoSeed(
          'acme/api',
          overrides.api ?? [
            issue(12, 'Add login rate limit', ['sp:5'], {
              state: 'closed',
              assignees: ['alice'],
              comments: [started('todo', 5, 3)],
            }),
            issue(13, 'Fix | pipes \\ in titles', ['sp:3', 'status:in-progress'], {
              comments: [started('in-progress', 3, 3)],
            }),
            issue(14, 'Hotfix', ['sp:2'], {
              state: 'closed',
              comments: [
                {
                  author: 'me',
                  createdAt: START,
                  body: formatAddedComment({ sprint: 4, statusAtEntry: 'todo', estimatedSp: 2 }),
                },
              ],
            }),
          ],
          [overrides.unknownStart === true ? undated : SPRINT],
        ),
        repoSeed(
          'acme/web',
          [{ number: 1, title: 'Elsewhere', body: BODY, labels: ['type:bugfix', 'sp:1'] }],
          [],
        ),
      ],
    },
    { now: NOW },
  );
  const gitlab: FakeForge = createFakeForge(
    {
      forge: 'gitlab',
      host: 'gitlab.com',
      repos: [
        repoSeed(
          'group/app',
          overrides.app ?? [
            issue(7, 'Attached on the forge', [], {
              state: 'closed',
              labels: ['type:bugfix', 'abandoned'],
            }),
          ],
          [overrides.unknownStart === true ? undated : { ...SPRINT, startDate: '2026-11-02' }],
        ),
      ],
    },
    { now: NOW },
  );
  const config = memoryStore({ ...emptyUserConfig(), repos: [API, WEB, APP] });
  const forgeProvider = (_forge: string, host: string) => (host === 'gitlab.com' ? gitlab : github);
  const repositories = createRepositoryService({
    config,
    forgeProvider,
    provisionLabels: () => Promise.resolve({ created: [], caseConflicts: [] }),
  });
  const taskReads = createTaskReadService({ config, forgeProvider, repositories });
  const invalidate = vi.spyOn(taskReads, 'invalidate');
  const service = createSprintService({
    config,
    repositories,
    forgeProvider,
    taskReads,
    now: () => github.now(),
    timeZone: 'UTC',
  });
  return { github, gitlab, service, invalidate };
}

const task = (repo: RepoRef, number: number): TaskRef => ({ repo, number });
const entry = (
  repo: RepoRef,
  number: number,
  doneSp: number | null,
  remainingSp: number | null,
  comment?: string,
): SprintClosingEntry => ({
  ref: task(repo, number),
  doneSp,
  remainingSp,
  ...(comment === undefined ? {} : { comment }),
});

const VALID_ENTRIES = [
  entry(API, 12, 5, 0),
  entry(API, 13, 1, 2),
  entry(API, 14, 2, 0),
  entry(APP, 7, 0, 0),
];

const bodies = async (forge: FakeForge, path: string, number: number) =>
  (await forge.listComments(path, number)).map((comment) => comment.body);

describe('prepareClosing', () => {
  it('lists every task of the active sprint with its start values', async () => {
    const { service } = setup();
    const result = await service.prepareClosing();
    if (!result.ok) throw new Error(result.message);
    expect(result.sprint).toBe(4);
    expect(result.startedOn).toBe('2026-11-02');
    expect(
      result.tasks.map((item) => ({
        ref: item.ref,
        assignee: item.assignee,
        status: item.status,
        statusAtStart: item.statusAtStart,
        estimateAtStart: item.estimateAtStart,
        plannedSp: item.plannedSp,
        planned: item.planned,
      })),
    ).toEqual([
      {
        ref: task(API, 12),
        assignee: 'alice',
        status: 'done',
        statusAtStart: 'todo',
        estimateAtStart: 5,
        plannedSp: 3,
        planned: true,
      },
      {
        ref: task(API, 13),
        assignee: null,
        status: 'in-progress',
        statusAtStart: 'in-progress',
        estimateAtStart: 3,
        plannedSp: 3,
        planned: true,
      },
      {
        ref: task(API, 14),
        assignee: null,
        status: 'done',
        statusAtStart: 'not-planned',
        estimateAtStart: 2,
        plannedSp: null,
        planned: false,
      },
      {
        ref: task(APP, 7),
        assignee: null,
        status: 'abandoned',
        statusAtStart: 'not-planned',
        estimateAtStart: null,
        plannedSp: null,
        planned: false,
      },
    ]);
    expect(result.tasks[0]?.title).toBe('Add login rate limit');
    expect(result.tasks.every((item) => item.closing === null)).toBe(true);
  });

  it('gives the type of each task, null without a single type label', async () => {
    const { service } = setup({
      api: [
        issue(12, 'Typed', []),
        issue(13, 'Two types', ['type:feature']),
        issue(14, 'Untyped', [], { labels: ['sp:1'] }),
      ],
    });
    const result = await service.prepareClosing();
    if (!result.ok) throw new Error(result.message);
    expect(
      result.tasks
        .filter((item) => item.ref.repo.path === 'acme/api')
        .map((item) => [item.ref.number, item.type]),
    ).toEqual([
      [12, 'bugfix'],
      [13, null],
      [14, null],
    ]);
  });

  it('keeps the "no estimate" of an added comment, even when the task was estimated since', async () => {
    const { service } = setup({
      api: [
        issue(15, 'Added without estimate', ['sp:5'], {
          comments: [
            {
              author: 'me',
              createdAt: START,
              body: formatAddedComment({ sprint: 4, statusAtEntry: 'todo', estimatedSp: null }),
            },
          ],
        }),
      ],
    });
    const result = await service.prepareClosing();
    if (!result.ok) throw new Error(result.message);
    expect(result.tasks.find((item) => item.ref.number === 15)).toMatchObject({
      statusAtStart: 'not-planned',
      estimateAtStart: null,
      planned: false,
    });
  });

  it('refuses without an active sprint', async () => {
    const { service, github, gitlab } = setup();
    await github.updateMilestone('acme/api', 'Sprint 4', { state: 'closed' });
    await gitlab.updateMilestone('group/app', 'Sprint 4', { state: 'closed' });
    expect(await service.prepareClosing()).toMatchObject({ ok: false, code: 'no-active-sprint' });
    expect(await service.close({ entries: [] })).toMatchObject({
      ok: false,
      code: 'no-active-sprint',
    });
  });
});

describe('validateClosing', () => {
  it('returns the checks and revised totals of the entries without writing anything', async () => {
    const { service, github, gitlab } = setup();
    const result = await service.validateClosing({
      sprint: 4,
      entries: [
        entry(API, 12, 5, 0),
        // Revised total 4 differs from the estimate 3 at start: a comment is required.
        entry(API, 13, 1, 3),
        entry(API, 14, -1, 0),
        entry(WEB, 1, 1, 0),
      ],
    });
    if (!result.ok) throw new Error(result.message);
    expect(result.sprint).toBe(4);
    expect(result.canClose).toBe(false);
    expect(
      result.checks.map((check) => ({
        ref: check.ref,
        codes: check.violations.map((violation) => violation.code),
        revisedTotal: check.revisedTotal,
      })),
    ).toEqual([
      { ref: task(WEB, 1), codes: ['not-in-sprint'], revisedTotal: null },
      { ref: task(API, 12), codes: [], revisedTotal: 5 },
      { ref: task(API, 13), codes: ['comment-required'], revisedTotal: 4 },
      { ref: task(API, 14), codes: ['done-negative'], revisedTotal: null },
      { ref: task(APP, 7), codes: ['missing-entry'], revisedTotal: null },
    ]);
    expect(await bodies(github, 'acme/api', 12)).toHaveLength(1);
    expect(await bodies(gitlab, 'group/app', 7)).toEqual([]);
    expect((await github.listMilestones('acme/api'))[0]?.state).toBe('open');
  });

  it('accepts the entries close accepts, with Remaining 0 for a Done task', async () => {
    const { service } = setup();
    const result = await service.validateClosing({ entries: VALID_ENTRIES });
    if (!result.ok) throw new Error(result.message);
    expect(result.canClose).toBe(true);
    expect(result.checks.map((check) => check.revisedTotal)).toEqual([5, 3, 2, 0]);
  });

  it('refuses entries made for another sprint, and without an active sprint', async () => {
    const { service, github, gitlab } = setup();
    expect(await service.validateClosing({ sprint: 3, entries: [] })).toMatchObject({
      ok: false,
      code: 'sprint-mismatch',
      details: { requested: 3, active: 4 },
    });
    await github.updateMilestone('acme/api', 'Sprint 4', { state: 'closed' });
    await gitlab.updateMilestone('group/app', 'Sprint 4', { state: 'closed' });
    expect(await service.validateClosing({ entries: [] })).toMatchObject({
      ok: false,
      code: 'no-active-sprint',
    });
  });
});

describe('close', () => {
  it('posts the closing comments, writes the summaries and closes the milestones of every repository', async () => {
    const { service, github, gitlab, invalidate } = setup();
    const getIssue = vi.spyOn(github, 'getIssue');

    const result = await service.close({ sprint: 4, entries: VALID_ENTRIES });

    // The unfinished #13 is read once, for both its carry-over and its queueing.
    expect(getIssue.mock.calls.filter(([, number]) => number === 13)).toHaveLength(1);

    expect(result).toEqual({
      ok: true,
      sprint: 4,
      closedOn: '2026-11-16',
      repos: [
        {
          repo: API,
          commented: [12, 13, 14],
          reestimated: [13],
          partlyReestimated: [],
          carriedOver: [13],
          milestoneClosed: true,
          complete: true,
        },
        {
          repo: APP,
          commented: [7],
          reestimated: [],
          partlyReestimated: [],
          carriedOver: [],
          milestoneClosed: true,
          complete: true,
        },
      ],
    });
    // #13 is not Done: its Remaining SP is its new estimate.
    expect((await bodies(github, 'acme/api', 13)).at(-1)).toContain(
      '**KanbAI · Estimate carried over**',
    );
    expect(
      (await github.getIssue('acme/api', 13)).labels.filter((l) => l.startsWith('sp:')),
    ).toEqual(['sp:2']);
    // #13 is not Done and still open: it is queued for the next sprint; Done tasks are not.
    expect((await github.getIssue('acme/api', 13)).labels).toContain('next-sprint');
    expect((await github.getIssue('acme/api', 12)).labels).not.toContain('next-sprint');
    expect((await github.getIssue('acme/api', 14)).labels).not.toContain('next-sprint');
    const header = '**KanbAI · Sprint 4 · closing** (generated by KanbAI, do not edit)';
    const columns =
      '| Status at start | Status at end | Estimated SP at start | Planned SP | Done SP | Remaining SP | Revised total |\n|---|---|---|---|---|---|---|';
    expect((await bodies(github, 'acme/api', 12))[1]).toBe(
      `${header}\n\n${columns}\n| To do | Done | 5 | 3 | 5 | 0 | 5 |\n\nHours: 0`,
    );
    expect((await bodies(github, 'acme/api', 13))[1]).toBe(
      `${header}\n\n${columns}\n| In progress | In progress | 3 | 3 | 1 | 2 | 3 |\n\nHours: 83`,
    );
    expect((await bodies(github, 'acme/api', 14))[1]).toBe(
      `${header}\n\n${columns}\n| Not planned | Done | 2 | - | 2 | 0 | 2 |\n\nHours: 0`,
    );
    expect(await bodies(gitlab, 'group/app', 7)).toEqual([
      `${header}\n\n${columns}\n| Not planned | Abandoned | - | - | 0 | 0 | 0 |\n\nHours: 0`,
    ]);

    const summaryColumns =
      '| Issue | Title | Planned | Status at start | Status at end | Estimated SP at start | Planned SP | Done SP | Remaining SP | Revised total |\n|---|---|---|---|---|---|---|---|---|---|';
    const summaryHeader = '**KanbAI · Sprint 4 · summary** (generated by KanbAI, do not edit)';
    // #13 is the only task tracked: In progress, without assignee, since the start. Working
    // hours from Monday 2 09:00 to Monday 16 12:00: 80 + 3.
    const timeHeader = '**KanbAI · Sprint 4 · time** (generated by KanbAI, do not edit)';
    const timeTasks = `${timeHeader}\n\n| Issue | Type | Assignee | Hours |\n|---|---|---|---|`;
    expect(await github.listMilestones('acme/api')).toEqual([
      {
        title: 'Sprint 4',
        state: 'closed',
        dueDate: '2026-11-16',
        description:
          `Started on 2026-11-02. Closed on 2026-11-16.\n\n${summaryHeader}\n\n${summaryColumns}\n` +
          '| #12 | Add login rate limit | yes | To do | Done | 5 | 3 | 5 | 0 | 5 |\n' +
          '| #13 | Fix \\| pipes \\\\ in titles | yes | In progress | In progress | 3 | 3 | 1 | 2 | 3 |\n' +
          '| #14 | Hotfix | no | Not planned | Done | 2 | - | 2 | 0 | 2 |\n\n' +
          `${timeTasks}\n| #13 | bugfix | - | 83 |`,
      },
    ]);
    expect(await gitlab.listMilestones('group/app')).toEqual([
      {
        title: 'Sprint 4',
        state: 'closed',
        startDate: '2026-11-02',
        dueDate: '2026-11-16',
        description:
          `Started on 2026-11-02. Closed on 2026-11-16.\n\n${summaryHeader}\n\n${summaryColumns}\n` +
          '| #7 | Attached on the forge | no | Not planned | Abandoned | - | - | 0 | 0 | 0 |\n\n' +
          timeTasks,
      },
    ]);
    expect(await github.listMilestones('acme/web')).toEqual([]);
    expect(invalidate).toHaveBeenCalledWith(API);
    expect(invalidate).toHaveBeenCalledWith(APP);
    expect(await service.getActiveSprint()).toBeNull();

    const check = await service.checkConsistency(4);
    expect(check).toEqual({
      ok: true,
      sprint: 4,
      team: null,
      mismatches: [],
      repoWarnings: [],
    });
  });

  it('closes a task added to the sprint that the forge does not list in the milestone yet', async () => {
    const { service, github } = setup({
      api: [
        issue(13, 'Planned', ['sp:3', 'status:in-progress'], {
          comments: [started('in-progress', 3, 3)],
        }),
        { number: 20, title: 'Added late', body: BODY, labels: ['type:bugfix', 'sp:2'] },
      ],
      app: [],
    });
    const added = await service.addToActiveSprint(task(API, 20));
    expect(added.ok).toBe(true);
    // The forge lists a milestone's issues a few seconds after they were attached (GitHub does).
    const listIssuesByMilestone = github.listIssuesByMilestone.bind(github);
    vi.spyOn(github, 'listIssuesByMilestone').mockImplementation(async (path, title) =>
      (await listIssuesByMilestone(path, title)).filter((item) => item.number !== 20),
    );

    const prepared = await service.prepareClosing();
    if (!prepared.ok) throw new Error(prepared.message);
    expect(prepared.tasks.map((item) => [item.ref.number, item.statusAtStart])).toEqual([
      [13, 'in-progress'],
      [20, 'not-planned'],
    ]);
    const missing = await service.close({ entries: [entry(API, 13, 1, 2)] });
    if (missing.ok || missing.code !== 'invalid-entries') {
      throw new Error('The closing should require an entry for #20.');
    }
    expect(
      missing.details.checks.map((check) => [
        check.ref.number,
        check.violations.map((violation) => violation.code),
      ]),
    ).toEqual([
      [13, []],
      [20, ['missing-entry']],
    ]);

    const result = await service.close({ entries: [entry(API, 13, 1, 2), entry(API, 20, 0, 2)] });
    expect(result).toMatchObject({
      ok: true,
      repos: [
        { repo: API, commented: [13, 20] },
        { repo: APP, commented: [] },
      ],
    });
    expect((await bodies(github, 'acme/api', 20)).at(-1)).toContain(
      '**KanbAI · Sprint 4 · closing**',
    );
    const [milestone] = await github.listMilestones('acme/api');
    expect(milestone?.description).toContain(
      '| #20 | Added late | no | Not planned | To do | 2 | - | 0 | 2 | 2 |',
    );
  });

  it('writes canonical numbers: 0.1 + 0.2 is written 0.3', async () => {
    const { service, github } = setup({
      api: [
        issue(1, 'Small', ['sp:0.3', 'status:in-progress'], {
          comments: [started('in-progress', 0.3, 0.3)],
        }),
      ],
      app: [],
    });
    const result = await service.close({ entries: [entry(API, 1, 0.1, 0.2)] });
    expect(result.ok).toBe(true);
    expect((await bodies(github, 'acme/api', 1))[1]).toContain(
      '| In progress | In progress | 0.3 | 0.3 | 0.1 | 0.2 | 0.3 |',
    );
  });

  it('refuses invalid, missing, duplicate and unknown entries, writing nothing', async () => {
    const { service, github, gitlab } = setup();

    const result = await service.close({
      entries: [
        entry(API, 12, 5, 0),
        entry(API, 12, 5, 0),
        entry(API, 13, 1, 5),
        entry(WEB, 1, 1, 0),
        entry(APP, 7, 1, 2),
      ],
    });

    if (result.ok || result.code !== 'invalid-entries') throw new Error('Expected a refusal');
    expect(
      result.details.checks
        .filter((check) => check.violations.length > 0)
        .map((check) => [
          `${check.ref.repo.path}#${String(check.ref.number)}`,
          check.violations.map((violation) => violation.code),
        ]),
    ).toEqual([
      ['acme/api#12', ['duplicate']],
      ['acme/web#1', ['not-in-sprint']],
      ['acme/api#13', ['comment-required']],
      ['acme/api#14', ['missing-entry']],
      ['group/app#7', ['done-must-be-zero', 'remaining-must-be-zero']],
    ]);
    expect(await bodies(github, 'acme/api', 12)).toHaveLength(1);
    expect((await github.listMilestones('acme/api'))[0]?.state).toBe('open');
    expect((await gitlab.listMilestones('group/app'))[0]?.state).toBe('open');
  });

  it('validates against the forge, not the preparation: a task closed since needs Remaining 0', async () => {
    const { service, github } = setup();
    await service.prepareClosing();
    await github.editAsUser('acme/api', 13, 'bob', { state: 'closed' });

    const result = await service.close({ entries: VALID_ENTRIES });

    if (result.ok || result.code !== 'invalid-entries') throw new Error('Expected a refusal');
    expect(
      result.details.checks.find((check) => check.ref.number === 13)?.violations.map((v) => v.code),
    ).toEqual(['remaining-must-be-zero']);
  });

  it('refuses entries made for another sprint', async () => {
    const { service } = setup();
    expect(await service.close({ sprint: 3, entries: VALID_ENTRIES })).toMatchObject({
      ok: false,
      code: 'sprint-mismatch',
      details: { requested: 3, active: 4 },
    });
  });

  it('reports a partial closing and finishes on a second call without posting twice', async () => {
    const { service, github, gitlab } = setup();
    const failure = new ForgeError('GitLab is down', {
      forge: 'gitlab',
      host: 'gitlab.com',
      status: 503,
    });
    vi.spyOn(gitlab, 'updateMilestone').mockRejectedValueOnce(failure);

    const error = await service
      .close({ entries: VALID_ENTRIES })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(SprintCloseIncompleteError);
    const incomplete = error as SprintCloseIncompleteError;
    expect(incomplete.sprint).toBe(4);
    expect(incomplete.status).toBe(503);
    expect(incomplete.progress).toEqual([
      {
        repo: API,
        commented: [12, 13, 14],
        reestimated: [13],
        partlyReestimated: [],
        carriedOver: [13],
        milestoneClosed: true,
        complete: true,
      },
      {
        repo: APP,
        commented: [7],
        reestimated: [],
        partlyReestimated: [],
        carriedOver: [],
        milestoneClosed: false,
        complete: false,
      },
    ]);
    expect(incomplete.message).toContain('Close again to finish');
    expect((await service.getActiveSprint())?.state).toBe('mixed');

    // The tasks already commented keep their comment: their entries are not needed any more.
    const prepared = await service.prepareClosing();
    if (!prepared.ok) throw new Error(prepared.message);
    expect(prepared.tasks.map((item) => item.closing !== null)).toEqual([true, true, true, true]);

    const retry = await service.close({ entries: [] });
    expect(retry).toEqual({
      ok: true,
      sprint: 4,
      closedOn: '2026-11-16',
      repos: [
        // The estimate of #13 was already carried over: nothing to write again.
        {
          repo: API,
          commented: [],
          reestimated: [],
          partlyReestimated: [],
          carriedOver: [],
          milestoneClosed: true,
          complete: true,
        },
        {
          repo: APP,
          commented: [],
          reestimated: [],
          partlyReestimated: [],
          carriedOver: [],
          milestoneClosed: true,
          complete: true,
        },
      ],
    });
    expect(await bodies(gitlab, 'group/app', 7)).toHaveLength(1);
    expect(await bodies(github, 'acme/api', 12)).toHaveLength(2);
    expect((await gitlab.listMilestones('group/app'))[0]).toMatchObject({
      state: 'closed',
      dueDate: '2026-11-16',
    });
    expect(await service.checkConsistency(4)).toMatchObject({ ok: true, mismatches: [] });
  });

  it('keeps the closing date of the milestones already closed when finished on a later day', async () => {
    const { service, github, gitlab } = setup();
    vi.spyOn(gitlab, 'updateMilestone').mockRejectedValueOnce(new Error('boom'));
    await service.close({ entries: VALID_ENTRIES }).catch(() => undefined);
    github.advance(2 * 24 * 3600 * 1000);

    const retry = await service.close({ entries: [] });

    expect(retry).toMatchObject({ ok: true, closedOn: '2026-11-16' });
    expect((await gitlab.listMilestones('group/app'))[0]?.dueDate).toBe('2026-11-16');
  });

  it('finishes a closing that failed between two comments of one repository, ignoring entries resent for commented tasks', async () => {
    const { service, github, gitlab } = setup();
    const createComment = github.createComment.bind(github);
    vi.spyOn(github, 'createComment')
      .mockImplementationOnce(createComment)
      .mockRejectedValueOnce(new Error('timeout'));

    const error = await service
      .close({ entries: VALID_ENTRIES })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(SprintCloseIncompleteError);
    expect((error as SprintCloseIncompleteError).progress).toEqual([
      {
        repo: API,
        commented: [12],
        reestimated: [],
        partlyReestimated: [],
        carriedOver: [],
        milestoneClosed: false,
        complete: false,
      },
      {
        repo: APP,
        commented: [],
        reestimated: [],
        partlyReestimated: [],
        carriedOver: [],
        milestoneClosed: false,
        complete: false,
      },
    ]);

    // Entry for #12 changed on purpose: its comment is already posted and stays as it is.
    const retry = await service.close({
      entries: [entry(API, 12, 4, 0, 'Changed my mind'), ...VALID_ENTRIES.slice(1)],
    });

    expect(retry).toMatchObject({
      ok: true,
      repos: [
        { repo: API, commented: [13, 14] },
        { repo: APP, commented: [7] },
      ],
    });
    for (const number of [12, 13, 14]) {
      const closings = (await bodies(github, 'acme/api', number)).filter((body) =>
        body.includes('· closing**'),
      );
      expect(closings).toHaveLength(1);
    }
    expect((await bodies(github, 'acme/api', 12))[1]).toContain(
      '| To do | Done | 5 | 3 | 5 | 0 | 5 |',
    );
    expect(await bodies(gitlab, 'group/app', 7)).toHaveLength(1);
    expect(await service.checkConsistency(4)).toMatchObject({ ok: true, mismatches: [] });
  });

  it('posts a new closing comment when the one of an interrupted closing cannot be read', async () => {
    const { service, github } = setup();
    const createComment = github.createComment.bind(github);
    vi.spyOn(github, 'createComment')
      .mockImplementationOnce(createComment)
      .mockRejectedValueOnce(new Error('timeout'));
    await service.close({ entries: VALID_ENTRIES }).catch(() => undefined);
    const closing = (await github.listComments('acme/api', 12))[1];
    if (closing === undefined) throw new Error('No closing comment');
    await github.editCommentAsUser(
      'acme/api',
      closing.id,
      closing.body.replace('| 5 | 0 | 5 |', '|'),
    );

    const prepared = await service.prepareClosing();
    if (!prepared.ok) throw new Error(prepared.message);
    expect(prepared.tasks[0]).toMatchObject({
      corruptedRecords: false,
      closing: null,
      planned: true,
    });
    expect(await service.close({ entries: VALID_ENTRIES })).toMatchObject({ ok: true });
    expect((await bodies(github, 'acme/api', 12))[2]).toContain(
      '| To do | Done | 5 | 3 | 5 | 0 | 5 |',
    );
  });

  it('refuses a task whose start comment cannot be read, unless the user accepts to close anyway', async () => {
    const { service, github } = setup();
    const [start] = await github.listComments('acme/api', 13);
    if (start === undefined) throw new Error('No start comment');
    await github.editCommentAsUser(
      'acme/api',
      start.id,
      start.body.replace('| 3 | 3 |', '| three |'),
    );

    const prepared = await service.prepareClosing();
    if (!prepared.ok) throw new Error(prepared.message);
    expect(prepared.tasks.find((item) => item.ref.number === 13)).toMatchObject({
      corruptedRecords: true,
      planned: false,
      statusAtStart: 'not-planned',
    });

    const entries = [
      ...VALID_ENTRIES.filter((item) => item.ref.number !== 13),
      entry(API, 13, 1, 2),
    ];
    const refused = await service.close({ entries });
    if (refused.ok || refused.code !== 'invalid-entries') throw new Error('Expected a refusal');
    expect(
      refused.details.checks
        .filter((check) => check.violations.length > 0)
        .map((check) => [check.ref.number, check.violations.map((violation) => violation.code)]),
    ).toEqual([[13, ['corrupted-records']]]);
    expect(await bodies(github, 'acme/api', 12)).toHaveLength(1);

    const result = await service.close({ entries, acceptCorruptedRecords: true });
    expect(result.ok).toBe(true);
    expect((await bodies(github, 'acme/api', 13))[1]).toContain(
      '| Not planned | In progress | 3 | - | 1 | 2 | 3 |',
    );
  });

  it('closes as Not planned a task with a start comment and an unreadable added comment', async () => {
    const { service, github } = setup();
    const added = await github.createComment(
      'acme/api',
      13,
      formatAddedComment({ sprint: 4, statusAtEntry: 'todo', estimatedSp: 3 }),
    );
    await github.editCommentAsUser('acme/api', added.id, added.body.replace('| 3 |', '| three |'));

    const prepared = await service.prepareClosing();
    if (!prepared.ok) throw new Error(prepared.message);
    expect(prepared.tasks.find((item) => item.ref.number === 13)).toMatchObject({
      corruptedRecords: true,
      planned: false,
      statusAtStart: 'not-planned',
      plannedSp: null,
    });

    const result = await service.close({ entries: VALID_ENTRIES, acceptCorruptedRecords: true });
    expect(result.ok).toBe(true);
    expect((await bodies(github, 'acme/api', 13))[2]).toContain('| Not planned | In progress |');
  });

  it('throws the forge error as is when nothing was written', async () => {
    const { service, github } = setup();
    const failure = new Error('network down');
    vi.spyOn(github, 'createComment').mockRejectedValueOnce(failure);
    await expect(service.close({ entries: VALID_ENTRIES })).rejects.toBe(failure);
  });
});

describe('checkConsistency', () => {
  async function closedSprint() {
    const context = setup();
    const result = await context.service.close({ entries: VALID_ENTRIES });
    if (!result.ok) throw new Error(result.message);
    const closingComment = async (forge: FakeForge, path: string, number: number) => {
      const comment = (await forge.listComments(path, number)).find((candidate) =>
        candidate.body.includes('· closing**'),
      );
      if (comment === undefined) throw new Error('No closing comment');
      return comment;
    };
    return { ...context, closingComment };
  }

  it('detects a closing comment whose values were edited', async () => {
    const { service, github, closingComment } = await closedSprint();
    const comment = await closingComment(github, 'acme/api', 13);
    await github.editCommentAsUser(
      'acme/api',
      comment.id,
      comment.body.replace('| 1 | 2 | 3 |', '| 2 | 2 | 4 |'),
    );

    const result = await service.checkConsistency(4);

    expect(result).toMatchObject({
      ok: true,
      mismatches: [
        {
          code: 'differing-values',
          task: task(API, 13),
          fields: ['doneSp', 'revisedTotal'],
        },
      ],
    });
  });

  it('detects a closing comment edited until it cannot be read, and a deleted one', async () => {
    const { service, github, gitlab, closingComment } = await closedSprint();
    const edited = await closingComment(github, 'acme/api', 12);
    await github.editCommentAsUser(
      'acme/api',
      edited.id,
      edited.body.replace('| 5 | 0 | 5 |', '| five |'),
    );
    const deleted = await closingComment(gitlab, 'group/app', 7);
    await gitlab.deleteCommentAsUser('group/app', deleted.id);

    const result = await service.checkConsistency(4);

    if (!result.ok) throw new Error(result.message);
    expect(
      result.mismatches.map((mismatch) => [
        mismatch.code,
        'task' in mismatch ? mismatch.task : null,
      ]),
    ).toEqual([
      ['corrupted-comment', task(API, 12)],
      ['missing-comment', task(APP, 7)],
    ]);
  });

  it('detects a summary row that was removed and a summary that was deleted', async () => {
    const { service, github, gitlab } = await closedSprint();
    const [api] = await github.listMilestones('acme/api');
    await github.updateMilestone('acme/api', 'Sprint 4', {
      description: (api?.description ?? '').replace(/\n\| #14 [^\n]*/, ''),
    });
    await gitlab.updateMilestone('group/app', 'Sprint 4', {
      description: 'Started on 2026-11-02. Closed on 2026-11-16.',
    });

    const result = await service.checkConsistency(4);

    if (!result.ok) throw new Error(result.message);
    expect(result.mismatches.map((mismatch) => mismatch.code)).toEqual([
      'missing-row',
      'missing-summary',
    ]);
  });

  it('detects a summary that was edited to be unreadable', async () => {
    const { service, github } = await closedSprint();
    await github.updateMilestone('acme/api', 'Sprint 4', {
      description:
        'Started on 2026-11-02. Closed on 2026-11-16.\n\n**KanbAI · Sprint 4 · summary** (generated by KanbAI, do not edit)\n\nedited by hand',
    });

    const result = await service.checkConsistency(4);

    if (!result.ok) throw new Error(result.message);
    expect(result.mismatches).toContainEqual({
      code: 'corrupted-summary',
      repo: API,
      message:
        'The summary in the Sprint 4 milestone of github.com/acme/api was edited and cannot be read.',
    });
  });

  it('reports a repository whose comments cannot be read and still checks the others', async () => {
    const { service, github, gitlab, closingComment } = await closedSprint();
    const deleted = await closingComment(gitlab, 'group/app', 7);
    await gitlab.deleteCommentAsUser('group/app', deleted.id);
    vi.spyOn(github, 'listComments').mockRejectedValue(new Error('rate limited'));

    const result = await service.checkConsistency(4);

    if (!result.ok) throw new Error(result.message);
    expect(result.repoWarnings).toMatchObject([{ repo: API, code: 'unreachable' }]);
    expect(result.mismatches.map((mismatch) => mismatch.code)).toEqual(['missing-comment']);
  });

  it('ignores an active sprint that has no summary yet, and refuses an unknown sprint', async () => {
    const { service } = setup();
    expect(await service.checkConsistency(4)).toEqual({
      ok: true,
      sprint: 4,
      team: null,
      mismatches: [],
      repoWarnings: [],
    });
    expect(await service.checkConsistency(9)).toMatchObject({
      ok: false,
      code: 'sprint-not-found',
    });
  });
});

describe('estimate carried over', () => {
  it('finishes a carry-over whose label failed', async () => {
    const { github, service } = setup();
    vi.spyOn(github, 'addLabels').mockRejectedValueOnce(new Error('timeout'));

    await expect(service.close({ sprint: 4, entries: VALID_ENTRIES })).rejects.toBeInstanceOf(
      SprintCloseIncompleteError,
    );
    expect((await github.getIssue('acme/api', 13)).labels).not.toContain('sp:2');

    github.advance(60_000);
    // The tasks after #13 still need their entries; the ones already commented ignore theirs.
    expect(await service.close({ entries: VALID_ENTRIES })).toMatchObject({ ok: true });
    expect((await github.getIssue('acme/api', 13)).labels).toContain('sp:2');
    const carried = (await bodies(github, 'acme/api', 13)).filter((body) =>
      body.includes('Estimate carried over'),
    );
    expect(carried).toHaveLength(1);
  });

  it('reports a resumed closing that only carried an estimate over before failing', async () => {
    const { github, service } = setup();
    const createComment = github.createComment.bind(github);
    // The closing comments of #12 and #13 are posted, the carry-over comment of #13 is not.
    vi.spyOn(github, 'createComment')
      .mockImplementationOnce(createComment)
      .mockImplementationOnce(createComment)
      .mockRejectedValueOnce(new Error('timeout'));
    await expect(service.close({ entries: VALID_ENTRIES })).rejects.toBeInstanceOf(
      SprintCloseIncompleteError,
    );

    // The resumed closing posts the carry-over comment of #13, then its label fails.
    vi.spyOn(github, 'addLabels').mockRejectedValueOnce(new Error('timeout'));
    const error = await service
      .close({ entries: VALID_ENTRIES })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(SprintCloseIncompleteError);
    const incomplete = error as SprintCloseIncompleteError;
    expect(incomplete.progress[0]).toMatchObject({
      repo: API,
      commented: [],
      reestimated: [],
      partlyReestimated: [13],
    });
    expect(incomplete.message).toContain('1 partly re-estimated');
    expect(incomplete.message).not.toContain('Done so far: nothing');
    const carried = (await bodies(github, 'acme/api', 13)).filter((body) =>
      body.includes('Estimate carried over'),
    );
    expect(carried).toHaveLength(1);
    expect(await service.close({ entries: VALID_ENTRIES })).toMatchObject({ ok: true });
    expect((await github.getIssue('acme/api', 13)).labels).toContain('sp:2');
  });

  it('reports a resumed closing that only wrote a missing estimate label before failing', async () => {
    const { github, service } = setup();
    // The first call posts the carry-over comment of #13 and removes sp:3, then sp:2 fails.
    vi.spyOn(github, 'addLabels').mockRejectedValueOnce(new Error('timeout'));
    await expect(service.close({ entries: VALID_ENTRIES })).rejects.toBeInstanceOf(
      SprintCloseIncompleteError,
    );

    // The resumed closing only adds sp:2 to #13, then the closing comment of #14 fails.
    vi.spyOn(github, 'createComment').mockRejectedValueOnce(new Error('timeout'));
    const error = await service
      .close({ entries: VALID_ENTRIES })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(SprintCloseIncompleteError);
    const incomplete = error as SprintCloseIncompleteError;
    expect(incomplete.progress[0]).toMatchObject({
      repo: API,
      commented: [],
      reestimated: [13],
      partlyReestimated: [],
    });
    expect(incomplete.message).toContain('1 re-estimated');
    expect((await github.getIssue('acme/api', 13)).labels).toContain('sp:2');
  });

  it('leaves an estimate changed by hand alone when a closing is resumed', async () => {
    const { github, gitlab, service } = setup();
    vi.spyOn(gitlab, 'updateMilestone').mockRejectedValueOnce(new Error('GitLab is down'));
    await service.close({ sprint: 4, entries: VALID_ENTRIES }).catch(() => undefined);
    expect((await github.getIssue('acme/api', 13)).labels).toContain('sp:2');

    github.advance(60_000);
    await github.editAsUser('acme/api', 13, 'bob', {
      removeLabels: ['sp:2'],
      addLabels: ['sp:8'],
    });
    github.advance(60_000);
    expect(await service.close({ entries: [] })).toMatchObject({ ok: true });

    const labels = (await github.getIssue('acme/api', 13)).labels;
    expect(labels.filter((label) => label.startsWith('sp:'))).toEqual(['sp:8']);
    const carried = (await bodies(github, 'acme/api', 13)).filter((body) =>
      body.includes('Estimate carried over'),
    );
    expect(carried).toHaveLength(1);
  });

  it('re-estimates a task by two closings in a row', async () => {
    const { github, service } = setup();

    await service.close({ sprint: 4, entries: VALID_ENTRIES });
    expect((await github.getIssue('acme/api', 13)).labels).toContain('sp:2');

    // Sprint 5: the task rolls over again.
    github.advance(24 * 3600_000);
    const started = await service.start({
      selections: [{ ref: task(API, 13), plannedSp: 2 }],
      confirmations: ['capacity-deviation'],
    });
    if (!started.ok) throw new Error(started.message);
    github.advance(3600_000);
    const closed = await service.close({ sprint: 5, entries: [entry(API, 13, 1, 1)] });
    expect(closed).toMatchObject({ ok: true });

    expect((await github.getIssue('acme/api', 13)).labels).toContain('sp:1');
    const carried = (await bodies(github, 'acme/api', 13)).filter((body) =>
      body.includes('Estimate carried over'),
    );
    expect(carried).toHaveLength(2);
  });
});

describe('time tracking', () => {
  /** `2026-11-<day>T<hour>:00Z`. 2026-11-02 is a Monday; the service reads working hours in UTC. */
  const at = (day: number, hour: number): string =>
    new Date(Date.UTC(2026, 10, day, hour)).toISOString();
  const event = (label: string, action: 'added' | 'removed', actor: string, createdAt: string) => ({
    label,
    action,
    actor,
    createdAt,
  });

  /** A Done task of `type`, In progress from `from` to `to`, with extra label events. */
  const worked = (
    number: number,
    assignee: string | null,
    type: string,
    from: string,
    to: string,
    extra: { label: string; from: string; to: string }[] = [],
  ): FakeIssueSeed =>
    issue(number, `Task ${String(number)}`, [], {
      state: 'closed',
      labels: [`type:${type}`, 'sp:1'],
      assignees: assignee === null ? [] : [assignee],
      comments: [started('todo', 1, 1)],
      labelEvents: [
        event(`type:${type}`, 'added', 'carol', START),
        event('sp:1', 'added', 'carol', START),
        event('status:in-progress', 'added', 'dev', from),
        ...extra.flatMap((pause) => [
          event(pause.label, 'added', 'dev', pause.from),
          event(pause.label, 'removed', 'dev', pause.to),
        ]),
        event('status:in-progress', 'removed', 'dev', to),
      ],
      stateEvents: [{ action: 'closed', actor: 'dev', createdAt: to }],
    });

  const example = () =>
    setup({
      api: [
        // Monday 09:00 to Tuesday 11:00: 8 h + 2 h, the night does not count.
        worked(1, 'robert', 'feature', at(2, 9), at(3, 11)),
        // Friday 15:00 to Monday 10:00: 2 h + 1 h, the weekend does not count.
        worked(2, 'benoit', 'feature', at(6, 15), at(9, 10)),
        // Never started.
        issue(5, 'Not started', ['sp:1'], { comments: [started('todo', 1, 1)] }),
      ],
      app: [
        // 4 h, blocked for 1 h.
        worked(3, 'robert', 'bugfix', at(2, 13), at(2, 17), [
          { label: 'blocked', from: at(2, 14), to: at(2, 15) },
        ]),
        // 3 h, paused for 1 h.
        worked(4, null, 'feature', at(3, 9), at(3, 12), [
          { label: 'paused', from: at(3, 10), to: at(3, 11) },
        ]),
      ],
    });
  const done = (repo: RepoRef, number: number) => entry(repo, number, 1, 0);
  const ENTRIES = [done(API, 1), done(API, 2), entry(API, 5, 0, 1), done(APP, 3), done(APP, 4)];

  it('prepares the working hours tracked on every task of the sprint', async () => {
    const { service } = example();

    const prepared = await service.prepareClosing();

    if (!prepared.ok) throw new Error(prepared.message);
    expect(
      prepared.time.tasks.map((task) => [task.ref.number, task.assignee, task.trackedHours]),
    ).toEqual([
      [1, 'robert', 10],
      [2, 'benoit', 3],
      [5, null, 0],
      [3, 'robert', 3],
      [4, null, 2],
    ]);
  });

  it('refuses hours that are negative, for a task outside the sprint, or given twice', async () => {
    const { service } = example();

    const result = await service.validateClosing({
      entries: ENTRIES,
      hours: [
        { ref: task(API, 99), hours: 3 },
        { ref: task(API, 1), hours: -1 },
        { ref: task(APP, 3), hours: 2 },
        { ref: task(APP, 3), hours: 2 },
      ],
    });

    if (!result.ok) throw new Error(result.message);
    expect(result.canClose).toBe(false);
    expect(
      result.hoursChecks.map((check) => check.violations.map((violation) => violation.code)),
    ).toEqual([['hours-not-in-sprint'], ['hours-invalid'], [], ['hours-duplicate']]);
    expect(
      await service.close({ entries: ENTRIES, hours: [{ ref: task(API, 1), hours: -1 }] }),
    ).toMatchObject({ ok: false, code: 'invalid-hours' });
  });

  it('writes the hours of each task, as corrected, in the milestones', async () => {
    const { service, github } = example();

    // A pause forgotten on #1, and #5 worked on without being started.
    const closed = await service.close({
      entries: ENTRIES,
      hours: [
        { ref: task(API, 1), hours: 6.5 },
        { ref: task(API, 5), hours: 1.25 },
      ],
    });
    expect(closed).toMatchObject({ ok: true });

    const [api] = await github.listMilestones('acme/api');
    expect(api?.description).toContain(
      [
        '**KanbAI · Sprint 4 · time** (generated by KanbAI, do not edit)',
        '',
        '| Issue | Type | Assignee | Hours |',
        '|---|---|---|---|',
        '| #1 | feature | robert | 6.5 |',
        '| #2 | feature | benoit | 3 |',
        '| #5 | bugfix | - | 1.25 |',
      ].join('\n'),
    );
    expect(api?.description).not.toContain('Effective');

    const report = await service.timeReport(4);
    if (!report.ok) throw new Error(report.message);
    expect(report).toMatchObject({ source: 'closing', state: 'closed', warnings: [] });
    expect(report.users).toEqual([
      { login: 'robert', trackedHours: 9.5 },
      { login: 'benoit', trackedHours: 3 },
      { login: null, trackedHours: 3.25 },
    ]);
    expect(report.groups).toEqual([
      { repo: API, type: 'bugfix', trackedHours: 1.25 },
      { repo: API, type: 'feature', trackedHours: 9.5 },
      { repo: APP, type: 'bugfix', trackedHours: 3 },
      { repo: APP, type: 'feature', trackedHours: 2 },
    ]);
    expect(report.tasks.map((item) => [item.ref.number, item.assignee, item.type])).toEqual([
      [1, 'robert', 'feature'],
      [2, 'benoit', 'feature'],
      [5, null, 'bugfix'],
      [3, 'robert', 'bugfix'],
      [4, null, 'feature'],
    ]);
  });

  it('keeps task hours already confirmed when a partial closing is retried', async () => {
    const { service, gitlab } = example();
    vi.spyOn(gitlab, 'updateMilestone').mockRejectedValueOnce(new Error('GitLab is down'));

    await expect(
      service.close({
        entries: ENTRIES,
        hours: [
          { ref: task(API, 1), hours: 6.5 },
          { ref: task(API, 2), hours: 0 },
        ],
      }),
    ).rejects.toBeInstanceOf(SprintCloseIncompleteError);

    const prepared = await service.prepareClosing();
    if (!prepared.ok) throw new Error(prepared.message);
    expect(prepared.time.tasks.slice(0, 2).map((item) => item.trackedHours)).toEqual([6.5, 0]);

    expect(await service.close({ entries: [] })).toMatchObject({ ok: true });
    const report = await service.timeReport(4);
    if (!report.ok) throw new Error(report.message);
    expect(report.tasks.filter((item) => item.ref.repo.path === API.path)).toMatchObject([
      { ref: task(API, 1), trackedHours: 6.5 },
    ]);
  });

  it('writes the type read on the forge when a partial closing is retried', async () => {
    const { service, github, gitlab } = example();
    vi.spyOn(gitlab, 'updateMilestone').mockRejectedValueOnce(new Error('GitLab is down'));
    await expect(service.close({ entries: ENTRIES })).rejects.toBeInstanceOf(
      SprintCloseIncompleteError,
    );

    await github.removeLabels('acme/api', 1, ['type:feature']);
    await github.addLabels('acme/api', 1, ['type:bugfix']);
    expect(await service.close({ entries: [] })).toMatchObject({ ok: true });

    const [api] = await github.listMilestones('acme/api');
    expect(api?.description).toContain('| #1 | bugfix | robert |');
    const report = await service.timeReport(4);
    if (!report.ok) throw new Error(report.message);
    expect(
      report.tasks.find((item) => item.ref.number === 1 && item.ref.repo.path === API.path),
    ).toMatchObject({ type: 'bugfix' });
  });

  it('keeps an explicit zero when the closing comment saves before its milestone', async () => {
    const { service, github } = example();
    vi.spyOn(github, 'updateMilestone').mockRejectedValueOnce(new Error('Milestone unavailable'));

    await expect(
      service.close({ entries: ENTRIES, hours: [{ ref: task(API, 2), hours: 0 }] }),
    ).rejects.toBeInstanceOf(SprintCloseIncompleteError);

    const prepared = await service.prepareClosing();
    if (!prepared.ok) throw new Error(prepared.message);
    expect(prepared.time.tasks.find((item) => item.ref.number === 2)?.trackedHours).toBe(0);
    expect(await service.close({ entries: ENTRIES })).toMatchObject({ ok: true });
    const report = await service.timeReport(4);
    if (!report.ok) throw new Error(report.message);
    expect(report.tasks.some((item) => item.ref.number === 2)).toBe(false);
  });

  it('refuses hours that cannot be written before posting any closing comments', async () => {
    const { service, github } = example();
    const request = { entries: ENTRIES, hours: [{ ref: task(API, 1), hours: 1e22 }] };
    const posted = vi.spyOn(github, 'createComment');
    expect(await service.validateClosing(request)).toMatchObject({
      ok: true,
      canClose: false,
      hoursChecks: [{ violations: [{ code: 'hours-invalid' }] }],
    });
    expect(await service.close(request)).toMatchObject({ ok: false, code: 'invalid-hours' });
    expect(posted).not.toHaveBeenCalled();
  });

  it('falls back to the milestone date for a sprint without entry comments', async () => {
    const { service } = setup({
      api: [
        {
          ...worked(1, 'robert', 'feature', '2026-10-30T09:00:00.000Z', at(2, 12)),
          comments: [],
        },
      ],
      app: [],
    });

    const report = await service.timeReport(4);
    expect(report).toMatchObject({ ok: true, tasks: [{ trackedHours: 3 }] });
    expect(await service.prepareClosing()).toMatchObject({
      ok: true,
      time: { tasks: [{ trackedHours: 3 }] },
    });
  });

  it('keeps a forge-created sprint start unknown when one repository closes before a retry', async () => {
    const { service, github, gitlab } = setup({
      unknownStart: true,
      api: [
        {
          ...worked(1, 'alice', 'feature', at(16, 9), at(16, 10)),
          title: 'Release notes. Started on 2026-11-16.',
          comments: [],
        },
      ],
      app: [{ ...worked(2, 'bob', 'feature', at(13, 9), at(16, 12)), comments: [] }],
    });
    const entries = [done(API, 1), done(APP, 2)];
    vi.spyOn(gitlab, 'createComment').mockRejectedValueOnce(new Error('GitLab unavailable'));
    await expect(service.close({ entries })).rejects.toBeInstanceOf(SprintCloseIncompleteError);
    const [closed] = await github.listMilestones(API.path);
    expect(closed?.description).toMatch(/^Closed on 2026-11-16\./);

    expect(await service.prepareClosing()).toMatchObject({
      ok: true,
      startedOn: null,
      time: { tasks: [{ trackedHours: 1 }, { trackedHours: 11 }] },
    });
    expect(await service.close({ entries })).toMatchObject({ ok: true });
    expect(await service.timeReport(4)).toMatchObject({
      ok: true,
      source: 'closing',
      tasks: [{ trackedHours: 1 }, { trackedHours: 11 }],
    });
  });

  it('warns about milestones closed without time', async () => {
    const { service, gitlab } = example();
    await service.close({ entries: ENTRIES });
    await gitlab.updateMilestone('group/app', 'Sprint 4', {
      description: 'Started on 2026-11-02. Closed on 2026-11-16.',
    });

    const report = await service.timeReport(4);

    if (!report.ok) throw new Error(report.message);
    expect(report.warnings.map((warning) => warning.code)).toEqual(['missing-time']);
    expect(report.groups).toEqual([{ repo: API, type: 'feature', trackedHours: 13 }]);
  });

  it('computes the time of the active sprint up to now', async () => {
    const { service, github } = setup({
      api: [
        issue(1, 'Running', ['sp:1', 'status:in-progress'], {
          assignees: ['robert'],
          comments: [started('in-progress', 1, 1)],
        }),
      ],
      app: [],
    });
    github.advance(3_600_000);

    const report = await service.timeReport(4);

    if (!report.ok) throw new Error(report.message);
    // From Monday 2 09:00 to Monday 16 13:00: two weeks of 40 h, then 4 h.
    expect(report).toMatchObject({
      source: 'live',
      state: 'active',
      users: [{ login: 'robert', trackedHours: 84 }],
      groups: [{ repo: API, type: 'bugfix', trackedHours: 84 }],
    });
    expect(await service.timeReport(9)).toMatchObject({ ok: false, code: 'sprint-not-found' });
  });

  it('counts in a sprint only the time after the closing of the previous one', async () => {
    const { service } = setup({
      api: [
        issue(1, 'Carried over', ['sp:1', 'status:in-progress'], {
          assignees: ['robert'],
          comments: [
            {
              author: 'me',
              createdAt: at(2, 14),
              body: '**KanbAI · Sprint 3 · closing** (generated by KanbAI, do not edit)\n\n| Status at start | Status at end | Estimated SP at start | Planned SP | Done SP | Remaining SP | Revised total |\n|---|---|---|---|---|---|---|\n| To do | In progress | 2 | 2 | 1 | 1 | 2 |',
            },
            started('in-progress', 1, 1),
          ],
          labelEvents: [event('status:in-progress', 'added', 'robert', '2026-10-26T09:00:00.000Z')],
        }),
      ],
      app: [],
    });

    const prepared = await service.prepareClosing();

    if (!prepared.ok) throw new Error(prepared.message);
    // From the previous closing (Monday 2 14:00) to NOW (Monday 16 12:00): 3 + 72 + 3 hours.
    expect(prepared.time.tasks.map((item) => item.trackedHours)).toEqual([78]);
  });
});

describe('close and the next sprint label', () => {
  it('closes the sprint without queueing when GitHub has the label under another case', async () => {
    const { service, github } = setup();
    await github.createLabel('acme/api', {
      name: 'Next-Sprint',
      color: '#000000',
      description: '',
    });

    // Warned before closing.
    const prepared = await service.prepareClosing();
    expect(prepared.ok && prepared.warnings).toEqual([
      expect.objectContaining({
        code: 'next-sprint-label-conflict',
        repo: API,
        label: 'next-sprint',
        existing: 'Next-Sprint',
      }),
    ]);

    const result = await service.close({ sprint: 4, entries: VALID_ENTRIES });

    expect(result).toMatchObject({
      ok: true,
      repos: [{ repo: API, carriedOver: [], milestoneClosed: true, complete: true }, { repo: APP }],
    });
    expect((await github.getIssue('acme/api', 13)).labels).not.toContain('next-sprint');
  });
});

describe('close with a team', () => {
  it('queues the unfinished tasks for the next sprint of the team', async () => {
    const teamRules = `${RULES_YAML}teams: [api, web]\n`;
    const github = createFakeForge(
      {
        repos: [
          {
            path: 'acme/api',
            files: { '.kanbai.yaml': teamRules },
            issues: [
              {
                number: 1,
                title: 'Unfinished',
                body: BODY,
                labels: ['type:bugfix', 'sp:3', 'team:api'],
                createdAt: START,
                milestone: 'Sprint 4 · api',
                comments: [
                  {
                    author: 'me',
                    createdAt: START,
                    body: formatStartComment({
                      sprint: 4,
                      team: 'api',
                      statusAtStart: 'todo',
                      estimatedSp: 3,
                      plannedSp: 3,
                    }),
                  },
                ],
              },
            ],
            milestones: [{ ...SPRINT, title: 'Sprint 4 · api' }],
          },
        ],
      },
      { now: NOW },
    );
    const config = memoryStore({ ...emptyUserConfig(), repos: [API], team: 'api' });
    const forgeProvider = () => github;
    const repositories = createRepositoryService({
      config,
      forgeProvider,
      provisionLabels: () => Promise.resolve({ created: [], caseConflicts: [] }),
    });
    const taskReads = createTaskReadService({ config, forgeProvider, repositories });
    const service = createSprintService({
      config,
      repositories,
      forgeProvider,
      taskReads,
      now: () => github.now(),
      timeZone: 'UTC',
    });

    const result = await service.close({ sprint: 4, entries: [entry(API, 1, 0, 3)] });

    expect(result).toMatchObject({ ok: true, repos: [{ carriedOver: [1] }] });
    const labels = (await github.getIssue('acme/api', 1)).labels;
    expect(labels).toContain('next-sprint:api');
    expect(labels).not.toContain('next-sprint');
  });
});
