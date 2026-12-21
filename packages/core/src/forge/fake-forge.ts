/* eslint-disable @typescript-eslint/require-await --
   The fake keeps its state in memory, but its methods are async like a real forge client's, so
   that a thrown error reaches the caller as a rejected promise. */
import { pickNativeStatus } from '../domain/native-status.js';
import type { ForgeKind, ForgeUser, IssueSnapshot, NativeStatus } from '../domain/types.js';
import { ForgeError, ForgeNotFoundError, ForgeUnknownAssigneeError } from './errors.js';
import {
  parseFakeForgeSeed,
  type FakeForgeSeed,
  type ParsedFakeForgeSeed,
} from './fake-forge-seed.js';
import type {
  ForgeChangeRequest,
  ForgeClient,
  ForgeComment,
  ForgeLabel,
  ForgeLabelEvent,
  ForgeMilestone,
  ForgeOpenChangeRequest,
  ForgeRepository,
  ForgeStateEvent,
  ForgeStatusEvent,
  ForgeUpload,
  IssueUpdate,
  MilestoneUpdate,
  NewIssue,
  NewMilestone,
  NewUpload,
} from './forge-client.js';

/** Color the forges give to a label created implicitly, by adding it to an issue. */
export const FAKE_DEFAULT_LABEL_COLOR = '#ededed';

export interface FakeForgeOptions {
  /**
   * Start of a manual clock: time only moves with `advance(ms)`. Without it, the fake follows
   * the system clock, still shifted by `advance(ms)`.
   */
  readonly now?: string | number | Date;
}

/** An issue change made on the forge by someone else, with `FakeForge.editAsUser`. */
export interface FakeIssueEdit extends IssueUpdate {
  readonly addLabels?: readonly string[];
  readonly removeLabels?: readonly string[];
}

/** The in-memory forge, with helpers that simulate what other users do on the forge. */
export interface FakeForge extends ForgeClient {
  /** Current time of the fake clock, ISO 8601. Every change is stamped with it. */
  now(): string;
  /** Moves the fake clock forward by `ms` milliseconds. */
  advance(ms: number): void;
  /** Changes an issue as `user` did it on the forge: label events carry `user` as actor. */
  editAsUser(
    path: string,
    number: number,
    user: string,
    edit: FakeIssueEdit,
  ): Promise<IssueSnapshot>;
  /** Posts a comment as `user`. */
  commentAsUser(path: string, number: number, user: string, body: string): Promise<ForgeComment>;
  /**
   * Replaces the body of a comment, as someone did it on the forge. Throws `ForgeNotFoundError`
   * when missing.
   */
  editCommentAsUser(path: string, commentId: string, body: string): Promise<ForgeComment>;
  /** Deletes a comment, as someone did it on the forge. Throws `ForgeNotFoundError` when missing. */
  deleteCommentAsUser(path: string, commentId: string): Promise<void>;
  /** Files stored with `uploadFile` in the repository, oldest first. */
  listUploads(path: string): FakeUpload[];
}

/** A file stored in the fake forge with `uploadFile`. */
export interface FakeUpload extends ForgeUpload {
  readonly content: Uint8Array;
  readonly contentType: string | null;
}

/** Extensions GitLab shows as an image when a file is dragged into an issue. */
const IMAGE_EXTENSIONS = /\.(png|jpe?g|gif|bmp|tiff?|ico|webp|svg)$/i;

interface CommentState {
  readonly id: string;
  readonly author: string;
  body: string;
  readonly createdAt: string;
  updatedAt: string;
}

interface IssueState {
  readonly number: number;
  title: string;
  body: string;
  state: 'open' | 'closed';
  labels: string[];
  assignees: string[];
  readonly author: string;
  milestone: string | null;
  readonly createdAt: string;
  updatedAt: string;
  readonly comments: CommentState[];
  readonly labelEvents: ForgeLabelEvent[];
  readonly stateEvents: ForgeStateEvent[];
  /** Id of its native status, null without one (or in a repository without statuses). */
  status: string | null;
  /** Native statuses set, by name. */
  readonly statusEvents: { status: string; actor: string; createdAt: string }[];
}

interface MilestoneState {
  readonly title: string;
  state: 'open' | 'closed';
  description: string;
  startDate: string | null;
  dueDate: string | null;
}

