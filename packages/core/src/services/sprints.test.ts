import { describe, expect, it, vi } from 'vitest';
import { emptyUserConfig, type UserConfig, type UserConfigStore } from '../config/user-config.js';
import { formatIssueBody } from '../domain/issue-body.js';
import type { RepoRef, TaskRef } from '../domain/types.js';
import { ForgeError, ForgeNotFoundError, ForgePermissionError } from '../forge/errors.js';
import { createFakeForge, type FakeForge } from '../forge/fake-forge.js';
import type { FakeIssueSeed, FakeMilestoneSeed, FakeRepoSeed } from '../forge/fake-forge-seed.js';
import { createRepositoryService } from './repositories.js';
import { SprintStartIncompleteError, type SprintSelection } from './sprint-start.js';
import { SprintAddAfterCreateError, createSprintService } from './sprints.js';
import type { CapacityHistory } from './reports.js';
import { createTaskReadService } from './tasks-read.js';
import { createTaskWriteService } from './tasks-write.js';

const RULES_YAML = `version: 1
types:
  bugfix: { storyPoints: required }
  documentation: { storyPoints: optional }
`;

const API: RepoRef = { forge: 'github', host: 'github.com', path: 'acme/api' };
const WEB: RepoRef = { forge: 'github', host: 'github.com', path: 'acme/web' };
const DOCS: RepoRef = { forge: 'github', host: 'github.com', path: 'acme/docs' };
const APP: RepoRef = { forge: 'gitlab', host: 'gitlab.com', path: 'group/app' };

const START = '2026-11-02T09:00:00.000Z';
const NOW = '2026-11-16T12:00:00.000Z';
const BODY = formatIssueBody({ description: '', definitionOfDone: ['Done'] });

/** A Ready bugfix estimated at `sp`. */
function bugfix(
  number: number,
  sp: number | null,
  extra: Partial<FakeIssueSeed> = {},
): FakeIssueSeed {
  return {
    number,
    title: `Bugfix ${String(number)}`,
    body: BODY,
    author: 'carol',
    labels: ['type:bugfix', ...(sp === null ? [] : [`sp:${String(sp)}`])],
    createdAt: START,
    ...extra,
  };
}

/** A Ready documentation task (story points optional). */
function doc(number: number, sp: number | null): FakeIssueSeed {
  return {
    number,
    title: `Doc ${String(number)}`,
    body: BODY,
    author: 'carol',
    labels: ['type:documentation', ...(sp === null ? [] : [`sp:${String(sp)}`])],
    createdAt: START,
  };
}

