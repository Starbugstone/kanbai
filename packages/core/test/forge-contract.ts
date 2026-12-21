/*
 * Contract test suite shared by every `ForgeClient`: the fake forge and the GitHub and GitLab
 * adapters run the same cases, so that services tested against the fake behave the same on a
 * real forge.
 *
 * Every case reads or writes one known repository, the contract world, described below by
 * `contractSeed()`. The fake forge is seeded with it; an adapter serves it from recorded HTTP
 * fixtures (a mocked `fetch`). Write cases use the fixed inputs exported here, so that recorded
 * responses can match them.
 *
 * Usage, in a `*.test.ts` file:
 *
 *   describeForgeContract('GitHub adapter', {
 *     createClient: () => createGitHubClient({ host: 'github.com', token: async () => 't', fetch: fixtures }),
 *   });
 */
import { describe, expect, it } from 'vitest';
import {
  ForgeError,
  ForgeNotFoundError,
  ForgeUnknownAssigneeError,
  type FakeForgeSeed,
  type ForgeClient,
  type ForgeKind,
  type ForgeOpenChangeRequest,
  type IssueSnapshot,
} from '../src/index.js';

// ---------------------------------------------------------------------------------------------
// The contract world
// ---------------------------------------------------------------------------------------------

/** The repository every case uses. */
export const CONTRACT_REPO = 'acme/api';
/** A repository that does not exist. */
export const CONTRACT_MISSING_REPO = 'acme/missing';
export const CONTRACT_DEFAULT_BRANCH = 'main';
export const CONTRACT_KANBAI_YAML =
  'version: 1\ntypes:\n  bugfix: { storyPoints: required }\n  documentation: { storyPoints: optional }\n';

/** The user the token belongs to. */
export const CONTRACT_CURRENT_USER = { login: 'me', name: 'Me' } as const;

/**
 * Issue numbers of the world:
 * - #1 open, author bob, assignee alice, milestone `Sprint 2`, two comments, `sp:*` and
 *   `blocked` label changes;
 * - #2 open, author me, no assignee, no milestone, no comment;
 * - #3 a pull/merge request that closes #4 and is merged. On GitHub it shares the issue numbering;
 *   on GitLab it is merge request !3, and issue #3 does not exist. It has a comment by alice,
 *   which no issue method may read;
 * - #4 closed, milestone `Sprint 1`.
 * - #5 and #6 open pull/merge requests (`CONTRACT_OPEN_CHANGE_REQUESTS`): #5 by bob, approved by
 *   alice, with the approvals it needs, that mentions #4 without closing it (`Refs #4`); #6 a
 *   draft by alice. On GitLab they are !5 and !6.
 * - #7 a pull/merge request that referenced #4 (`Closes #4`) and was closed without being merged:
 *   it neither closed nor will close #4. On GitLab it is merge request !7.
 */
export const CONTRACT_ISSUES = {
  rich: 1,
  plain: 2,
  pullRequest: 3,
  closed: 4,
  mentioningPullRequest: 5,
  abandonedPullRequest: 7,
  missing: 99,
} as const;

/** Titles of the pull/merge requests linked to #4. */
export const CONTRACT_LINKED_TITLES = {
  pullRequest: 'Fix the token leak',
  mentioningPullRequest: 'Add the health endpoint',
  abandonedPullRequest: 'Rotate the leaked token',
} as const;

/** The open pull/merge requests of the world, oldest first. */
export const CONTRACT_OPEN_CHANGE_REQUESTS = [
  {
    number: 5,
    title: 'Add the health endpoint',
    author: 'bob',
    draft: false,
    createdAt: '2026-11-06T09:00:00Z',
    updatedAt: '2026-11-06T15:00:00Z',
    approvedBy: ['alice'],
    approved: true,
  },
  {
    number: 6,
    title: 'Try a new cache',
    author: 'alice',
    draft: true,
    createdAt: '2026-11-07T09:00:00Z',
    updatedAt: '2026-11-07T09:00:00Z',
    approvedBy: [],
    approved: false,
  },
] as const;

export const CONTRACT_TIMES = {
  issue1Created: '2026-11-01T09:00:00Z',
  /** First `sp:*` label of #1, replaced later. */
  issue1Sp5Added: '2026-11-01T10:00:00Z',
  alicesComment: '2026-11-02T10:00:00Z',
  myComment: '2026-11-03T07:00:00Z',
  /** `sp:5` replaced with `sp:3` on #1. */
  issue1SpChanged: '2026-11-03T08:00:00Z',
  /** `blocked` added to #1. */
  issue1Blocked: '2026-11-04T12:00:00Z',
  /** `blocked` removed from #1. */
  issue1Unblocked: '2026-11-05T12:00:00Z',
  issue2Created: '2026-11-05T14:00:00Z',
  issue4Created: '2026-10-20T09:00:00Z',
} as const;

