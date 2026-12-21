import { describe, expect, it, vi } from 'vitest';
import { emptyUserConfig, type UserConfig, type UserConfigStore } from '../config/user-config.js';
import { formatIssueBody } from '../domain/issue-body.js';
import {
  formatAbandonedComment,
  formatAddedComment,
  formatBlockedComment,
  formatClosingComment,
  formatMilestoneDescription,
  formatStartComment,
  type MilestoneSummaryRow,
  type SprintClosingRecord,
} from '../domain/sprint-records.js';
import type { RepoRef, Status, TaskRef } from '../domain/types.js';
import { ForgeError } from '../forge/errors.js';
import { createFakeForge } from '../forge/fake-forge.js';
import type { FakeIssueSeed, FakeMilestoneSeed, FakeRepoSeed } from '../forge/fake-forge-seed.js';
import { createRepositoryService } from './repositories.js';
import { capacityWarning, expectedStatus, type MeetingReportRow } from './reports.js';
import { createSprintService } from './sprints.js';
import { createTaskReadService } from './tasks-read.js';

// ---------------------------------------------------------------------------------------------
// Pure rules

const history = (...sums: number[]) => sums.map((plannedDoneSp) => ({ plannedDoneSp }));

describe('capacityWarning', () => {
  it('never warns without history or with an average of 0', () => {
    expect(capacityWarning(10, [])).toBeNull();
    expect(capacityWarning(10, history(0, 0))).toBeNull();
  });

  it('does not warn at exactly 10 %, above or below the average', () => {
    expect(capacityWarning(11, history(10))).toBeNull();
    expect(capacityWarning(9, history(10))).toBeNull();
    // 0.33 is 10 % above 0.3, give or take float noise.
    expect(capacityWarning(0.33, history(0.3))).toBeNull();
  });

  it('warns strictly above 10 %, with the average and the deviation', () => {
    expect(capacityWarning(11.01, history(10))).toEqual({
      average: 10,
      deviation: expect.closeTo(0.101, 9) as number,
    });
    expect(capacityWarning(5, history(12, 10, 8))).toEqual({ average: 10, deviation: 0.5 });
    expect(capacityWarning(0, history(4))).toEqual({ average: 4, deviation: 1 });
  });
});

describe('expectedStatus', () => {
  it('is Not planned for a Not planned task, whatever its story points', () => {
    expect(expectedStatus({ planned: false, plannedSp: 3, estimateAtStart: 5 })).toBe(
      'not-planned',
    );
  });

  it('is In progress when the planned SP are below the estimate at start', () => {
    expect(expectedStatus({ planned: true, plannedSp: 3, estimateAtStart: 5 })).toBe('in-progress');
    expect(expectedStatus({ planned: true, plannedSp: 0, estimateAtStart: 0.5 })).toBe(
      'in-progress',
    );
  });

  it('is In progress when both are empty', () => {
    expect(expectedStatus({ planned: true, plannedSp: null, estimateAtStart: null })).toBe(
      'in-progress',
    );
  });

  it('is Done otherwise', () => {
    expect(expectedStatus({ planned: true, plannedSp: 5, estimateAtStart: 5 })).toBe('done');
    expect(expectedStatus({ planned: true, plannedSp: 0.1 + 0.2, estimateAtStart: 0.3 })).toBe(
      'done',
    );
    expect(expectedStatus({ planned: true, plannedSp: 2, estimateAtStart: null })).toBe('done');
  });
});

// ---------------------------------------------------------------------------------------------
// Fake forge

const RULES_YAML = `version: 1
types:
  bugfix: { storyPoints: required }
  documentation: { storyPoints: optional }
`;

const API: RepoRef = { forge: 'github', host: 'github.com', path: 'acme/api' };
const WEB: RepoRef = { forge: 'github', host: 'github.com', path: 'acme/web' };
const NOW = '2026-11-16T12:00:00.000Z';
const BODY = formatIssueBody({ description: 'Context.', definitionOfDone: ['Secret criterion'] });

