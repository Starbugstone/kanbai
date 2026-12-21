import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import type { UserConfig, UserConfigStore } from '../config/user-config.js';
import { formatIssueBody } from '../domain/issue-body.js';
import {
  formatAddedComment,
  formatBlockedComment,
  formatClosingComment,
  formatStartComment,
  formatUnblockedComment,
} from '../domain/sprint-records.js';
import type { RepoRef } from '../domain/types.js';
import { createFakeForge, type FakeForge } from '../forge/fake-forge.js';
import {
  loadFakeForgeSeed,
  type FakeForgeSeed,
  type FakeIssueSeed,
} from '../forge/fake-forge-seed.js';
import type { ForgeClient } from '../forge/forge-client.js';
import { createRepositoryService } from './repositories.js';
import type { BacklogFilters } from './backlog-items.js';
import { createTaskReadService, type TaskReadServiceOptions } from './tasks-read.js';

const BASIC_SEED = fileURLToPath(new URL('../../test/fixtures/basic-seed.json', import.meta.url));

const API: RepoRef = { forge: 'github', host: 'github.com', path: 'acme/api' };
const WEB: RepoRef = { forge: 'github', host: 'github.com', path: 'acme/web' };
const BARE: RepoRef = { forge: 'github', host: 'github.com', path: 'acme/bare' };
const GONE: RepoRef = { forge: 'github', host: 'github.com', path: 'acme/gone' };

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Backlog order of the basic seed, as `listBacklog()` returns it. */
const BACKLOG_ORDER = [
  'acme/api#5', // critical
  'acme/api#3', // high, 2026-11-03
  'acme/api#7', // high (and low), 2026-11-20
  'acme/web#1', // normal, 2026-11-04
  'acme/web#2', // normal, 2026-11-05
  'acme/api#6', // normal, 2026-11-10
  'acme/web#4', // normal, 2026-11-21
  'acme/api#4', // low, 2026-11-06
  'acme/web#3', // low, 2026-11-12
];

function memoryStore(repos: readonly RepoRef[], team?: string): UserConfigStore {
  const config: UserConfig = {
    version: 1,
    repos: [...repos],
    ...(team === undefined ? {} : { team }),
  };
  return { read: () => Promise.resolve(config), write: () => Promise.resolve() };
}

/** Counts the calls made to each forge method. */
function counting(forge: ForgeClient): { client: ForgeClient; calls: Map<string, number> } {
  const calls = new Map<string, number>();
  const client = new Proxy(forge, {
    get(target, property, receiver) {
      const value: unknown = Reflect.get(target, property, receiver);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]): unknown => {
        calls.set(String(property), (calls.get(String(property)) ?? 0) + 1);
        return (value as (...args: unknown[]) => unknown).apply(target, args);
      };
    },
  });
  return { client, calls };
}

const total = (calls: Map<string, number>): number =>
  [...calls.values()].reduce((sum, count) => sum + count, 0);

async function basicSeed(extraRepos: FakeForgeSeed['repos'] = []): Promise<FakeForgeSeed> {
  const seed = await loadFakeForgeSeed(BASIC_SEED);
  return { ...seed, repos: [...(seed.repos ?? []), ...extraRepos] };
}

async function setup(
  options: {
    repos?: readonly RepoRef[];
    seed?: FakeForgeSeed;
    now?: string;
    service?: Partial<TaskReadServiceOptions>;
    team?: string;
    /** Rules reads wait for it: what is read before it resolves is read while the rules are. */
    rulesGate?: Promise<void> | (() => Promise<void>);
  } = {},
) {
  const forge: FakeForge = createFakeForge(
    options.seed ?? (await basicSeed()),
    options.now === undefined ? {} : { now: options.now },
  );
  const { client, calls } = counting(forge);
  const config = memoryStore(options.repos ?? [API, WEB], options.team);
  const forgeProvider = () => client;
  const repositories = createRepositoryService({
    config,
    forgeProvider,
    provisionLabels: () => Promise.resolve({ created: [], caseConflicts: [] }),
  });
  const { rulesGate } = options;
  const service = createTaskReadService({
    config,
    forgeProvider,
    repositories:
      rulesGate === undefined
        ? repositories
        : {
            getRules: async (repo) => {
              await (typeof rulesGate === 'function' ? rulesGate() : rulesGate);
              return repositories.getRules(repo);
            },
            rulesRefused: (repo) => repositories.rulesRefused(repo),
            refresh: () => repositories.refresh(),
          },
    ...options.service,
  });
  return { forge, calls, service };
}