function repo(
  path: string,
  issues: FakeIssueSeed[],
  milestones: FakeMilestoneSeed[] = [],
): FakeRepoSeed {
  return { path, files: { '.kanbai.yaml': RULES_YAML }, issues, milestones };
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

interface SetupOptions {
  readonly github?: FakeRepoSeed[];
  readonly gitlab?: FakeRepoSeed[];
  /** Capacity history injected instead of the forge's, as `[sprint, planned Done SP]`. */
  readonly capacity?: readonly (readonly [number, number])[];
  readonly repos?: RepoRef[];
  /** Team of the user. None when left out. */
  readonly team?: string;
}

function setup(options: SetupOptions = {}) {
  const github: FakeForge = createFakeForge(
    {
      repos: options.github ?? [
        repo('acme/api', [bugfix(1, 5), bugfix(2, 3), bugfix(3, null), doc(4, null)]),
        repo('acme/web', [bugfix(1, 2), doc(2, 1)]),
        repo('acme/docs', [doc(1, 1)]),
      ],
    },
    { now: NOW },
  );
  const gitlab: FakeForge = createFakeForge(
    {
      forge: 'gitlab',
      host: 'gitlab.com',
      repos: options.gitlab ?? [repo('group/app', [bugfix(1, 8)])],
    },
    { now: NOW },
  );
  const config = memoryStore({
    ...emptyUserConfig(),
    repos: options.repos ?? [API, WEB, DOCS, APP],
    ...(options.team === undefined ? {} : { team: options.team }),
  });
  const forgeProvider = (_forge: string, host: string) => (host === 'gitlab.com' ? gitlab : github);
  const repositories = createRepositoryService({
    config,
    forgeProvider,
    provisionLabels: () => Promise.resolve({ created: [], caseConflicts: [] }),
  });
  const taskReads = createTaskReadService({ config, forgeProvider, repositories });
  const invalidate = vi.spyOn(taskReads, 'invalidate');
  const historyOf = (entries: readonly (readonly [number, number])[]): CapacityHistory => ({
    sprints: entries.map(([sprint, plannedDoneSp]) => ({
      sprint,
      closedOn: null,
      plannedDoneSp,
      notPlannedDoneSp: 0,
    })),
    warnings: [],
  });
  let capacity = historyOf(options.capacity ?? []);
  const taskWrites = createTaskWriteService({ config, repositories, forgeProvider, taskReads });
  const service = createSprintService({
    config,
    repositories,
    forgeProvider,
    taskReads,
    taskWrites,
    capacity: { capacityHistory: () => Promise.resolve(capacity) },
    now: () => github.now(),
    timeZone: 'UTC',
  });
  return {
    github,
    gitlab,
    service,
    taskReads,
    invalidate,
    setCapacity: (entries: readonly (readonly [number, number])[]) =>
      (capacity = historyOf(entries)),
  };
}

const task = (repoRef: RepoRef, number: number): TaskRef => ({ repo: repoRef, number });
const pick = (repoRef: RepoRef, number: number, plannedSp: number | null): SprintSelection => ({
  ref: task(repoRef, number),
  plannedSp,
});

const closed = (n: number, closedOn = '2026-10-30'): FakeMilestoneSeed => ({
  title: `Sprint ${String(n)}`,
  state: 'closed',
  description: `Started on 2026-10-16. Closed on ${closedOn}.`,
  dueDate: closedOn,
});
const open = (n: number, startedOn = '2026-11-02'): FakeMilestoneSeed => ({
  title: `Sprint ${String(n)}`,
  description: `Started on ${startedOn}.`,
});

describe('sprint discovery', () => {
  it('reads the milestones of each repository once for the Kanban and a task sprint', async () => {
    const { service, github, gitlab } = setup();
    const githubReads = vi.spyOn(github, 'listMilestones');
    const gitlabReads = vi.spyOn(gitlab, 'listMilestones');

    await Promise.all([service.sprintBoard(), service.taskSprint(task(API, 1))]);

    expect(githubReads).toHaveBeenCalledTimes(3);
    expect(gitlabReads).toHaveBeenCalledTimes(1);
  });

  it('reuses the milestones of task reads for the Kanban, and reads them again for the list, start and closing', async () => {
    const { service, github } = setup({
      github: [repo('acme/api', [], [closed(1)]), repo('acme/web', []), repo('acme/docs', [])],
      gitlab: [repo('group/app', [])],
    });
    await service.sprintBoard();
    const listMilestones = vi.spyOn(github, 'listMilestones');

    await github.createMilestone('acme/api', {
      title: 'Sprint 2',
      description: 'Started on 2026-11-02.',
    });

    expect(await service.sprintBoard()).toMatchObject({ ok: true, sprint: null });
    expect(listMilestones).not.toHaveBeenCalled();
    expect((await service.listSprints()).sprints.map((sprint) => sprint.number)).toEqual([2, 1]);
    expect(await service.nextSprintNumber()).toBe(3);
    // The start and the closing find the active sprint with this same fresh read.
    expect((await service.getActiveSprint())?.number).toBe(2);
  });

  it('numbers the next sprint after the highest one of any repository, open or closed', async () => {
    const { service } = setup({
      github: [
        repo('acme/api', [], [closed(1), closed(2), { title: 'Release 9' }]),
        repo('acme/web', [], [closed(4)]),
        repo('acme/docs', []),
      ],
      gitlab: [repo('group/app', [], [closed(3)])],
    });

    expect(await service.nextSprintNumber()).toBe(5);
    expect(await service.getActiveSprint()).toBeNull();
    const { sprints, warnings } = await service.listSprints();
    expect(sprints.map((sprint) => [sprint.number, sprint.state])).toEqual([
      [4, 'closed'],
      [3, 'closed'],
      [2, 'closed'],
      [1, 'closed'],
    ]);
    expect(sprints[0]).toEqual({
      number: 4,
      team: null,
      name: 'Sprint 4',
      state: 'closed',
      repos: [{ repo: WEB, state: 'closed', startedOn: '2026-10-16', closedOn: '2026-10-30' }],
      startedOn: '2026-10-16',
      closedOn: '2026-10-30',
    });
    expect(warnings).toEqual([]);
  });

  it('starts at sprint 1 when no repository has a sprint milestone', async () => {
    const { service } = setup();
    expect(await service.nextSprintNumber()).toBe(1);
  });

  it('takes the highest sprint with an open milestone as active, and warns about other open ones', async () => {
    const { service } = setup({
      github: [
        repo('acme/api', [], [open(2), open(3)]),
        repo('acme/web', [], [closed(2)]),
        repo('acme/docs', []),
      ],
      gitlab: [repo('group/app', [], [open(3, '2026-11-03')])],
    });

    const active = await service.getActiveSprint();
    expect(active).toMatchObject({ number: 3, state: 'active', startedOn: '2026-11-02' });
    expect(active?.repos.map((entry) => entry.repo)).toEqual([API, APP]);

    const { sprints, warnings } = await service.listSprints();
    expect(sprints.find((sprint) => sprint.number === 2)?.state).toBe('mixed');
    expect(warnings).toEqual([
      expect.objectContaining({
        code: 'multiple-open',
        sprints: [3, 2],
        message:
          'Sprint 3, Sprint 2 all have open milestones. Sprint 3 is the active one; close the others on the forge.',
      }),
      expect.objectContaining({ code: 'mixed-state', sprint: 2, open: [API], closed: [WEB] }),
    ]);
  });

  it('agrees with the task reads on the active sprint', async () => {
    // Sprint 9 is closed everywhere, sprint 8 is open in one repository only, sprint 10 belongs
    // to another team: the active sprint is 8 for both the sprint service and the agents' list.
    const { service, taskReads } = setup({
      github: [
        repo('acme/api', [], [closed(9), open(8), open(4)]),
        repo('acme/web', [], [closed(9), closed(8), { title: 'Sprint 10 · web' }]),
        repo('acme/docs', []),
      ],
      gitlab: [repo('group/app', [])],
    });

    expect((await service.getActiveSprint())?.number).toBe(8);
    expect((await taskReads.listAvailableForAgents()).sprint).toBe(8);
  });

  it('warns when the milestones of the active sprint disagree', async () => {
    const { service } = setup({
      github: [
        repo('acme/api', [], [open(7)]),
        repo('acme/web', [], [closed(7)]),
        repo('acme/docs', []),
      ],
      gitlab: [repo('group/app', [])],
    });

    expect((await service.getActiveSprint())?.number).toBe(7);
    const { warnings } = await service.listSprints();
    expect(warnings).toEqual([
      {
        code: 'mixed-state',
        sprint: 7,
        open: [API],
        closed: [WEB],
        message:
          'The Sprint 7 milestones disagree: open in github.com/acme/api, closed in github.com/acme/web.',
      },
    ]);
  });

  it('reports a repository whose milestones cannot be read, and refuses to number sprints without it', async () => {
    const { service, gitlab } = setup();
    vi.spyOn(gitlab, 'listMilestones').mockRejectedValue(
      new ForgeError('Bad gateway.', { forge: 'gitlab', host: 'gitlab.com', status: 502 }),
    );

    const { repoWarnings } = await service.listSprints();
    expect(repoWarnings).toEqual([expect.objectContaining({ repo: APP, code: 'unreachable' })]);
    await expect(service.nextSprintNumber()).rejects.toThrow('Bad gateway.');
  });
});

describe('previewStart', () => {
  it('accepts a valid selection and totals the planned story points', async () => {
    const { service, github } = setup();
    const comment = vi.spyOn(github, 'createComment');
    const preview = await service.previewStart({
      selections: [pick(API, 1, 3), pick(WEB, 1, 2)],
    });

    expect(preview).toMatchObject({
      sprint: 1,
      totalPlannedSp: 5,
      warnings: [],
      errors: [],
      canStart: true,
    });
    expect(preview.selections.map((check) => check.violations)).toEqual([[], []]);
    expect(preview.selections[0]?.task).toMatchObject({
      title: 'Bugfix 1',
      estimate: 5,
      ready: true,
    });
    expect(comment).not.toHaveBeenCalled();
    expect(await github.listMilestones('acme/api')).toEqual([]);
  });

  it('refuses a task that is not Ready, with the reasons', async () => {
    const { github, service } = setup({
      github: [
        repo('acme/api', [
          bugfix(1, 5),
          bugfix(2, 3, { labels: ['type:bugfix', 'sp:3', 'blocked'] }),
        ]),
        repo('acme/web', []),
        repo('acme/docs', []),
      ],
    });

    const preview = await service.previewStart({ selections: [pick(API, 1, 5), pick(API, 2, 3)] });
    expect(preview.selections[0]?.violations).toEqual([]);
    expect(preview.selections[1]?.violations).toEqual([
      expect.objectContaining({
        code: 'not-ready',
        reasons: [expect.objectContaining({ code: 'blocked' })],
        message: 'Not Ready for work: The task is blocked.',
      }),
    ]);

    const result = await service.start({ selections: [pick(API, 1, 5)] });
    expect(result.ok).toBe(true);
    expect((await github.getIssue('acme/api', 1)).milestone).toBe('Sprint 1');
  });

  it('reports each task violation', async () => {
    const { service } = setup({
      github: [
        repo('acme/api', [bugfix(1, 5), bugfix(2, 3), bugfix(3, null), doc(4, null), doc(5, 2)]),
        repo('acme/web', []),
        repo('acme/docs', []),
      ],
    });
    const preview = await service.previewStart({
      selections: [
        pick(API, 1, -1),
        pick(API, 1, 3),
        pick(API, 2, 3),
        pick(API, 3, 2),
        pick(API, 4, 1),
        pick(API, 5, 3),
        pick(API, 5, 1),
        pick(API, 99, 1),
      ],
    });
    // The first selection of #1 and #5 is checked; their second one is a duplicate.
    const codes = preview.selections.map((check) =>
      check.violations.map((violation) => violation.code),
    );
    expect(codes).toEqual([
      ['planned-negative'],
      ['duplicate'],
      [],
      ['missing-story-points'],
      // Without estimate, a task may still be planned.
      [],
      ['planned-above-estimate'],
      ['duplicate'],
      ['task-unavailable'],
    ]);
    expect(preview.canStart).toBe(false);

    const required = await service.previewStart({ selections: [pick(API, 1, null)] });
    expect(required.selections[0]?.violations.map((violation) => violation.code)).toEqual([
      'planned-required',
    ]);
    const invalid = await service.previewStart({ selections: [pick(API, 1, Number.NaN)] });
    expect(invalid.selections[0]?.violations.map((violation) => violation.code)).toEqual([
      'planned-invalid',
    ]);
  });

  it('allows planned story points equal to the estimate, including 0', async () => {
    const { service } = setup({
      github: [
        repo('acme/api', [bugfix(1, 0.3), bugfix(2, 0)]),
        repo('acme/web', []),
        repo('acme/docs', []),
      ],
    });
    const preview = await service.previewStart({
      selections: [pick(API, 1, 0.1 + 0.2), pick(API, 2, 0)],
    });
    expect(preview.canStart).toBe(true);
  });

  it('warns about tasks without story points and about a capacity deviation', async () => {
    const { service, setCapacity } = setup({
      capacity: [
        [3, 12],
        [2, 10],
        [1, 8],
      ],
    });
    const preview = await service.previewStart({
      selections: [pick(API, 1, 5), pick(API, 4, null), pick(WEB, 2, null)],
    });

    expect(preview.canStart).toBe(true);
    expect(preview.totalPlannedSp).toBe(5);
    expect(preview.warnings).toEqual([
      {
        code: 'tasks-without-story-points',
        tasks: [task(API, 4), task(WEB, 2)],
        message: '2 selected tasks have no planned story points.',
      },
      {
        code: 'capacity-deviation',
        plannedSp: 5,
        averageSp: 10,
        deviation: 0.5,
        sprints: [3, 2, 1],
        message: '5 SP planned, 50 % away from the average capacity of 10 SP.',
      },
    ]);

    // 11 SP is exactly 10 % above the average: no warning.
    setCapacity([[1, 10]]);
    const within = await service.previewStart({
      selections: [pick(API, 1, 5), pick(API, 2, 3), pick(WEB, 1, 2), pick(DOCS, 1, 1)],
    });
    expect(within.warnings).toEqual([]);
    setCapacity([[1, 0]]);
    expect((await service.previewStart({ selections: [pick(API, 1, 5)] })).warnings).toEqual([]);
  });

  it('reports an empty selection and an active sprint as blocking errors', async () => {
    const { service } = setup({
      github: [
        repo('acme/api', [bugfix(1, 5)], [open(4)]),
        repo('acme/web', []),
        repo('acme/docs', []),
      ],
    });
    const preview = await service.previewStart({ selections: [] });
    expect(preview.sprint).toBe(5);
    expect(preview.errors.map((error) => error.code)).toEqual([
      'active-sprint-exists',
      'empty-selection',
    ]);
    expect(preview.canStart).toBe(false);
  });
});

describe('start', () => {
  it('creates the milestone in every followed repository, assigns the issues and posts the start comments', async () => {
    const { service, github, gitlab, invalidate } = setup({
      github: [
        repo(
          'acme/api',
          [bugfix(1, 5), bugfix(2, 3, { labels: ['type:bugfix', 'sp:3', 'status:in-progress'] })],
          [closed(2)],
        ),
        repo('acme/web', [bugfix(1, 2)]),
        repo('acme/docs', [doc(1, 1)]),
      ],
    });

    const result = await service.start({
      selections: [pick(API, 1, 3), pick(APP, 1, 8), pick(API, 2, 3)],
    });

    expect(result).toEqual({
      ok: true,
      sprint: 3,
      team: null,
      totalPlannedSp: 14,
      repos: [
        {
          repo: API,
          selected: [1, 2],
          milestoneCreated: true,
          assigned: [1, 2],
          commented: [1, 2],
          complete: true,
        },
        {
          repo: APP,
          selected: [1],
          milestoneCreated: true,
          assigned: [1],
          commented: [1],
          complete: true,
        },
        {
          repo: WEB,
          selected: [],
          milestoneCreated: true,
          assigned: [],
          commented: [],
          complete: true,
        },
        {
          repo: DOCS,
          selected: [],
          milestoneCreated: true,
          assigned: [],
          commented: [],
          complete: true,
        },
      ],
      warnings: [],
    });
    const milestone = { title: 'Sprint 3', state: 'open', description: 'Started on 2026-11-16.' };
    expect(await github.listMilestones('acme/api')).toContainEqual(milestone);
    expect(await github.listMilestones('acme/web')).toEqual([milestone]);
    expect(await github.listMilestones('acme/docs')).toEqual([milestone]);
    expect(await gitlab.listMilestones('group/app')).toEqual([
      {
        title: 'Sprint 3',
        state: 'open',
        description: 'Started on 2026-11-16.',
        startDate: '2026-11-16',
      },
    ]);

    expect((await github.getIssue('acme/api', 1)).milestone).toBe('Sprint 3');
    expect((await gitlab.getIssue('group/app', 1)).milestone).toBe('Sprint 3');
    expect((await github.getIssue('acme/web', 1)).milestone).toBeNull();
    expect((await github.listComments('acme/api', 1)).map((comment) => comment.body)).toEqual([
      '**KanbAI · Sprint 3 · start** (generated by KanbAI, do not edit)\n\n| Status at start | Estimated SP | Planned SP |\n|---|---|---|\n| To do | 5 | 3 |',
    ]);
    expect((await github.listComments('acme/api', 2)).map((comment) => comment.body)).toEqual([
      '**KanbAI · Sprint 3 · start** (generated by KanbAI, do not edit)\n\n| Status at start | Estimated SP | Planned SP |\n|---|---|---|\n| In progress | 3 | 3 |',
    ]);
    expect(invalidate).toHaveBeenCalledWith(API);
    expect(invalidate).toHaveBeenCalledWith(APP);
    expect((await service.getActiveSprint())?.number).toBe(3);
  });

  it('writes an empty planned value as -', async () => {
    const { service, github } = setup();
    const result = await service.start({
      selections: [pick(API, 4, null)],
      confirmations: ['tasks-without-story-points'],
    });
    expect(result.ok).toBe(true);
    expect((await github.listComments('acme/api', 4))[0]?.body).toBe(
      '**KanbAI · Sprint 1 · start** (generated by KanbAI, do not edit)\n\n| Status at start | Estimated SP | Planned SP |\n|---|---|---|\n| To do | - | - |',
    );
  });

  it('refuses when a sprint is active', async () => {
    const { service, github } = setup({
      github: [
        repo('acme/api', [bugfix(1, 5)], [open(4)]),
        repo('acme/web', []),
        repo('acme/docs', []),
      ],
    });
    const result = await service.start({ selections: [pick(API, 1, 5)] });
    expect(result).toMatchObject({
      ok: false,
      code: 'active-sprint-exists',
      details: { sprint: 4 },
    });
    expect((await github.getIssue('acme/api', 1)).milestone).toBeNull();
  });

  it('shows the started tasks on the board even when the forge lists them late', async () => {
    const { service, github, taskReads } = setup();
    // GitHub lists a milestone's issues a few seconds after they were attached.
    vi.spyOn(github, 'listIssuesByMilestone').mockResolvedValue([]);
    const result = await service.start({ selections: [pick(API, 1, 5)] });
    if (!result.ok) throw new Error(result.message);

    const board = await taskReads.listSprintTasks(result.sprint);
    expect(board.items.map((item) => item.ref)).toEqual(['acme/api#1']);
  });

  it('refuses an empty selection and an invalid one, writing nothing', async () => {
    const { service, github } = setup();
    expect(await service.start({ selections: [] })).toMatchObject({
      ok: false,
      code: 'empty-selection',
    });
    const invalid = await service.start({ selections: [pick(API, 1, 6), pick(API, 2, 3)] });
    expect(invalid).toMatchObject({ ok: false, code: 'invalid-selection' });
    expect(await github.listMilestones('acme/api')).toEqual([]);
  });

  it('refuses until every warning is confirmed', async () => {
    const { service, github } = setup({ capacity: [[1, 20]] });
    const selections = [pick(API, 1, 5), pick(API, 4, null)];

    const none = await service.start({ selections });
    expect(none).toMatchObject({ ok: false, code: 'confirmation-required' });
    if (none.ok || none.code !== 'confirmation-required') return;
    expect(none.details.warnings.map((warning) => warning.code)).toEqual([
      'tasks-without-story-points',
      'capacity-deviation',
    ]);

    const one = await service.start({ selections, confirmations: ['tasks-without-story-points'] });
    expect(one).toMatchObject({ ok: false, code: 'confirmation-required' });
    if (one.ok || one.code !== 'confirmation-required') return;
    expect(one.details.warnings.map((warning) => warning.code)).toEqual(['capacity-deviation']);
    expect(await github.listMilestones('acme/api')).toEqual([]);

    const both = await service.start({
      selections,
      confirmations: ['tasks-without-story-points', 'capacity-deviation'],
    });
    expect(both.ok).toBe(true);
  });

  it('re-validates against the forge: a task that lost Ready after the preview is refused', async () => {
    const { service, github } = setup();
    const selections = [pick(API, 1, 5), pick(API, 2, 3)];
    expect((await service.previewStart({ selections })).canStart).toBe(true);

    await github.editAsUser('acme/api', 2, 'dave', { addLabels: ['blocked'] });

    const result = await service.start({ selections });
    expect(result).toMatchObject({ ok: false, code: 'invalid-selection' });
    if (result.ok || result.code !== 'invalid-selection') return;
    expect(result.details.selections[1]?.violations).toEqual([
      expect.objectContaining({ code: 'not-ready' }),
    ]);
    expect(await github.listMilestones('acme/api')).toEqual([]);
    expect((await github.getIssue('acme/api', 1)).milestone).toBeNull();
  });

  it('stops on a forge error, reports what was done, and finishes with resume', async () => {
    const { service, github, gitlab } = setup({ repos: [API, APP] });
    const failure = new ForgeError('GitLab is down.', {
      forge: 'gitlab',
      host: 'gitlab.com',
      status: 503,
    });
    const comment = vi.spyOn(gitlab, 'createComment');
    vi.spyOn(gitlab, 'createMilestone').mockRejectedValueOnce(failure);
    const selections = [pick(API, 1, 5), pick(APP, 1, 8)];

    const error = await service.start({ selections }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SprintStartIncompleteError);
    if (!(error instanceof SprintStartIncompleteError)) return;
    expect(error).toBeInstanceOf(ForgeError);
    expect(error.status).toBe(503);
    expect(error.cause).toBe(failure);
    expect(error.sprint).toBe(1);
    expect(error.progress).toEqual([
      {
        repo: API,
        selected: [1],
        milestoneCreated: true,
        assigned: [1],
        commented: [1],
        complete: true,
      },
      {
        repo: APP,
        selected: [1],
        milestoneCreated: false,
        assigned: [],
        commented: [],
        complete: false,
      },
    ]);
    expect(error.message).toContain(
      'github.com/acme/api: milestone created, 1 assigned, 1 commented',
    );
    expect(error.message).toContain('resume 1');

    // Starting again without resume is refused: sprint 1 is now active.
    expect(await service.start({ selections })).toMatchObject({ code: 'active-sprint-exists' });
    expect(await service.start({ selections, resume: 2 })).toMatchObject({
      code: 'resume-mismatch',
    });

    github.advance(3 * 24 * 3_600_000);
    const resumed = await service.start({ selections, resume: 1 });
    expect(resumed).toEqual({
      ok: true,
      sprint: 1,
      team: null,
      totalPlannedSp: 13,
      repos: [
        {
          repo: API,
          selected: [1],
          milestoneCreated: false,
          assigned: [],
          commented: [],
          complete: true,
        },
        {
          repo: APP,
          selected: [1],
          milestoneCreated: true,
          assigned: [1],
          commented: [1],
          complete: true,
        },
      ],
      warnings: [],
    });
    expect(comment).toHaveBeenCalledTimes(1);
    // The milestone created by the resume keeps the date the sprint started on.
    expect(await gitlab.listMilestones('group/app')).toEqual([
      expect.objectContaining({ description: 'Started on 2026-11-16.', startDate: '2026-11-16' }),
    ]);
    expect(await github.listComments('acme/api', 1)).toHaveLength(1);
    expect(await gitlab.listComments('group/app', 1)).toHaveLength(1);
  });
});

describe('start in the followed repositories without selected task', () => {
  it('starts anyway when one of them refuses the milestone, and warns about it', async () => {
    const { service, gitlab } = setup();
    // An archived project, or the Reporter role: the forge refuses every write.
    const create = vi.spyOn(gitlab, 'createMilestone').mockRejectedValueOnce(
      new ForgePermissionError('Forbidden.', {
        forge: 'gitlab',
        host: 'gitlab.com',
        status: 403,
      }),
    );

    const result = await service.start({ selections: [pick(API, 1, 5)] });

    expect(result).toEqual({
      ok: true,
      sprint: 1,
      team: null,
      totalPlannedSp: 5,
      repos: [
        {
          repo: API,
          selected: [1],
          milestoneCreated: true,
          assigned: [1],
          commented: [1],
          complete: true,
        },
        {
          repo: WEB,
          selected: [],
          milestoneCreated: true,
          assigned: [],
          commented: [],
          complete: true,
        },
        {
          repo: DOCS,
          selected: [],
          milestoneCreated: true,
          assigned: [],
          commented: [],
          complete: true,
        },
        {
          repo: APP,
          selected: [],
          milestoneCreated: false,
          assigned: [],
          commented: [],
          complete: false,
        },
      ],
      warnings: [
        {
          repo: APP,
          code: 'sprint-milestone-not-created',
          message: expect.stringContaining(
            'without its Sprint 1 milestone in gitlab.com/group/app',
          ) as string,
        },
      ],
    });
    expect(await gitlab.listMilestones('group/app')).toEqual([]);
    expect(await service.getActiveSprint()).toMatchObject({ number: 1 });

    // Adding a task of that repository to the sprint creates its milestone.
    create.mockRestore();
    expect(await service.addToActiveSprint(task(APP, 1))).toMatchObject({
      ok: true,
      milestoneCreated: true,
    });
  });

  it('warns about a repository that no longer exists the same way', async () => {
    const { service, github } = setup();
    const create = github.createMilestone.bind(github);
    vi.spyOn(github, 'createMilestone').mockImplementation((path, milestone) =>
      path === 'acme/docs'
        ? Promise.reject(
            new ForgeNotFoundError('Not found.', {
              forge: 'github',
              host: 'github.com',
              status: 404,
            }),
          )
        : create(path, milestone),
    );

    expect(await service.start({ selections: [pick(API, 1, 5)] })).toMatchObject({
      ok: true,
      repos: [
        { repo: API, complete: true },
        { repo: WEB, milestoneCreated: true, complete: true },
        { repo: DOCS, milestoneCreated: false, complete: false },
        { repo: APP, milestoneCreated: true, complete: true },
      ],
      warnings: [{ repo: DOCS, code: 'sprint-milestone-not-created' }],
    });
  });

  it('still stops when the forge refuses the milestone of a repository with tasks', async () => {
    const { service, gitlab } = setup();
    vi.spyOn(gitlab, 'createMilestone').mockRejectedValue(
      new ForgePermissionError('Forbidden.', { forge: 'gitlab', host: 'gitlab.com', status: 403 }),
    );

    const error = await service
      .start({ selections: [pick(API, 1, 5), pick(APP, 1, 8)] })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SprintStartIncompleteError);
    if (!(error instanceof SprintStartIncompleteError)) return;
    expect(error.progress[1]).toEqual({
      repo: APP,
      selected: [1],
      milestoneCreated: false,
      assigned: [],
      commented: [],
      complete: false,
    });
    expect((await gitlab.getIssue('group/app', 1)).milestone).toBeNull();
  });

  it('warns again in a resume when the forge still refuses the milestone', async () => {
    const { service, github, gitlab } = setup();
    vi.spyOn(github, 'createComment').mockRejectedValueOnce(
      new ForgeError('GitHub is down.', { forge: 'github', host: 'github.com', status: 503 }),
    );
    const selections = [pick(API, 1, 5)];
    await expect(service.start({ selections })).rejects.toBeInstanceOf(SprintStartIncompleteError);

    vi.spyOn(gitlab, 'createMilestone').mockRejectedValue(
      new ForgePermissionError('Forbidden.', { forge: 'gitlab', host: 'gitlab.com', status: 403 }),
    );
    expect(await service.start({ selections, resume: 1 })).toMatchObject({
      ok: true,
      repos: [
        { repo: API, commented: [1], complete: true },
        { repo: WEB, milestoneCreated: true },
        { repo: DOCS, milestoneCreated: true },
        { repo: APP, milestoneCreated: false, complete: false },
      ],
      warnings: [{ repo: APP, code: 'sprint-milestone-not-created' }],
    });
  });

  it('stops on an outage in one of them, and creates its milestone with resume', async () => {
    const { service, gitlab } = setup();
    vi.spyOn(gitlab, 'createMilestone').mockRejectedValueOnce(
      new ForgeError('GitLab is down.', { forge: 'gitlab', host: 'gitlab.com', status: 503 }),
    );
    const selections = [pick(API, 1, 5)];

    const error = await service.start({ selections }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SprintStartIncompleteError);
    if (!(error instanceof SprintStartIncompleteError)) return;
    expect(error.progress.at(-1)).toEqual({
      repo: APP,
      selected: [],
      milestoneCreated: false,
      assigned: [],
      commented: [],
      complete: false,
    });

    expect(await service.start({ selections, resume: 1 })).toMatchObject({
      ok: true,
      repos: [
        { repo: API, assigned: [], commented: [] },
        { repo: WEB, milestoneCreated: false },
        { repo: DOCS, milestoneCreated: false },
        { repo: APP, milestoneCreated: true, complete: true },
      ],
      warnings: [],
    });
    expect(await gitlab.listMilestones('group/app')).toEqual([
      expect.objectContaining({ title: 'Sprint 1', state: 'open' }),
    ]);
  });

  it('finishes the milestones of an interrupted start with resume', async () => {
    const { service, github, gitlab } = setup();
    vi.spyOn(github, 'createComment').mockRejectedValueOnce(
      new ForgeError('GitHub is down.', { forge: 'github', host: 'github.com', status: 503 }),
    );
    const selections = [pick(API, 1, 5)];

    await expect(service.start({ selections })).rejects.toBeInstanceOf(SprintStartIncompleteError);
    expect(await github.listMilestones('acme/web')).toEqual([]);

    expect(await service.start({ selections, resume: 1 })).toMatchObject({
      ok: true,
      repos: [
        { repo: API, milestoneCreated: false, assigned: [], commented: [1], complete: true },
        { repo: WEB, milestoneCreated: true, complete: true },
        { repo: DOCS, milestoneCreated: true, complete: true },
        { repo: APP, milestoneCreated: true, complete: true },
      ],
      warnings: [],
    });
    expect(await gitlab.listMilestones('group/app')).toEqual([
      expect.objectContaining({ title: 'Sprint 1', state: 'open' }),
    ]);
    expect(await github.listComments('acme/api', 1)).toHaveLength(1);
  });
});

