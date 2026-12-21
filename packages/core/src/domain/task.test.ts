import { describe, expect, it } from 'vitest';
import { formatIssueBody } from './issue-body.js';
import { deriveTask, isOtherTeam, type AnomalyCode } from './task.js';
import type { ForgeUser, IssueSnapshot, NativeStatusCategory } from './types.js';

const KNOWN_TYPES = ['feature-development', 'bugfix'];

const alice: ForgeUser = {
  login: 'alice',
  name: 'Alice Martin',
  avatarUrl: 'https://avatars.example/alice',
};
const bob: ForgeUser = { login: 'bob', name: null, avatarUrl: 'https://avatars.example/bob' };

function issue(overrides: Partial<IssueSnapshot> = {}): IssueSnapshot {
  return {
    number: 12,
    title: 'Add login rate limit',
    body: formatIssueBody({ description: '', definitionOfDone: ['Requests are limited'] }),
    state: 'open',
    labels: ['type:bugfix', 'sp:3'],
    assignees: [],
    authorLogin: 'carol',
    createdAt: '2026-11-02T09:00:00Z',
    updatedAt: '2026-11-03T09:00:00Z',
    milestone: null,
    webUrl: 'https://github.com/acme/api/issues/12',
    uploadsUrl: null,
    ...overrides,
  };
}

const codes = (snapshot: IssueSnapshot): AnomalyCode[] =>
  deriveTask(snapshot, KNOWN_TYPES).anomalies.map((anomaly) => anomaly.code);

describe('deriveTask status', () => {
  it.each([
    ['open', [], 'todo'],
    ['open', ['status:in-progress'], 'in-progress'],
    ['open', ['abandoned'], 'todo'],
    ['open', ['abandoned', 'status:in-progress'], 'in-progress'],
    ['closed', [], 'done'],
    ['closed', ['status:in-progress'], 'done'],
    ['closed', ['abandoned'], 'abandoned'],
    ['closed', ['abandoned', 'status:in-progress'], 'abandoned'],
  ] as const)('%s with %j is %s', (state, labels, status) => {
    expect(
      deriveTask(issue({ state, labels: ['type:bugfix', ...labels] }), KNOWN_TYPES).status,
    ).toBe(status);
  });
});

describe('deriveTask status with a native status', () => {
  const status = (category: NativeStatusCategory | null) => ({
    id: 'gid://gitlab/WorkItems::Statuses::Status/1',
    name: 'Any name',
    category,
  });
  it.each([
    ['open', [], 'in-progress', 'in-progress'],
    ['open', [], 'to-do', 'todo'],
    ['open', [], 'triage', 'todo'],
    ['open', [], null, 'todo'],
    ['open', ['status:in-progress'], 'to-do', 'in-progress'],
    ['closed', [], 'done', 'done'],
    ['closed', [], 'canceled', 'abandoned'],
    ['closed', ['abandoned'], 'done', 'abandoned'],
    ['closed', [], null, 'done'],
  ] as const)('%s with %j and a status in %s is %s', (state, labels, category, expected) => {
    expect(
      deriveTask(
        issue({ state, labels: ['type:bugfix', ...labels], status: status(category) }),
        KNOWN_TYPES,
      ).status,
    ).toBe(expected);
  });
});