/** Closed sprints 1 to 5 run in months 1 to 5. Sprint 6 is active since 2026-11-02. */
const startedOn = (sprint: number) => `2026-0${String(sprint)}-01`;
const closedOn = (sprint: number) => `2026-0${String(sprint)}-15`;
const at = (date: string) => `${date}T12:00:00.000Z`;

interface Closed {
  readonly sprint: number;
  readonly planned: boolean;
  readonly estimate: number | null;
  readonly plannedSp?: number | null;
  readonly statusAtEnd?: Status;
  readonly doneSp: number;
  readonly remainingSp?: number;
  readonly comment?: string;
}

function closingRecord(closed: Closed): SprintClosingRecord {
  const remainingSp = closed.remainingSp ?? 0;
  return {
    kind: 'closing',
    sprint: closed.sprint,
    team: null,
    statusAtStart: closed.planned ? 'todo' : 'not-planned',
    statusAtEnd: closed.statusAtEnd ?? 'done',
    estimatedSpAtStart: closed.estimate,
    plannedSp: closed.planned ? (closed.plannedSp ?? closed.estimate) : null,
    doneSp: closed.doneSp,
    remainingSp,
    revisedTotal: closed.doneSp + remainingSp,
    comment: closed.comment ?? null,
  };
}

/** The start (or added) and closing comments of a task of a closed sprint. */
function closedComments(closed: Closed, withClosing = true) {
  const record = closingRecord(closed);
  return [
    {
      author: 'me',
      createdAt: at(startedOn(closed.sprint)),
      body: closed.planned
        ? formatStartComment({
            sprint: closed.sprint,
            statusAtStart: 'todo',
            estimatedSp: closed.estimate,
            plannedSp: record.plannedSp,
          })
        : formatAddedComment({
            sprint: closed.sprint,
            statusAtEntry: 'todo',
            estimatedSp: closed.estimate,
          }),
    },
    ...(withClosing
      ? [
          {
            author: 'me',
            createdAt: at(closedOn(closed.sprint)),
            body: formatClosingComment(record),
          },
        ]
      : []),
  ];
}

function summaryRow(issue: number, title: string, closed: Closed): MilestoneSummaryRow {
  const record = closingRecord(closed);
  return {
    issue,
    title,
    planned: closed.planned,
    statusAtStart: record.statusAtStart,
    statusAtEnd: record.statusAtEnd,
    estimatedSpAtStart: record.estimatedSpAtStart,
    plannedSp: record.plannedSp,
    doneSp: record.doneSp,
    remainingSp: record.remainingSp,
    revisedTotal: record.revisedTotal,
  };
}

function closedMilestone(sprint: number, rows: MilestoneSummaryRow[]): FakeMilestoneSeed {
  return {
    title: `Sprint ${String(sprint)}`,
    state: 'closed',
    dueDate: closedOn(sprint),
    description: formatMilestoneDescription({
      startedOn: startedOn(sprint),
      closedOn: closedOn(sprint),
      summary: { sprint, rows },
    }),
  };
}

const ACTIVE: FakeMilestoneSeed = {
  title: 'Sprint 6',
  description: formatMilestoneDescription({ startedOn: '2026-11-02' }),
};

function issue(number: number, extra: Partial<FakeIssueSeed> = {}): FakeIssueSeed {
  return {
    number,
    title: `Task ${String(number)}`,
    body: BODY,
    author: 'carol',
    labels: ['type:bugfix', 'sp:5'],
    createdAt: '2026-01-01T09:00:00.000Z',
    ...extra,
  };
}

