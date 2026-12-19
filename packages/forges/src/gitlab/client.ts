import {
  createLimiter,
  ForgeError,
  ForgeUnknownAssigneeError,
  mergeLinkedChangeRequests,
  type ForgeClient,
  type ForgeLabelEvent,
  type ForgeOpenChangeRequest,
  type ForgeStateEvent,
  type IssueSnapshot,
  type IssueUpdate,
  type LinkedChangeRequestRead,
  type NativeStatus,
} from '@kanbai/core';
import { z } from 'zod';
import { normalizeHost, resolveHost } from '../auth/host.js';
import type { RetryOptions } from '../retry.js';
import { createTimedReads } from '../timed-reads.js';
import { byCreation, type FetchLike } from '../forge-http.js';
import { createGitLabBundles } from './bundles.js';
import {
  commentOf,
  issuePath,
  labelOf,
  milestoneOf,
  project,
  uploadsUrl,
  userOf,
} from './convert.js';
import { GitLabHttp } from './http.js';
import { createNativeStatuses, statusEventsOf, withStatusFrom } from './native-status.js';
import {
  closingIssueSchema,
  issueSchema,
  labelEventSchema,
  labelSchema,
  mergeRequestApprovalsSchema,
  mergeRequestSchema,
  milestoneSchema,
  noteSchema,
  openMergeRequestSchema,
  projectSchema,
  stateEventSchema,
  uploadSchema,
  userSchema,
  type GitLabIssue,
  type GitLabMergeRequest,
  type GitLabMilestone,
  type GitLabNote,
} from './schemas.js';

export interface GitLabClientOptions {
  /** `gitlab.com` or a self-managed host (`gitlab.example.com`, with a port if needed). */
  readonly host: string;
  /** Returns the token (such as a `TokenProvider` bound to the host). */
  readonly token: () => Promise<string>;
  /** Default: the global `fetch`. */
  readonly fetch?: FetchLike;
  /** Retries of transient errors (rate limits, 502, 503). Default: 3 attempts. */
  readonly retry?: RetryOptions;
  /**
   * Whether the host has native statuses (GitLab 18.4 or later). Default: asked to the host once,
   * with `GITLAB_STATUS_SUPPORT_QUERY`.
   */
  readonly nativeStatuses?: boolean;
}

/**
 * Whether a merge request has the approvals it needs to be merged. With approval rules
 * (Premium, Ultimate), GitLab says it in `approved`. Without rules (Free, or a paid tier
 * without rules), one approval is enough: `approved` is not trusted there, as a paid tier
 * without rules may count a merge request nobody approved as approved.
 */
function mergeable(required: number, approved: boolean, approvedBy: readonly string[]): boolean {
  return required > 0 ? approved : approvedBy.length > 0;
}

/** Merge request approvals read at the same time on one host, every repository included. */
const PER_REQUEST_CONCURRENCY = 4;

/** How long the notes of an issue are kept, for the reads of one task that follow each other. */
const NOTES_TTL_MS = 10_000;

/**
 * `ForgeClient` for GitLab (gitlab.com and self-managed), REST API v4, Free tier features only.
 * Issues are numbered by their `iid`. The screen bundles (GraphQL) are in `bundles.ts`, the native
 * statuses in `native-status.ts`, the query texts in `queries.ts`.
 */