describe('reads while the rules are read', () => {
  it('lists the open issues of the backlog without waiting for the rules', async () => {
    const rules = Promise.withResolvers<void>();
    const { service, calls } = await setup({ rulesGate: rules.promise });

    const backlog = service.listBacklog();
    await vi.waitFor(() => expect(calls.get('listOpenIssues')).toBe(2));
    rules.resolve();

    expect((await backlog).items.map((item) => item.ref)).toEqual(BACKLOG_ORDER);
    expect(calls.get('listOpenIssues')).toBe(2);
  });

  it('reads the issue, its comments, events and change requests without waiting for the rules', async () => {
    const rules = Promise.withResolvers<void>();
    const { service, calls } = await setup({ rulesGate: rules.promise });

    const task = service.getTask({ repo: API, number: 3 });
    await vi.waitFor(() => {
      for (const method of [
        'getIssue',
        'listComments',
        'listLabelEvents',
        'listStateEvents',
        'listMilestones',
        'getLinkedChangeRequests',
      ]) {
        expect(calls.get(method), method).toBe(1);
      }
    });
    rules.resolve();

    await expect(task).resolves.toMatchObject({ ok: true, task: { ref: 'acme/api#3' } });
    expect(calls.get('getIssue')).toBe(1);
  });

  it('answers task-not-found for a missing issue, whatever the other reads answer', async () => {
    const { service, forge } = await setup();
    // The other reads fail otherwise, and answer before the issue read does.
    const unavailable = () => Promise.reject(new Error('forge unavailable'));
    for (const method of [
      'listComments',
      'listLabelEvents',
      'listStateEvents',
      'getLinkedChangeRequests',
    ] as const) {
      vi.spyOn(forge, method).mockImplementation(unavailable);
    }
    const getIssue = forge.getIssue.bind(forge);
    vi.spyOn(forge, 'getIssue').mockImplementation(async (path, number) => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      return getIssue(path, number);
    });

    await expect(service.getTask({ repo: API, number: 999 })).resolves.toMatchObject({
      ok: false,
      code: 'task-not-found',
    });
  });

  it('lists the issues of a sprint without waiting for the rules or reading the milestones', async () => {
    const rules = Promise.withResolvers<void>();
    const { service, calls } = await setup({ rulesGate: rules.promise });

    const sprint = service.listSprintTasks(2);
    await vi.waitFor(() => expect(calls.get('listIssuesByMilestone')).toBe(2));
    rules.resolve();

    expect((await sprint).items.length).toBeGreaterThan(0);
    expect(calls.get('listMilestones')).toBeUndefined();
  });

  it('reads no issue of a repository whose known milestones lack the sprint', async () => {
    const { service, calls } = await setup();
    // The backlog read the milestones of acme/api: a task of it is in a sprint of another team.
    await service.listAvailableForAgents();
    calls.clear();

    await service.listSprintTasks(99);
    expect(calls.get('listIssuesByMilestone')).toBeUndefined();
  });

  it('reports a repository whose rules cannot be read, not its reads made ahead', async () => {
    const { service } = await setup({
      repos: [API, BARE, WEB, GONE],
      seed: await basicSeed([{ path: 'acme/bare' }]),
    });
    const backlog = await service.listBacklog();
    expect(backlog.warnings).toEqual([
      expect.objectContaining({ repo: BARE, code: 'missing-rules' }),
      expect.objectContaining({ repo: GONE, code: 'repo-not-found' }),
    ]);
    const sprint = await service.listSprintTasks(2);
    expect(sprint.warnings).toEqual([
      expect.objectContaining({ repo: BARE, code: 'missing-rules' }),
      expect.objectContaining({ repo: GONE, code: 'repo-not-found' }),
    ]);
    await expect(service.getTask({ repo: BARE, number: 1 })).resolves.toMatchObject({
      ok: false,
      code: 'missing-rules',
    });
    await expect(service.getTask({ repo: GONE, number: 1 })).resolves.toMatchObject({
      ok: false,
      code: 'repo-not-found',
    });
  });

  it('reports invalid rules, not the reads made ahead', async () => {
    const { service } = await setup({
      repos: [BARE, WEB],
      seed: await basicSeed([{ path: 'acme/bare', files: { '.kanbai.yaml': 'version: 2\n' } }]),
    });

    const { warnings } = await service.listBacklog();
    expect(warnings).toEqual([expect.objectContaining({ repo: BARE, code: 'invalid-rules' })]);
    await expect(service.getTask({ repo: BARE, number: 1 })).resolves.toMatchObject({
      ok: false,
      code: 'invalid-rules',
    });
  });

  it('reads the forge again once refused rules are fixed', async () => {
    const rules = Promise.withResolvers<void>();
    const { service, forge, calls } = await setup({ repos: [API], rulesGate: rules.promise });
    const readFile = forge.readFile.bind(forge);
    const rulesFile = vi.spyOn(forge, 'readFile').mockResolvedValue(null);

    // Every screen reads ahead before the rules turn out missing.
    const broken = Promise.all([
      service.listBacklog(),
      service.listSprintTasks(2),
      service.getTask({ repo: API, number: 3 }),
    ]);
    await vi.waitFor(() => {
      for (const method of [
        'listOpenIssues',
        'listIssuesByMilestone',
        'getIssue',
        'listMilestones',
      ]) {
        expect(calls.get(method), method).toBe(1);
      }
    });
    rules.resolve();
    const [backlog, sprint, task] = await broken;
    const missing = [expect.objectContaining({ code: 'missing-rules' })];
    expect(backlog.warnings).toEqual(missing);
    expect(sprint.warnings).toEqual(missing);
    expect(task).toMatchObject({ ok: false, code: 'missing-rules' });
    rulesFile.mockImplementation(readFile);

    // Fixed on the forge in between: issue 5 is closed, issue 3 renamed and moved to a new sprint.
    await forge.updateIssue('acme/api', 5, { state: 'closed' });
    await forge.createMilestone('acme/api', { title: 'Sprint 9', description: '' });
    await forge.updateIssue('acme/api', 3, {
      title: 'Renamed while the rules were broken',
      milestone: 'Sprint 9',
    });
    const fixed = await service.listBacklog();
    expect(fixed.warnings).toEqual([]);
    expect(fixed.items.map((item) => item.ref)).not.toContain('acme/api#5');
    await expect(service.getTask({ repo: API, number: 3 })).resolves.toMatchObject({
      ok: true,
      task: { title: 'Renamed while the rules were broken' },
    });
    const refs = async (number: number) =>
      (await service.listSprintTasks(number)).items.map((item) => item.ref);
    expect(await refs(2)).not.toContain('acme/api#3');
    expect(await refs(9)).toContain('acme/api#3');
  });

  it('forgets the reads made ahead when the rules read fails', async () => {
    const { service, forge } = await setup({ repos: [API] });
    vi.spyOn(forge, 'readFile').mockRejectedValueOnce(new Error('forge unavailable'));

    const failed = await service.listBacklog();
    expect(failed.warnings).toHaveLength(1);
    await forge.updateIssue('acme/api', 5, { state: 'closed' });
    const read = await service.listBacklog();
    expect(read.warnings).toEqual([]);
    expect(read.items.map((item) => item.ref)).not.toContain('acme/api#5');
  });

  it('reads nothing ahead for a repository whose rules were refused, until a refresh', async () => {
    const { service, calls } = await setup({
      repos: [BARE],
      seed: await basicSeed([{ path: 'acme/bare' }]),
    });

    await service.listBacklog();
    await service.listBacklog();
    await service.listSprintTasks(2);
    await service.getTask({ repo: BARE, number: 1 });
    // The first read could not know: the next ones do.
    expect(calls.get('listOpenIssues')).toBe(1);
    expect(calls.get('listIssuesByMilestone')).toBeUndefined();
    expect(calls.get('getIssue')).toBeUndefined();

    service.refreshAll();
    await service.listBacklog();
    expect(calls.get('listOpenIssues')).toBe(2);
  });

  it('reads ahead again once the rules of a refused repository are read', async () => {
    let rules = Promise.resolve();
    const { service, forge, calls } = await setup({ repos: [API], rulesGate: () => rules });
    const readFile = forge.readFile.bind(forge);
    const rulesFile = vi.spyOn(forge, 'readFile').mockResolvedValue(null);
    await service.listBacklog();
    rulesFile.mockImplementation(readFile);
    // Read after the rules, which are fixed.
    await expect(service.listBacklog()).resolves.toMatchObject({ warnings: [] });
    calls.clear();

    const gate = Promise.withResolvers<void>();
    rules = gate.promise;
    const task = service.getTask({ repo: API, number: 3 });
    await vi.waitFor(() => expect(calls.get('getIssue')).toBe(1));
    gate.resolve();
    await expect(task).resolves.toMatchObject({ ok: true });
  });

  it('lists the sprint even when a milestones read started elsewhere fails', async () => {
    const { service, forge } = await setup();
    const failure = Promise.withResolvers<void>();
    const milestones = vi.spyOn(forge, 'listMilestones').mockImplementation(async () => {
      await failure.promise;
      throw new Error('milestones unavailable');
    });

    // The agents' list reads the milestones of every repository to find the active sprint.
    const agents = service.listAvailableForAgents();
    await vi.waitFor(() => expect(milestones).toHaveBeenCalled());
    const sprint = service.listSprintTasks(2);
    // The sprint read waits for that milestones read before it fails.
    await new Promise((resolve) => setTimeout(resolve, 10));
    failure.resolve();

    const { items, warnings } = await sprint;
    expect(items.length).toBeGreaterThan(0);
    expect(warnings).toEqual([]);
    await agents;
  });
});