describe('start in a followed repository without valid rules', () => {
  it('creates the milestone there too', async () => {
    const { service, github } = setup({
      github: [
        repo('acme/api', [bugfix(1, 5)]),
        { path: 'acme/web', files: {}, issues: [], milestones: [] },
        { path: 'acme/docs', files: { '.kanbai.yaml': 'version: [' }, issues: [], milestones: [] },
      ],
      repos: [API, WEB, DOCS],
    });

    expect(await service.start({ selections: [pick(API, 1, 5)] })).toMatchObject({
      ok: true,
      repos: [
        { repo: API, milestoneCreated: true },
        { repo: WEB, milestoneCreated: true, complete: true },
        { repo: DOCS, milestoneCreated: true, complete: true },
      ],
    });
    for (const path of ['acme/web', 'acme/docs']) {
      expect(await github.listMilestones(path)).toEqual([
        expect.objectContaining({ title: 'Sprint 1', state: 'open' }),
      ]);
    }
  });
});

describe('starts racing each other', () => {
  it('refuses the start that finds the sprint started while it checked its tasks', async () => {
    const { service, github } = setup();
    // The second teammate's start reads the sprints, then stays on reading its task while the
    // first teammate starts sprint 1.
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const getIssue = github.getIssue.bind(github);
    vi.spyOn(github, 'getIssue').mockImplementation(async (path, number) => {
      if (number === 2) await gate;
      return getIssue(path, number);
    });
    const comment = vi.spyOn(github, 'createComment');

    const second = service.start({ selections: [pick(API, 2, 3)] });
    const first = await service.start({ selections: [pick(API, 1, 5)] });
    release();

    expect(first).toMatchObject({ ok: true, sprint: 1 });
    expect(await second).toMatchObject({
      ok: false,
      code: 'sprint-started-meanwhile',
      details: { sprint: 1 },
    });
    expect(comment).toHaveBeenCalledTimes(1);
    expect(await github.listMilestones('acme/api')).toHaveLength(1);
    expect((await github.getIssue('acme/api', 2)).milestone).toBeNull();
    expect(await github.listComments('acme/api', 2)).toEqual([]);
  });

  it('still lets the start that stopped half way finish with resume', async () => {
    const { service, github } = setup({ repos: [API] });
    vi.spyOn(github, 'createComment').mockRejectedValueOnce(
      new ForgeError('GitHub is down.', { forge: 'github', host: 'github.com', status: 503 }),
    );
    const selections = [pick(API, 1, 5)];

    await expect(service.start({ selections })).rejects.toBeInstanceOf(SprintStartIncompleteError);
    expect(await service.start({ selections, resume: 1 })).toMatchObject({
      ok: true,
      sprint: 1,
      repos: [{ repo: API, milestoneCreated: false, assigned: [], commented: [1], complete: true }],
    });
  });
});