describe('deriveTask facts', () => {
  it('reads a well-formed issue without anomalies', () => {
    const facts = deriveTask(
      issue({
        labels: ['type:feature-development', 'priority:high', 'sp:2.5', 'blocked', 'ready'],
        assignees: [alice],
        milestone: 'Sprint 12',
      }),
      KNOWN_TYPES,
    );
    expect(facts).toEqual({
      status: 'todo',
      blocked: true,
      paused: false,
      type: 'feature-development',
      team: null,
      priority: 'high',
      estimate: 2.5,
      assignee: alice,
      milestone: 'Sprint 12',
      nextSprintTeams: [],
      anomalies: [],
    });
  });

  it('reads the teams whose next sprint the task is queued for', () => {
    const facts = deriveTask(
      issue({ labels: ['next-sprint', 'next-sprint:api', 'next-sprint:Bad', 'next-sprintx'] }),
      KNOWN_TYPES,
    );
    expect(facts.nextSprintTeams).toEqual([null, 'api']);
  });

  it('defaults to normal priority, no estimate, no assignee, not blocked', () => {
    const facts = deriveTask(issue({ labels: ['type:bugfix'] }), KNOWN_TYPES);
    expect(facts.priority).toBe('normal');
    expect(facts.estimate).toBeNull();
    expect(facts.assignee).toBeNull();
    expect(facts.blocked).toBe(false);
    expect(facts.milestone).toBeNull();
    expect(facts.anomalies).toEqual([]);
  });

  it('reads a zero estimate', () => {
    expect(deriveTask(issue({ labels: ['type:bugfix', 'sp:0'] }), KNOWN_TYPES).estimate).toBe(0);
  });

  it('ignores labels it does not know, including unknown priorities', () => {
    const facts = deriveTask(
      issue({ labels: ['type:bugfix', 'good first issue', 'priority:urgent'] }),
      KNOWN_TYPES,
    );
    expect(facts.priority).toBe('normal');
    expect(facts.anomalies).toEqual([]);
  });

  it('counts a label returned twice once', () => {
    expect(codes(issue({ labels: ['type:bugfix', 'type:bugfix', 'sp:3', 'sp:3'] }))).toEqual([]);
  });
});

describe('deriveTask anomalies', () => {
  it('flags a missing type', () => {
    const snapshot = issue({ labels: ['sp:3'] });
    expect(codes(snapshot)).toEqual(['missing-type']);
    expect(deriveTask(snapshot, KNOWN_TYPES).type).toBeNull();
  });

  it('flags several types and keeps none', () => {
    const snapshot = issue({ labels: ['type:bugfix', 'type:feature-development'] });
    expect(codes(snapshot)).toEqual(['multiple-types']);
    expect(deriveTask(snapshot, KNOWN_TYPES).type).toBeNull();
  });

  it('flags a type missing from .kanbai.yaml and keeps its key', () => {
    const snapshot = issue({ labels: ['type:chore'] });
    const facts = deriveTask(snapshot, KNOWN_TYPES);
    expect(codes(snapshot)).toEqual(['unknown-type']);
    expect(facts.type).toBe('chore');
    expect(facts.anomalies[0]?.message).toContain('"chore"');
  });

  it('flags each unknown type among several types', () => {
    expect(codes(issue({ labels: ['type:bugfix', 'type:chore'] }))).toEqual([
      'multiple-types',
      'unknown-type',
    ]);
  });

  it('flags several priorities and uses the most urgent', () => {
    const snapshot = issue({ labels: ['type:bugfix', 'priority:low', 'priority:high'] });
    expect(codes(snapshot)).toEqual(['multiple-priorities']);
    expect(deriveTask(snapshot, KNOWN_TYPES).priority).toBe('high');
  });

  it('flags several story points labels and keeps no estimate', () => {
    const snapshot = issue({ labels: ['type:bugfix', 'sp:3', 'sp:5'] });
    expect(codes(snapshot)).toEqual(['multiple-story-points']);
    expect(deriveTask(snapshot, KNOWN_TYPES).estimate).toBeNull();
  });

  it('flags an invalid story points label and keeps no estimate', () => {
    const snapshot = issue({ labels: ['type:bugfix', 'sp:03'] });
    const facts = deriveTask(snapshot, KNOWN_TYPES);
    expect(codes(snapshot)).toEqual(['invalid-story-points']);
    expect(facts.estimate).toBeNull();
    expect(facts.anomalies[0]?.message).toContain('"sp:03"');
  });

  it('flags a valid and an invalid story points label together', () => {
    const snapshot = issue({ labels: ['type:bugfix', 'sp:3', 'sp:1.50'] });
    expect(codes(snapshot)).toEqual(['multiple-story-points', 'invalid-story-points']);
    expect(deriveTask(snapshot, KNOWN_TYPES).estimate).toBeNull();
  });

  it('flags several assignees and uses the first', () => {
    const snapshot = issue({ assignees: [bob, alice] });
    const facts = deriveTask(snapshot, KNOWN_TYPES);
    expect(codes(snapshot)).toEqual(['multiple-assignees']);
    expect(facts.assignee).toEqual(bob);
    expect(facts.anomalies[0]?.message).toContain('bob');
  });

  it('reports every anomaly at once', () => {
    expect(
      codes(
        issue({
          labels: ['priority:critical', 'priority:low', 'sp:x', 'sp:2'],
          assignees: [alice, bob],
          body: 'No template here.',
        }),
      ),
    ).toEqual([
      'missing-type',
      'multiple-priorities',
      'multiple-story-points',
      'invalid-story-points',
      'multiple-assignees',
      'missing-dod',
    ]);
  });

  it('flags a body without Definition of Done section', () => {
    const snapshot = issue({
      body: '## Description\n\nRate limit the login.\n\n## Notes\n\n- [ ] not a DoD',
    });
    expect(codes(snapshot)).toEqual(['missing-dod']);
    expect(deriveTask(snapshot, KNOWN_TYPES).anomalies[0]?.message).toContain('Definition of Done');
  });

  it('flags an empty body', () => {
    expect(codes(issue({ body: '' }))).toEqual(['missing-dod']);
  });

  it('accepts a Definition of Done section without criteria', () => {
    expect(codes(issue({ body: '## definition of done \r\n\r\nTo be written.' }))).toEqual([]);
  });
});