describe('listBacklog', () => {
  it('lists the open issues of every followed repository in backlog order', async () => {
    const { service } = await setup();
    const { items, warnings } = await service.listBacklog();

    expect(warnings).toEqual([]);
    expect(items.map((item) => item.ref)).toEqual(BACKLOG_ORDER);
    expect(items.find((item) => item.ref === 'acme/api#3')).toEqual({
      ref: 'acme/api#3',
      repo: API,
      number: 3,
      title: 'Fix the password reset email',
      url: 'https://github.com/acme/api/issues/3',
      createdAt: '2026-11-03T09:00:00Z',
      updatedAt: expect.any(String) as string,
      status: 'in-progress',
      blocked: false,
      paused: false,
      type: 'bugfix',
      team: null,
      priority: 'high',
      estimate: 3,
      assignee: expect.objectContaining({ login: 'alice' }) as object,
      milestone: 'Sprint 2',
      otherSprint: null,
      nextSprintTeams: [],
      nextSprint: false,
      missingStoryPoints: false,
      ready: true,
      readyReasons: [],
      anomalies: [],
    });
  });

  it('sorts on the creation or update date when asked, after filtering', async () => {
    const { service } = await setup();
    const time = (value: string) => Date.parse(value);
    const newest = (await service.listBacklog({ repo: ['acme/api'] }, 'newest')).items;
    expect(newest.length).toBeGreaterThan(2);
    expect(newest.every((item) => item.repo.path === 'acme/api')).toBe(true);
    expect(newest.map((item) => time(item.createdAt))).toEqual(
      newest.map((item) => time(item.createdAt)).toSorted((a, b) => b - a),
    );

    const oldest = (await service.listBacklog({}, 'oldest')).items;
    expect(oldest.map((item) => time(item.createdAt))).toEqual(
      oldest.map((item) => time(item.createdAt)).toSorted((a, b) => a - b),
    );

    const updated = (await service.listBacklog({}, 'recently-updated')).items;
    expect(updated.map((item) => time(item.updatedAt))).toEqual(
      updated.map((item) => time(item.updatedAt)).toSorted((a, b) => b - a),
    );
    expect((await service.listBacklog({}, 'priority')).items.map((item) => item.ref)).toEqual(
      BACKLOG_ORDER,
    );
  });

  it('computes readiness and keeps the ready label in line', async () => {
    const { forge, service } = await setup();
    const { items } = await service.listBacklog();
    const byRef = new Map(items.map((item) => [item.ref, item]));

    expect(items.filter((item) => item.ready).map((item) => item.ref)).toEqual([
      'acme/api#3',
      'acme/api#6',
      'acme/web#4',
      'acme/api#4',
      'acme/web#3',
    ]);
    expect(byRef.get('acme/api#5')?.readyReasons.map((reason) => reason.code)).toEqual(['blocked']);
    expect((await forge.getIssue('acme/api', 3)).labels).toContain('ready');
    expect((await forge.getIssue('acme/web', 4)).labels).toContain('ready');
    expect((await forge.getIssue('acme/api', 5)).labels).not.toContain('ready');
  });

  it('surfaces anomalies', async () => {
    const { service } = await setup();
    const { items } = await service.listBacklog();
    const codes = Object.fromEntries(
      items
        .filter((item) => item.anomalies.length > 0)
        .map((item) => [item.ref, item.anomalies.map((anomaly) => anomaly.code)]),
    );

    expect(codes).toEqual({
      'acme/api#7': ['missing-type', 'multiple-priorities', 'missing-dod'],
      'acme/web#1': ['multiple-types', 'multiple-story-points'],
      'acme/web#2': ['unknown-type', 'invalid-story-points'],
      'acme/web#3': ['multiple-assignees'],
    });
  });

  const cases: [string, BacklogFilters, string[]][] = [
    [
      'repo by path',
      { repo: ['acme/web'] },
      ['acme/web#1', 'acme/web#2', 'acme/web#4', 'acme/web#3'],
    ],
    [
      'repo by host and path',
      { repo: ['GitHub.com/Acme/Web'] },
      ['acme/web#1', 'acme/web#2', 'acme/web#4', 'acme/web#3'],
    ],
    ['type', { type: ['bugfix'] }, ['acme/api#3', 'acme/web#3']],
    ['missing type', { type: [null] }, ['acme/api#7', 'acme/web#1']],
    ['priority', { priority: ['critical', 'low'] }, ['acme/api#5', 'acme/api#4', 'acme/web#3']],
    ['status', { status: ['in-progress'] }, ['acme/api#3']],
    ['assignee', { assignee: ['bob'] }, ['acme/api#5']],
    ['assignee, whatever the case of the login', { assignee: ['BOB'] }, ['acme/api#5']],
    [
      'assignee on a host, host and login case-insensitive',
      { assignee: [{ host: 'GitHub.com', login: 'Bob' }] },
      ['acme/api#5'],
    ],
    ['assignee on another host', { assignee: [{ host: 'gitlab.com', login: 'bob' }] }, []],
    [
      'unassigned',
      { assignee: [null] },
      ['acme/api#7', 'acme/web#1', 'acme/web#2', 'acme/api#6', 'acme/web#4', 'acme/api#4'],
    ],
    [
      'ready',
      { ready: [true] },
      ['acme/api#3', 'acme/api#6', 'acme/web#4', 'acme/api#4', 'acme/web#3'],
    ],
    ['not ready', { ready: [false] }, ['acme/api#5', 'acme/api#7', 'acme/web#1', 'acme/web#2']],
    ['blocked', { blocked: [true] }, ['acme/api#5']],
    ['milestone', { milestone: ['Sprint 2'] }, ['acme/api#5', 'acme/api#3', 'acme/web#3']],
    [
      'no milestone',
      { milestone: [null] },
      ['acme/api#7', 'acme/web#1', 'acme/web#2', 'acme/api#6', 'acme/web#4', 'acme/api#4'],
    ],
    ['sprint', { sprint: [2] }, ['acme/api#5', 'acme/api#3', 'acme/web#3']],
    ['other sprint', { sprint: [1] }, []],
    [
      'anomalies only',
      { anomaliesOnly: true },
      ['acme/api#7', 'acme/web#1', 'acme/web#2', 'acme/web#3'],
    ],
    ['empty filter', { status: [], repo: [] }, BACKLOG_ORDER],
    ['repo and ready', { repo: ['acme/web'], ready: [true] }, ['acme/web#4', 'acme/web#3']],
    [
      'priority and assignee, multi-valued',
      { priority: ['high', 'low'], assignee: ['alice', null] },
      ['acme/api#3', 'acme/api#7', 'acme/api#4', 'acme/web#3'],
    ],
    [
      'sprint, status and blocked',
      { sprint: [2], status: ['todo'], blocked: [false] },
      ['acme/web#3'],
    ],
    ['anomalies only and repo', { anomaliesOnly: true, repo: ['acme/api'] }, ['acme/api#7']],
  ];

  it.each(cases)('filters by %s', async (_name, filters, expected) => {
    const { service } = await setup();
    const { items } = await service.listBacklog(filters);
    expect(items.map((item) => item.ref)).toEqual(expected);
  });

  it('reports repositories with missing rules or that cannot be read as warnings', async () => {
    const { service } = await setup({
      repos: [API, BARE, GONE],
      seed: await basicSeed([{ path: 'acme/bare' }]),
    });
    const { items, warnings } = await service.listBacklog();

    expect(items.map((item) => item.ref)).toEqual(
      BACKLOG_ORDER.filter((ref) => ref.startsWith('acme/api#')),
    );
    expect(warnings).toEqual([
      {
        repo: BARE,
        code: 'missing-rules',
        message: expect.stringContaining('.kanbai.yaml') as string,
      },
      {
        repo: GONE,
        code: 'repo-not-found',
        message: expect.stringContaining('acme/gone') as string,
      },
    ]);
  });

  it('reports a forge failure of one repository as a warning', async () => {
    const forge = createFakeForge(await basicSeed());
    const failing = new Proxy(forge, {
      get(target, property, receiver) {
        if (property === 'listOpenIssues') {
          return (path: string) =>
            path === 'acme/web'
              ? Promise.reject(new Error('Network down'))
              : target.listOpenIssues(path);
        }
        return Reflect.get(target, property, receiver) as unknown;
      },
    });
    const config = memoryStore([API, WEB]);
    const repositories = createRepositoryService({
      config,
      forgeProvider: () => failing,
      provisionLabels: () => Promise.resolve({ created: [], caseConflicts: [] }),
    });
    const service = createTaskReadService({ config, forgeProvider: () => failing, repositories });
    const { items, warnings } = await service.listBacklog();

    expect(items.every((item) => item.repo.path === 'acme/api')).toBe(true);
    expect(warnings).toEqual([
      {
        repo: WEB,
        code: 'unreachable',
        message: 'github.com/acme/web could not be read: Network down',
      },
    ]);
  });

  it('prefixes the reference with the host when two followed repositories share the path', async () => {
    const gitlab = createFakeForge({
      forge: 'gitlab',
      host: 'gitlab.example.com',
      repos: [
        {
          path: 'acme/api',
          files: {
            '.kanbai.yaml': 'version: 1\ntypes:\n  bugfix: { storyPoints: optional }\n',
          },
          issues: [{ number: 1, title: 'Fix it', labels: ['type:bugfix'] }],
        },
      ],
    });
    const github = createFakeForge(await basicSeed());
    const LAB: RepoRef = { forge: 'gitlab', host: 'gitlab.example.com', path: 'acme/api' };
    const config = memoryStore([API, LAB]);
    const forgeProvider = (kind: string) => (kind === 'gitlab' ? gitlab : github);
    const repositories = createRepositoryService({
      config,
      forgeProvider,
      provisionLabels: () => Promise.resolve({ created: [], caseConflicts: [] }),
    });
    const service = createTaskReadService({ config, forgeProvider, repositories });
    const { items } = await service.listBacklog({ priority: ['normal'] });

    expect(items.map((item) => item.ref)).toEqual([
      'github.com/acme/api#6',
      'gitlab.example.com/acme/api#1',
    ]);
  });

  it('keeps the references valid when a repository of the same path is followed later', async () => {
    const RULES = 'version: 1\ntypes:\n  bugfix: { storyPoints: optional }\n';
    const BODY = formatIssueBody({ description: '', definitionOfDone: ['Done'] });
    const issue = { title: 'Fix it', body: BODY, labels: ['type:bugfix'], milestone: 'Sprint 4' };
    const repo = {
      path: 'acme/api',
      files: { '.kanbai.yaml': RULES },
      milestones: [{ title: 'Sprint 4' }],
    };
    const github = createFakeForge({ repos: [{ ...repo, issues: [{ number: 1, ...issue }] }] });
    const gitlab = createFakeForge({
      forge: 'gitlab',
      host: 'gitlab.com',
      repos: [{ ...repo, issues: [{ number: 2, ...issue }] }],
    });
    const LAB: RepoRef = { forge: 'gitlab', host: 'gitlab.com', path: 'acme/api' };
    const followed: RepoRef[] = [API];
    const store: UserConfigStore = {
      read: () => Promise.resolve({ version: 1, repos: [...followed] }),
      write: () => Promise.resolve(),
    };
    const forgeProvider = (kind: string) => (kind === 'gitlab' ? gitlab : github);
    const repositories = createRepositoryService({
      config: store,
      forgeProvider,
      provisionLabels: () => Promise.resolve({ created: [], caseConflicts: [] }),
    });
    const service = createTaskReadService({ config: store, forgeProvider, repositories });
    const refs = async () => ({
      backlog: (await service.listBacklog()).items.map((item) => item.ref),
      sprint: (await service.listSprintTasks(4)).items.map((item) => item.ref),
      task: (await service.getTask({ repo: API, number: 1 })) as { task?: { ref: string } },
    });

    // Warms every cache of the GitHub repository.
    const before = await refs();
    expect(before.backlog).toEqual(['acme/api#1']);
    expect(before.sprint).toEqual(['acme/api#1']);
    expect(before.task.task?.ref).toBe('acme/api#1');

    followed.push(LAB);
    const after = await refs();
    const both = ['github.com/acme/api#1', 'gitlab.com/acme/api#2'];
    expect(after.backlog).toEqual(both);
    expect(after.sprint).toEqual(both);
    expect(after.task.task?.ref).toBe('github.com/acme/api#1');
    const lab = await service.getTask({ repo: LAB, number: 2 });
    expect(lab.ok && lab.task.ref).toBe('gitlab.com/acme/api#2');

    // Unfollowed again: back to the short references.
    followed.pop();
    const unfollowed = await refs();
    expect(unfollowed.backlog).toEqual(['acme/api#1']);
    expect(unfollowed.sprint).toEqual(['acme/api#1']);
    expect(unfollowed.task.task?.ref).toBe('acme/api#1');
  });

  it('computes readiness of at most `concurrency` tasks at the same time', async () => {
    const forge = createFakeForge(await basicSeed());
    let running = 0;
    let peak = 0;
    const slow = new Proxy(forge, {
      get(target, property, receiver) {
        if (property === 'addLabels') {
          return async (path: string, number: number, labels: readonly string[]) => {
            running += 1;
            peak = Math.max(peak, running);
            await new Promise((resolve) => setTimeout(resolve, 5));
            running -= 1;
            return target.addLabels(path, number, labels);
          };
        }
        return Reflect.get(target, property, receiver) as unknown;
      },
    });
    const config = memoryStore([API, WEB]);
    const repositories = createRepositoryService({
      config,
      forgeProvider: () => slow,
      provisionLabels: () => Promise.resolve({ created: [], caseConflicts: [] }),
    });
    const service = createTaskReadService({
      config,
      forgeProvider: () => slow,
      repositories,
      concurrency: 2,
    });
    expect((await service.listBacklog()).items).toHaveLength(9);
    expect(peak).toBe(2);
  });
});