describe('start failing before any write', () => {
  it('throws the forge error as is, and a plain retry succeeds', async () => {
    const { service, github } = setup();
    const failure = new ForgeError('GitHub is down.', {
      forge: 'github',
      host: 'github.com',
      status: 503,
    });
    vi.spyOn(github, 'createMilestone').mockRejectedValueOnce(failure);
    const selections = [pick(API, 1, 5)];

    await expect(service.start({ selections })).rejects.toBe(failure);
    expect(await service.getActiveSprint()).toBeNull();
    expect(await service.start({ selections })).toMatchObject({ ok: true, sprint: 1 });
  });

  it('reports an incomplete start when the milestone was created although the call failed', async () => {
    const { service, github } = setup({ repos: [API] });
    const create = github.createMilestone.bind(github);
    vi.spyOn(github, 'createMilestone').mockImplementationOnce(async (path, milestone) => {
      await create(path, milestone);
      throw new ForgeError('Gateway timeout.', {
        forge: 'github',
        host: 'github.com',
        status: 504,
      });
    });
    const selections = [pick(API, 1, 5)];

    const error = await service.start({ selections }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SprintStartIncompleteError);
    if (!(error instanceof SprintStartIncompleteError)) return;
    expect(error.progress).toEqual([
      {
        repo: API,
        selected: [1],
        milestoneCreated: true,
        assigned: [],
        commented: [],
        complete: false,
      },
    ]);
    expect(await service.start({ selections, resume: 1 })).toMatchObject({
      ok: true,
      repos: [
        { repo: API, milestoneCreated: false, assigned: [1], commented: [1], complete: true },
      ],
    });
  });
});