describe('deriveTask teams', () => {
  const TEAMS = ['api', 'web'];
  const teamCodes = (labels: string[], teams: readonly string[] | null): AnomalyCode[] =>
    deriveTask(issue({ labels: ['type:bugfix', ...labels] }), KNOWN_TYPES, teams).anomalies.map(
      (anomaly) => anomaly.code,
    );

  it('reads the single team label of a repository with teams', () => {
    const facts = deriveTask(issue({ labels: ['type:bugfix', 'team:web'] }), KNOWN_TYPES, TEAMS);
    expect(facts.team).toBe('web');
    expect(facts.anomalies).toEqual([]);
  });

  it('flags a missing, a doubled or an unknown team', () => {
    const missing = deriveTask(issue({ labels: ['type:bugfix'] }), KNOWN_TYPES, TEAMS);
    expect(missing.anomalies).toEqual([
      { code: 'missing-team', message: 'The issue has no team:* label.' },
    ]);
    const doubled = deriveTask(
      issue({ labels: ['type:bugfix', 'team:api', 'team:web'] }),
      KNOWN_TYPES,
      TEAMS,
    );
    expect(doubled.team).toBeNull();
    expect(doubled.anomalies).toEqual([
      {
        code: 'multiple-teams',
        message: 'The issue has several team labels: "team:api", "team:web".',
      },
    ]);
    const unknown = deriveTask(
      issue({ labels: ['type:bugfix', 'team:mobile'] }),
      KNOWN_TYPES,
      TEAMS,
    );
    expect(unknown.team).toBe('mobile');
    expect(unknown.anomalies).toEqual([
      { code: 'unknown-team', message: 'The team "mobile" is not declared in .kanbai.yaml.' },
    ]);
  });

  it('ignores team labels in a repository without teams', () => {
    expect(teamCodes(['team:api', 'team:web'], null)).toEqual([]);
    expect(deriveTask(issue({ labels: ['team:api'] }), KNOWN_TYPES).team).toBeNull();
  });

  it('tells the tasks of another team apart', () => {
    expect(isOtherTeam('web', TEAMS, 'api')).toBe(true);
    expect(isOtherTeam('api', TEAMS, 'api')).toBe(false);
    // Tasks KanbAI cannot attribute stay visible: no team, an unknown team.
    expect(isOtherTeam(null, TEAMS, 'api')).toBe(false);
    expect(isOtherTeam('mobile', TEAMS, 'api')).toBe(false);
    // No team for the user, or a repository without teams: nothing is another team's.
    expect(isOtherTeam('web', TEAMS, null)).toBe(false);
    expect(isOtherTeam('web', null, 'api')).toBe(false);
  });
});