describe('missingStoryPoints', () => {
  it('flags the tasks whose type requires story points and that have no estimate', async () => {
    const rules = `version: 1
types:
  bugfix: { storyPoints: required }
  documentation: { storyPoints: optional }
`;
    const { service } = await setup({
      repos: [API],
      seed: {
        repos: [
          {
            path: 'acme/api',
            files: { '.kanbai.yaml': rules },
            issues: [
              { number: 1, title: 'No estimate', labels: ['type:bugfix'] },
              { number: 2, title: 'Estimated', labels: ['type:bugfix', 'sp:3'] },
              { number: 3, title: 'Optional', labels: ['type:documentation'] },
              { number: 4, title: 'No type', labels: [] },
            ],
          },
        ],
      },
    });

    const { items } = await service.listBacklog();
    expect(Object.fromEntries(items.map((item) => [item.number, item.missingStoryPoints]))).toEqual(
      { 1: true, 2: false, 3: false, 4: true },
    );
  });
});

describe('warnings', () => {
  it('reports invalid rules as a warning', async () => {
    const { service } = await setup({
      repos: [BARE, WEB],
      seed: await basicSeed([{ path: 'acme/bare', files: { '.kanbai.yaml': 'version: 2\n' } }]),
    });
    const { items, warnings } = await service.listBacklog();
    expect(items).toHaveLength(4);
    expect(warnings).toEqual([
      { repo: BARE, code: 'invalid-rules', message: expect.stringContaining('invalid') as string },
    ]);
  });

  it('keeps listing a repository whose ready label writes fail', async () => {
    const forge = createFakeForge(await basicSeed());
    const readOnly = new Proxy(forge, {
      get(target, property, receiver) {
        if (property === 'addLabels' || property === 'removeLabels') {
          return () => Promise.reject(new Error('Must have admin rights'));
        }
        return Reflect.get(target, property, receiver) as unknown;
      },
    });
    const config = memoryStore([API, WEB]);
    const repositories = createRepositoryService({
      config,
      forgeProvider: () => readOnly,
      provisionLabels: () => Promise.resolve({ created: [], caseConflicts: [] }),
    });
    const service = createTaskReadService({ config, forgeProvider: () => readOnly, repositories });

    const { items, warnings } = await service.listBacklog();
    expect(items.map((item) => item.ref)).toEqual(BACKLOG_ORDER);
    expect(items.filter((item) => item.ready).map((item) => item.ref)).toEqual([
      'acme/api#3',
      'acme/api#6',
      'acme/web#4',
      'acme/api#4',
      'acme/web#3',
    ]);
    // acme/api#4 already has the label: nothing to write.
    const message = (ref: string) =>
      `KanbAI could not bring the ready label of ${ref} in line: Must have admin rights`;
    expect(warnings).toEqual([
      { repo: API, code: 'readiness-sync-failed', message: message('acme/api#3') },
      { repo: API, code: 'readiness-sync-failed', message: message('acme/api#6') },
      { repo: WEB, code: 'readiness-sync-failed', message: message('acme/web#3') },
      { repo: WEB, code: 'readiness-sync-failed', message: message('acme/web#4') },
    ]);
    const detail = await service.getTask({ repo: API, number: 3 });
    expect(detail).toMatchObject({
      ok: true,
      task: { ready: true },
      warnings: [{ code: 'readiness-sync-failed' }],
    });
  });

  it('keeps reporting failed label provisioning until it succeeds', async () => {
    const forge = createFakeForge(await basicSeed());
    const config = memoryStore([API]);
    let fail = true;
    const repositories = createRepositoryService({
      config,
      forgeProvider: () => forge,
      provisionLabels: () =>
        fail
          ? Promise.reject(new Error('Forbidden'))
          : Promise.resolve({ created: [], caseConflicts: [] }),
    });
    const service = createTaskReadService({ config, forgeProvider: () => forge, repositories });
    const warning = {
      repo: API,
      code: 'label-provisioning-failed',
      message: 'The KanbAI labels of github.com/acme/api could not be created: Forbidden',
    };

    expect((await service.listBacklog()).warnings).toEqual([warning]);
    expect((await service.listBacklog()).warnings).toEqual([warning]);
    expect(await service.getTask({ repo: API, number: 3 })).toMatchObject({ warnings: [warning] });

    fail = false;
    service.refreshAll();
    expect((await service.listBacklog()).warnings).toEqual([]);
  });
});