export function createGitLabClient(options: GitLabClientOptions): ForgeClient {
  const host = normalizeHost(options.host);
  const endpoints = resolveHost('gitlab', host);
  const http = new GitLabHttp({
    host,
    baseUrl: endpoints.restBaseUrl,
    graphqlUrl: endpoints.graphqlUrl,
    token: options.token,
    fetch: options.fetch ?? ((input, init) => fetch(input, init)),
    ...(options.retry === undefined ? {} : { retry: options.retry }),
  });

  // Reads made once per merge request (approvals, closed issues), of every repository of the host,
  // share one limit.
  const perRequestLimit = createLimiter(PER_REQUEST_CONCURRENCY);
  // Login → user id, for assignees. Users do not change ids, so the cache lives with the client.
  const userIds = createTimedReads<number>(Infinity);
  // Concurrent `GET /projects/:id` calls (`getRepository` + `readFile`) share one HTTP request.
  const projectReads = new Map<string, Promise<z.output<typeof projectSchema>>>();
  const readProject = (path: string): Promise<z.output<typeof projectSchema>> => {
    const key = path.toLowerCase();
    const existing = projectReads.get(key);
    if (existing !== undefined) return existing;
    const read = http.json('GET', project(path), projectSchema).finally(() => {
      if (projectReads.get(key) === read) projectReads.delete(key);
    });
    projectReads.set(key, read);
    return read;
  };

  const statuses = createNativeStatuses({ host, http, nativeStatuses: options.nativeStatuses });
  const { readIssueStatuses, withStatuses, readNativeStatuses, withIssueStatus, setStatus } =
    statuses;

  function snapshot(issue: GitLabIssue): IssueSnapshot {
    return {
      number: issue.iid,
      title: issue.title,
      body: issue.description ?? '',
      state: issue.state === 'opened' ? 'open' : 'closed',
      labels: [...issue.labels],
      // Kept in API order: the task model uses the first one and flags the others.
      assignees: (issue.assignees ?? []).map(userOf),
      authorLogin: issue.author.username,
      createdAt: issue.created_at,
      updatedAt: issue.updated_at,
      milestone: issue.milestone?.title ?? null,
      webUrl: issue.web_url,
      uploadsUrl: uploadsUrl(host, issue.project_id),
    };
  }

  function userId(login: string): Promise<number> {
    return userIds.read(login, () =>
      http
        .json('GET', '/users', z.array(userSchema), { query: { username: login } })
        .then((users) => {
          // GitLab usernames are case-insensitive, and so is this search.
          const wanted = login.toLowerCase();
          const user = users.find((candidate) => candidate.username.toLowerCase() === wanted);
          if (!user) {
            throw new ForgeUnknownAssigneeError(
              login,
              `${login} cannot be assigned: no such user on GitLab at ${host}.`,
              http.context(404),
            );
          }
          return user.id;
        }),
    );
  }

  /**
   * The project milestone titled `title`, looked up afresh, never from a cache: a cached id may
   * now belong to a renamed milestone, and a write with it would change the wrong milestone (or
   * attach an issue to it) before any check could notice. Group milestones are not supported (see
   * docs/forge-conventions.md): when only a milestone of a parent group has that title, the error
   * says so.
   */
  async function projectMilestone(path: string, title: string): Promise<GitLabMilestone> {
    const matching = await http.all(`${project(path)}/milestones`, milestoneSchema, { title });
    const milestone = matching.find((candidate) => candidate.title === title);
    if (milestone) return milestone;
    if (await groupMilestoneHolds(path, title)) {
      throw http.notFound(
        `Milestone "${title}" of ${path} on GitLab at ${host} belongs to a parent group: KanbAI only uses project milestones. Rename the group milestone to free the title.`,
      );
    }
    throw http.notFound(`Milestone "${title}" not found in ${path} on GitLab at ${host}.`);
  }

  /** Whether a milestone of a parent group of `path` is titled `title`. */
  async function groupMilestoneHolds(path: string, title: string): Promise<boolean> {
    const inherited = await http.all(`${project(path)}/milestones`, milestoneSchema, {
      title,
      include_ancestors: 'true',
    });
    return inherited.some(
      (candidate) =>
        candidate.title === title &&
        candidate.group_id !== undefined &&
        candidate.group_id !== null,
    );
  }

  /**
   * The notes of an issue, kept `NOTES_TTL_MS`: its comments and its status events come from the
   * same notes, often read together (a task's time tracking, a sprint report). The comments are
   * always read again, so that they are never older than the read; the status events reuse the
   * notes of a read still kept. A write by this client forgets them.
   */
  const notesRead = createTimedReads<GitLabNote[]>(NOTES_TTL_MS);
  const notesKey = (path: string, number: number): string =>
    `${path.toLowerCase()}#${String(number)}`;
  function forgetNotes(path: string, number: number): void {
    notesRead.forget(notesKey(path, number));
  }
  function issueNotes(
    path: string,
    number: number,
    { fresh = false }: { readonly fresh?: boolean } = {},
  ): Promise<GitLabNote[]> {
    const load = () =>
      http.all(`${issuePath(path, number)}/notes`, noteSchema, {
        sort: 'asc',
        order_by: 'created_at',
      });
    const key = notesKey(path, number);
    return fresh ? notesRead.renew(key, load) : notesRead.read(key, load);
  }

  async function labelEvents(path: string, number: number): Promise<ForgeLabelEvent[]> {
    const events = await http.all(
      `${issuePath(path, number)}/resource_label_events`,
      labelEventSchema,
    );
    return events
      .flatMap((event): ForgeLabelEvent[] =>
        // A deleted label leaves an event without label: nothing to report on.
        event.label
          ? [
              {
                label: event.label.name,
                action: event.action === 'add' ? 'added' : 'removed',
                actor: event.user?.username ?? '',
                createdAt: event.created_at,
              },
            ]
          : [],
      )
      .sort(byCreation);
  }

  async function putIssue(path: string, number: number, body: object): Promise<GitLabIssue> {
    return http.json('PUT', issuePath(path, number), issueSchema, { body });
  }

  /**
   * The REST part of `updateIssue`: everything but the native status. `closeAsNotPlanned` has no
   * GitLab equivalent: the `abandoned` label carries the meaning.
   */
  async function restUpdate(
    path: string,
    number: number,
    update: Omit<IssueUpdate, 'status'>,
  ): Promise<GitLabIssue> {
    const body: Record<string, unknown> = {};
    if (update.title !== undefined) body['title'] = update.title;
    if (update.body !== undefined) body['description'] = update.body;
    if (update.state !== undefined) {
      body['state_event'] = update.state === 'closed' ? 'close' : 'reopen';
    }
    // GitLab documents 0 as "no milestone".
    if (update.milestone === null) body['milestone_id'] = 0;
    if (update.assignee !== undefined) {
      // GitLab Free has a single assignee: always send zero or one.
      body['assignee_ids'] = update.assignee === null ? [] : [await userId(update.assignee)];
    }
    const milestone = update.milestone;
    if (milestone !== undefined && milestone !== null) {
      const { id } = await projectMilestone(path, milestone);
      const updated = await putIssue(path, number, { ...body, milestone_id: id });
      // GitLab silently drops an unknown `milestone_id` (deleted since the lookup).
      const got = updated.milestone?.title ?? null;
      if (got !== milestone) {
        throw new ForgeError(
          `GitLab at ${host} did not set the milestone "${milestone}" in ${path} (it answered ${got === null ? 'no milestone' : `"${got}"`}).`,
          http.context(200),
        );
      }
      return updated;
    }
    if (Object.keys(body).length === 0) {
      return http.json('GET', issuePath(path, number), issueSchema);
    }
    return putIssue(path, number, body);
  }

  const client: ForgeClient = {
    forge: 'gitlab',
    host,
    supportsUploads: true,

    async getCurrentUser() {
      return userOf(await http.json('GET', '/user', userSchema));
    },

    async getRepository(path) {
      const repo = await readProject(path);
      return {
        path: repo.path_with_namespace,
        defaultBranch: repo.default_branch ?? '',
        webUrl: repo.web_url,
      };
    },

    async readFile(path, filePath) {
      const repo = await readProject(path);
      // An empty repository has no default branch, hence no file.
      if (!repo.default_branch) return null;
      return http.textOrNull(
        `${project(path)}/repository/files/${encodeURIComponent(filePath)}/raw`,
        { ref: repo.default_branch },
      );
    },

    async listOpenIssues(path) {
      const issues = await http.all(`${project(path)}/issues`, issueSchema, { state: 'opened' });
      return withStatuses(path, issues.map(snapshot));
    },

    async getIssue(path, number) {
      // The status is read at the same time as the issue, not after it.
      const statuses = readIssueStatuses(path, [number]);
      statuses.catch(() => undefined);
      const issue = snapshot(await http.json('GET', issuePath(path, number), issueSchema));
      return withStatusFrom(issue, await statuses);
    },

    async listIssuesByMilestone(path, milestoneTitle) {
      const issues = await http.all(`${project(path)}/issues`, issueSchema, {
        state: 'all',
        milestone: milestoneTitle,
      });
      // GitLab filters by title, so the list may hold issues of a parent group's milestone with
      // that title: not the repository's milestone.
      return withStatuses(
        path,
        issues
          .filter((issue) => issue.milestone?.title === milestoneTitle && !issue.milestone.group_id)
          .map(snapshot),
      );
    },

    async createIssue(path, issue) {
      const body: Record<string, unknown> = {
        title: issue.title,
        description: issue.body,
        labels: issue.labels.join(','),
      };
      if (issue.assignee !== undefined) body['assignee_ids'] = [await userId(issue.assignee)];
      const created = await http.json('POST', `${project(path)}/issues`, issueSchema, { body });
      // The issue exists: a failed status read must not make the caller create it again. A new
      // issue is in its default open status, which KanbAI reads as To do, as without status.
      return withIssueStatus(path, snapshot(created)).catch(() => snapshot(created));
    },

    async updateIssue(path, number, update) {
      if (update.status === undefined) {
        // Closing or reopening moves the status: read once GitLab has done so. Nothing else moves
        // it: it is read while the issue is written, not after.
        const early = update.state === undefined ? readIssueStatuses(path, [number]) : undefined;
        early?.catch(() => undefined);
        const raw = await restUpdate(path, number, update);
        forgetNotes(path, number);
        let statuses: Map<number, NativeStatus | null> | undefined;
        try {
          statuses = await (early ?? readIssueStatuses(path, [number]));
        } catch (error) {
          // Not a failed write: the caller must not write it again.
          throw new ForgeError(
            `Issue ${String(number)} of ${path} is saved on GitLab at ${host}, but its status could not be read: ${error instanceof Error ? error.message : String(error)}`,
            http.context(error instanceof ForgeError ? error.status : null, error),
          );
        }
        return withStatusFrom(snapshot(raw), statuses);
      }
      // The status closes or reopens the issue: the state is not sent with it.
      const { status, state, closeAsNotPlanned, ...rest } = update;
      void state;
      void closeAsNotPlanned;
      const raw = await restUpdate(path, number, rest);
      forgetNotes(path, number);
      return { ...snapshot(raw), ...(await setStatus(path, raw, status)) };
    },

    async addLabels(path, number, labels) {
      if (labels.length === 0) return;
      await putIssue(path, number, { add_labels: labels.join(',') });
    },

    async removeLabels(path, number, labels) {
      if (labels.length === 0) return;
      await putIssue(path, number, { remove_labels: labels.join(',') });
    },

    async listLabels(path) {
      const labels = await http.all(`${project(path)}/labels`, labelSchema);
      return labels.map(labelOf);
    },

    async createLabel(path, label) {
      const created = await http.json('POST', `${project(path)}/labels`, labelSchema, {
        body: { name: label.name, color: label.color, description: label.description },
      });
      return labelOf(created);
    },

    async listComments(path, number) {
      const notes = await issueNotes(path, number, { fresh: true });
      return notes.filter((note) => !note.system).map((note) => commentOf(number, note));
    },

    async createComment(path, number, body) {
      const note = await http.json('POST', `${issuePath(path, number)}/notes`, noteSchema, {
        body: { body },
      });
      forgetNotes(path, number);
      return commentOf(number, note);
    },

    async listAssignableUsers(path) {
      const users = await http.all(`${project(path)}/users`, userSchema);
      return users.map(userOf).sort((a, b) => a.login.localeCompare(b.login));
    },

    listLabelEvents: labelEvents,

    async listStateEvents(path, number) {
      const events = await http.all(
        `${issuePath(path, number)}/resource_state_events`,
        stateEventSchema,
      );
      return events
        .flatMap((event): ForgeStateEvent[] =>
          // `opened` is the creation, `locked` no state change: only closing and reopening count.
          event.state === 'closed' || event.state === 'reopened'
            ? [
                {
                  action: event.state,
                  actor: event.user?.username ?? '',
                  createdAt: event.created_at,
                },
              ]
            : [],
        )
        .sort(byCreation);
    },

    listNativeStatuses: readNativeStatuses,

    async listStatusEvents(path, number) {
      const [notes, statuses] = await Promise.all([
        issueNotes(path, number),
        readNativeStatuses(path),
      ]);
      return statusEventsOf(notes, (note) => note.created_at, statuses);
    },

    async listMilestones(path) {
      const milestones = await http.all(`${project(path)}/milestones`, milestoneSchema);
      return milestones.map(milestoneOf);
    },

    async createMilestone(path, milestone) {
      const body: Record<string, unknown> = {
        title: milestone.title,
        description: milestone.description,
      };
      if (milestone.startDate !== undefined) body['start_date'] = milestone.startDate;
      let created: GitLabMilestone;
      try {
        created = await http.json('POST', `${project(path)}/milestones`, milestoneSchema, {
          body,
        });
      } catch (error) {
        // GitLab refuses a project milestone whose title a parent group's milestone already has
        // (HTTP 400): say so, as for the other writes to a group milestone. When the lookup
        // fails too, GitLab's own error is the one to report.
        if (error instanceof ForgeError && error.status === 400) {
          const inGroup = await groupMilestoneHolds(path, milestone.title).catch(() => false);
          if (inGroup) {
            throw http.notFound(
              `Milestone "${milestone.title}" cannot be created in ${path} on GitLab at ${host}: a parent group has a milestone with that title, and KanbAI only uses project milestones. Rename the group milestone to free the title.`,
            );
          }
        }
        throw error;
      }
      return milestoneOf(created);
    },

    async updateMilestone(path, title, update) {
      const body: Record<string, unknown> = {};
      if (update.description !== undefined) body['description'] = update.description;
      if (update.dueDate !== undefined) body['due_date'] = update.dueDate;
      if (update.state !== undefined) {
        body['state_event'] = update.state === 'closed' ? 'close' : 'activate';
      }
      const milestone = await projectMilestone(path, title);
      const updated = await http.json(
        'PUT',
        `${project(path)}/milestones/${String(milestone.id)}`,
        milestoneSchema,
        { body },
      );
      return milestoneOf(updated);
    },

    async getLinkedChangeRequests(path, number) {
      // `closed_by` lists the merge requests that close the issue when merged: `Closes #n` in one
      // that targets the default branch. `related_merge_requests` lists every merge request that
      // mentions the issue (`Refs #n`, a branch named after it), closing ones included.
      const [closing, related] = await Promise.all([
        http.all(`${issuePath(path, number)}/closed_by`, mergeRequestSchema),
        http.all(`${issuePath(path, number)}/related_merge_requests`, mergeRequestSchema),
      ]);
      const read = (request: GitLabMergeRequest): LinkedChangeRequestRead => ({
        url: request.web_url,
        // `group/project!12`: the project path, then the merge request's number.
        path: request.references.full.slice(0, request.references.full.lastIndexOf('!')),
        number: request.iid,
        title: request.title,
        merged: request.state === 'merged',
        abandoned: request.state === 'closed',
      });
      const closingReads = closing.map(read);
      const listed = new Set(closingReads.map((request) => request.url));
      // `closed_by` only lists the merge requests of the issue's own project. One from another
      // project that says `Closes group/project#n` closes the issue too, but comes back only as
      // related: ask it which issues it closes. Usually none, so usually no extra request.
      const issue = `${path}#${String(number)}`.toLowerCase();
      const crossProject = related
        .map(read)
        .filter(
          (request) =>
            !request.abandoned &&
            !listed.has(request.url) &&
            request.path.toLowerCase() !== path.toLowerCase(),
        );
      const closesIssue = await Promise.all(
        crossProject.map((request) =>
          perRequestLimit(async () => {
            const issues = await http.all(
              `${project(request.path)}/merge_requests/${String(request.number)}/closes_issues`,
              closingIssueSchema,
            );
            return issues.some((closed) => closed.references?.full.toLowerCase() === issue);
          }),
        ),
      );
      const crossClosing = crossProject.filter((_, index) => closesIssue[index] === true);
      return mergeLinkedChangeRequests([...closingReads, ...crossClosing], related.map(read));
    },

    async listOpenChangeRequests(path) {
      const requests = await http.all(`${project(path)}/merge_requests`, openMergeRequestSchema, {
        state: 'opened',
        order_by: 'created_at',
        sort: 'asc',
      });
      // The list does not say who approved: one more request per merge request.
      return Promise.all(
        requests.map((request) =>
          perRequestLimit(async (): Promise<ForgeOpenChangeRequest> => {
            const approvals = await http.json(
              'GET',
              `${project(path)}/merge_requests/${String(request.iid)}/approvals`,
              mergeRequestApprovalsSchema,
            );
            const approvedBy = approvals.approved_by.map((approval) => approval.user.username);
            return {
              number: request.iid,
              title: request.title,
              url: request.web_url,
              author: request.author.username,
              draft: request.draft,
              createdAt: request.created_at,
              updatedAt: request.updated_at,
              approvedBy: approvedBy.sort(),
              approved: mergeable(
                approvals.approvals_required ?? 0,
                approvals.approved,
                approvedBy,
              ),
            };
          }),
        ),
      );
    },

    async uploadFile(path, file) {
      const form = new FormData();
      const type = file.contentType === undefined ? {} : { type: file.contentType };
      // A copy: the Blob takes an `ArrayBuffer`-backed view, not any `Uint8Array`.
      form.append('file', new Blob([new Uint8Array(file.content)], type), file.name);
      const upload = await http.form(`${project(path)}/uploads`, form, uploadSchema);
      const segment = upload.url.slice(upload.url.lastIndexOf('/') + 1);
      let name: string;
      try {
        name = decodeURIComponent(segment);
      } catch {
        name = segment;
      }
      // `/-/project/<id>`, followed by `/uploads/<secret>/<file>`: neither has a `/`.
      const base = upload.full_path.slice(0, upload.full_path.lastIndexOf('/uploads/'));
      return {
        name,
        url: `https://${host}${upload.full_path}`,
        uploadsUrl: `https://${host}${base}`,
        markdown: upload.markdown,
      };
    },
  };

  // The bundles fall back on the reads of the client for what did not fit in them.
  return Object.assign(client, createGitLabBundles({ host, http, client, statuses }));
}