interface PullRequestState {
  readonly number: number;
  readonly state: 'open' | 'closed' | 'merged';
  readonly milestone: string | null;
  readonly closes: readonly number[];
  readonly mentions: readonly number[];
  readonly title: string;
  readonly author: string;
  readonly draft: boolean;
  readonly createdAt: string;
  updatedAt: string;
  approvedBy: string[];
  approved: boolean;
}

interface RepoState {
  readonly path: string;
  readonly defaultBranch: string;
  readonly files: ReadonlyMap<string, string>;
  readonly labels: Map<string, ForgeLabel>;
  readonly milestones: Map<string, MilestoneState>;
  readonly issues: Map<number, IssueState>;
  readonly pullRequests: Map<number, PullRequestState>;
  readonly uploads: FakeUpload[];
  /** Native statuses, in display order; null: the fake reads none (GitHub). */
  readonly statuses: readonly NativeStatus[] | null;
  /** Numeric id, as GitLab gives every project one (`/-/project/<id>/uploads/…`). */
  readonly id: number;
  nextNumber: number;
}

const latest = (timestamps: readonly string[]): string =>
  timestamps.reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a));

const byTime = (a: { createdAt: string }, b: { createdAt: string }): number =>
  Date.parse(a.createdAt) - Date.parse(b.createdAt);

/**
 * Newest issue first, the default order of GitHub and GitLab issue lists. The contract promises no
 * order: returning the reverse of the natural number order makes code that relies on one fail in
 * tests instead of only on a real forge.
 */
const newestFirst = (a: { number: number }, b: { number: number }): number => b.number - a.number;

/**
 * Creates an in-memory forge, used by every test and by `KANBAI_FORGE=fake`. It behaves like a
 * forge: issue numbers increase per repository, label changes are recorded as events, unknown
 * repositories, issues, comments and milestones throw `ForgeNotFoundError`. Only the current user and the seed's `users` can be
 * assigned; any other login throws `ForgeUnknownAssigneeError`. Throws an `Error` when the seed is invalid.
 */