// API: sprints 1 to 4 have one planned task each, Done 2, 4, 6, 8 SP. Sprint 5 has a planned Done
// task, a Not planned one and an abandoned one. Sprint 6 is active.
const OLD = [1, 2, 3, 4].map((sprint): Closed => ({
  sprint,
  planned: true,
  estimate: 2 * sprint,
  doneSp: 2 * sprint,
}));
const S5_DONE: Closed = {
  sprint: 5,
  planned: true,
  estimate: 8,
  doneSp: 10,
  comment: 'Harder than expected.',
};
const S5_ADDED: Closed = { sprint: 5, planned: false, estimate: 3, doneSp: 3 };
const S5_ABANDONED: Closed = {
  sprint: 5,
  planned: true,
  estimate: 2,
  statusAtEnd: 'abandoned',
  doneSp: 0,
  remainingSp: 2,
};
const WEB_S5: Closed = { sprint: 5, planned: true, estimate: 1, doneSp: 1 };

function apiRepo(): FakeRepoSeed {
  return {
    path: 'acme/api',
    files: { '.kanbai.yaml': RULES_YAML },
    milestones: [
      ...OLD.map((closed, index) =>
        closedMilestone(closed.sprint, [
          summaryRow(index + 1, `Task ${String(index + 1)}`, closed),
        ]),
      ),
      closedMilestone(5, [
        summaryRow(5, 'Task 5', S5_DONE),
        summaryRow(6, 'Task 6', S5_ADDED),
        summaryRow(7, 'Task 7', S5_ABANDONED),
      ]),
      ACTIVE,
    ],
    issues: [
      ...OLD.map((closed, index) =>
        issue(index + 1, {
          state: 'closed',
          milestone: `Sprint ${String(closed.sprint)}`,
          comments: closedComments(closed),
        }),
      ),
      issue(5, {
        state: 'closed',
        milestone: 'Sprint 5',
        assignees: ['alice'],
        labels: ['type:bugfix', 'sp:8'],
        comments: closedComments(S5_DONE),
      }),
      issue(6, {
        state: 'closed',
        milestone: 'Sprint 5',
        assignees: ['bob'],
        labels: ['type:documentation', 'sp:3'],
        comments: closedComments(S5_ADDED),
      }),
      issue(7, {
        state: 'closed',
        milestone: 'Sprint 5',
        labels: ['type:bugfix', 'sp:2', 'abandoned'],
        comments: [
          {
            author: 'me',
            createdAt: at('2026-04-20'),
            body: formatBlockedComment('Blocked before the sprint.'),
          },
          ...closedComments(S5_ABANDONED, false),
          {
            author: 'me',
            createdAt: at('2026-05-03'),
            body: formatBlockedComment('Waiting for the vendor.'),
          },
          {
            author: 'me',
            createdAt: at('2026-05-10'),
            body: formatAbandonedComment('Duplicate of #5.'),
          },
          {
            author: 'me',
            createdAt: at(closedOn(5)),
            body: formatClosingComment(closingRecord(S5_ABANDONED)),
          },
          // Reopened and abandoned again after sprint 5: not a sprint 5 reason.
          {
            author: 'me',
            createdAt: at('2026-11-08'),
            body: formatAbandonedComment('Abandoned again, later.'),
          },
        ],
      }),
      // Sprint 6, active.
      issue(10, {
        milestone: 'Sprint 6',
        assignees: ['alice'],
        labels: ['type:bugfix', 'sp:5', 'status:in-progress', 'blocked'],
        comments: [
          {
            author: 'me',
            createdAt: at('2026-10-20'),
            body: formatBlockedComment('Old block, before the sprint.'),
          },
          {
            author: 'me',
            createdAt: at('2026-11-02'),
            body: formatStartComment({
              sprint: 6,
              statusAtStart: 'todo',
              estimatedSp: 5,
              plannedSp: 3,
            }),
          },
          {
            author: 'me',
            createdAt: at('2026-11-05'),
            body: formatBlockedComment('Waiting for staging.'),
          },
        ],
      }),
      issue(11, {
        milestone: 'Sprint 6',
        labels: ['type:bugfix', 'sp:2'],
        comments: [
          {
            author: 'me',
            createdAt: at('2026-11-06'),
            body: formatAddedComment({ sprint: 6, statusAtEntry: 'todo', estimatedSp: 2 }),
          },
        ],
      }),
      // Attached to the milestone on the forge, without any sprint comment.
      // Abandoned twice during the sprint, the last time without a reason: no reason shows.
      issue(12, {
        milestone: 'Sprint 6',
        state: 'closed',
        labels: ['type:bugfix', 'sp:8', 'abandoned'],
        comments: [
          {
            author: 'me',
            createdAt: at('2026-11-04'),
            body: formatAbandonedComment('Abandoned, then reopened.'),
          },
          { author: 'me', createdAt: at('2026-11-08'), body: formatAbandonedComment() },
        ],
      }),
      // Ready, in no sprint.
      issue(13, {
        createdAt: '2026-11-10T09:00:00.000Z',
      }),
    ],
  };
}