describe('cache', () => {
  it('serves a second listBacklog from memory, and reads again after invalidate', async () => {
    const { service, calls } = await setup();
    const first = await service.listBacklog();
    const afterFirst = total(calls);

    const second = await service.listBacklog({ repo: ['acme/api'] });
    expect(total(calls)).toBe(afterFirst);
    expect(second.items).toEqual(first.items.filter((item) => item.repo.path === 'acme/api'));

    const listed = calls.get('listOpenIssues');
    service.invalidate(API);
    await service.listBacklog();
    expect(calls.get('listOpenIssues')).toBe((listed ?? 0) + 1);
  });

  it('shows changes made on the forge after invalidate, not before', async () => {
    const { forge, service } = await setup();
    await service.listBacklog();
    await forge.editAsUser('acme/api', 4, 'bob', { assignee: 'bob' });

    const cached = await service.listBacklog({ assignee: ['bob'] });
    expect(cached.items.map((item) => item.ref)).toEqual(['acme/api#5']);

    service.invalidate(API);
    const fresh = await service.listBacklog({ assignee: ['bob'] });
    expect(fresh.items.map((item) => item.ref)).toEqual(['acme/api#5', 'acme/api#4']);
  });

  it('caches task details per repository, and refreshAll reads everything again', async () => {
    const { service, calls } = await setup();
    await service.getTask({ repo: API, number: 3 });
    const afterFirst = total(calls);
    await service.getTask({ repo: API, number: 3 });
    expect(total(calls)).toBe(afterFirst);

    service.refreshAll();
    await service.getTask({ repo: API, number: 3 });
    expect(calls.get('getIssue')).toBe(2);
    // The rules are read again too.
    expect(calls.get('readFile')).toBe(2);
  });
});

describe('listAvailableForAgents', () => {
  it('lists To do, unassigned, not blocked tasks of the active sprint', async () => {
    const { forge, service } = await setup();
    // Sprint 2 already holds acme/api#3 (in progress, assigned), acme/api#5 (blocked, assigned)
    // and acme/web#3 (to do, assigned).
    await forge.editAsUser('acme/web', 4, 'bob', { milestone: 'Sprint 2' });
    await forge.editAsUser('acme/web', 1, 'bob', { milestone: 'Sprint 2', addLabels: ['blocked'] });
    await forge.editAsUser('acme/web', 2, 'bob', {
      milestone: 'Sprint 2',
      addLabels: ['status:in-progress'],
    });
    // acme/api#4 and acme/api#6 are To do and unassigned, but in no sprint.

    const result = await service.listAvailableForAgents();
    expect(result.sprint).toBe(2);
    expect(result.items.map((item) => item.ref)).toEqual(['acme/web#4']);
    expect(result.warnings).toEqual([]);
  });

  it('returns nothing when there is no active sprint', async () => {
    const { forge, service } = await setup();
    await forge.updateMilestone('acme/api', 'Sprint 2', { state: 'closed' });
    await forge.updateMilestone('acme/web', 'Sprint 2', { state: 'closed' });
    expect(await service.listAvailableForAgents()).toEqual({
      sprint: null,
      team: null,
      items: [],
      warnings: [],
    });
  });
});