describe('resume without an active sprint', () => {
  it('starts the next sprint when the interrupted start could not tell whether it wrote', async () => {
    const { service, github } = setup({ repos: [API] });
    const down = () =>
      new ForgeError('Network unreachable.', { forge: 'github', host: 'github.com', status: null });
    // The network drops while the milestone is created, and stays down for the check after it.
    let offline = false;
    const list = github.listMilestones.bind(github);
    vi.spyOn(github, 'listMilestones').mockImplementation((path) =>
      offline ? Promise.reject(down()) : list(path),
    );
    vi.spyOn(github, 'createMilestone').mockImplementationOnce(() => {
      offline = true;
      return Promise.reject(down());
    });
    const selections = [pick(API, 1, 5)];

    const error = await service.start({ selections }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SprintStartIncompleteError);
    expect((error as Error).message).toContain('resume 1');

    offline = false;
    expect(await service.start({ selections, resume: 1 })).toMatchObject({
      ok: true,
      sprint: 1,
      repos: [{ repo: API, milestoneCreated: true, assigned: [1], commented: [1], complete: true }],
    });
    expect(await service.start({ selections: [pick(API, 2, 3)], resume: 3 })).toMatchObject({
      code: 'resume-mismatch',
    });
  });
});

describe('addToActiveSprint', () => {
  it('creates the milestone in a repository that had none for the sprint, assigns and posts the added comment', async () => {
    const { service, github, invalidate } = setup({
      github: [
        repo('acme/api', [bugfix(1, 5, { milestone: 'Sprint 6' })], [open(6, '2026-11-09')]),
        repo('acme/web', [bugfix(1, 2, { labels: ['type:bugfix', 'sp:2', 'status:in-progress'] })]),
        repo('acme/docs', []),
      ],
    });

    const result = await service.addToActiveSprint(task(WEB, 1));

    expect(result).toMatchObject({ ok: true, sprint: 6, milestoneCreated: true });
    if (!result.ok) return;
    expect(result.task).toMatchObject({ number: 1, milestone: 'Sprint 6' });
    expect(result.task.sprintHistory).toEqual([
      expect.objectContaining({ sprint: 6, notPlanned: true, current: true }),
    ]);
    expect(await github.listMilestones('acme/web')).toEqual([
      { title: 'Sprint 6', state: 'open', description: 'Started on 2026-11-09.' },
    ]);
    expect((await github.listComments('acme/web', 1)).map((comment) => comment.body)).toEqual([
      '**KanbAI · Sprint 6 · added** (generated by KanbAI, do not edit)\n\n| Status at entry | Estimated SP |\n|---|---|\n| In progress | 2 |',
    ]);
    expect(invalidate).toHaveBeenCalledWith(WEB);
  });

  it('reuses the milestone when the repository has it', async () => {
    const { service, github } = setup({
      github: [
        repo('acme/api', [bugfix(1, 5)], [open(2)]),
        repo('acme/web', []),
        repo('acme/docs', []),
      ],
    });
    const result = await service.addToActiveSprint(task(API, 1));
    expect(result).toMatchObject({ ok: true, sprint: 2, milestoneCreated: false });
    expect(await github.listMilestones('acme/api')).toHaveLength(1);
  });

  it('adds a task that is not Ready: untyped, blocked, without Definition of Done or closed', async () => {
    const { service, github } = setup({
      github: [
        repo(
          'acme/api',
          [
            bugfix(1, 3, { labels: ['sp:3'] }),
            bugfix(2, 3, { labels: ['type:bugfix', 'sp:3', 'blocked'] }),
            bugfix(3, 3, { body: 'No Definition of Done here.' }),
            bugfix(4, 3, { state: 'closed' }),
          ],
          [open(2)],
        ),
        repo('acme/web', []),
        repo('acme/docs', []),
      ],
    });
    for (const number of [1, 2, 3, 4]) {
      const result = await service.addToActiveSprint(task(API, number));
      expect(result).toMatchObject({ ok: true, sprint: 2 });
      if (!result.ok) return;
      expect(result.task.ready).toBe(false);
      expect((await github.getIssue('acme/api', number)).milestone).toBe('Sprint 2');
      expect(await github.listComments('acme/api', number)).toHaveLength(1);
    }
  });

  it('refuses without an active sprint, for a task that has no story points, and twice', async () => {
    const empty = setup();
    expect(await empty.service.addToActiveSprint(task(API, 1))).toMatchObject({
      ok: false,
      code: 'no-active-sprint',
    });

    const { service, github } = setup({
      github: [
        repo('acme/api', [bugfix(1, 5), bugfix(3, null), doc(4, null)], [open(2)]),
        repo('acme/web', []),
        repo('acme/docs', []),
      ],
    });
    expect(await service.addToActiveSprint(task(API, 3))).toMatchObject({
      code: 'missing-story-points',
    });
    expect(await service.addToActiveSprint(task(API, 9))).toMatchObject({
      code: 'task-unavailable',
    });
    // Story points are optional for documentation.
    expect(await service.addToActiveSprint(task(API, 4))).toMatchObject({ ok: true });

    expect(await service.addToActiveSprint(task(API, 1))).toMatchObject({ ok: true });
    expect(await service.addToActiveSprint(task(API, 1))).toMatchObject({
      ok: false,
      code: 'already-in-sprint',
    });
    expect(await github.listComments('acme/api', 1)).toHaveLength(1);
    expect((await github.getIssue('acme/api', 3)).milestone).toBeNull();
  });

  it('posts the added comment on a task attached to the milestone on the forge without one', async () => {
    const { service, github } = setup({
      github: [
        repo('acme/api', [bugfix(1, 5, { milestone: 'Sprint 2' })], [open(2)]),
        repo('acme/web', []),
        repo('acme/docs', []),
      ],
    });
    const update = vi.spyOn(github, 'updateIssue');
    expect(await service.addToActiveSprint(task(API, 1))).toMatchObject({ ok: true });
    expect(update).not.toHaveBeenCalled();
    expect(await github.listComments('acme/api', 1)).toHaveLength(1);
  });

  it('refuses to add to a closed milestone of the active sprint', async () => {
    const { service } = setup({
      github: [
        repo('acme/api', [], [open(2)]),
        repo('acme/web', [bugfix(1, 2)], [closed(2)]),
        repo('acme/docs', []),
      ],
    });
    expect(await service.addToActiveSprint(task(WEB, 1))).toMatchObject({
      ok: false,
      code: 'sprint-milestone-closed',
      message:
        'The Sprint 2 milestone of github.com/acme/web is closed. Reopen it on the forge to add tasks to it.',
      details: { repo: WEB, sprint: 2 },
    });
  });
});