function webRepo(): FakeRepoSeed {
  return {
    path: 'acme/web',
    files: { '.kanbai.yaml': RULES_YAML },
    milestones: [closedMilestone(5, [summaryRow(1, 'Web task', WEB_S5)]), ACTIVE],
    issues: [
      // Its closing comment was deleted: the summary row is the only copy.
      issue(1, {
        title: 'Web task',
        state: 'closed',
        milestone: 'Sprint 5',
        comments: closedComments(WEB_S5, false),
      }),
      issue(2, {
        milestone: 'Sprint 6',
        labels: ['type:documentation'],
        comments: [
          {
            author: 'me',
            createdAt: at('2026-11-02'),
            body: formatStartComment({
              sprint: 6,
              statusAtStart: 'todo',
              estimatedSp: null,
              plannedSp: null,
            }),
          },
        ],
      }),
    ],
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

function setup(repos: FakeRepoSeed[] = [apiRepo(), webRepo()], followed = [API, WEB]) {
  const forge = createFakeForge({ repos }, { now: NOW });
  const config = memoryStore({ ...emptyUserConfig(), repos: followed });
  const forgeProvider = () => forge;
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
    now: () => forge.now(),
    timeZone: 'UTC',
  });
  return { forge, service };
}

const task = (repo: RepoRef, number: number): TaskRef => ({ repo, number });

describe('SprintService.capacityHistory', () => {
  it('returns the last 4 closed sprints, Not planned Done SP apart', async () => {
    const { service } = setup();
    const result = await service.capacityHistory();

    expect(result.sprints).toEqual([
      // API #5 (10) + WEB #1 (1, from the summary). API #6 is Not planned. #7 was abandoned.
      { sprint: 5, closedOn: closedOn(5), plannedDoneSp: 11, notPlannedDoneSp: 3 },
      { sprint: 4, closedOn: closedOn(4), plannedDoneSp: 8, notPlannedDoneSp: 0 },
      { sprint: 3, closedOn: closedOn(3), plannedDoneSp: 6, notPlannedDoneSp: 0 },
      { sprint: 2, closedOn: closedOn(2), plannedDoneSp: 4, notPlannedDoneSp: 0 },
    ]);
    expect(result.warnings).toEqual([
      {
        code: 'summary-fallback',
        sprint: 5,
        task: task(WEB, 1),
        reason: 'missing-comment',
        message:
          'acme/web#1 has no sprint 5 closing comment: its values come from the milestone summary.',
      },
    ]);
  });

  it('returns fewer sprints when fewer were closed, and none before the first closing', async () => {
    const first = OLD[0] as Closed;
    const one = setup(
      [
        {
          path: 'acme/api',
          files: { '.kanbai.yaml': RULES_YAML },
          milestones: [closedMilestone(1, [summaryRow(1, 'Task 1', first)]), ACTIVE],
          issues: [
            issue(1, { state: 'closed', milestone: 'Sprint 1', comments: closedComments(first) }),
          ],
        },
      ],
      [API],
    );
    expect((await one.service.capacityHistory()).sprints.map((entry) => entry.sprint)).toEqual([1]);

    const none = setup([{ path: 'acme/api', files: { '.kanbai.yaml': RULES_YAML } }], [API]);
    expect(await none.service.capacityHistory()).toEqual({ sprints: [], warnings: [] });
  });

  it('falls back to the summary for a corrupted closing comment, and warns about lost values', async () => {
    const closed: Closed = { sprint: 1, planned: true, estimate: 5, doneSp: 5 };
    const { service } = setup(
      [
        {
          path: 'acme/api',
          files: { '.kanbai.yaml': RULES_YAML },
          milestones: [closedMilestone(1, [summaryRow(1, 'Task 1', closed)])],
          issues: [
            issue(1, {
              state: 'closed',
              milestone: 'Sprint 1',
              comments: [
                ...closedComments(closed, false),
                {
                  author: 'me',
                  body: '**KanbAI · Sprint 1 · closing** (generated by KanbAI, do not edit)\n\nedited',
                },
              ],
            }),
            // Attached after the closing: no comment, no row.
            issue(2, { state: 'closed', milestone: 'Sprint 1' }),
          ],
        },
      ],
      [API],
    );
    const result = await service.capacityHistory();
    expect(result.sprints).toEqual([
      { sprint: 1, closedOn: closedOn(1), plannedDoneSp: 5, notPlannedDoneSp: 0 },
    ]);
    expect(
      result.warnings.map((warning) => [
        warning.code,
        'task' in warning ? warning.task.number : null,
      ]),
    ).toEqual([
      ['summary-fallback', 1],
      ['missing-closing', 2],
    ]);
    expect(result.warnings[0]).toMatchObject({ reason: 'corrupted-comment' });
  });
});