/** #4 was closed, reopened, then closed again by the merged pull request #3. */
export const CONTRACT_STATE_EVENTS_OF_4 = [
  { action: 'closed', actor: 'alice', createdAt: '2026-10-25T09:00:00Z' },
  { action: 'reopened', actor: 'bob', createdAt: '2026-10-26T09:00:00Z' },
  { action: 'closed', actor: 'alice', createdAt: '2026-10-27T09:00:00Z' },
] as const;

export const CONTRACT_LABELS = [
  { name: 'type:bugfix', color: '#1d76db', description: 'Bug fix' },
  { name: 'type:documentation', color: '#1d76db', description: '' },
  { name: 'sp:3', color: '#5319e7', description: '' },
  { name: 'sp:5', color: '#5319e7', description: '' },
  { name: 'blocked', color: '#e11d21', description: 'Blocked' },
] as const;

export const CONTRACT_MILESTONES = [
  {
    title: 'Sprint 1',
    state: 'closed',
    description: 'Started on 2026-11-02. Closed on 2026-11-16.',
    dueDate: '2026-11-16',
  },
  { title: 'Sprint 2', state: 'open', description: 'Started on 2026-11-16.' },
] as const;

export const CONTRACT_ISSUE_1 = {
  number: 1,
  title: 'Add login rate limit',
  body: '<!-- kanbai:task v1 -->\n## Description\n\nLimit login attempts.\n\n## Definition of Done\n\n- [ ] Five attempts per minute\n',
  labels: ['type:bugfix', 'sp:3'],
  assignee: 'alice',
  author: 'bob',
  milestone: 'Sprint 2',
} as const;

export const CONTRACT_ISSUE_2 = {
  number: 2,
  title: 'Write the API docs',
  body: '',
  labels: ['type:documentation'],
  author: 'me',
} as const;

export const CONTRACT_ISSUE_4 = {
  number: 4,
  title: 'Fix the token leak',
  body: '',
  labels: ['type:bugfix'],
  author: 'alice',
  milestone: 'Sprint 1',
} as const;

export const CONTRACT_COMMENTS_OF_1 = [
  {
    author: 'alice',
    body: 'Should we lock the account too?',
    createdAt: CONTRACT_TIMES.alicesComment,
  },
  { author: 'me', body: 'No, only rate limit.', createdAt: CONTRACT_TIMES.myComment },
] as const;

export const CONTRACT_LABEL_EVENTS_OF_1 = [
  {
    label: 'type:bugfix',
    action: 'added',
    actor: 'bob',
    createdAt: CONTRACT_TIMES.issue1Created,
  },
  { label: 'sp:5', action: 'added', actor: 'bob', createdAt: CONTRACT_TIMES.issue1Sp5Added },
  { label: 'sp:5', action: 'removed', actor: 'me', createdAt: CONTRACT_TIMES.issue1SpChanged },
  { label: 'sp:3', action: 'added', actor: 'me', createdAt: CONTRACT_TIMES.issue1SpChanged },
  { label: 'blocked', action: 'added', actor: 'alice', createdAt: CONTRACT_TIMES.issue1Blocked },
  {
    label: 'blocked',
    action: 'removed',
    actor: 'alice',
    createdAt: CONTRACT_TIMES.issue1Unblocked,
  },
] as const;

/** The contract world as a fake forge seed, for `forge` on `host`. */
export function contractSeed(forge: ForgeKind = 'github', host = 'github.com'): FakeForgeSeed {
  return {
    forge,
    host,
    currentUser: {
      ...CONTRACT_CURRENT_USER,
      avatarUrl: `https://${host}/avatars/me`,
    },
    users: [
      { login: 'alice', name: 'Alice Martin', avatarUrl: `https://${host}/avatars/alice` },
      { login: 'bob', name: 'Bob Durand', avatarUrl: `https://${host}/avatars/bob` },
    ],
    repos: [
      {
        path: CONTRACT_REPO,
        defaultBranch: CONTRACT_DEFAULT_BRANCH,
        files: { '.kanbai.yaml': CONTRACT_KANBAI_YAML },
        labels: CONTRACT_LABELS.map((label) => ({ ...label })),
        milestones: CONTRACT_MILESTONES.map((milestone) => ({ ...milestone })),
        issues: [
          {
            number: CONTRACT_ISSUE_1.number,
            title: CONTRACT_ISSUE_1.title,
            body: CONTRACT_ISSUE_1.body,
            labels: [...CONTRACT_ISSUE_1.labels],
            assignees: [CONTRACT_ISSUE_1.assignee],
            author: CONTRACT_ISSUE_1.author,
            milestone: CONTRACT_ISSUE_1.milestone,
            createdAt: CONTRACT_TIMES.issue1Created,
            comments: CONTRACT_COMMENTS_OF_1.map((comment) => ({ ...comment })),
            labelEvents: CONTRACT_LABEL_EVENTS_OF_1.map((event) => ({ ...event })),
          },
          {
            number: CONTRACT_ISSUE_2.number,
            title: CONTRACT_ISSUE_2.title,
            body: CONTRACT_ISSUE_2.body,
            labels: [...CONTRACT_ISSUE_2.labels],
            author: CONTRACT_ISSUE_2.author,
            createdAt: CONTRACT_TIMES.issue2Created,
          },
          {
            number: CONTRACT_ISSUE_4.number,
            title: CONTRACT_ISSUE_4.title,
            body: CONTRACT_ISSUE_4.body,
            state: 'closed',
            labels: [...CONTRACT_ISSUE_4.labels],
            author: CONTRACT_ISSUE_4.author,
            milestone: CONTRACT_ISSUE_4.milestone,
            createdAt: CONTRACT_TIMES.issue4Created,
            stateEvents: CONTRACT_STATE_EVENTS_OF_4.map((event) => ({ ...event })),
          },
        ],
        pullRequests: [
          {
            number: CONTRACT_ISSUES.pullRequest,
            state: 'merged',
            milestone: 'Sprint 1',
            closes: [CONTRACT_ISSUES.closed],
            title: CONTRACT_LINKED_TITLES.pullRequest,
          },
          ...CONTRACT_OPEN_CHANGE_REQUESTS.map((request) => ({
            ...request,
            approvedBy: [...request.approvedBy],
            mentions:
              request.number === CONTRACT_ISSUES.mentioningPullRequest
                ? [CONTRACT_ISSUES.closed]
                : [],
          })),
          {
            number: CONTRACT_ISSUES.abandonedPullRequest,
            state: 'closed',
            closes: [CONTRACT_ISSUES.closed],
            mentions: [CONTRACT_ISSUES.closed],
            title: CONTRACT_LINKED_TITLES.abandonedPullRequest,
          },
        ],
      },
    ],
  };
}

