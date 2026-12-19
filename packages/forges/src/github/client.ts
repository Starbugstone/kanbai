import type {
  ForgeChangeRequest,
  ForgeClient,
  ForgeLabelEvent,
  ForgeOpenChangeRequest,
  ForgeStateEvent,
  IssueSnapshot,
} from '@kanbai/core';
import {
  ForgeError,
  ForgeNotFoundError,
  ForgeUnknownAssigneeError,
  mergeLinkedChangeRequests,
} from '@kanbai/core';
import { normalizeHost, resolveHost } from '../auth/host.js';
import { graphqlPages, type PageOfNodes } from '../graphql-batch.js';
import type { z } from 'zod';
import type { RetryOptions } from '../retry.js';
import { byCreation, type FetchLike } from '../forge-http.js';
import { createGitHubBundles } from './bundles.js';
import {
  commentOf,
  issueWhat,
  labelEventOf,
  labelOf,
  linkedRead,
  milestoneOf,
  repoWhat,
  snapshot,
  stateEventOf,
  userOf,
} from './convert.js';
import { GitHubHttp, isInvalidField } from './http.js';
import {
  CLOSING_QUERY,
  OPEN_PULL_REQUESTS_QUERY,
  REFERENCING_QUERY,
  STATE_EVENTS_QUERY,
  TIMELINE_QUERY,
} from './queries.js';
import {
  closingPullRequestsSchema,
  commentSchema,
  contentSchema,
  issueSchema,
  labelSchema,
  loginOf,
  milestoneSchema,
  openPullRequestsSchema,
  referencingPullRequestsSchema,
  repositorySchema,
  stateEventsSchema,
  timelineSchema,
  userSchema,
  type GitHubIssue,
  type GitHubMilestone,
} from './schemas.js';

export interface GitHubClientOptions {
  /** `github.com`, or the host of a GitHub Enterprise Server. */
  readonly host: string;
  /**
   * Returns the token (such as a `TokenProvider` bound to the host). Called before every
   * request, so a token provider can refresh it.
   */
  readonly token: () => Promise<string>;
  /** Defaults to the global `fetch`. */
  readonly fetch?: FetchLike;
  /** Retries of transient errors (rate limits, 502, 503). Defaults to 3 attempts. */
  readonly retry?: RetryOptions;
}

const PAGE = 'per_page=100';

/**
 * How long a milestone list stays fresh enough to resolve a title without reading the milestone
 * again: a screen lists the milestones, then reads the issues of one of them.
 */
const MILESTONES_FRESH_MS = 5_000;

/** Time of day sent with a milestone due date: GitHub stores a date, shifted to US Pacific. */
const DUE_ON_TIME = 'T12:00:00Z';

/**
 * `ForgeClient` for github.com and GitHub Enterprise Server, on the REST API (v3) and GraphQL for
 * timelines, closing pull requests and open pull requests. Uses `fetch` directly: the adapter needs a dozen endpoints,
 * which Octokit would bring with several dependencies and its own error and pagination types.
 * The screen bundles (GraphQL) are in `bundles.ts`, the query texts in `queries.ts`.
 */