describe('removeFromActiveSprint', () => {
  it('detaches the task, posts the removed comment, and shows it removed in its history', async () => {
    const { service, github, invalidate } = setup({
      github: [
        repo('acme/api', [bugfix(1, 5, { milestone: 'Sprint 2' })], [open(2)]),
        repo('acme/web', []),
        repo('acme/docs', []),
      ],
    });
    await github.createComment(
      'acme/api',
      1,
      '**KanbAI · Sprint 2 · start** (generated by KanbAI, do not edit)\n\n| Status at start | Estimated SP | Planned SP |\n|---|---|---|\n| To do | 5 | 5 |',
    );

    const result = await service.removeFromActiveSprint(task(API, 1));

    expect(result).toMatchObject({ ok: true, sprint: 2, team: null });
    if (!result.ok) return;
    expect(result.task.milestone).toBeNull();
    expect(result.task.sprintHistory).toEqual([
      expect.objectContaining({ sprint: 2, removed: true, notPlanned: false, current: false }),
    ]);
    expect((await github.getIssue('acme/api', 1)).milestone).toBeNull();
    expect((await github.listComments('acme/api', 1)).at(-1)?.body).toBe(
      '**KanbAI · Sprint 2 · removed** (generated by KanbAI, do not edit)\n\n| Status at removal |\n|---|\n| To do |',
    );
    expect(invalidate).toHaveBeenCalledWith(API);
    // The closing no longer sees it.
    expect(await service.prepareClosing()).toMatchObject({ ok: true, tasks: [] });

    // Added again: back in the sprint with its original state, Planned, without added comment.
    const comments = (await github.listComments('acme/api', 1)).length;
    const added = await service.addToActiveSprint(task(API, 1));
    expect(added).toMatchObject({ ok: true, restored: true });
    if (!added.ok) return;
    expect(added.task.sprintHistory).toEqual([
      expect.objectContaining({ sprint: 2, removed: false, notPlanned: false, current: true }),
    ]);
    expect(await github.listComments('acme/api', 1)).toHaveLength(comments);
    expect(await service.prepareClosing()).toMatchObject({
      ok: true,
      tasks: [{ ref: { number: 1 }, planned: true, plannedSp: 5 }],
    });
    expect(await service.addToActiveSprint(task(API, 1))).toMatchObject({
      code: 'already-in-sprint',
    });
  });

  it('can remove again a task whose removal failed', async () => {
    const { service, github } = setup({
      github: [
        repo('acme/api', [bugfix(1, 5, { milestone: 'Sprint 2' })], [open(2)]),
        repo('acme/web', []),
        repo('acme/docs', []),
      ],
    });
    // The removed comment fails: the task must still be in the sprint, so that removing it again
    // works.
    vi.spyOn(github, 'createComment').mockRejectedValueOnce(new Error('forge down'));

    await expect(service.removeFromActiveSprint(task(API, 1))).rejects.toThrow('forge down');
    expect((await github.getIssue('acme/api', 1)).milestone).toBe('Sprint 2');

    const again = await service.removeFromActiveSprint(task(API, 1));
    expect(again).toMatchObject({ ok: true, task: { milestone: null } });
    if (!again.ok) return;
    expect(again.task.sprintHistory).toEqual([
      expect.objectContaining({ sprint: 2, removed: true }),
    ]);
  });

  it('keeps the state of a removed task attached again by hand on the forge', async () => {
    const { service, github } = setup({
      github: [
        repo('acme/api', [bugfix(1, 5, { milestone: 'Sprint 2' })], [open(2)]),
        repo('acme/web', []),
        repo('acme/docs', []),
      ],
    });
    await service.addToActiveSprint(task(API, 1));
    await service.removeFromActiveSprint(task(API, 1));
    await github.updateIssue('acme/api', 1, { milestone: 'Sprint 2' });
    expect(await service.prepareClosing()).toMatchObject({
      ok: true,
      tasks: [{ ref: { number: 1 }, planned: false }],
    });
  });

  it('refuses without an active sprint, for a task not in it, and for a closed milestone', async () => {
    const empty = setup();
    expect(await empty.service.removeFromActiveSprint(task(API, 1))).toMatchObject({
      ok: false,
      code: 'no-active-sprint',
    });

    const { service, github } = setup({
      github: [
        repo(
          'acme/api',
          [bugfix(1, 5), bugfix(2, 3, { milestone: 'Sprint 1' })],
          [closed(1), open(2)],
        ),
        repo('acme/web', [bugfix(1, 2, { milestone: 'Sprint 2' })], [closed(2)]),
        repo('acme/docs', []),
      ],
    });
    expect(await service.removeFromActiveSprint(task(API, 1))).toMatchObject({
      code: 'not-in-sprint',
    });
    expect(await service.removeFromActiveSprint(task(API, 2))).toMatchObject({
      code: 'not-in-sprint',
    });
    expect(await service.removeFromActiveSprint(task(API, 9))).toMatchObject({
      code: 'task-unavailable',
    });
    expect(await service.removeFromActiveSprint(task(WEB, 1))).toMatchObject({
      code: 'sprint-milestone-closed',
      message:
        'The Sprint 2 milestone of github.com/acme/web is closed. Reopen it on the forge to change its tasks.',
      details: { repo: WEB, sprint: 2 },
    });
    expect(await github.listComments('acme/web', 1)).toHaveLength(0);
  });
});

describe('next sprint', () => {
  it('queues a task with the next-sprint label, created on demand, and takes it out again', async () => {
    const { service, github } = setup();

    const queued = await service.addToNextSprint(task(API, 1));

    expect(queued).toMatchObject({ ok: true, team: null, label: 'next-sprint' });
    if (!queued.ok) return;
    expect(queued.task.nextSprint).toBe(true);
    expect((await github.getIssue('acme/api', 1)).labels).toContain('next-sprint');
    expect((await github.listLabels('acme/api')).find((l) => l.name === 'next-sprint')).toEqual({
      name: 'next-sprint',
      color: '#c5def5',
      description:
        'Managed by KanbAI. Queued for the next sprint: the sprint start preselects the task.',
    });
    expect(await service.addToNextSprint(task(API, 1))).toMatchObject({
      ok: false,
      code: 'already-in-next-sprint',
    });

    const removed = await service.removeFromNextSprint(task(API, 1));
    expect(removed).toMatchObject({ ok: true, label: 'next-sprint' });
    if (!removed.ok) return;
    expect(removed.task.nextSprint).toBe(false);
    expect((await github.getIssue('acme/api', 1)).labels).not.toContain('next-sprint');
    expect(await service.removeFromNextSprint(task(API, 1))).toMatchObject({
      ok: false,
      code: 'not-in-next-sprint',
    });
  });

  it('refuses a closed task, a task of the active sprint, and an unknown one', async () => {
    const { service } = setup({
      github: [
        repo(
          'acme/api',
          [bugfix(1, 5, { state: 'closed' }), bugfix(2, 3, { milestone: 'Sprint 2' })],
          [open(2)],
        ),
        repo('acme/web', []),
        repo('acme/docs', []),
      ],
    });
    expect(await service.addToNextSprint(task(API, 1))).toMatchObject({ code: 'task-closed' });
    expect(await service.addToNextSprint(task(API, 2))).toMatchObject({
      code: 'already-in-sprint',
    });
    expect(await service.addToNextSprint(task(API, 9))).toMatchObject({
      code: 'task-unavailable',
    });
  });

  it('uses the label of the user team, and refuses a task of another team', async () => {
    const TEAM_RULES = `${RULES_YAML}teams: [api, web]\n`;
    const { service, github } = setup({
      github: [
        {
          path: 'acme/api',
          files: { '.kanbai.yaml': TEAM_RULES },
          issues: [
            bugfix(1, 3, { labels: ['type:bugfix', 'sp:3', 'team:api'] }),
            bugfix(2, 3, { labels: ['type:bugfix', 'sp:3', 'team:web'] }),
          ],
        },
      ],
      repos: [API],
      team: 'api',
    });
    expect(await service.addToNextSprint(task(API, 1))).toMatchObject({
      ok: true,
      label: 'next-sprint:api',
    });
    expect((await github.getIssue('acme/api', 1)).labels).toContain('next-sprint:api');
    expect(await service.addToNextSprint(task(API, 2))).toMatchObject({ code: 'other-team' });
  });

  it('refuses a task in the open sprint of another team', async () => {
    const TEAM_RULES = `${RULES_YAML}teams: [api, web]\n`;
    const { service, github } = setup({
      github: [
        {
          path: 'acme/api',
          files: { '.kanbai.yaml': TEAM_RULES },
          issues: [bugfix(1, 3, { milestone: 'Sprint 3 · web' })],
          milestones: [{ ...open(3), title: 'Sprint 3 · web' }],
        },
      ],
      repos: [API],
      team: 'api',
    });
    expect(await service.addToNextSprint(task(API, 1))).toMatchObject({
      ok: false,
      code: 'in-other-sprint',
    });
    expect((await github.getIssue('acme/api', 1)).labels).not.toContain('next-sprint:api');
  });

  it('clears the read cache when taking the label off fails while adding to the sprint', async () => {
    const { service, github, invalidate } = setup({
      github: [
        repo(
          'acme/api',
          [bugfix(1, 5, { labels: ['type:bugfix', 'sp:5', 'next-sprint'] })],
          [open(2)],
        ),
        repo('acme/web', []),
        repo('acme/docs', []),
      ],
    });
    vi.spyOn(github, 'removeLabels').mockRejectedValueOnce(new Error('forge down'));

    await expect(service.addToActiveSprint(task(API, 1))).rejects.toThrow('forge down');

    expect((await github.getIssue('acme/api', 1)).milestone).toBe('Sprint 2');
    expect(invalidate).toHaveBeenCalledWith(API);
  });

  it('takes the label off a queued task added to the active sprint', async () => {
    const { service, github } = setup({
      github: [
        repo(
          'acme/api',
          [bugfix(1, 5, { labels: ['type:bugfix', 'sp:5', 'next-sprint'] })],
          [open(2)],
        ),
        repo('acme/web', []),
        repo('acme/docs', []),
      ],
    });
    const added = await service.addToActiveSprint(task(API, 1));
    expect(added).toMatchObject({ ok: true, task: { milestone: 'Sprint 2', nextSprint: false } });
    expect((await github.getIssue('acme/api', 1)).labels).not.toContain('next-sprint');
  });

  it('takes the label off the tasks the sprint start selects, and leaves it on the others', async () => {
    const { service, github } = setup({
      github: [
        repo('acme/api', [
          bugfix(1, 5, { labels: ['type:bugfix', 'sp:5', 'next-sprint'] }),
          bugfix(2, 3, { labels: ['type:bugfix', 'sp:3', 'next-sprint'] }),
        ]),
        repo('acme/web', []),
        repo('acme/docs', []),
      ],
    });
    expect(await service.start({ selections: [pick(API, 1, 5)] })).toMatchObject({ ok: true });
    expect((await github.getIssue('acme/api', 1)).labels).not.toContain('next-sprint');
    expect((await github.getIssue('acme/api', 2)).labels).toContain('next-sprint');
  });
});