export function createFakeForge(
  seed: FakeForgeSeed = {},
  options: FakeForgeOptions = {},
): FakeForge {
  const parsed = parseFakeForgeSeed(seed);
  const forge: ForgeKind = parsed.forge ?? 'github';
  const host = parsed.host ?? 'github.com';

  const start = options.now === undefined ? null : new Date(options.now).getTime();
  if (start !== null && Number.isNaN(start)) {
    throw new RangeError(`Invalid fake forge start time: ${String(options.now)}.`);
  }
  let offset = 0;
  const nowMs = (): number => (start ?? Date.now()) + offset;
  const now = (): string => new Date(nowMs()).toISOString();

  const currentUser: ForgeUser = parsed.currentUser ?? {
    login: 'me',
    name: 'Me',
    avatarUrl: `https://${host}/avatars/me`,
  };
  const users = new Map<string, ForgeUser>();
  for (const user of [currentUser, ...(parsed.users ?? [])]) users.set(user.login, user);
  // Logins are case-insensitive on both forges: a known user is found whatever the case. Only the
  // known users can be assigned: GitLab answers 404 for an unknown username, GitHub 422 for a
  // login it cannot assign.
  const assignableLogin = (path: string, login: string): string => {
    const known = [...users.keys()].find((user) => user.toLowerCase() === login.toLowerCase());
    if (known !== undefined) return known;
    throw new ForgeUnknownAssigneeError(
      login,
      `${login} cannot be assigned to the issues of ${path} on ${host}: no such user.`,
      { forge, host, status: forge === 'github' ? 422 : 404 },
    );
  };
  const userOf = (login: string): ForgeUser =>
    users.get(login) ?? { login, name: null, avatarUrl: `https://${host}/avatars/${login}` };

  // Seed timestamps left out are read once, so that they are equal even on the system clock.
  const seedTime = now();
  // GitHub label names are case-insensitive: `Blocked` and `blocked` are the same label.
  const labelKey = (name: string): string => (forge === 'github' ? name.toLowerCase() : name);
  const sameLabel = (a: string, b: string): boolean => labelKey(a) === labelKey(b);

  let commentSequence = 0;
  let uploadSequence = 0;
  // Comment ids given by the seed, reserved before any id is generated.
  const commentIds = new Set<string>();
  for (const repoSeed of parsed.repos ?? []) {
    for (const issueSeed of repoSeed.issues ?? []) {
      for (const { id } of issueSeed.comments ?? []) {
        if (id === undefined) continue;
        if (commentIds.has(id)) {
          throw new Error(`Invalid fake forge seed: the comment id "${id}" is used twice.`);
        }
        commentIds.add(id);
      }
    }
  }
  const repos = new Map<string, RepoState>();
  for (const repoSeed of parsed.repos ?? []) {
    if (repos.has(repoSeed.path)) {
      throw new Error(`Invalid fake forge seed: the repository ${repoSeed.path} is listed twice.`);
    }
    repos.set(repoSeed.path, seedRepo(repoSeed));
  }

  function seedRepo(repoSeed: NonNullable<ParsedFakeForgeSeed['repos']>[number]): RepoState {
    const where = `the repository ${repoSeed.path}`;
    const fail = (message: string): never => {
      throw new Error(`Invalid fake forge seed: ${message} in ${where}.`);
    };
    function seedStatuses(): NativeStatus[] | null {
      if (repoSeed.statuses === undefined) return null;
      if (forge !== 'gitlab') fail('statuses are only for a fake GitLab');
      const statuses = repoSeed.statuses.map((status, index): NativeStatus => ({
        id: status.id ?? `gid://gitlab/WorkItems::Statuses::Status/${String(index + 1)}`,
        name: status.name,
        category: status.category,
      }));
      const ids = new Set(statuses.map((status) => status.id));
      const names = new Set(statuses.map((status) => status.name.toLowerCase()));
      if (ids.size !== statuses.length) fail('a status id is used twice');
      if (names.size !== statuses.length) fail('a status name is used twice');
      return statuses;
    }
    const repo: RepoState = {
      path: repoSeed.path,
      defaultBranch: repoSeed.defaultBranch ?? 'main',
      files: new Map(Object.entries(repoSeed.files ?? {})),
      labels: new Map(),
      milestones: new Map(),
      issues: new Map(),
      pullRequests: new Map(),
      uploads: [],
      statuses: seedStatuses(),
      id: repos.size + 1,
      nextNumber: 1,
    };
    for (const label of repoSeed.labels ?? []) {
      if (repo.labels.has(labelKey(label.name))) fail(`the label "${label.name}" is listed twice`);
      repo.labels.set(labelKey(label.name), {
        name: label.name,
        color: label.color ?? FAKE_DEFAULT_LABEL_COLOR,
        description: label.description ?? '',
      });
    }
    for (const milestone of repoSeed.milestones ?? []) {
      if (repo.milestones.has(milestone.title)) {
        fail(`the milestone "${milestone.title}" is listed twice`);
      }
      repo.milestones.set(milestone.title, {
        title: milestone.title,
        state: milestone.state ?? 'open',
        description: milestone.description ?? '',
        startDate: forge === 'gitlab' ? (milestone.startDate ?? null) : null,
        dueDate: milestone.dueDate ?? null,
      });
    }
    const checkMilestone = (title: string | undefined): string | null => {
      if (title !== undefined && !repo.milestones.has(title)) {
        fail(`the milestone "${title}" is not in milestones`);
      }
      return title ?? null;
    };

    // One sequence of numbers: explicit ones are reserved, the others are given in seed order.
    const sequence = (items: readonly { readonly number?: number | undefined }[], kind: string) => {
      const taken = new Set<number>();
      for (const item of items) {
        if (item.number === undefined) continue;
        if (taken.has(item.number)) fail(`the ${kind} number ${String(item.number)} is used twice`);
        taken.add(item.number);
      }
      let next = 1;
      return {
        numberOf(explicit: number | undefined): number {
          if (explicit !== undefined) return explicit;
          while (taken.has(next)) next += 1;
          taken.add(next);
          return next;
        },
        max: (): number => Math.max(0, ...taken),
      };
    };
    const issueSeeds = repoSeed.issues ?? [];
    const prSeeds = repoSeed.pullRequests ?? [];
    // GitHub numbers issues and pull requests in one sequence, GitLab numbers merge requests apart.
    const issueNumbers =
      forge === 'github'
        ? sequence([...issueSeeds, ...prSeeds], 'issue or pull request')
        : sequence(issueSeeds, 'issue');
    const prNumbers = forge === 'github' ? issueNumbers : sequence(prSeeds, 'merge request');

    for (const issueSeed of issueSeeds) {
      const number = issueNumbers.numberOf(issueSeed.number);
      const author = issueSeed.author ?? currentUser.login;
      const createdAt = issueSeed.createdAt ?? seedTime;
      const labels = [...new Set((issueSeed.labels ?? []).map((name) => ensureLabel(repo, name)))];
      const labelEvents: ForgeLabelEvent[] = issueSeed.labelEvents
        ? [...issueSeed.labelEvents].sort(byTime)
        : labels.map((label) => ({ label, action: 'added', actor: author, createdAt }));
      const comments = (issueSeed.comments ?? []).map((comment): CommentState => {
        const commentCreatedAt = comment.createdAt ?? seedTime;
        return {
          id: comment.id ?? nextCommentId(),
          author: comment.author,
          body: comment.body,
          createdAt: commentCreatedAt,
          updatedAt: comment.updatedAt ?? commentCreatedAt,
        };
      });
      const state = issueSeed.state ?? 'open';
      const stateEvents: ForgeStateEvent[] = issueSeed.stateEvents
        ? [...issueSeed.stateEvents].sort(byTime)
        : state === 'closed'
          ? [{ action: 'closed', actor: author, createdAt: issueSeed.updatedAt ?? createdAt }]
          : [];
      let status: string | null = null;
      if (repo.statuses !== null) {
        const wanted = issueSeed.status;
        const found =
          wanted === undefined
            ? defaultStatus(repo, state)
            : (statusNamed(repo, wanted) ?? fail(`the status "${wanted}" is not in statuses`));
        status = found?.id ?? null;
      } else if (issueSeed.status !== undefined || issueSeed.statusEvents !== undefined) {
        fail(`issue #${String(number)} has a status, but the repository has no statuses`);
      }
      repo.issues.set(number, {
        number,
        title: issueSeed.title,
        body: issueSeed.body ?? '',
        state,
        labels,
        assignees: [...(issueSeed.assignees ?? [])],
        author,
        milestone: checkMilestone(issueSeed.milestone),
        createdAt,
        updatedAt:
          issueSeed.updatedAt ??
          latest([
            createdAt,
            ...labelEvents.map((event) => event.createdAt),
            ...stateEvents.map((event) => event.createdAt),
            ...comments.map((comment) => comment.updatedAt),
          ]),
        comments: comments.sort(byTime),
        labelEvents,
        stateEvents,
        status,
        statusEvents: [...(issueSeed.statusEvents ?? [])].sort(byTime),
      });
    }
    for (const prSeed of prSeeds) {
      const number = prNumbers.numberOf(prSeed.number);
      const createdAt = prSeed.createdAt ?? seedTime;
      const approvedBy = [...new Set(prSeed.approvedBy ?? [])];
      if (approvedBy.length !== (prSeed.approvedBy ?? []).length) {
        fail(`pull request #${String(number)} is approved twice by the same user`);
      }
      repo.pullRequests.set(number, {
        number,
        state: prSeed.state ?? 'open',
        milestone: checkMilestone(prSeed.milestone),
        closes: prSeed.closes ?? [],
        mentions: prSeed.mentions ?? [],
        title: prSeed.title ?? `Pull request ${String(number)}`,
        author: prSeed.author ?? currentUser.login,
        draft: prSeed.draft ?? false,
        createdAt,
        updatedAt: prSeed.updatedAt ?? createdAt,
        approvedBy,
        approved: prSeed.approved ?? false,
      });
    }
    repo.nextNumber = issueNumbers.max() + 1;
    return repo;
  }

  function nextCommentId(): string {
    let id: string;
    do {
      commentSequence += 1;
      id = String(commentSequence);
    } while (commentIds.has(id));
    commentIds.add(id);
    return id;
  }

  /**
   * The status of `repo` named `name`, case ignored, as the GitLab client matches the status name
   * of a system note.
   */
  function statusNamed(repo: RepoState, name: string): NativeStatus | null {
    const wanted = name.toLowerCase();
    return repo.statuses?.find((status) => status.name.toLowerCase() === wanted) ?? null;
  }

  /** The status GitLab gives an issue opened (To do, else Triage) or closed (Done). */
  function defaultStatus(repo: RepoState, state: 'open' | 'closed'): NativeStatus | null {
    if (repo.statuses === null) return null;
    return pickNativeStatus(repo.statuses, state === 'open' ? ['to-do', 'triage'] : ['done']);
  }

  function setStatusAndRecordEvent(
    issue: IssueState,
    status: NativeStatus,
    actor: string,
    at: string,
  ): void {
    if (issue.status === status.id) return;
    issue.status = status.id;
    issue.statusEvents.push({ status: status.name, actor, createdAt: at });
  }

  /** Name of the repository label `name` refers to, created with the default color when missing. */
  function ensureLabel(repo: RepoState, name: string): string {
    const existing = repo.labels.get(labelKey(name));
    if (existing) return existing.name;
    repo.labels.set(labelKey(name), { name, color: FAKE_DEFAULT_LABEL_COLOR, description: '' });
    return name;
  }

  const notFound = (message: string): ForgeNotFoundError =>
    new ForgeNotFoundError(message, { forge, host, status: 404 });
  const conflict = (message: string): ForgeError =>
    new ForgeError(message, { forge, host, status: 422 });

  const repoUrl = (path: string): string => `https://${host}/${path}`;
  const issueUrl = (path: string, number: number): string =>
    `${repoUrl(path)}${forge === 'gitlab' ? '/-/issues' : '/issues'}/${String(number)}`;
  const uploadsUrl = (repo: RepoState): string => `https://${host}/-/project/${String(repo.id)}`;
  const changeRequestUrl = (path: string, number: number): string =>
    `${repoUrl(path)}${forge === 'gitlab' ? '/-/merge_requests' : '/pull'}/${String(number)}`;

  function repoAt(path: string): RepoState {
    const repo = repos.get(path);
    if (!repo) throw notFound(`Repository ${path} not found on ${host}.`);
    return repo;
  }

  function issueAt(path: string, number: number): IssueState {
    const issue = repoAt(path).issues.get(number);
    if (!issue) throw notFound(`Issue ${path}#${String(number)} not found on ${host}.`);
    return issue;
  }

  function snapshot(path: string, issue: IssueState): IssueSnapshot {
    return {
      number: issue.number,
      title: issue.title,
      body: issue.body,
      state: issue.state,
      labels: [...issue.labels],
      assignees: issue.assignees.map((login) => ({ ...userOf(login) })),
      authorLogin: issue.author,
      createdAt: issue.createdAt,
      updatedAt: issue.updatedAt,
      milestone: issue.milestone,
      webUrl: issueUrl(path, issue.number),
      uploadsUrl: forge === 'gitlab' ? uploadsUrl(repoAt(path)) : null,
      ...statusOf(repoAt(path), issue),
    };
  }

  function statusOf(repo: RepoState, issue: IssueState): Pick<IssueSnapshot, 'status'> {
    if (repo.statuses === null) return {};
    const status = repo.statuses.find((candidate) => candidate.id === issue.status);
    return { status: status === undefined ? null : { ...status } };
  }

  const commentOf = (comment: CommentState): ForgeComment => ({ ...comment });

  function milestoneOf(milestone: MilestoneState): ForgeMilestone {
    return {
      title: milestone.title,
      state: milestone.state,
      description: milestone.description,
      ...(milestone.startDate === null ? {} : { startDate: milestone.startDate }),
      ...(milestone.dueDate === null ? {} : { dueDate: milestone.dueDate }),
    };
  }

  function changeLabels(
    repo: RepoState,
    issue: IssueState,
    actor: string,
    add: readonly string[],
    remove: readonly string[],
  ): void {
    const at = now();
    let changed = false;
    for (const name of remove) {
      const label = issue.labels.find((candidate) => sameLabel(candidate, name));
      if (label === undefined) continue;
      issue.labels = issue.labels.filter((candidate) => candidate !== label);
      issue.labelEvents.push({ label, action: 'removed', actor, createdAt: at });
      changed = true;
    }
    for (const name of add) {
      if (issue.labels.some((candidate) => sameLabel(candidate, name))) continue;
      const label = ensureLabel(repo, name);
      issue.labels.push(label);
      issue.labelEvents.push({ label, action: 'added', actor, createdAt: at });
      changed = true;
    }
    if (changed) issue.updatedAt = at;
  }

  function applyUpdate(
    repo: RepoState,
    issue: IssueState,
    actor: string,
    update: IssueUpdate,
  ): void {
    if (
      update.milestone !== undefined &&
      update.milestone !== null &&
      !repo.milestones.has(update.milestone)
    ) {
      throw notFound(`Milestone "${update.milestone}" not found in ${repo.path} on ${host}.`);
    }
    const assignee =
      update.assignee === undefined || update.assignee === null
        ? update.assignee
        : assignableLogin(repo.path, update.assignee);
    let status: NativeStatus | undefined;
    if (update.status !== undefined) {
      if (repo.statuses === null || repo.statuses.length === 0) {
        throw conflict(`${repo.path} on ${host} has no native statuses.`);
      }
      status = repo.statuses.find((candidate) => candidate.id === update.status);
      if (status === undefined) {
        throw notFound(`Status ${update.status} not found in ${repo.path} on ${host}.`);
      }
    }
    const at = now();
    let changed = false;
    // As GitLab does: a Done or Canceled status closes the issue, any other opens it; closing or
    // reopening without a status sets the default status of the new state.
    let state = update.state;
    if (status !== undefined) {
      state = status.category === 'done' || status.category === 'canceled' ? 'closed' : 'open';
    }
    if (update.title !== undefined && update.title !== issue.title) {
      issue.title = update.title;
      changed = true;
    }
    if (update.body !== undefined && update.body !== issue.body) {
      issue.body = update.body;
      changed = true;
    }
    if (state !== undefined && state !== issue.state) {
      issue.state = state;
      issue.stateEvents.push({
        action: state === 'closed' ? 'closed' : 'reopened',
        actor,
        createdAt: at,
      });
      const fallback = status === undefined ? defaultStatus(repo, state) : null;
      if (fallback !== null) setStatusAndRecordEvent(issue, fallback, actor, at);
      changed = true;
    }
    if (status !== undefined && status.id !== issue.status) {
      setStatusAndRecordEvent(issue, status, actor, at);
      changed = true;
    }
    if (update.milestone !== undefined && update.milestone !== issue.milestone) {
      issue.milestone = update.milestone;
      changed = true;
    }
    if (assignee !== undefined) {
      const assignees = assignee === null ? [] : [assignee];
      if (assignees.join('\n') !== issue.assignees.join('\n')) {
        issue.assignees = assignees;
        changed = true;
      }
    }
    if (changed) issue.updatedAt = at;
  }

  function addComment(issue: IssueState, author: string, body: string): ForgeComment {
    const at = now();
    const comment: CommentState = {
      id: nextCommentId(),
      author,
      body,
      createdAt: at,
      updatedAt: at,
    };
    issue.comments.push(comment);
    issue.updatedAt = at;
    return commentOf(comment);
  }

  // Every method is async, as a real forge client is, and returns copies: callers never hold
  // references to the fake's state.
  return {
    forge,
    host,
    supportsUploads: forge === 'gitlab',

    now,
    advance(ms) {
      if (!Number.isFinite(ms) || ms < 0) {
        throw new RangeError(`The fake clock only moves forward, got ${String(ms)} ms.`);
      }
      offset += ms;
    },

    async editAsUser(path, number, user, edit) {
      const repo = repoAt(path);
      const issue = issueAt(path, number);
      applyUpdate(repo, issue, user, edit);
      changeLabels(repo, issue, user, edit.addLabels ?? [], edit.removeLabels ?? []);
      return snapshot(path, issue);
    },

    async commentAsUser(path, number, user, body) {
      return addComment(issueAt(path, number), user, body);
    },

    async editCommentAsUser(path, commentId, body) {
      for (const issue of repoAt(path).issues.values()) {
        const comment = issue.comments.find((candidate) => candidate.id === commentId);
        if (!comment) continue;
        if (comment.body !== body) {
          comment.body = body;
          comment.updatedAt = now();
          issue.updatedAt = comment.updatedAt;
        }
        return commentOf(comment);
      }
      throw notFound(`Comment ${commentId} not found in ${path} on ${host}.`);
    },

    async deleteCommentAsUser(path, commentId) {
      for (const issue of repoAt(path).issues.values()) {
        const index = issue.comments.findIndex((candidate) => candidate.id === commentId);
        if (index === -1) continue;
        issue.comments.splice(index, 1);
        issue.updatedAt = now();
        return;
      }
      throw notFound(`Comment ${commentId} not found in ${path} on ${host}.`);
    },

    listUploads(path) {
      return [...repoAt(path).uploads];
    },

    async getCurrentUser() {
      return { ...currentUser };
    },

    async getRepository(path): Promise<ForgeRepository> {
      const repo = repoAt(path);
      return { path: repo.path, defaultBranch: repo.defaultBranch, webUrl: repoUrl(repo.path) };
    },

    async readFile(path, filePath) {
      return repoAt(path).files.get(filePath) ?? null;
    },

    async listOpenIssues(path) {
      return [...repoAt(path).issues.values()]
        .filter((issue) => issue.state === 'open')
        .sort(newestFirst)
        .map((issue) => snapshot(path, issue));
    },

    async getIssue(path, number) {
      return snapshot(path, issueAt(path, number));
    },

    async listIssuesByMilestone(path, milestoneTitle) {
      return [...repoAt(path).issues.values()]
        .filter((issue) => issue.milestone === milestoneTitle)
        .sort(newestFirst)
        .map((issue) => snapshot(path, issue));
    },

    async createIssue(path, newIssue: NewIssue) {
      const repo = repoAt(path);
      const assignee =
        newIssue.assignee === undefined ? undefined : assignableLogin(path, newIssue.assignee);
      const at = now();
      const number = repo.nextNumber;
      repo.nextNumber += 1;
      const labels = [...new Set(newIssue.labels.map((name) => ensureLabel(repo, name)))];
      const issue: IssueState = {
        number,
        title: newIssue.title,
        body: newIssue.body,
        state: 'open',
        labels,
        assignees: assignee === undefined ? [] : [assignee],
        author: currentUser.login,
        milestone: null,
        createdAt: at,
        updatedAt: at,
        comments: [],
        labelEvents: labels.map((label) => ({
          label,
          action: 'added',
          actor: currentUser.login,
          createdAt: at,
        })),
        stateEvents: [],
        status: null,
        statusEvents: [],
      };
      const initial = defaultStatus(repo, 'open');
      if (initial !== null) setStatusAndRecordEvent(issue, initial, currentUser.login, at);
      repo.issues.set(number, issue);
      return snapshot(path, issue);
    },

    async updateIssue(path, number, update) {
      const repo = repoAt(path);
      const issue = issueAt(path, number);
      applyUpdate(repo, issue, currentUser.login, update);
      return snapshot(path, issue);
    },

    async addLabels(path, number, labels) {
      changeLabels(repoAt(path), issueAt(path, number), currentUser.login, labels, []);
    },

    async removeLabels(path, number, labels) {
      changeLabels(repoAt(path), issueAt(path, number), currentUser.login, [], labels);
    },

    async listLabels(path) {
      return [...repoAt(path).labels.values()].map((label) => ({ ...label }));
    },

    async createLabel(path, label) {
      const repo = repoAt(path);
      const existing = repo.labels.get(labelKey(label.name));
      if (existing) {
        throw conflict(`Label "${existing.name}" already exists in ${path} on ${host}.`);
      }
      const created = { name: label.name, color: label.color, description: label.description };
      repo.labels.set(labelKey(label.name), created);
      return { ...created };
    },

    async listComments(path, number) {
      return issueAt(path, number).comments.map(commentOf);
    },

    async createComment(path, number, body) {
      return addComment(issueAt(path, number), currentUser.login, body);
    },

    async listAssignableUsers(path) {
      repoAt(path);
      // The known users: the current user and the seed's `users`.
      return [...users.values()]
        .map((user) => ({ ...user }))
        .sort((a, b) => a.login.localeCompare(b.login));
    },

    async listLabelEvents(path, number) {
      return issueAt(path, number).labelEvents.map((event) => ({ ...event }));
    },

    async listStateEvents(path, number) {
      return issueAt(path, number).stateEvents.map((event) => ({ ...event }));
    },

    async listNativeStatuses(path) {
      const { statuses } = repoAt(path);
      // As GitLab: a project whose issues have no status (Free) has none to list.
      return statuses === null || statuses.length === 0
        ? null
        : statuses.map((status) => ({ ...status }));
    },

    async listStatusEvents(path, number) {
      const repo = repoAt(path);
      return issueAt(path, number).statusEvents.map((event): ForgeStatusEvent => ({
        ...event,
        category: statusNamed(repo, event.status)?.category ?? null,
      }));
    },

    async listMilestones(path) {
      return [...repoAt(path).milestones.values()].map(milestoneOf);
    },

    async createMilestone(path, milestone: NewMilestone) {
      const repo = repoAt(path);
      if (repo.milestones.has(milestone.title)) {
        throw conflict(`Milestone "${milestone.title}" already exists in ${path} on ${host}.`);
      }
      const created: MilestoneState = {
        title: milestone.title,
        state: 'open',
        description: milestone.description,
        startDate: forge === 'gitlab' ? (milestone.startDate ?? null) : null,
        dueDate: null,
      };
      repo.milestones.set(created.title, created);
      return milestoneOf(created);
    },

    async updateMilestone(path, title, update: MilestoneUpdate) {
      const milestone = repoAt(path).milestones.get(title);
      if (!milestone) throw notFound(`Milestone "${title}" not found in ${path} on ${host}.`);
      if (update.description !== undefined) milestone.description = update.description;
      if (update.dueDate !== undefined) milestone.dueDate = update.dueDate;
      if (update.state !== undefined) milestone.state = update.state;
      return milestoneOf(milestone);
    },

    async uploadFile(path, file: NewUpload): Promise<ForgeUpload> {
      const repo = repoAt(path);
      if (forge === 'github') {
        throw conflict(`GitHub has no API to upload files: add them to the issue on ${host}.`);
      }
      // GitLab: a secret per file in the URL, and the characters it does not keep replaced.
      uploadSequence += 1;
      const secret = uploadSequence.toString(16).padStart(32, '0');
      const name = file.name.replace(/[^\w.-]/g, '_');
      const relative = `/uploads/${secret}/${name}`;
      const alt = IMAGE_EXTENSIONS.test(name) ? name.replace(/\.[^.]*$/, '') : null;
      const upload: FakeUpload = {
        name,
        url: `${uploadsUrl(repo)}${relative}`,
        uploadsUrl: uploadsUrl(repo),
        markdown: alt === null ? `[${name}](${relative})` : `![${alt}](${relative})`,
        content: file.content.slice(),
        contentType: file.contentType ?? null,
      };
      repo.uploads.push(upload);
      const { content, contentType, ...result } = upload;
      void content;
      void contentType;
      return result;
    },

    async getLinkedChangeRequests(path, number): Promise<ForgeChangeRequest[]> {
      const repo = repoAt(path);
      issueAt(path, number);
      const closes = (pullRequest: PullRequestState): boolean =>
        pullRequest.closes.includes(number);
      const closingFirstThenByNumber = (a: PullRequestState, b: PullRequestState): number =>
        Number(closes(b)) - Number(closes(a)) || a.number - b.number;
      return [...repo.pullRequests.values()]
        .filter(
          (pullRequest) =>
            pullRequest.state !== 'closed' &&
            (closes(pullRequest) || pullRequest.mentions.includes(number)),
        )
        .sort(closingFirstThenByNumber)
        .map((pullRequest) => ({
          url: changeRequestUrl(path, pullRequest.number),
          path,
          number: pullRequest.number,
          title: pullRequest.title,
          merged: pullRequest.state === 'merged',
          closes: closes(pullRequest),
        }));
    },

    async listOpenChangeRequests(path): Promise<ForgeOpenChangeRequest[]> {
      return [...repoAt(path).pullRequests.values()]
        .filter((pullRequest) => pullRequest.state === 'open')
        .sort((a, b) => byTime(a, b) || a.number - b.number)
        .map((pullRequest) => ({
          number: pullRequest.number,
          title: pullRequest.title,
          url: changeRequestUrl(path, pullRequest.number),
          author: pullRequest.author,
          draft: pullRequest.draft,
          createdAt: pullRequest.createdAt,
          updatedAt: pullRequest.updatedAt,
          approvedBy: [...pullRequest.approvedBy].sort(),
          approved: pullRequest.approved,
        }));
    },
  };
}