export function createGitHubClient(options: GitHubClientOptions): ForgeClient {
  const host = normalizeHost(options.host);
  const endpoints = resolveHost('github', host);
  const http = new GitHubHttp({
    host,
    restBaseUrl: endpoints.restBaseUrl,
    graphqlUrl: endpoints.graphqlUrl,
    token: options.token,
    fetch: options.fetch ?? ((input, init) => fetch(input, init)),
    ...(options.retry === undefined ? {} : { retry: options.retry }),
  });

  /** Milestones by title, per repository, loaded on first use. */
  const milestoneCache = new Map<string, Map<string, GitHubMilestone>>();
  /** When the milestones of each repository were last listed (`Date.now()`). */
  const milestonesListedAt = new Map<string, number>();
  /**
   * Issue numbers already read as issues (`owner/name#n`, lower-cased): reading their comments
   * skips the check that they are not pull requests. Writes always check.
   */
  const knownIssues = new Set<string>();
  const issueKey = (path: string, number: number): string =>
    `${path.toLowerCase()}#${String(number)}`;
  const markKnownIssue = (path: string, number: number): void => {
    knownIssues.add(issueKey(path, number));
  };

  /**
   * Maps GitHub's 422 on `assignees` (a login it cannot assign to the repository's issues) to
   * `ForgeUnknownAssigneeError`; any other error is thrown again.
   */
  const unknownAssignee =
    (path: string, login: string | null | undefined) =>
    (error: unknown): never => {
      if (typeof login === 'string' && isInvalidField(error, 'assignees')) {
        throw new ForgeUnknownAssigneeError(
          login,
          `${login} cannot be assigned to the issues of ${path} on ${host}.`,
          http.context(422, error),
        );
      }
      throw error;
    };

  function split(path: string): { owner: string; name: string; prefix: string } {
    const parts = path.split('/');
    const [owner, name] = parts;
    if (parts.length !== 2 || !owner || !name) {
      throw http.notFound(`Repository ${path} not found on ${host}: expected owner/name.`);
    }
    return {
      owner,
      name,
      prefix: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`,
    };
  }

  async function loadMilestones(path: string): Promise<GitHubMilestone[]> {
    const { prefix } = split(path);
    const milestones = await http.restAll(
      `${prefix}/milestones?state=all&${PAGE}`,
      `Milestones of ${path}`,
      milestoneSchema,
    );
    recordMilestones(path, milestones);
    return milestones;
  }

  /** Caches the milestone list of a repository, read just now. */
  function recordMilestones(path: string, milestones: readonly GitHubMilestone[]): void {
    milestoneCache.set(path, new Map(milestones.map((m) => [m.title, m])));
    milestonesListedAt.set(path, Date.now());
  }

  /**
   * The milestone titled `title`, null when the repository has none. A cached number can be stale
   * (the milestone was deleted, or renamed and replaced by a new one with that title): it is read
   * again first, and the whole list is reloaded on a miss or a mismatch. For a read
   * (`use: 'read'`), a list read less than `MILESTONES_FRESH_MS` ago is taken as it is, a title
   * missing from it included: reading again would hardly be fresher. A write (`use: 'write'`)
   * always reads the milestone again.
   */
  async function findMilestone(
    path: string,
    title: string,
    use: 'read' | 'write',
  ): Promise<GitHubMilestone | null> {
    const cached = milestoneCache.get(path)?.get(title);
    const listedAt = milestonesListedAt.get(path);
    if (use === 'read' && listedAt !== undefined && Date.now() - listedAt < MILESTONES_FRESH_MS) {
      return cached ?? null;
    }
    if (cached) {
      const { prefix } = split(path);
      try {
        const current = await http.restParsed(
          { path: `${prefix}/milestones/${String(cached.number)}` },
          `Milestone "${title}" of ${path}`,
          milestoneSchema,
        );
        if (current.title === title) {
          cacheMilestone(path, current);
          return current;
        }
      } catch (error) {
        if (!(error instanceof ForgeNotFoundError)) throw error;
      }
    }
    await loadMilestones(path);
    return milestoneCache.get(path)?.get(title) ?? null;
  }

  function cacheMilestone(path: string, milestone: GitHubMilestone): void {
    milestoneCache.get(path)?.set(milestone.title, milestone);
  }

  async function fetchIssue(path: string, number: number): Promise<GitHubIssue> {
    const { prefix } = split(path);
    const issue = await http.restParsed(
      { path: `${prefix}/issues/${String(number)}` },
      issueWhat(path, number),
      issueSchema,
    );
    if (issue.pull_request !== undefined) {
      throw http.notFound(`${issueWhat(path, number)} not found on ${host}: it is a pull request.`);
    }
    markKnownIssue(path, issue.number);
    return issue;
  }

  async function listIssues(path: string, query: string): Promise<IssueSnapshot[]> {
    const { prefix } = split(path);
    const issues = await http.restAll(
      `${prefix}/issues?${query}&${PAGE}`,
      `Issues of ${path}`,
      issueSchema,
    );
    const onlyIssues = issues.filter((issue) => issue.pull_request === undefined);
    for (const issue of onlyIssues) markKnownIssue(path, issue.number);
    return onlyIssues.map(snapshot);
  }

  /** Every node of a connection of issue `number` of `path`, read page by page. */
  async function issueNodes<T, N>(
    path: string,
    number: number,
    query: string,
    schema: z.ZodType<T>,
    connection: (data: T) => PageOfNodes<N>,
  ): Promise<N[]> {
    const { owner, name } = split(path);
    const what = issueWhat(path, number);
    const { nodes } = await graphqlPages(async (cursor) =>
      connection(await http.graphql(query, { owner, name, number, cursor }, what, schema)),
    );
    return nodes;
  }

  const client: ForgeClient = {
    forge: 'github',
    host,
    // Files dragged into an issue go through the web session, not the API.
    supportsUploads: false,

    async getCurrentUser() {
      const user = await http.restParsed({ path: '/user' }, 'The current user', userSchema);
      return userOf(user);
    },

    async getRepository(path) {
      const { prefix } = split(path);
      const repo = await http.restParsed({ path: prefix }, repoWhat(path), repositorySchema);
      return { path: repo.full_name, defaultBranch: repo.default_branch, webUrl: repo.html_url };
    },

    async readFile(path, filePath) {
      const { prefix } = split(path);
      const encoded = filePath.split('/').map(encodeURIComponent).join('/');
      const what = `File ${filePath} of ${path}`;
      let json: unknown;
      try {
        json = await http.rest({ path: `${prefix}/contents/${encoded}` }, what);
      } catch (error) {
        if (error instanceof ForgeNotFoundError) {
          // A 404 means a missing file or a missing repository: only the first one is null.
          await http.rest({ path: prefix }, repoWhat(path));
          return null;
        }
        throw error;
      }
      // A directory answers a list of its entries: there is no file at that path.
      if (Array.isArray(json)) return null;
      const content = http.parse(json, contentSchema, what);
      if (content.type !== 'file') return null;
      if (content.encoding !== 'base64' || content.content === undefined) {
        // GitHub sends no content above 1 MB; KanbAI only reads small files.
        throw new ForgeError(`${what} on ${host} is too large to read.`, http.context(null));
      }
      return Buffer.from(content.content, 'base64').toString('utf8');
    },

    listOpenIssues(path) {
      return listIssues(path, 'state=open');
    },

    async getIssue(path, number) {
      return snapshot(await fetchIssue(path, number));
    },

    async listIssuesByMilestone(path, milestoneTitle) {
      const milestone = await findMilestone(path, milestoneTitle, 'read');
      if (milestone === null) return [];
      return listIssues(path, `milestone=${String(milestone.number)}&state=all`);
    },

    async createIssue(path, issue) {
      const { prefix } = split(path);
      const created = await http
        .restParsed(
          {
            method: 'POST',
            path: `${prefix}/issues`,
            body: {
              title: issue.title,
              body: issue.body,
              labels: issue.labels,
              assignees: issue.assignee === undefined ? [] : [issue.assignee],
            },
          },
          `Issues of ${path}`,
          issueSchema,
        )
        .catch(unknownAssignee(path, issue.assignee));
      markKnownIssue(path, created.number);
      return snapshot(created);
    },

    async updateIssue(path, number, update) {
      const { prefix } = split(path);
      // Checked first: the issues endpoints also write to pull requests.
      const current = await fetchIssue(path, number);
      const body: Record<string, unknown> = {};
      if (update.title !== undefined) body['title'] = update.title;
      if (update.body !== undefined) body['body'] = update.body;
      if (update.state !== undefined) {
        body['state'] = update.state;
        if (update.state === 'closed' && update.closeAsNotPlanned !== undefined) {
          body['state_reason'] = update.closeAsNotPlanned ? 'not_planned' : 'completed';
        }
      }
      if (update.assignee !== undefined) {
        body['assignees'] = update.assignee === null ? [] : [update.assignee];
      }
      if (update.milestone !== undefined) {
        if (update.milestone === null) {
          body['milestone'] = null;
        } else {
          const milestone = await findMilestone(path, update.milestone, 'write');
          if (milestone === null) {
            throw http.notFound(`Milestone "${update.milestone}" not found in ${path} on ${host}.`);
          }
          body['milestone'] = milestone.number;
        }
      }
      if (Object.keys(body).length === 0) return snapshot(current);
      const updated = await http
        .restParsed(
          { method: 'PATCH', path: `${prefix}/issues/${String(number)}`, body },
          issueWhat(path, number),
          issueSchema,
        )
        .catch(unknownAssignee(path, update.assignee));
      return snapshot(updated);
    },

    async addLabels(path, number, labels) {
      if (labels.length === 0) return;
      const { prefix } = split(path);
      await fetchIssue(path, number);
      await http.rest(
        { method: 'POST', path: `${prefix}/issues/${String(number)}/labels`, body: { labels } },
        issueWhat(path, number),
      );
    },

    async removeLabels(path, number, labels) {
      if (labels.length === 0) return;
      const { prefix } = split(path);
      const issue = snapshot(await fetchIssue(path, number));
      // GitHub label names are case-insensitive; only the labels the issue has are removed.
      const wanted = new Set(labels.map((label) => label.toLowerCase()));
      for (const label of issue.labels.filter((name) => wanted.has(name.toLowerCase()))) {
        try {
          await http.rest(
            {
              method: 'DELETE',
              path: `${prefix}/issues/${String(number)}/labels/${encodeURIComponent(label)}`,
            },
            issueWhat(path, number),
          );
        } catch (error) {
          // Removed by someone else since the issue was read.
          if (error instanceof ForgeNotFoundError) continue;
          throw error;
        }
      }
    },

    async listLabels(path) {
      const { prefix } = split(path);
      const labels = await http.restAll(
        `${prefix}/labels?${PAGE}`,
        `Labels of ${path}`,
        labelSchema,
      );
      return labels.map(labelOf);
    },

    async createLabel(path, label) {
      const { prefix } = split(path);
      const created = await http.restParsed(
        {
          method: 'POST',
          path: `${prefix}/labels`,
          body: {
            name: label.name,
            color: label.color.replace(/^#/, ''),
            description: label.description,
          },
        },
        `Label "${label.name}" of ${path}`,
        labelSchema,
      );
      return labelOf(created);
    },

    async listComments(path, number) {
      const { prefix } = split(path);
      // The comments endpoint answers for a pull request too: fetchIssue refuses it, unless the
      // number was already read as an issue.
      const [, comments] = await Promise.all([
        knownIssues.has(issueKey(path, number)) ? undefined : fetchIssue(path, number),
        http.restAll(
          `${prefix}/issues/${String(number)}/comments?${PAGE}`,
          issueWhat(path, number),
          commentSchema,
        ),
      ]);
      return comments.map(commentOf).sort(byCreation);
    },

    async createComment(path, number, body) {
      const { prefix } = split(path);
      await fetchIssue(path, number);
      const created = await http.restParsed(
        { method: 'POST', path: `${prefix}/issues/${String(number)}/comments`, body: { body } },
        issueWhat(path, number),
        commentSchema,
      );
      return commentOf(created);
    },

    async listAssignableUsers(path) {
      const { prefix } = split(path);
      const users = await http.restAll(
        `${prefix}/assignees?${PAGE}`,
        `Assignees of ${path}`,
        userSchema,
      );
      return users.map(userOf).sort((a, b) => a.login.localeCompare(b.login));
    },

    async listLabelEvents(path, number): Promise<ForgeLabelEvent[]> {
      const timeline = await issueNodes(
        path,
        number,
        TIMELINE_QUERY,
        timelineSchema,
        (data) => data.repository.issue.timelineItems,
      );
      const events = timeline.map(labelEventOf);
      // A stable sort keeps GitHub's order for events of the same second.
      return events.sort(byCreation);
    },

    async listStateEvents(path, number): Promise<ForgeStateEvent[]> {
      const nodes = await issueNodes(
        path,
        number,
        STATE_EVENTS_QUERY,
        stateEventsSchema,
        (data) => data.repository.issue.timelineItems,
      );
      // A stable sort keeps GitHub's order for events of the same second.
      return nodes.map(stateEventOf).sort(byCreation);
    },

    async listMilestones(path) {
      return (await loadMilestones(path)).map(milestoneOf);
    },

    async createMilestone(path, milestone) {
      const { prefix } = split(path);
      // GitHub milestones have no start date: the description carries it.
      const created = await http.restParsed(
        {
          method: 'POST',
          path: `${prefix}/milestones`,
          body: { title: milestone.title, description: milestone.description },
        },
        `Milestone "${milestone.title}" of ${path}`,
        milestoneSchema,
      );
      cacheMilestone(path, created);
      return milestoneOf(created);
    },

    async updateMilestone(path, title, update) {
      const { prefix } = split(path);
      const what = `Milestone "${title}" of ${path}`;
      const milestone = await findMilestone(path, title, 'write');
      if (milestone === null) throw http.notFound(`${what} not found on ${host}.`);
      const body: Record<string, unknown> = {};
      if (update.description !== undefined) body['description'] = update.description;
      if (update.dueDate !== undefined) {
        body['due_on'] = update.dueDate === null ? null : `${update.dueDate}${DUE_ON_TIME}`;
      }
      if (update.state !== undefined) body['state'] = update.state;
      if (Object.keys(body).length === 0) return milestoneOf(milestone);
      const updated = await http.restParsed(
        { method: 'PATCH', path: `${prefix}/milestones/${String(milestone.number)}`, body },
        what,
        milestoneSchema,
      );
      cacheMilestone(path, updated);
      return milestoneOf(updated);
    },

    async getLinkedChangeRequests(path, number): Promise<ForgeChangeRequest[]> {
      const [closing, referencing] = await Promise.all([
        issueNodes(
          path,
          number,
          CLOSING_QUERY,
          closingPullRequestsSchema,
          (data) => data.repository.issue.closedByPullRequestsReferences,
        ),
        issueNodes(
          path,
          number,
          REFERENCING_QUERY,
          referencingPullRequestsSchema,
          (data) => data.repository.issue.timelineItems,
        ),
      ]);
      return mergeLinkedChangeRequests(
        closing.map(linkedRead),
        referencing.flatMap(({ source }) => ('url' in source ? [linkedRead(source)] : [])),
      );
    },

    async listOpenChangeRequests(path): Promise<ForgeOpenChangeRequest[]> {
      const { owner, name } = split(path);
      const { nodes } = await graphqlPages(
        async (cursor) =>
          (
            await http.graphql(
              OPEN_PULL_REQUESTS_QUERY,
              { owner, name, cursor },
              repoWhat(path),
              openPullRequestsSchema,
            )
          ).repository.pullRequests,
      );
      return nodes.map((pullRequest) => ({
        number: pullRequest.number,
        title: pullRequest.title,
        url: pullRequest.url,
        author: loginOf(pullRequest.author),
        draft: pullRequest.isDraft,
        createdAt: pullRequest.createdAt,
        updatedAt: pullRequest.updatedAt,
        approvedBy: pullRequest.latestOpinionatedReviews.nodes
          .filter((review) => review.state === 'APPROVED')
          .map((review) => loginOf(review.author))
          .sort(),
        approved: pullRequest.reviewDecision === 'APPROVED',
      }));
    },

    uploadFile() {
      return Promise.reject(
        new ForgeError(
          `GitHub has no API to upload files: add them to the issue on ${host}, by dragging them into its description.`,
          http.context(null),
        ),
      );
    },
  };

  // The bundles fall back on the reads of the client for what did not fit in them.
  return Object.assign(
    client,
    createGitHubBundles({ host, http, client, split, markKnownIssue, recordMilestones }),
  );
}