describe('createInActiveSprint', () => {
  const newBugfix = (repoRef: RepoRef, storyPoints?: number) => ({
    repo: repoRef,
    title: 'Fix the export',
    type: 'bugfix',
    definitionOfDone: ['The export works'],
    ...(storyPoints === undefined ? {} : { storyPoints }),
  });

  it('creates the task and adds it to the active sprint as Not planned', async () => {
    const { service, github } = setup({
      github: [
        repo('acme/api', [bugfix(1, 5, { milestone: 'Sprint 6' })], [open(6, '2026-11-09')]),
        repo('acme/web', []),
        repo('acme/docs', []),
      ],
    });

    const result = await service.createInActiveSprint(newBugfix(WEB, 3));

    expect(result).toMatchObject({ ok: true, sprint: 6, team: null, milestoneCreated: true });
    if (!result.ok) return;
    expect(result.task).toMatchObject({
      number: 1,
      title: 'Fix the export',
      milestone: 'Sprint 6',
      estimate: 3,
      ready: true,
    });
    expect(result.task.sprintHistory).toEqual([
      expect.objectContaining({ sprint: 6, notPlanned: true, current: true }),
    ]);
    expect(await github.listMilestones('acme/web')).toEqual([
      { title: 'Sprint 6', state: 'open', description: 'Started on 2026-11-09.' },
    ]);
    expect((await github.listComments('acme/web', 1)).map((comment) => comment.body)).toEqual([
      '**KanbAI · Sprint 6 · added** (generated by KanbAI, do not edit)\n\n| Status at entry | Estimated SP |\n|---|---|\n| To do | 3 |',
    ]);
  });

  it('refuses before creating anything: no active sprint, missing story points, closed milestone', async () => {
    const empty = setup();
    expect(await empty.service.createInActiveSprint(newBugfix(API, 3))).toMatchObject({
      ok: false,
      code: 'no-active-sprint',
    });
    expect(await empty.github.listOpenIssues('acme/api')).toHaveLength(4);

    const { service, github } = setup({
      github: [
        repo('acme/api', [], [open(2)]),
        repo('acme/web', [], [closed(2)]),
        repo('acme/docs', []),
      ],
    });
    expect(await service.createInActiveSprint(newBugfix(API))).toMatchObject({
      ok: false,
      code: 'missing-story-points',
      details: { type: 'bugfix' },
    });
    expect(await service.createInActiveSprint(newBugfix(WEB, 3))).toMatchObject({
      ok: false,
      code: 'sprint-milestone-closed',
      message:
        'The Sprint 2 milestone of github.com/acme/web is closed. Reopen it on the forge to add tasks to it.',
      details: { repo: WEB, sprint: 2 },
    });
    // The refusals of the creation itself are returned as they are.
    expect(
      await service.createInActiveSprint({ ...newBugfix(API, 3), type: 'feature' }),
    ).toMatchObject({ ok: false, code: 'unknown-type' });
    expect(await github.listOpenIssues('acme/api')).toEqual([]);
    expect(await github.listOpenIssues('acme/web')).toEqual([]);

    // Story points are optional for documentation.
    expect(
      await service.createInActiveSprint({ ...newBugfix(API), type: 'documentation' }),
    ).toMatchObject({ ok: true, sprint: 2, milestoneCreated: false });
  });

  it('creates the task with the user team, and refuses another team', async () => {
    const { service, github } = setup({
      github: [
        {
          path: 'acme/api',
          files: { '.kanbai.yaml': `${RULES_YAML}teams: [api, web]\n` },
          issues: [],
          milestones: [{ ...open(2), title: 'Sprint 2 · api' }],
        },
      ],
      repos: [API],
      team: 'api',
    });
    expect(await service.createInActiveSprint({ ...newBugfix(API, 3), team: 'web' })).toMatchObject(
      { ok: false, code: 'other-team', details: { team: 'web' } },
    );
    expect(await github.listOpenIssues('acme/api')).toEqual([]);

    const created = await service.createInActiveSprint(newBugfix(API, 3));
    expect(created).toMatchObject({ ok: true, sprint: 2, team: 'api' });
    expect(created.ok && created.task).toMatchObject({ team: 'api', milestone: 'Sprint 2 · api' });
  });

  it('reports a created task whose added comment failed as attached to the sprint', async () => {
    const { service, github } = setup({
      github: [repo('acme/api', [], [open(2)]), repo('acme/web', []), repo('acme/docs', [])],
    });
    vi.spyOn(github, 'createComment').mockRejectedValueOnce(
      new ForgeError('Bad gateway', { forge: 'github', host: 'github.com', status: 502 }),
    );

    const failure = await service.createInActiveSprint(newBugfix(API, 3)).catch((e: unknown) => e);

    expect(failure).toBeInstanceOf(SprintAddAfterCreateError);
    expect(failure).toMatchObject({
      task: { repo: API, number: 1 },
      sprint: 2,
      step: 'attached',
      status: 502,
    });
    expect((failure as Error).message).toContain(
      'acme/api#1 was created and attached to Sprint 2, but its added comment could not be posted',
    );
    expect((await github.getIssue('acme/api', 1)).milestone).toBe('Sprint 2');
  });

  it('reports a created task that could not be attached as left in the backlog', async () => {
    const { service, github } = setup({
      github: [repo('acme/api', [], [open(2)]), repo('acme/web', []), repo('acme/docs', [])],
    });
    vi.spyOn(github, 'updateIssue').mockRejectedValueOnce(
      new ForgeError('Bad gateway', { forge: 'github', host: 'github.com', status: 502 }),
    );

    const failure = await service.createInActiveSprint(newBugfix(API, 3)).catch((e: unknown) => e);

    expect(failure).toMatchObject({ task: { repo: API, number: 1 }, step: 'created' });
    expect((failure as Error).message).toContain('The task is in the backlog');
    const issue = await github.getIssue('acme/api', 1);
    expect([issue.title, issue.milestone]).toEqual(['Fix the export', null]);
    expect(await github.listComments('acme/api', 1)).toEqual([]);
  });

  it('reports a task fully added when only reading it back fails', async () => {
    const { service, taskReads } = setup({
      github: [repo('acme/api', [], [open(2)]), repo('acme/web', []), repo('acme/docs', [])],
    });
    const getTask = taskReads.getTask.bind(taskReads);
    vi.spyOn(taskReads, 'getTask')
      .mockImplementationOnce(getTask)
      .mockResolvedValueOnce({
        ok: false,
        code: 'task-not-found',
        message: 'Gone.',
        details: {},
      } as never);

    const failure = await service.createInActiveSprint(newBugfix(API, 3)).catch((e: unknown) => e);

    // The issue exists: an error that does not name it would get the form sent again.
    expect(failure).toBeInstanceOf(SprintAddAfterCreateError);
    expect(failure).toMatchObject({ task: { repo: API, number: 1 }, step: 'added' });
    expect((failure as Error).message).toContain(
      'acme/api#1 was created and added to Sprint 2, but reading it back failed',
    );
  });
});

