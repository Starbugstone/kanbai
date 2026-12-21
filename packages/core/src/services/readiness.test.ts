import { describe, expect, it, vi } from 'vitest';
import type { RepoRules } from '../config/repo-rules.js';
import { formatIssueBody } from '../domain/issue-body.js';
import { deriveTask } from '../domain/task.js';
import type { IssueSnapshot } from '../domain/types.js';
import { createFakeForge, type FakeForge } from '../forge/fake-forge.js';
import type { ForgeClient } from '../forge/forge-client.js';
import { computeReady, readReadiness, writeReadiness, type ReadyBlockerCode } from './readiness.js';

const RULES: RepoRules = {
  version: 1,
  types: {
    bugfix: { storyPoints: 'required' },
    documentation: { storyPoints: 'optional' },
  },
};
const KNOWN_TYPES = Object.keys(RULES.types);

const START = '2026-11-02T12:00:00.000Z';
const REPO = 'acme/api';
const BODY = formatIssueBody({ description: '', definitionOfDone: ['Requests are limited'] });

function snapshot(overrides: Partial<IssueSnapshot> = {}): IssueSnapshot {
  return {
    number: 12,
    title: 'Add login rate limit',
    body: BODY,
    state: 'open',
    labels: ['type:bugfix', 'sp:3'],
    assignees: [],
    authorLogin: 'carol',
    createdAt: START,
    updatedAt: START,
    milestone: null,
    webUrl: 'https://github.com/acme/api/issues/12',
    uploadsUrl: null,
    ...overrides,
  };
}

function readiness(overrides: Partial<IssueSnapshot>, rules: RepoRules = RULES) {
  return computeReady({ facts: deriveTask(snapshot(overrides), KNOWN_TYPES), rules });
}

const codes = (result: { reasons: readonly { code: ReadyBlockerCode }[] }): ReadyBlockerCode[] =>
  result.reasons.map((reason) => reason.code);

describe('computeReady', () => {
  it('is ready when open, not blocked, with a Definition of Done and a known type', () => {
    expect(readiness({})).toEqual({ ready: true, reasons: [] });
    expect(readiness({ labels: ['type:documentation'] })).toEqual({ ready: true, reasons: [] });
  });

  it('is not ready without a Definition of Done section', () => {
    expect(codes(readiness({ body: 'No template.' }))).toEqual(['missing-dod']);
  });

  it('is never ready while blocked', () => {
    const result = readiness({ labels: ['type:documentation', 'blocked'] });
    expect(result.ready).toBe(false);
    expect(codes(result)).toEqual(['blocked']);
  });

  it('is never ready when closed, done or abandoned', () => {
    expect(codes(readiness({ state: 'closed' }))).toEqual(['closed']);
    expect(codes(readiness({ state: 'closed', labels: ['type:bugfix', 'abandoned'] }))).toEqual([
      'closed',
    ]);
  });

  it('is never ready with an unknown type', () => {
    expect(readiness({ labels: ['type:spike'] })).toEqual({
      ready: false,
      reasons: [
        {
          code: 'unknown-type',
          type: 'spike',
          message: 'The type "spike" is not defined in .kanbai.yaml.',
        },
      ],
    });
  });

  it('is never ready without exactly one type label', () => {
    expect(codes(readiness({ labels: [] }))).toEqual(['missing-type']);
    expect(codes(readiness({ labels: ['type:bugfix', 'type:documentation'] }))).toEqual([
      'multiple-types',
    ]);
  });

  it('needs exactly one declared team label in a repository with teams', () => {
    const shared: RepoRules = { ...RULES, teams: ['api', 'web'] };
    const withTeams = (labels: string[]) =>
      computeReady({
        facts: deriveTask(snapshot({ labels }), KNOWN_TYPES, shared.teams),
        rules: shared,
      });
    expect(withTeams(['type:bugfix', 'team:api'])).toEqual({ ready: true, reasons: [] });
    expect(codes(withTeams(['type:bugfix']))).toEqual(['missing-team']);
    expect(codes(withTeams(['type:bugfix', 'team:api', 'team:web']))).toEqual(['multiple-teams']);
    expect(codes(withTeams(['type:bugfix', 'team:ops']))).toEqual(['unknown-team']);
  });

  it('lists every reason at once', () => {
    expect(
      codes(readiness({ state: 'closed', labels: ['blocked'], body: 'No template.' })),
    ).toEqual(['closed', 'blocked', 'missing-dod', 'missing-type']);
  });

  it('follows the current rules', () => {
    const narrowed: RepoRules = { ...RULES, types: { documentation: { storyPoints: 'optional' } } };
    expect(readiness({}).ready).toBe(true);
    expect(codes(readiness({}, narrowed))).toEqual(['unknown-type']);
  });
});