describe('listSprintTasks', () => {
  const RULES = 'version: 1\ntypes:\n  bugfix: { storyPoints: optional }\n';
  const BODY = formatIssueBody({ description: '', definitionOfDone: ['Done'] });
  const start = (sprint: number) => ({
    author: 'me',
    createdAt: '2026-11-02T09:00:00Z',
    body: formatStartComment({ sprint, statusAtStart: 'todo', estimatedSp: 3, plannedSp: 3 }),
  });
  const added = {
    author: 'me',
    createdAt: '2026-11-03T09:00:00Z',
    body: formatAddedComment({ sprint: 4, statusAtEntry: 'todo', estimatedSp: 1 }),
  };
  const sprintIssue = (number: number, labels: string[], extra: Partial<FakeIssueSeed> = {}) => ({
    number,
    title: `Task ${String(number)}`,
    body: BODY,
    labels: ['type:bugfix', ...labels],
    milestone: 'Sprint 4',
    createdAt: `2026-11-0${String(number)}T09:00:00Z`,
    ...extra,
  });
  const seed: FakeForgeSeed = {
    repos: [
      {
        path: 'acme/api',
        files: { '.kanbai.yaml': RULES },
        milestones: [
          { title: 'Sprint 3', state: 'closed' },
          { title: 'Sprint 4' },
          { title: 'Later' },
        ],
        issues: [
          sprintIssue(1, ['priority:low'], { state: 'closed', comments: [start(4)] }),
          sprintIssue(2, ['priority:critical', 'blocked'], {
            assignees: ['alice'],
            comments: [start(4)],
          }),
          // Added during the sprint: Not planned even with a start comment of another sprint.
          sprintIssue(3, ['abandoned'], { state: 'closed', comments: [start(3), added] }),
          // Attached to the milestone on the forge, without any KanbAI comment.
          sprintIssue(4, ['status:in-progress']),
          sprintIssue(5, [], { milestone: 'Sprint 3', state: 'closed', comments: [start(3)] }),
          sprintIssue(6, [], { milestone: 'Later' }),
        ],
      },
      // Followed, without the Sprint 4 milestone.
      {
        path: 'acme/web',
        files: { '.kanbai.yaml': RULES },
        issues: [{ number: 1, title: 'Elsewhere', body: BODY, labels: ['type:bugfix'] }],
      },
    ],
  };

  it('lists the open and closed tasks of the sprint, in backlog order, with whether they were planned', async () => {
    const { service } = await setup({ seed });
    const result = await service.listSprintTasks(4);
    expect(result.sprint).toBe(4);
    expect(result.warnings).toEqual([]);
    expect(
      result.items.map((item) => ({
        ref: item.ref,
        status: item.status,
        blocked: item.blocked,
        assignee: item.assignee?.login ?? null,
        planned: item.planned,
      })),
    ).toEqual([
      { ref: 'acme/api#2', status: 'todo', blocked: true, assignee: 'alice', planned: true },
      { ref: 'acme/api#3', status: 'abandoned', blocked: false, assignee: null, planned: false },
      { ref: 'acme/api#4', status: 'in-progress', blocked: false, assignee: null, planned: false },
      { ref: 'acme/api#1', status: 'done', blocked: false, assignee: null, planned: true },
    ]);
  });

  it('gives the Kanban and the task sprint history the same Planned value', async () => {
    const unreadable = (comment: { author: string; createdAt: string; body: string }) => ({
      ...comment,
      body: comment.body.replace(/\| 3 \||\| 1 \|/, '| three |'),
    });
    const closing = {
      author: 'me',
      createdAt: '2026-11-20T09:00:00Z',
      body: formatClosingComment({
        sprint: 4,
        statusAtStart: 'todo',
        statusAtEnd: 'done',
        estimatedSpAtStart: 3,
        plannedSp: 3,
        doneSp: 3,
        remainingSp: 0,
        revisedTotal: 3,
        comment: null,
      }),
    };
    const repo = seed.repos?.[0];
    if (repo === undefined) throw new Error('missing repo');
    const { service } = await setup({
      seed: {
        repos: [
          {
            ...repo,
            issues: [
              sprintIssue(1, [], { comments: [start(4), unreadable(added)] }),
              sprintIssue(2, [], { comments: [unreadable(start(4))] }),
              // An unreadable closing comment loses no start value: still planned.
              sprintIssue(3, [], { comments: [start(4), unreadable(closing)] }),
              // Started, detached from the milestone on the forge, then added again.
              sprintIssue(4, [], { comments: [start(4), added] }),
              sprintIssue(5, [], { comments: [start(4)] }),
            ],
          },
        ],
      },
    });
    const expected = {
      'acme/api#1': false,
      'acme/api#2': false,
      'acme/api#3': true,
      'acme/api#4': false,
      'acme/api#5': true,
    };
    const result = await service.listSprintTasks(4);
    expect(Object.fromEntries(result.items.map((item) => [item.ref, item.planned]))).toEqual(
      expected,
    );

    const history: Record<string, boolean> = {};
    for (const number of [1, 2, 3, 4, 5]) {
      const read = await service.getTask({ repo: API, number });
      if (!read.ok) throw new Error(read.message);
      const sprint = read.task.sprintHistory.find((entry) => entry.sprint === 4);
      if (sprint === undefined) throw new Error('missing sprint 4');
      history[read.task.ref] = !sprint.notPlanned;
    }
    expect(history).toEqual(expected);
  });

  it('applies the backlog filters', async () => {
    const { service } = await setup({ seed });
    const refs = async (filters: BacklogFilters) =>
      (await service.listSprintTasks(4, filters)).items.map((item) => item.ref);
    expect(await refs({ status: ['done', 'abandoned'] })).toEqual(['acme/api#3', 'acme/api#1']);
    expect(await refs({ assignee: [null], blocked: [false] })).toEqual([
      'acme/api#3',
      'acme/api#4',
      'acme/api#1',
    ]);
    expect(await refs({ repo: ['acme/web'] })).toEqual([]);
  });

  it('reads a closed sprint the same way, and caches the reads until invalidated', async () => {
    const { service, calls } = await setup({ seed });
    expect((await service.listSprintTasks(3)).items.map((item) => item.ref)).toEqual([
      'acme/api#5',
    ]);
    const before = total(calls);
    await service.listSprintTasks(3);
    expect(total(calls)).toBe(before);
    service.invalidate(API);
    await service.listSprintTasks(3);
    expect(total(calls)).toBeGreaterThan(before);
  });

  it('reports a repository that cannot be read as a warning', async () => {
    const { service } = await setup({ seed, repos: [API, GONE] });
    const result = await service.listSprintTasks(4);
    expect(result.items).toHaveLength(4);
    expect(result.warnings).toMatchObject([{ repo: GONE, code: 'repo-not-found' }]);
  });
});