describe('sprints of a team', () => {
  const TEAM_RULES = `${RULES_YAML}teams: [api, web]\n`;
  const shared = (issues: FakeIssueSeed[], milestones: FakeMilestoneSeed[] = []): FakeRepoSeed => ({
    path: 'acme/api',
    files: { '.kanbai.yaml': TEAM_RULES },
    issues,
    milestones,
  });
  const teamBugfix = (number: number, team: string | null): FakeIssueSeed =>
    bugfix(number, 3, {
      labels: ['type:bugfix', 'sp:3', ...(team === null ? [] : [`team:${team}`])],
    });

  it('only sees the milestones of the user team, and numbers its sprints apart', async () => {
    const milestones: FakeMilestoneSeed[] = [
      { ...closed(3), title: 'Sprint 3 · api' },
      { ...open(7), title: 'Sprint 7 · web' },
      closed(5),
    ];
    const api = setup({ github: [shared([], milestones)], repos: [API], team: 'api' });
    expect((await api.service.listSprints()).sprints.map((sprint) => sprint.name)).toEqual([
      'Sprint 3 · api',
    ]);
    expect(await api.service.getActiveSprint()).toBeNull();
    expect(await api.service.nextSprintNumber()).toBe(4);

    const web = setup({ github: [shared([], milestones)], repos: [API], team: 'web' });
    expect(await web.service.getActiveSprint()).toMatchObject({ number: 7, team: 'web' });

    const none = setup({ github: [shared([], milestones)], repos: [API] });
    expect((await none.service.listSprints()).sprints.map((sprint) => sprint.name)).toEqual([
      'Sprint 5',
    ]);
  });

  it('without a team, names the teams whose sprints it hides when it shows no sprint', async () => {
    const teamMilestones: FakeMilestoneSeed[] = [
      { ...open(4), title: 'Sprint 4 · web' },
      { ...closed(3), title: 'Sprint 3 · api' },
    ];
    const none = setup({ github: [shared([], teamMilestones)], repos: [API] });
    const listed = await none.service.listSprints();
    expect(listed.sprints).toEqual([]);
    expect(listed.warnings).toEqual([
      {
        code: 'team-not-set',
        teams: ['api', 'web'],
        message:
          'No team is set, and the followed repositories only have sprints of teams (`api`, `web`), so no sprint is shown. Pick your team on the Repositories screen or with `kanbai team <key>`.',
      },
    ]);
    const board = await none.service.sprintBoard();
    expect(board.ok && board.sprintWarnings.map((warning) => warning.code)).toEqual([
      'team-not-set',
    ]);

    const withTeam = setup({ github: [shared([], teamMilestones)], repos: [API], team: 'web' });
    expect((await withTeam.service.listSprints()).warnings).toEqual([]);

    const withOwnSprint = setup({
      github: [shared([], [...teamMilestones, closed(1)])],
      repos: [API],
    });
    expect((await withOwnSprint.service.listSprints()).warnings).toEqual([]);
  });

  it('starts a sprint of the team: its milestone, its start comments, its tasks only', async () => {
    const { github, service } = setup({
      github: [
        shared([
          bugfix(1, 3, { labels: ['type:bugfix', 'sp:3', 'team:api', 'next-sprint:api'] }),
          teamBugfix(2, 'web'),
          teamBugfix(3, null),
        ]),
      ],
      repos: [API],
      team: 'api',
    });
    const preview = await service.previewStart({
      selections: [pick(API, 1, 3), pick(API, 2, 3), pick(API, 3, 3)],
    });
    expect(preview.team).toBe('api');
    expect(preview.selections.map((check) => check.violations.map((v) => v.code))).toEqual([
      [],
      ['other-team'],
      ['not-ready'],
    ]);
    expect(preview.selections[2]?.violations[0]).toMatchObject({
      reasons: [expect.objectContaining({ code: 'missing-team' })],
    });

    const result = await service.start({ selections: [pick(API, 1, 3)] });
    expect(result).toMatchObject({ ok: true, sprint: 1, team: 'api' });
    const issue = await github.getIssue('acme/api', 1);
    expect(issue.milestone).toBe('Sprint 1 · api');
    // Started, it is no longer queued for the next sprint of the team.
    expect(issue.labels).not.toContain('next-sprint:api');
    const comments = await github.listComments('acme/api', 1);
    expect(comments.at(-1)?.body.split('\n')[0]).toBe(
      '**KanbAI · Sprint 1 · api · start** (generated by KanbAI, do not edit)',
    );
    expect(await service.getActiveSprint()).toMatchObject({ number: 1, name: 'Sprint 1 · api' });
  });

  it('names the milestone of a followed repository without selected task after the team', async () => {
    const { github, service } = setup({
      github: [
        shared([teamBugfix(1, 'api')]),
        // Without `teams`, and with an open sprint of another team: neither changes the name.
        repo('acme/web', [], [{ ...open(4), title: 'Sprint 4 · web' }]),
      ],
      repos: [API, WEB],
      team: 'api',
    });

    expect(await service.start({ selections: [pick(API, 1, 3)] })).toMatchObject({
      ok: true,
      sprint: 1,
      repos: [
        { repo: API, milestoneCreated: true, assigned: [1] },
        { repo: WEB, milestoneCreated: true, assigned: [], commented: [], complete: true },
      ],
    });
    expect((await github.listMilestones('acme/web')).map((milestone) => milestone.title)).toEqual([
      'Sprint 4 · web',
      'Sprint 1 · api',
    ]);
  });

  it('closes the sprint of the team: its comments, its summary, its milestone only', async () => {
    const { github, service } = setup({
      github: [
        shared(
          [teamBugfix(1, 'api'), teamBugfix(2, 'web')],
          [{ ...open(2), title: 'Sprint 2 · web' }],
        ),
      ],
      repos: [API],
      team: 'api',
    });
    expect(await service.start({ selections: [pick(API, 1, 3)] })).toMatchObject({
      ok: true,
      sprint: 1,
    });
    // The other team's open sprint is not ours: nothing to warn about.
    expect((await service.listSprints()).warnings).toEqual([]);

    const result = await service.close({
      sprint: 1,
      entries: [{ ref: task(API, 1), doneSp: 1, remainingSp: 2, comment: 'Half done.' }],
    });
    expect(result).toMatchObject({ ok: true, sprint: 1 });

    const milestones = await github.listMilestones('acme/api');
    expect(milestones.map((milestone) => [milestone.title, milestone.state])).toEqual([
      ['Sprint 2 · web', 'open'],
      ['Sprint 1 · api', 'closed'],
    ]);
    const closedMilestone = milestones.find((milestone) => milestone.title === 'Sprint 1 · api');
    expect(closedMilestone?.description).toContain('**KanbAI · Sprint 1 · api · summary**');
    const bodies = (await github.listComments('acme/api', 1)).map((comment) => comment.body);
    expect(bodies.some((body) => body.startsWith('**KanbAI · Sprint 1 · api · closing**'))).toBe(
      true,
    );
    expect(bodies.some((body) => body.includes('Sprint 1 · api closed with 2 remaining'))).toBe(
      true,
    );
    expect(await service.checkConsistency(1)).toMatchObject({ ok: true, mismatches: [] });
    // The capacity of the team counts its closed sprint, not the other team's.
    expect((await service.capacityHistory()).sprints).toEqual([
      expect.objectContaining({ sprint: 1, plannedDoneSp: 1 }),
    ]);
  });

  it("refuses a task attached to another team's open sprint, but takes it from a closed one", async () => {
    // A repository without teams, followed by two teams: its tasks can be in both teams' sprints.
    const { service } = setup({
      github: [
        repo(
          'acme/api',
          [
            bugfix(1, 3, { milestone: 'Sprint 3 · web' }),
            bugfix(2, 3, { milestone: 'Sprint 1 · web' }),
            bugfix(3, 3),
          ],
          [
            { ...open(3), title: 'Sprint 3 · web' },
            { ...closed(1), title: 'Sprint 1 · web' },
          ],
        ),
      ],
      repos: [API],
      team: 'api',
    });
    const preview = await service.previewStart({
      selections: [pick(API, 1, 3), pick(API, 2, 3), pick(API, 3, 3)],
    });
    expect(preview.selections.map((check) => check.violations.map((v) => v.code))).toEqual([
      ['in-other-sprint'],
      [],
      [],
    ]);
    expect(preview.selections[0]?.violations[0]).toMatchObject({ sprint: 'Sprint 3 · web' });

    expect(await service.start({ selections: [pick(API, 2, 3)] })).toMatchObject({ ok: true });
    expect(await service.addToActiveSprint(task(API, 1))).toMatchObject({
      ok: false,
      code: 'in-other-sprint',
      details: { sprint: 'Sprint 3 · web' },
    });
    expect(await service.addToActiveSprint(task(API, 3))).toMatchObject({ ok: true, team: 'api' });
  });

  it('refuses to add a task of another team to the active sprint', async () => {
    const { service } = setup({
      github: [
        shared(
          [teamBugfix(1, 'api'), teamBugfix(2, 'web')],
          [{ ...open(2), title: 'Sprint 2 · api' }],
        ),
      ],
      repos: [API],
      team: 'api',
    });
    expect(await service.addToActiveSprint(task(API, 2))).toMatchObject({
      ok: false,
      code: 'other-team',
      details: { team: 'web' },
    });
    const added = await service.addToActiveSprint(task(API, 1));
    expect(added).toMatchObject({ ok: true, sprint: 2, team: 'api' });
    expect(added.ok && added.task.milestone).toBe('Sprint 2 · api');
  });
});

describe('SprintService.sprintBoard', () => {
  function boardSetup() {
    return setup({
      github: [
        repo(
          'acme/api',
          [bugfix(1, 5, { milestone: 'Sprint 2' }), bugfix(2, 3, { milestone: 'Sprint 1' })],
          [closed(1), open(2)],
        ),
        repo('acme/web', [bugfix(1, 2, { milestone: 'Sprint 2' }), bugfix(2, 1)], [open(2)]),
        repo('acme/docs', []),
      ],
      gitlab: [repo('group/app', [])],
    });
  }
  const refs = (tasks: readonly { readonly ref: string }[]) => tasks.map((item) => item.ref);

  it('shows the active sprint by default, and the sprint asked for', async () => {
    const { service } = boardSetup();

    const active = await service.sprintBoard();
    expect(active.ok).toBe(true);
    if (!active.ok) return;
    expect(active.sprint?.number).toBe(2);
    expect(refs(active.tasks)).toEqual(['acme/api#1', 'acme/web#1']);
    expect(active.warnings).toEqual([]);

    const first = await service.sprintBoard(1);
    expect(first.ok && first.sprint?.number).toBe(1);
    expect(first.ok && refs(first.tasks)).toEqual(['acme/api#2']);

    const filtered = await service.sprintBoard(undefined, { repo: ['acme/web'] });
    expect(filtered.ok && refs(filtered.tasks)).toEqual(['acme/web#1']);
  });

  it('shows no sprint when none is active, and refuses a sprint that does not exist', async () => {
    const { service } = setup({
      github: [repo('acme/api', [bugfix(1, 5)], [closed(1)])],
      gitlab: [],
      repos: [API],
    });

    expect(await service.sprintBoard()).toEqual({
      ok: true,
      sprint: null,
      tasks: [],
      sprintWarnings: [],
      warnings: [],
    });
    expect(await service.sprintBoard(7)).toMatchObject({
      ok: false,
      code: 'sprint-not-found',
      details: { sprint: 7 },
    });
  });

  it('tells whether a task is in the active sprint', async () => {
    const { service } = boardSetup();

    expect(await service.taskSprint(task(API, 1))).toMatchObject({
      ok: true,
      activeSprint: { number: 2, name: 'Sprint 2' },
      inActiveSprint: true,
    });
    // In a closed sprint, or in none: not in the active one.
    expect(await service.taskSprint(task(API, 2))).toMatchObject({ inActiveSprint: false });
    expect(await service.taskSprint(task(WEB, 2))).toMatchObject({ inActiveSprint: false });
    expect(await service.taskSprint(task(API, 99))).toMatchObject({
      ok: false,
      code: 'task-not-found',
    });
  });
});