describe('SprintService.capacityHistory reads', () => {
  it('leaves out a sprint whose milestones are not all closed', async () => {
    const web = webRepo();
    const { service } = setup([
      apiRepo(),
      {
        ...web,
        milestones: [
          {
            title: 'Sprint 5',
            description: formatMilestoneDescription({ startedOn: startedOn(5) }),
          },
          ACTIVE,
        ],
        issues: [],
      },
    ]);
    const result = await service.capacityHistory();
    expect(result.sprints.map((entry) => entry.sprint)).toEqual([4, 3, 2, 1]);
  });

  it('throws on a forge error, since a partial capacity would be wrong', async () => {
    const { forge, service } = setup();
    const failure = new ForgeError('Bad gateway.', {
      forge: 'github',
      host: 'github.com',
      status: 502,
    });
    vi.spyOn(forge, 'listComments').mockRejectedValue(failure);
    await expect(service.capacityHistory()).rejects.toBe(failure);
  });
});

describe('SprintService.previewStart capacity', () => {
  it('compares the planned total with the capacity read from the forge', async () => {
    const { service } = setup();
    const preview = await service.previewStart({
      selections: [{ ref: task(API, 13), plannedSp: 5 }],
    });
    expect(preview.capacity.sprints.map((entry) => entry.sprint)).toEqual([5, 4, 3, 2]);
    // Average (11 + 8 + 6 + 4) / 4 = 7.25; 5 is 31 % below.
    expect(preview.warnings).toContainEqual({
      code: 'capacity-deviation',
      plannedSp: 5,
      averageSp: 7.25,
      deviation: expect.closeTo(2.25 / 7.25, 9) as number,
      sprints: [5, 4, 3, 2],
      message: '5 SP planned, 31 % away from the average capacity of 7.25 SP.',
    });
  });
});