// ---------------------------------------------------------------------------------------------
// Inputs of the write cases
// ---------------------------------------------------------------------------------------------

export const CONTRACT_NEW_ISSUE = {
  title: 'Add a health endpoint',
  body: '<!-- kanbai:task v1 -->\n## Description\n\n## Definition of Done\n\n- [ ] GET /health answers 200\n',
  labels: ['type:bugfix'],
  assignee: 'alice',
} as const;

export const CONTRACT_NEW_LABEL = {
  name: 'priority:high',
  color: '#d93f0b',
  description: 'High priority',
} as const;

export const CONTRACT_NEW_COMMENT = 'Started working on it.';

export const CONTRACT_NEW_MILESTONE = {
  title: 'Sprint 3',
  description: 'Started on 2026-11-30.',
  startDate: '2026-11-30',
} as const;

export const CONTRACT_MILESTONE_UPDATE = {
  description: 'Started on 2026-11-16. Closed on 2026-11-30.',
  dueDate: '2026-11-30',
  state: 'closed',
} as const;

/** A milestone title the repository does not have. */
export const CONTRACT_MISSING_MILESTONE = 'Sprint 9';

// ---------------------------------------------------------------------------------------------
// The suite
// ---------------------------------------------------------------------------------------------

/** Names of the cases, to skip the ones an adapter's fixtures cannot express. */
export type ForgeContractCase =
  | 'reads'
  | 'issues'
  | 'comments'
  | 'label events'
  | 'state events'
  | 'milestones'
  | 'change requests'
  | 'create issue'
  | 'update issue'
  | 'labels'
  | 'write comments'
  | 'write milestones'
  | 'assignable users'
  | 'uploads';

export interface ForgeContractOptions {
  /**
   * Creates a client that serves the contract world. Called once per case, so that writes of
   * one case never leak into another.
   */
  createClient(): ForgeClient | Promise<ForgeClient>;
  /**
   * Whether the client reads back its own writes. True for the fake forge. Recorded fixtures
   * answer every read with the world as recorded, so adapters leave it false: write cases then
   * check what the write returns only, and the read-back checks (a closed issue leaving the open
   * list, a milestone or a label read back, an edited title and body) run against the fake forge only. What an adapter sends for a write is checked by its
   * own tests, on the requests the mocked `fetch` received.
   */
  readsBackWrites?: boolean;
  /** Cases left out, each with the reason in the caller's code. */
  skip?: readonly ForgeContractCase[];
}

/** The file `uploadFile` cases store. */
export const CONTRACT_UPLOAD = {
  name: 'login.png',
  content: new TextEncoder().encode('png bytes'),
  contentType: 'image/png',
} as const;

const instant = (timestamp: string): number => Date.parse(timestamp);

/** Expects two ISO 8601 timestamps to name the same instant (`Z` vs `.000Z`, offsets). */
function expectSameInstant(actual: string, expected: string): void {
  expect(Number.isNaN(instant(actual)), `${actual} is not a timestamp`).toBe(false);
  expect(new Date(actual).toISOString()).toBe(new Date(expected).toISOString());
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error('expected a rejection');
    },
    (error: unknown) => error,
  );
}

async function expectNotFound(promise: Promise<unknown>): Promise<void> {
  expect(await rejection(promise)).toBeInstanceOf(ForgeNotFoundError);
}