describe('getTask', () => {
  it('returns block cycles and sprint history', async () => {
    const { forge, service } = await setup({ now: '2026-11-20T09:00:00Z' });
    const path = 'acme/api';
    // acme/api#5 was blocked by bob on 2026-11-18 ("Waiting for the staging database.") and is
    // planned in the active Sprint 2. It was added to the closed Sprint 1 and carried over.
    await forge.commentAsUser(
      path,
      5,
      'alice',
      formatAddedComment({ sprint: 1, statusAtEntry: 'todo', estimatedSp: 8 }),
    );
    await forge.commentAsUser(
      path,
      5,
      'alice',
      formatClosingComment({
        sprint: 1,
        statusAtStart: 'not-planned',
        statusAtEnd: 'todo',
        estimatedSpAtStart: 8,
        plannedSp: null,
        doneSp: 0,
        remainingSp: 8,
        revisedTotal: 8,
        comment: 'Not started.',
      }),
    );
    // First cycle ends: carol unblocks.
    await forge.editAsUser(path, 5, 'carol', { removeLabels: ['blocked'] });
    await forge.commentAsUser(path, 5, 'carol', formatUnblockedComment());
    // Second cycle: dave blocks again a day later, the comment one minute before the label.
    forge.advance(DAY);
    await forge.commentAsUser(
      path,
      5,
      'dave',
      formatBlockedComment('Waiting for the Node 24 image.'),
    );
    forge.advance(60_000);
    await forge.editAsUser(path, 5, 'dave', { addLabels: ['blocked'] });
    forge.advance(HOUR);
    await forge.editAsUser(path, 5, 'alice', { removeLabels: ['sp:8'], addLabels: ['sp:5'] });

    const result = await service.getTask({ repo: API, number: 5 });
    if (!result.ok) throw new Error(result.message);
    const { task } = result;

    expect(task).toMatchObject({
      ref: 'acme/api#5',
      title: 'Migrate the API to Node 24',
      authorLogin: 'alice',
      blocked: true,
      estimate: 5,
      description: '',
      definitionOfDone: {
        text: '- [ ] CI and production run Node 24',
        criteria: [{ text: 'CI and production run Node 24', checked: false }],
      },
      ready: false,
    });

    expect(task.blockHistory).toEqual([
      {
        blockedAt: '2026-11-18T11:00:00Z',
        blockedBy: 'bob',
        reason: 'Waiting for the staging database.',
        unblockedAt: '2026-11-20T09:00:00.000Z',
        unblockedBy: 'carol',
      },
      {
        blockedAt: '2026-11-21T09:01:00.000Z',
        blockedBy: 'dave',
        reason: 'Waiting for the Node 24 image.',
        unblockedAt: null,
        unblockedBy: null,
      },
    ]);

    expect(task.sprintHistory).toEqual([
      {
        sprint: 1,
        team: null,
        milestoneState: 'closed',
        current: false,
        start: null,
        added: { kind: 'added', sprint: 1, team: null, statusAtEntry: 'todo', estimatedSp: 8 },
        closing: expect.objectContaining({
          kind: 'closing',
          sprint: 1,
          comment: 'Not started.',
        }) as object,
        corrupted: [],
        notPlanned: true,
        removed: false,
      },
      {
        sprint: 2,
        team: null,
        milestoneState: 'open',
        current: true,
        start: {
          kind: 'start',
          sprint: 2,
          team: null,
          statusAtStart: 'todo',
          estimatedSp: 8,
          plannedSp: 5,
        },
        added: null,
        closing: null,
        corrupted: [],
        notPlanned: false,
        removed: false,
      },
    ]);

    // Generated comments are flagged and parsed.
    expect(task.comments.map((comment) => comment.record?.kind ?? null)).toEqual([
      'start',
      'blocked',
      'added',
      'closing',
      'unblocked',
      'blocked',
    ]);
    expect(task.comments.every((comment) => comment.generated)).toBe(true);
  });

  it('writes the ready label once when the backlog and the task load together', async () => {
    const forge = createFakeForge(await basicSeed());
    // The label write is slow: without a shared sync, both reads would find no ready label.
    const added: number[] = [];
    const slow = new Proxy(forge, {
      get(target, property, receiver) {
        if (property === 'addLabels') {
          return async (path: string, number: number, labels: readonly string[]) => {
            added.push(number);
            await new Promise((resolve) => setTimeout(resolve, 10));
            return target.addLabels(path, number, labels);
          };
        }
        return Reflect.get(target, property, receiver) as unknown;
      },
    });
    const config = memoryStore([API]);
    const repositories = createRepositoryService({
      config,
      forgeProvider: () => slow,
      provisionLabels: () => Promise.resolve({ created: [], caseConflicts: [] }),
    });
    const service = createTaskReadService({
      config,
      forgeProvider: () => slow,
      repositories,
      concurrency: 8,
    });
    await Promise.all([service.listBacklog(), service.getTask({ repo: API, number: 3 })]);
    expect(added.filter((number) => number === 3)).toHaveLength(1);
    expect((await forge.getIssue('acme/api', 3)).labels).toContain('ready');
  });

  it('flags human comments, marks a task attached on the forge as Not planned, gives closing hints', async () => {
    const { forge, service } = await setup();
    await forge.commentAsUser(
      'acme/api',
      3,
      'bob',
      'Looks good, see **KanbAI · Blocked** for later.',
    );
    await forge.editAsUser('acme/api', 4, 'bob', { milestone: 'Sprint 2' });

    const fix = await service.getTask({ repo: API, number: 3 });
    if (!fix.ok) throw new Error(fix.message);
    expect(fix.task.comments.at(-1)).toMatchObject({
      author: 'bob',
      generated: false,
      record: null,
    });
    expect(fix.task.linkedChangeRequests).toEqual([
      {
        url: 'https://github.com/acme/api/pull/8',
        path: 'acme/api',
        number: 8,
        title: 'Rate limit the login endpoint',
        merged: false,
        closes: true,
      },
    ]);

    // #11 only mentions #7 (`Refs #7`): linked, but it will not close it.
    const slow = await service.getTask({ repo: API, number: 7 });
    if (!slow.ok) throw new Error(slow.message);
    expect(slow.task.linkedChangeRequests).toEqual([
      {
        url: 'https://github.com/acme/api/pull/11',
        path: 'acme/api',
        number: 11,
        title: 'Try a new cache layer',
        merged: false,
        closes: false,
      },
    ]);

    const docs = await service.getTask({ repo: API, number: 4 });
    if (!docs.ok) throw new Error(docs.message);
    expect(docs.task.sprintHistory).toEqual([
      expect.objectContaining({ sprint: 2, current: true, start: null, notPlanned: true }),
    ]);
  });

  it('reads closed tasks', async () => {
    const { service } = await setup();
    const result = await service.getTask({ repo: { ...API, path: 'Acme/API' }, number: 1 });
    if (!result.ok) throw new Error(result.message);
    expect(result.task).toMatchObject({ ref: 'acme/api#1', status: 'done', ready: false });
    expect(result.task.sprintHistory).toEqual([
      expect.objectContaining({ sprint: 1, milestoneState: 'closed', notPlanned: false }),
    ]);
  });

  it('refuses unknown tasks and repositories that are not followed', async () => {
    const { service } = await setup();
    expect(await service.getTask({ repo: API, number: 99 })).toMatchObject({
      ok: false,
      code: 'task-not-found',
    });
    expect(await service.getTask({ repo: BARE, number: 1 })).toMatchObject({
      ok: false,
      code: 'not-followed',
    });
  });

  it('refuses a task of a repository whose rules are missing', async () => {
    const { service } = await setup({
      repos: [BARE],
      seed: await basicSeed([{ path: 'acme/bare', issues: [{ number: 1, title: 'Hi' }] }]),
    });
    expect(await service.getTask({ repo: BARE, number: 1 })).toMatchObject({
      ok: false,
      code: 'missing-rules',
    });
  });
});

describe('noteAttached', () => {
  it('shows the issues KanbAI attached to a sprint while the forge does not list them yet', async () => {
    const { forge, service } = await setup();
    // The forge lists the milestone's issues late, as GitHub does right after the attachment.
    vi.spyOn(forge, 'listIssuesByMilestone').mockResolvedValue([]);
    const refsOf = async () => (await service.listSprintTasks(2)).items.map((item) => item.ref);
    expect(await refsOf()).toEqual([]);

    service.noteAttached(API, { sprint: 2, team: null }, [3, 99]);
    service.invalidate(API);
    // #3 is in the milestone; #99 does not exist and is left out, not thrown.
    expect(await refsOf()).toEqual(['acme/api#3']);
  });
});