describe('SprintService.meetingReport', () => {
  const brief = (row: MeetingReportRow) => `${row.ref.repo.path}#${String(row.ref.number)}`;

  it('reports the active sprint without end values', async () => {
    const { service } = setup();
    const report = await service.meetingReport(6);
    expect(report.ok).toBe(true);
    if (!report.ok) return;

    expect(report).toMatchObject({
      sprint: 6,
      state: 'active',
      startedOn: '2026-11-02',
      closedOn: null,
      warnings: [],
      repoWarnings: [],
    });
    expect(report.rows).toEqual([
      {
        ref: task(API, 10),
        title: 'Task 10',
        webUrl: 'https://github.com/acme/api/issues/10',
        type: 'bugfix',
        assignee: 'alice',
        planned: true,
        statusAtStart: 'todo',
        statusAtEnd: null,
        expectedStatus: 'in-progress',
        estimatedSpAtStart: 5,
        plannedSp: 3,
        doneSp: null,
        remainingSp: null,
        revisedTotal: null,
        comments: [{ kind: 'blocked', text: 'Waiting for staging.', createdAt: at('2026-11-05') }],
      },
      expect.objectContaining({
        ref: task(API, 11),
        planned: false,
        statusAtStart: 'not-planned',
        expectedStatus: 'not-planned',
        estimatedSpAtStart: 2,
        plannedSp: null,
      }),
      expect.objectContaining({
        ref: task(API, 12),
        planned: false,
        expectedStatus: 'not-planned',
        estimatedSpAtStart: 8,
        comments: [],
      }),
      expect.objectContaining({
        ref: task(WEB, 2),
        type: 'documentation',
        assignee: null,
        planned: true,
        expectedStatus: 'in-progress',
        estimatedSpAtStart: null,
        plannedSp: null,
        statusAtEnd: null,
      }),
    ]);
    // Planned SP of the planned tasks; no Done SP before the closing.
    expect(report.totals).toEqual({ plannedSp: 3, doneSp: null, notPlannedDoneSp: 0 });
    expect(JSON.stringify(report)).not.toContain('Secret criterion');
    expect(JSON.stringify(report)).not.toContain('Definition of Done');
  });

  it('reports a closed sprint with its closing values and relevant comments', async () => {
    const { service } = setup();
    const report = await service.meetingReport(5);
    expect(report.ok).toBe(true);
    if (!report.ok) return;

    expect(report).toMatchObject({
      sprint: 5,
      state: 'closed',
      startedOn: startedOn(5),
      closedOn: closedOn(5),
    });
    expect(report.rows.map(brief)).toEqual([
      'acme/api#5',
      'acme/api#6',
      'acme/api#7',
      'acme/web#1',
    ]);
    expect(report.rows[0]).toEqual({
      ref: task(API, 5),
      title: 'Task 5',
      webUrl: 'https://github.com/acme/api/issues/5',
      type: 'bugfix',
      assignee: 'alice',
      planned: true,
      statusAtStart: 'todo',
      statusAtEnd: 'done',
      expectedStatus: 'done',
      estimatedSpAtStart: 8,
      plannedSp: 8,
      doneSp: 10,
      remainingSp: 0,
      revisedTotal: 10,
      comments: [{ kind: 'closing', text: 'Harder than expected.', createdAt: at(closedOn(5)) }],
    });
    expect(report.rows[1]).toMatchObject({
      planned: false,
      statusAtStart: 'not-planned',
      expectedStatus: 'not-planned',
      doneSp: 3,
    });
    expect(report.rows[2]).toMatchObject({
      statusAtEnd: 'abandoned',
      expectedStatus: 'done',
      doneSp: 0,
      remainingSp: 2,
      comments: [
        { kind: 'blocked', text: 'Waiting for the vendor.', createdAt: at('2026-05-03') },
        { kind: 'abandoned', text: 'Duplicate of #5.', createdAt: at('2026-05-10') },
      ],
    });
    // No closing comment: the values come from the milestone summary.
    expect(report.rows[3]).toMatchObject({ title: 'Web task', doneSp: 1, comments: [] });
    expect(report.warnings.map((warning) => warning.code)).toEqual(['summary-fallback']);
    expect(JSON.stringify(report)).not.toContain('Secret criterion');
  });

  it('keeps a task that left the milestone after the closing, from its summary row', async () => {
    const { forge, service } = setup();
    // API #4 of sprint 4 moves on to the active sprint.
    await forge.updateIssue('acme/api', 4, { milestone: 'Sprint 6', state: 'open' });

    const report = await service.meetingReport(4);
    expect(report.ok).toBe(true);
    if (!report.ok) return;
    expect(report.rows).toEqual([
      expect.objectContaining({
        ref: task(API, 4),
        title: 'Task 4',
        webUrl: 'https://github.com/acme/api/issues/4',
        statusAtEnd: 'done',
        doneSp: 8,
      }),
    ]);
    expect(report.warnings).toEqual([]);
    expect((await service.capacityHistory()).sprints[1]).toMatchObject({
      sprint: 4,
      plannedDoneSp: 8,
    });
  });

  it('applies the filters', async () => {
    const { service } = setup();
    const rows = async (sprint: number, filters: Parameters<typeof service.meetingReport>[1]) => {
      const report = await service.meetingReport(sprint, filters);
      return report.ok ? report.rows.map(brief) : report.code;
    };

    expect(await rows(6, { repo: WEB })).toEqual(['acme/web#2']);
    expect(await rows(6, { type: 'bugfix' })).toEqual([
      'acme/api#10',
      'acme/api#11',
      'acme/api#12',
    ]);
    expect(await rows(5, { type: 'documentation' })).toEqual(['acme/api#6']);
    expect(await rows(6, { assignee: 'alice' })).toEqual(['acme/api#10']);
    // Logins are case-insensitive on both forges.
    expect(await rows(6, { assignee: 'Alice' })).toEqual(['acme/api#10']);
    expect(await rows(6, { assignee: null })).toEqual(['acme/api#11', 'acme/api#12', 'acme/web#2']);
    expect(await rows(5, { statusAtEnd: 'abandoned' })).toEqual(['acme/api#7']);
    // An open sprint has no status at end yet: the current status is what the closing will write.
    expect(await rows(6, { statusAtEnd: 'in-progress' })).toEqual(['acme/api#10']);
    expect(await rows(6, { repo: API, assignee: 'alice', statusAtEnd: 'todo' })).toEqual([]);
  });

  it('reports an unreadable repository and shows the others', async () => {
    const { forge, service } = setup();
    const listIssues = forge.listIssuesByMilestone.bind(forge);
    vi.spyOn(forge, 'listIssuesByMilestone').mockImplementation((path, title) =>
      path === 'acme/web'
        ? Promise.reject(
            new ForgeError('Bad gateway.', { forge: 'github', host: 'github.com', status: 502 }),
          )
        : listIssues(path, title),
    );
    const report = await service.meetingReport(6);
    expect(report.ok).toBe(true);
    if (!report.ok) return;
    expect(report.rows.map(brief)).toEqual(['acme/api#10', 'acme/api#11', 'acme/api#12']);
    expect(report.repoWarnings).toEqual([
      {
        repo: WEB,
        code: 'unreachable',
        message: 'The Sprint 6 issues of github.com/acme/web could not be read: Bad gateway.',
      },
    ]);
  });

  it('shows as Not planned a task whose added comment cannot be read', async () => {
    const api = apiRepo();
    const { service } = setup([
      {
        ...api,
        issues: (api.issues ?? []).map((seed) =>
          seed.number === 10
            ? {
                ...seed,
                comments: [
                  ...(seed.comments ?? []),
                  {
                    author: 'me',
                    createdAt: at('2026-11-03'),
                    body: '**KanbAI · Sprint 6 · added** (generated by KanbAI, do not edit)\n\nedited',
                  },
                ],
              }
            : seed,
        ),
      },
      webRepo(),
    ]);
    const report = await service.meetingReport(6);
    if (!report.ok) throw new Error(report.message);
    expect(report.rows.find((row) => row.ref.number === 10)).toMatchObject({
      ref: task(API, 10),
      planned: false,
      statusAtStart: 'not-planned',
      plannedSp: null,
    });
    expect(report.warnings).toMatchObject([{ code: 'corrupted-records', task: task(API, 10) }]);
  });

  it('warns corrupted-summary when a closed milestone summary was edited to be unreadable', async () => {
    const api = apiRepo();
    const { service } = setup([
      {
        ...api,
        milestones: (api.milestones ?? []).map((milestone) =>
          milestone.title === 'Sprint 5'
            ? {
                ...milestone,
                description:
                  'Started on 2026-10-19. Closed on 2026-11-02.\n\n**KanbAI · Sprint 5 · summary** (generated by KanbAI, do not edit)\n\nedited by hand',
              }
            : milestone,
        ),
      },
      webRepo(),
    ]);
    const report = await service.meetingReport(5);
    if (!report.ok) throw new Error(report.message);
    expect(report.warnings).toContainEqual({
      code: 'corrupted-summary',
      sprint: 5,
      repo: API,
      message:
        'The summary in the Sprint 5 milestone of github.com/acme/api was edited and cannot be read.',
    });
  });

  it('warns missing-summary when a closed milestone has no KanbAI summary', async () => {
    const api = apiRepo();
    const { service } = setup([
      {
        ...api,
        milestones: (api.milestones ?? []).map((milestone) =>
          milestone.title === 'Sprint 5'
            ? { ...milestone, description: 'Started on 2026-10-19. Closed on 2026-11-02.' }
            : milestone,
        ),
      },
      webRepo(),
    ]);
    const report = await service.meetingReport(5);
    if (!report.ok) throw new Error(report.message);
    expect(report.warnings).toContainEqual({
      code: 'missing-summary',
      sprint: 5,
      repo: API,
      message: 'The Sprint 5 milestone of github.com/acme/api is closed but has no KanbAI summary.',
    });
  });

  it('refuses a sprint that does not exist', async () => {
    const { service } = setup();
    expect(await service.meetingReport(9)).toMatchObject({
      ok: false,
      code: 'sprint-not-found',
      details: { sprint: 9 },
    });
  });
});