/** A `ForgeError` that is not `ForgeNotFoundError` (a conflict, a validation error). */
async function expectConflict(promise: Promise<unknown>): Promise<void> {
  const error = await rejection(promise);
  expect(error).toBeInstanceOf(ForgeError);
  expect(error).not.toBeInstanceOf(ForgeNotFoundError);
}

const logins = (issue: IssueSnapshot): string[] => issue.assignees.map((user) => user.login);

function expectIssueUrl(client: ForgeClient, issue: IssueSnapshot): void {
  expect(issue.webUrl.startsWith(`https://${client.host}/${CONTRACT_REPO}/`)).toBe(true);
  expect(issue.webUrl.endsWith(`/${String(issue.number)}`)).toBe(true);
}

function expectIssue1(client: ForgeClient, issue: IssueSnapshot | undefined): void {
  expect(issue).toBeDefined();
  if (!issue) return;
  expect(issue).toMatchObject({
    number: CONTRACT_ISSUE_1.number,
    title: CONTRACT_ISSUE_1.title,
    body: CONTRACT_ISSUE_1.body,
    state: 'open',
    authorLogin: CONTRACT_ISSUE_1.author,
    milestone: CONTRACT_ISSUE_1.milestone,
  });
  expect([...issue.labels].sort()).toEqual([...CONTRACT_ISSUE_1.labels].sort());
  expect(logins(issue)).toEqual([CONTRACT_ISSUE_1.assignee]);
  expectSameInstant(issue.createdAt, CONTRACT_TIMES.issue1Created);
  expect(instant(issue.updatedAt)).toBeGreaterThanOrEqual(instant(issue.createdAt));
  expectIssueUrl(client, issue);
  // GitLab serves the uploads an issue links to under the project id; GitHub has no such place.
  if (client.forge === 'gitlab') {
    expect(issue.uploadsUrl).toMatch(new RegExp(`^https://${client.host}/-/project/[0-9]+$`));
  } else {
    expect(issue.uploadsUrl).toBeNull();
  }
}

/**
 * Registers the contract cases as a Vitest `describe` block. Call it at the top level of a test
 * file.
 */