const WRITE_METHODS = [
  'createIssue',
  'updateIssue',
  'addLabels',
  'removeLabels',
  'createLabel',
  'createComment',
  'createMilestone',
  'updateMilestone',
] as const satisfies readonly (keyof ForgeClient)[];

function forgeWithIssue(labels: readonly string[] = ['type:bugfix', 'sp:3']): FakeForge {
  return createFakeForge(
    {
      currentUser: { login: 'me', name: 'Me', avatarUrl: 'https://avatars.example/me' },
      repos: [
        {
          path: REPO,
          issues: [
            { number: 12, title: 'Add login rate limit', author: 'carol', body: BODY, labels },
          ],
        },
      ],
    },
    { now: START },
  );
}

/** Spies on every write method of the forge. */
function spyWrites(forge: ForgeClient) {
  return WRITE_METHODS.map((method) => vi.spyOn(forge, method));
}

/** Reads the issue, computes its readiness and writes the `ready` label, as the services do. */
async function sync(forge: FakeForge, rules: RepoRules = RULES) {
  const issue = await forge.getIssue(REPO, 12);
  const readiness = readReadiness(issue, rules);
  await writeReadiness(forge, REPO, issue, readiness);
  return readiness;
}

describe('readReadiness and writeReadiness', () => {
  it('adds `ready` to a Ready task, removes it once the task is not Ready', async () => {
    const forge = forgeWithIssue();
    expect(await sync(forge)).toEqual({ ready: true, reasons: [] });
    expect((await forge.getIssue(REPO, 12)).labels).toContain('ready');

    await forge.editAsUser(REPO, 12, 'dave', { body: 'No template any more.' });
    expect(await sync(forge)).toMatchObject({ ready: false, reasons: [{ code: 'missing-dod' }] });
    expect((await forge.getIssue(REPO, 12)).labels).not.toContain('ready');
  });

  it('writes nothing when the forge is already in line', async () => {
    const forge = forgeWithIssue(['type:spike']);
    const writes = spyWrites(forge);

    expect((await sync(forge)).ready).toBe(false);
    for (const write of writes) expect(write).not.toHaveBeenCalled();

    await forge.editAsUser(REPO, 12, 'dave', {
      removeLabels: ['type:spike'],
      addLabels: ['type:bugfix'],
    });
    expect((await sync(forge)).ready).toBe(true);
    for (const write of writes) write.mockClear();
    expect((await sync(forge)).ready).toBe(true);
    for (const write of writes) expect(write).not.toHaveBeenCalled();
  });

  it('treats `Ready` as the ready label on GitHub: no write on two reads, removed when not Ready', async () => {
    const forge = forgeWithIssue(['type:documentation', 'Ready']);
    const writes = spyWrites(forge);

    expect((await sync(forge)).ready).toBe(true);
    expect((await sync(forge)).ready).toBe(true);
    for (const write of writes) expect(write).not.toHaveBeenCalled();

    await forge.removeLabels(REPO, 12, ['type:documentation']);
    expect((await sync(forge)).ready).toBe(false);
    expect((await forge.getIssue(REPO, 12)).labels).not.toContain('Ready');
  });

  it('posts no comment', async () => {
    const forge = forgeWithIssue();
    await forge.editAsUser(REPO, 12, 'dave', { title: 'Rate limit the login' });
    await sync(forge);
    expect(await forge.listComments(REPO, 12)).toEqual([]);
  });

  it('readReadiness computes the same result without reading or writing the forge', async () => {
    const forge = forgeWithIssue();
    const issue = await forge.getIssue(REPO, 12);
    const reads = vi.spyOn(forge, 'listComments');
    const writes = spyWrites(forge);

    const result = readReadiness(issue, RULES);
    expect(reads).not.toHaveBeenCalled();
    for (const write of writes) expect(write).not.toHaveBeenCalled();
    expect(result).toEqual(await sync(forge));
  });

  it('applies a rule change on the next sync', async () => {
    const forge = forgeWithIssue(['type:spike']);
    expect((await sync(forge)).ready).toBe(false);

    const widened: RepoRules = {
      ...RULES,
      types: { ...RULES.types, spike: { storyPoints: 'optional' } },
    };
    expect(await sync(forge, widened)).toEqual({ ready: true, reasons: [] });
    expect((await forge.getIssue(REPO, 12)).labels).toContain('ready');
  });

  it('removes `ready` from a task that becomes blocked', async () => {
    const forge = forgeWithIssue(['type:documentation', 'ready']);
    expect((await sync(forge)).ready).toBe(true);

    await forge.editAsUser(REPO, 12, 'dave', { addLabels: ['blocked'] });
    expect(await sync(forge)).toMatchObject({ ready: false, reasons: [{ code: 'blocked' }] });
    expect((await forge.getIssue(REPO, 12)).labels).not.toContain('ready');
  });
});