describe('SprintService.listSprintsWithTotals', () => {
  it('gives each sprint the totals of its meeting report', async () => {
    const { service } = setup();
    const { sprints, repoWarnings } = await service.listSprintsWithTotals();

    expect(repoWarnings).toEqual([]);
    expect(sprints.map((sprint) => sprint.number)).toEqual(
      (await service.listSprints()).sprints.map((sprint) => sprint.number),
    );
    for (const sprint of sprints) {
      const report = await service.meetingReport(sprint.number);
      expect(report.ok).toBe(true);
      if (!report.ok) return;
      expect(sprint.totals).toEqual(report.totals);
    }
    expect(sprints[0]).toMatchObject({
      number: 6,
      state: 'active',
      totals: { plannedSp: 3, doneSp: null, notPlannedDoneSp: 0 },
    });
    // Sprint 5: API #5 (10) + WEB #1 (1) planned, API #6 (3) Not planned.
    expect(sprints[1]?.totals).toMatchObject({ doneSp: 14, notPlannedDoneSp: 3 });
  });

  it('leaves out the totals of a sprint a repository of which cannot be read', async () => {
    const { forge, service } = setup();
    const listIssues = forge.listIssuesByMilestone.bind(forge);
    vi.spyOn(forge, 'listIssuesByMilestone').mockImplementation((path, title) =>
      path === 'acme/web' && title === 'Sprint 6'
        ? Promise.reject(
            new ForgeError('Bad gateway.', { forge: 'github', host: 'github.com', status: 502 }),
          )
        : listIssues(path, title),
    );
    const { sprints, repoWarnings } = await service.listSprintsWithTotals();

    expect(sprints[0]).toMatchObject({ number: 6, totals: null });
    expect(sprints[1]?.totals).not.toBeNull();
    expect(repoWarnings).toEqual([
      {
        repo: WEB,
        code: 'unreachable',
        message: 'The Sprint 6 issues of github.com/acme/web could not be read: Bad gateway.',
      },
    ]);
  });
});