describe('team scope', () => {
  const SHARED: RepoRef = { forge: 'github', host: 'github.com', path: 'acme/shared' };
  const body = formatIssueBody({ description: '', definitionOfDone: ['Done'] });
  const issue = (number: number, labels: string[]): FakeIssueSeed => ({
    number,
    title: `Task ${String(number)}`,
    body,
    author: 'carol',
    labels: ['type:bugfix', ...labels],
    createdAt: `2026-11-0${String(number)}T09:00:00Z`,
  });
  const sharedSeed = (teams: string): FakeForgeSeed => ({
    repos: [
      {
        path: 'acme/shared',
        files: {
          '.kanbai.yaml': `version: 1\ntypes:\n  bugfix: { storyPoints: optional }\nteams: ${teams}\n`,
        },
        issues: [
          issue(1, ['team:api']),
          issue(2, ['team:web']),
          issue(3, []),
          issue(4, ['team:api', 'team:web']),
          issue(5, ['team:mobile']),
        ],
      },
    ],
  });

  it('hides the tasks of other teams and keeps those it cannot attribute', async () => {
    const { service } = await setup({
      seed: sharedSeed('[api, web]'),
      repos: [SHARED],
      team: 'api',
    });
    const { items, warnings } = await service.listBacklog();
    expect(warnings).toEqual([]);
    expect(items.map((item) => [item.number, item.team])).toEqual([
      [1, 'api'],
      [3, null],
      [4, null],
      [5, 'mobile'],
    ]);
    expect(items.find((item) => item.number === 3)?.readyReasons).toEqual([
      expect.objectContaining({ code: 'missing-team' }),
    ]);
    expect(items.find((item) => item.number === 1)?.ready).toBe(true);
  });

  it('shows every task to a user without team, and still shows a hidden task by reference', async () => {
    const all = await setup({ seed: sharedSeed('[api, web]'), repos: [SHARED] });
    expect((await all.service.listBacklog()).items.map((item) => item.number)).toEqual([
      1, 2, 3, 4, 5,
    ]);
    const api = await setup({ seed: sharedSeed('[api, web]'), repos: [SHARED], team: 'api' });
    expect(await api.service.getTask({ repo: SHARED, number: 2 })).toMatchObject({
      ok: true,
      task: { number: 2, team: 'web' },
    });
  });

  it('warns when the repository does not declare the team of the user', async () => {
    const { service } = await setup({
      seed: sharedSeed('[web, mobile]'),
      repos: [SHARED],
      team: 'api',
    });
    const { items, warnings } = await service.listBacklog();
    // team:api is an unknown team there: visible, with its anomaly.
    expect(items.map((item) => item.number)).toEqual([1, 3, 4]);
    expect(warnings).toEqual([
      expect.objectContaining({ repo: SHARED, code: 'team-not-declared' }),
    ]);
  });

  it("names the open sprint of another team a task is in, and not a closed one or the user's", async () => {
    const TOOLS: RepoRef = { forge: 'github', host: 'github.com', path: 'acme/tools' };
    const seed: FakeForgeSeed = {
      repos: [
        {
          path: 'acme/tools',
          files: {
            '.kanbai.yaml': `version: 1\ntypes:\n  bugfix: { storyPoints: optional }\n`,
          },
          milestones: [
            { title: 'Sprint 3 · web' },
            { title: 'Sprint 1 · web', state: 'closed' },
            { title: 'Sprint 2 · api' },
          ],
          issues: [
            { ...issue(1, []), milestone: 'Sprint 3 · web' },
            { ...issue(2, []), milestone: 'Sprint 1 · web' },
            { ...issue(3, []), milestone: 'Sprint 2 · api' },
            issue(4, []),
          ],
        },
      ],
    };
    const { service } = await setup({ seed, repos: [TOOLS], team: 'api' });
    const { items } = await service.listBacklog();
    expect(items.map((item) => [item.number, item.otherSprint])).toEqual([
      [1, 'Sprint 3 · web'],
      [2, null],
      [3, null],
      [4, null],
    ]);
    expect(await service.getTask({ repo: TOOLS, number: 1 })).toMatchObject({
      ok: true,
      task: { otherSprint: 'Sprint 3 · web' },
    });
  });

  it('warns when the milestones cannot be read to tell the sprints of other teams', async () => {
    const TOOLS: RepoRef = { forge: 'github', host: 'github.com', path: 'acme/tools' };
    const forge = createFakeForge({
      repos: [
        {
          path: 'acme/tools',
          files: {
            '.kanbai.yaml': `version: 1
types:
  bugfix: { storyPoints: optional }
`,
          },
          milestones: [{ title: 'Sprint 3 · web' }],
          issues: [{ ...issue(1, []), milestone: 'Sprint 3 · web' }, issue(2, [])],
        },
      ],
    });
    const failing = new Proxy(forge, {
      get(target, property, receiver) {
        if (property === 'listMilestones') {
          return () => Promise.reject(new Error('Network down'));
        }
        return Reflect.get(target, property, receiver) as unknown;
      },
    });
    const config = memoryStore([TOOLS], 'api');
    const repositories = createRepositoryService({
      config,
      forgeProvider: () => failing,
      provisionLabels: () => Promise.resolve({ created: [], caseConflicts: [] }),
    });
    const service = createTaskReadService({ config, forgeProvider: () => failing, repositories });

    const { items, warnings } = await service.listBacklog();
    expect(items.map((item) => [item.number, item.otherSprint])).toEqual([
      [1, null],
      [2, null],
    ]);
    expect(warnings).toEqual([
      {
        repo: TOOLS,
        code: 'other-sprints-unreadable',
        message:
          'The milestones of github.com/acme/tools could not be read: a task in a sprint of another team may be shown as available (Network down).',
      },
    ]);
  });

  it("offers the agents the tasks of the active sprint of the user's team only", async () => {
    const seed: FakeForgeSeed = {
      repos: [
        {
          path: 'acme/shared',
          files: {
            '.kanbai.yaml': `version: 1\ntypes:\n  bugfix: { storyPoints: optional }\nteams: [api, web]\n`,
          },
          milestones: [
            { title: 'Sprint 2 · api' },
            { title: 'Sprint 5 · web' },
            { title: 'Sprint 9' },
          ],
          issues: [
            { ...issue(1, ['team:api']), milestone: 'Sprint 2 · api' },
            { ...issue(2, ['team:web']), milestone: 'Sprint 5 · web' },
            { ...issue(3, []), milestone: 'Sprint 9' },
          ],
        },
      ],
    };
    const api = await setup({ seed, repos: [SHARED], team: 'api' });
    const available = await api.service.listAvailableForAgents();
    expect(available).toMatchObject({ sprint: 2, team: 'api' });
    expect(available.items.map((item) => item.number)).toEqual([1]);

    const none = await setup({ seed, repos: [SHARED] });
    const teamless = await none.service.listAvailableForAgents();
    expect(teamless).toMatchObject({ sprint: 9, team: null });
    expect(teamless.items.map((item) => item.number)).toEqual([3]);
  });
});