export function describeForgeContract(name: string, options: ForgeContractOptions): void {
  const skipped = new Set(options.skip ?? []);
  const readsBack = options.readsBackWrites ?? false;
  const group = (title: ForgeContractCase, body: () => void): void => {
    (skipped.has(title) ? describe.skip : describe)(title, body);
  };
  const client = async (): Promise<ForgeClient> => options.createClient();

  describe(`ForgeClient contract: ${name}`, () => {
    group('reads', () => {
      it('returns the current user', async () => {
        const forge = await client();
        const user = await forge.getCurrentUser();
        expect(user.login).toBe(CONTRACT_CURRENT_USER.login);
        expect(user.name).toBe(CONTRACT_CURRENT_USER.name);
        expect(typeof user.avatarUrl).toBe('string');
      });

      it('returns the repository with its default branch and web page', async () => {
        const forge = await client();
        expect(await forge.getRepository(CONTRACT_REPO)).toEqual({
          path: CONTRACT_REPO,
          defaultBranch: CONTRACT_DEFAULT_BRANCH,
          webUrl: `https://${forge.host}/${CONTRACT_REPO}`,
        });
      });

      it('throws ForgeNotFoundError for a missing repository', async () => {
        const forge = await client();
        await expectNotFound(forge.getRepository(CONTRACT_MISSING_REPO));
        await expectNotFound(forge.listOpenIssues(CONTRACT_MISSING_REPO));
      });

      it('reads a file of the default branch, null when it does not exist', async () => {
        const forge = await client();
        expect(await forge.readFile(CONTRACT_REPO, '.kanbai.yaml')).toBe(CONTRACT_KANBAI_YAML);
        expect(await forge.readFile(CONTRACT_REPO, 'missing.yaml')).toBeNull();
      });
    });

    group('issues', () => {
      it('lists the open issues, pull/merge requests and closed issues excluded', async () => {
        const forge = await client();
        const issues = await forge.listOpenIssues(CONTRACT_REPO);
        expect(issues.map((issue) => issue.number).sort((a, b) => a - b)).toEqual([
          CONTRACT_ISSUES.rich,
          CONTRACT_ISSUES.plain,
        ]);
        expectIssue1(
          forge,
          issues.find((issue) => issue.number === CONTRACT_ISSUES.rich),
        );
        const plain = issues.find((issue) => issue.number === CONTRACT_ISSUES.plain);
        expect(plain).toMatchObject({
          title: CONTRACT_ISSUE_2.title,
          body: '',
          state: 'open',
          labels: [...CONTRACT_ISSUE_2.labels],
          assignees: [],
          authorLogin: CONTRACT_ISSUE_2.author,
          milestone: null,
        });
      });

      it('returns one issue', async () => {
        const forge = await client();
        expectIssue1(forge, await forge.getIssue(CONTRACT_REPO, CONTRACT_ISSUES.rich));
        const closed = await forge.getIssue(CONTRACT_REPO, CONTRACT_ISSUES.closed);
        expect(closed).toMatchObject({
          number: CONTRACT_ISSUE_4.number,
          title: CONTRACT_ISSUE_4.title,
          state: 'closed',
          authorLogin: CONTRACT_ISSUE_4.author,
          milestone: CONTRACT_ISSUE_4.milestone,
        });
        expectSameInstant(closed.createdAt, CONTRACT_TIMES.issue4Created);
      });

      it('throws ForgeNotFoundError for a missing issue or a pull request number', async () => {
        const forge = await client();
        await expectNotFound(forge.getIssue(CONTRACT_REPO, CONTRACT_ISSUES.missing));
        await expectNotFound(forge.getIssue(CONTRACT_REPO, CONTRACT_ISSUES.pullRequest));
      });

      it('lists the issues of a milestone, open and closed, pull requests excluded', async () => {
        const forge = await client();
        const sprint1 = await forge.listIssuesByMilestone(CONTRACT_REPO, 'Sprint 1');
        expect(sprint1.map((issue) => issue.number)).toEqual([CONTRACT_ISSUES.closed]);
        const sprint2 = await forge.listIssuesByMilestone(CONTRACT_REPO, 'Sprint 2');
        expect(sprint2.map((issue) => issue.number)).toEqual([CONTRACT_ISSUES.rich]);
        expect(
          await forge.listIssuesByMilestone(CONTRACT_REPO, CONTRACT_MISSING_MILESTONE),
        ).toEqual([]);
      });
    });

    group('comments', () => {
      it('lists the comments of an issue, oldest first', async () => {
        const forge = await client();
        const comments = await forge.listComments(CONTRACT_REPO, CONTRACT_ISSUES.rich);
        expect(comments.map(({ author, body }) => ({ author, body }))).toEqual(
          CONTRACT_COMMENTS_OF_1.map(({ author, body }) => ({ author, body })),
        );
        comments.forEach((comment, index) => {
          expect(comment.id).not.toBe('');
          expectSameInstant(comment.createdAt, CONTRACT_COMMENTS_OF_1[index]?.createdAt ?? '');
        });
        expect(new Set(comments.map((comment) => comment.id)).size).toBe(comments.length);
        expect(await forge.listComments(CONTRACT_REPO, CONTRACT_ISSUES.plain)).toEqual([]);
      });
    });

    group('label events', () => {
      it('lists every label added or removed, oldest first', async () => {
        const forge = await client();
        const events = await forge.listLabelEvents(CONTRACT_REPO, CONTRACT_ISSUES.rich);
        expect(events.map(({ label, action, actor }) => ({ label, action, actor }))).toEqual(
          CONTRACT_LABEL_EVENTS_OF_1.map(({ label, action, actor }) => ({ label, action, actor })),
        );
        events.forEach((event, index) => {
          expectSameInstant(event.createdAt, CONTRACT_LABEL_EVENTS_OF_1[index]?.createdAt ?? '');
        });
      });
    });

    group('state events', () => {
      it('lists every closing and reopening, oldest first', async () => {
        const forge = await client();
        const events = await forge.listStateEvents(CONTRACT_REPO, CONTRACT_ISSUES.closed);
        expect(events.map(({ action, actor }) => ({ action, actor }))).toEqual(
          CONTRACT_STATE_EVENTS_OF_4.map(({ action, actor }) => ({ action, actor })),
        );
        events.forEach((event, index) => {
          expectSameInstant(event.createdAt, CONTRACT_STATE_EVENTS_OF_4[index]?.createdAt ?? '');
        });
      });

      it('lists none for an issue never closed', async () => {
        const forge = await client();
        expect(await forge.listStateEvents(CONTRACT_REPO, CONTRACT_ISSUES.plain)).toEqual([]);
      });
    });

    group('milestones', () => {
      it('lists every milestone, open and closed, with dates as YYYY-MM-DD', async () => {
        const forge = await client();
        const milestones = await forge.listMilestones(CONTRACT_REPO);
        const byTitle = (title: string) => milestones.find((m) => m.title === title);
        expect(milestones.map((milestone) => milestone.title).sort()).toEqual([
          'Sprint 1',
          'Sprint 2',
        ]);
        expect(byTitle('Sprint 1')).toMatchObject(CONTRACT_MILESTONES[0]);
        expect(byTitle('Sprint 2')).toMatchObject(CONTRACT_MILESTONES[1]);
        expect(byTitle('Sprint 2')?.dueDate).toBeUndefined();
      });
    });

    group('change requests', () => {
      it('returns the pull/merge requests that closed or mention an issue, closing ones first', async () => {
        const forge = await client();
        const linked = await forge.getLinkedChangeRequests(CONTRACT_REPO, CONTRACT_ISSUES.closed);
        // URLs compare by their shape: `/pull/3` on GitHub, `/-/merge_requests/3` on GitLab.
        expect(linked.map(({ title, merged, closes }) => ({ title, merged, closes }))).toEqual([
          { title: CONTRACT_LINKED_TITLES.pullRequest, merged: true, closes: true },
          { title: CONTRACT_LINKED_TITLES.mentioningPullRequest, merged: false, closes: false },
        ]);
        const numbers = [CONTRACT_ISSUES.pullRequest, CONTRACT_ISSUES.mentioningPullRequest];
        linked.forEach((request, index) => {
          expect(request.url.startsWith(`https://${forge.host}/${CONTRACT_REPO}/`)).toBe(true);
          expect(request.url.endsWith(`/${String(numbers[index])}`)).toBe(true);
        });
        expect(await forge.getLinkedChangeRequests(CONTRACT_REPO, CONTRACT_ISSUES.plain)).toEqual(
          [],
        );
      });

      it('leaves out the pull/merge requests closed without being merged', async () => {
        const forge = await client();
        const linked = await forge.getLinkedChangeRequests(CONTRACT_REPO, CONTRACT_ISSUES.closed);
        const abandoned = `/${String(CONTRACT_ISSUES.abandonedPullRequest)}`;
        expect(linked.filter((request) => request.url.endsWith(abandoned))).toEqual([]);
      });

      it('lists the open pull/merge requests, drafts included, with their approvals', async () => {
        const forge = await client();
        const open = await forge.listOpenChangeRequests(CONTRACT_REPO);
        // Timestamps compare as instants and URLs by their shape, below.
        const fields = (
          request: Omit<ForgeOpenChangeRequest, 'url' | 'createdAt' | 'updatedAt'>,
        ) => ({
          number: request.number,
          title: request.title,
          author: request.author,
          draft: request.draft,
          approvedBy: [...request.approvedBy],
          approved: request.approved,
        });
        expect(open.map(fields)).toEqual(CONTRACT_OPEN_CHANGE_REQUESTS.map(fields));
        open.forEach((request, index) => {
          const expected = CONTRACT_OPEN_CHANGE_REQUESTS[index];
          if (!expected) return;
          expectSameInstant(request.createdAt, expected.createdAt);
          expectSameInstant(request.updatedAt, expected.updatedAt);
          expect(request.url.startsWith(`https://${forge.host}/${CONTRACT_REPO}/`)).toBe(true);
          expect(request.url.endsWith(`/${String(request.number)}`)).toBe(true);
        });
      });

      it('throws ForgeNotFoundError when listing the requests of a missing repository', async () => {
        await expectNotFound((await client()).listOpenChangeRequests(CONTRACT_MISSING_REPO));
      });
    });

    group('create issue', () => {
      it('creates an open issue authored by the current user', async () => {
        const forge = await client();
        const created = await forge.createIssue(CONTRACT_REPO, {
          ...CONTRACT_NEW_ISSUE,
          labels: [...CONTRACT_NEW_ISSUE.labels],
        });
        expect(created).toMatchObject({
          title: CONTRACT_NEW_ISSUE.title,
          body: CONTRACT_NEW_ISSUE.body,
          state: 'open',
          labels: [...CONTRACT_NEW_ISSUE.labels],
          authorLogin: CONTRACT_CURRENT_USER.login,
          milestone: null,
        });
        expect(logins(created)).toEqual([CONTRACT_NEW_ISSUE.assignee]);
        expect(created.number).toBeGreaterThan(CONTRACT_ISSUES.closed);
        expectIssueUrl(forge, created);
        if (readsBack) {
          expect(await forge.getIssue(CONTRACT_REPO, created.number)).toEqual(created);
        }
      });
    });

    group('update issue', () => {
      it('closes an issue as not planned', async () => {
        const forge = await client();
        const closed = await forge.updateIssue(CONTRACT_REPO, CONTRACT_ISSUES.plain, {
          state: 'closed',
          closeAsNotPlanned: true,
        });
        expect(closed).toMatchObject({ number: CONTRACT_ISSUES.plain, state: 'closed' });
        if (readsBack) {
          const open = await forge.listOpenIssues(CONTRACT_REPO);
          expect(open.map((issue) => issue.number)).toEqual([CONTRACT_ISSUES.rich]);
        }
      });

      it('reopens a closed issue', async () => {
        const forge = await client();
        const reopened = await forge.updateIssue(CONTRACT_REPO, CONTRACT_ISSUES.closed, {
          state: 'open',
        });
        expect(reopened).toMatchObject({ number: CONTRACT_ISSUES.closed, state: 'open' });
      });

      it('assigns a milestone by title, and removes it', async () => {
        const forge = await client();
        const assigned = await forge.updateIssue(CONTRACT_REPO, CONTRACT_ISSUES.plain, {
          milestone: 'Sprint 2',
        });
        expect(assigned.milestone).toBe('Sprint 2');
        if (readsBack) {
          const sprint2 = await forge.listIssuesByMilestone(CONTRACT_REPO, 'Sprint 2');
          expect(sprint2.map((issue) => issue.number).sort((a, b) => a - b)).toEqual([
            CONTRACT_ISSUES.rich,
            CONTRACT_ISSUES.plain,
          ]);
        }
        const removed = await forge.updateIssue(CONTRACT_REPO, CONTRACT_ISSUES.rich, {
          milestone: null,
        });
        expect(removed.milestone).toBeNull();
      });

      it('sets exactly one assignee, or none', async () => {
        const forge = await client();
        const assigned = await forge.updateIssue(CONTRACT_REPO, CONTRACT_ISSUES.rich, {
          assignee: 'bob',
        });
        expect(logins(assigned)).toEqual(['bob']);
        const unassigned = await forge.updateIssue(CONTRACT_REPO, CONTRACT_ISSUES.plain, {
          assignee: null,
        });
        expect(unassigned.assignees).toEqual([]);
      });

      it('assigns a login written in another case, and returns it as the forge spells it', async () => {
        const forge = await client();
        const assigned = await forge.updateIssue(CONTRACT_REPO, CONTRACT_ISSUES.rich, {
          assignee: 'BOB',
        });
        expect(logins(assigned)).toEqual(['bob']);
      });

      it('throws ForgeUnknownAssigneeError for a login it cannot assign, and changes nothing', async () => {
        const forge = await client();
        const error = await rejection(
          forge.updateIssue(CONTRACT_REPO, CONTRACT_ISSUES.rich, { assignee: 'ghost' }),
        );
        expect(error).toBeInstanceOf(ForgeUnknownAssigneeError);
        expect(error).toMatchObject({ login: 'ghost' });
        if (readsBack) {
          const issue = await forge.getIssue(CONTRACT_REPO, CONTRACT_ISSUES.rich);
          expect(logins(issue)).toEqual([CONTRACT_ISSUE_1.assignee]);
        }
      });

      it('changes the title and the body', async () => {
        const forge = await client();
        const updated = await forge.updateIssue(CONTRACT_REPO, CONTRACT_ISSUES.plain, {
          title: 'Write the REST API docs',
          body: 'All endpoints.',
        });
        expect(updated).toMatchObject({ title: 'Write the REST API docs', body: 'All endpoints.' });
        if (readsBack) {
          expect(await forge.getIssue(CONTRACT_REPO, CONTRACT_ISSUES.plain)).toMatchObject({
            title: 'Write the REST API docs',
            body: 'All endpoints.',
          });
        }
      });

      it('throws ForgeNotFoundError for a missing issue or milestone', async () => {
        const forge = await client();
        await expectNotFound(
          forge.updateIssue(CONTRACT_REPO, CONTRACT_ISSUES.missing, { state: 'closed' }),
        );
        await expectNotFound(
          forge.updateIssue(CONTRACT_REPO, CONTRACT_ISSUES.plain, {
            milestone: CONTRACT_MISSING_MILESTONE,
          }),
        );
      });

      it('refuses every issue write on a pull/merge request number, changing nothing', async () => {
        const forge = await client();
        const pullRequest = CONTRACT_ISSUES.pullRequest;
        await expectNotFound(forge.updateIssue(CONTRACT_REPO, pullRequest, { state: 'closed' }));
        await expectNotFound(forge.addLabels(CONTRACT_REPO, pullRequest, ['blocked']));
        await expectNotFound(forge.removeLabels(CONTRACT_REPO, pullRequest, ['blocked']));
        await expectNotFound(forge.createComment(CONTRACT_REPO, pullRequest, CONTRACT_NEW_COMMENT));
        if (readsBack) {
          const linked = await forge.getLinkedChangeRequests(CONTRACT_REPO, CONTRACT_ISSUES.closed);
          expect(linked.map((changeRequest) => changeRequest.merged)).toEqual([true, false]);
        }
      });

      it('refuses to read the comments of a pull/merge request number', async () => {
        const forge = await client();
        await expectNotFound(forge.listComments(CONTRACT_REPO, CONTRACT_ISSUES.pullRequest));
      });
    });

    group('labels', () => {
      it('lists the labels of the repository with #rrggbb colors', async () => {
        const forge = await client();
        const labels = await forge.listLabels(CONTRACT_REPO);
        for (const expected of CONTRACT_LABELS) {
          expect(labels).toContainEqual(expected);
        }
        for (const label of labels) expect(label.color).toMatch(/^#[0-9a-f]{6}$/);
      });

      it('creates a label', async () => {
        const forge = await client();
        expect(await forge.createLabel(CONTRACT_REPO, CONTRACT_NEW_LABEL)).toEqual(
          CONTRACT_NEW_LABEL,
        );
        if (readsBack) {
          expect(await forge.listLabels(CONTRACT_REPO)).toContainEqual(CONTRACT_NEW_LABEL);
        }
      });

      it('throws a ForgeError when the label exists', async () => {
        const forge = await client();
        await expectConflict(
          forge.createLabel(CONTRACT_REPO, { name: 'blocked', color: '#e11d21', description: '' }),
        );
      });

      it('adds labels, and removes them, ignoring labels the issue does not have', async () => {
        const forge = await client();
        await forge.addLabels(CONTRACT_REPO, CONTRACT_ISSUES.plain, ['blocked']);
        await forge.removeLabels(CONTRACT_REPO, CONTRACT_ISSUES.plain, ['blocked']);
        await forge.removeLabels(CONTRACT_REPO, CONTRACT_ISSUES.plain, ['sp:5']);
        if (readsBack) {
          const issue = await forge.getIssue(CONTRACT_REPO, CONTRACT_ISSUES.plain);
          expect(issue.labels).toEqual([...CONTRACT_ISSUE_2.labels]);
          const events = await forge.listLabelEvents(CONTRACT_REPO, CONTRACT_ISSUES.plain);
          expect(events.map(({ label, action }) => `${action} ${label}`)).toEqual([
            'added type:documentation',
            'added blocked',
            'removed blocked',
          ]);
        }
      });
    });

    group('write comments', () => {
      it('posts a comment as the current user', async () => {
        const forge = await client();
        const comment = await forge.createComment(
          CONTRACT_REPO,
          CONTRACT_ISSUES.plain,
          CONTRACT_NEW_COMMENT,
        );
        expect(comment).toMatchObject({
          author: CONTRACT_CURRENT_USER.login,
          body: CONTRACT_NEW_COMMENT,
        });
        expect(comment.id).not.toBe('');
        if (readsBack) {
          expect(await forge.listComments(CONTRACT_REPO, CONTRACT_ISSUES.plain)).toEqual([comment]);
        }
      });
    });

    group('write milestones', () => {
      it('creates an open milestone, with a start date on GitLab only', async () => {
        const forge = await client();
        const created = await forge.createMilestone(CONTRACT_REPO, CONTRACT_NEW_MILESTONE);
        expect(created).toMatchObject({
          title: CONTRACT_NEW_MILESTONE.title,
          state: 'open',
          description: CONTRACT_NEW_MILESTONE.description,
        });
        expect(created.dueDate).toBeUndefined();
        expect(created.startDate).toBe(
          forge.forge === 'gitlab' ? CONTRACT_NEW_MILESTONE.startDate : undefined,
        );
        if (readsBack) {
          expect(await forge.listMilestones(CONTRACT_REPO)).toContainEqual(created);
        }
      });

      it('throws a ForgeError when the milestone exists', async () => {
        const forge = await client();
        await expectConflict(
          forge.createMilestone(CONTRACT_REPO, { title: 'Sprint 1', description: '' }),
        );
      });

      it('updates the description, due date and state of a milestone', async () => {
        const forge = await client();
        const updated = await forge.updateMilestone(
          CONTRACT_REPO,
          'Sprint 2',
          CONTRACT_MILESTONE_UPDATE,
        );
        expect(updated).toMatchObject({ title: 'Sprint 2', ...CONTRACT_MILESTONE_UPDATE });
        if (readsBack) {
          expect(await forge.listMilestones(CONTRACT_REPO)).toContainEqual(updated);
        }
      });

      it('throws ForgeNotFoundError for a missing milestone', async () => {
        const forge = await client();
        await expectNotFound(
          forge.updateMilestone(CONTRACT_REPO, CONTRACT_MISSING_MILESTONE, { state: 'closed' }),
        );
      });
    });

    group('assignable users', () => {
      it('lists the users who can be assigned, sorted by login', async () => {
        const forge = await client();
        const users = await forge.listAssignableUsers(CONTRACT_REPO);
        expect(users.map((user) => user.login)).toEqual(['alice', 'bob', 'me']);
        for (const user of users) expect(typeof user.avatarUrl).toBe('string');
      });

      it('throws ForgeNotFoundError for a missing repository', async () => {
        await expectNotFound((await client()).listAssignableUsers(CONTRACT_MISSING_REPO));
      });
    });

    group('uploads', () => {
      it('stores a file on GitLab, and gives the Markdown that shows it in an issue', async () => {
        const forge = await client();
        expect(forge.supportsUploads).toBe(forge.forge === 'gitlab');
        if (!forge.supportsUploads) return;
        const upload = await forge.uploadFile(CONTRACT_REPO, CONTRACT_UPLOAD);
        expect(upload.name).toBe(CONTRACT_UPLOAD.name);
        const secret = /^!\[login\]\(\/uploads\/(\w+)\/login\.png\)$/.exec(upload.markdown)?.[1];
        expect(secret, upload.markdown).toBeDefined();
        // Where a browser opens it: under the project id, as the issues' `uploadsUrl` says. The
        // project-path URL (`/<namespace>/<project>/uploads/…`) answers 404 for new uploads.
        const { uploadsUrl } = await forge.getIssue(CONTRACT_REPO, CONTRACT_ISSUES.rich);
        expect(upload.uploadsUrl).toBe(uploadsUrl);
        expect(upload.url).toBe(`${uploadsUrl ?? ''}/uploads/${secret ?? ''}/login.png`);
      });

      it('refuses to upload on GitHub, which has no API for it', async () => {
        const forge = await client();
        if (forge.supportsUploads) return;
        await expectConflict(forge.uploadFile(CONTRACT_REPO, CONTRACT_UPLOAD));
      });
    });
  });
}
