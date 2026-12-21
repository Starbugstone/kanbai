import type { ForgeKind, ForgeUser, IssueSnapshot, NativeStatus } from '../domain/types.js';

/*
 * The single interface every service uses to talk to a forge. One client serves one host
 * (`github.com`, `gitlab.example.com`); every method takes the repository path (`acme/api`,
 * `group/sub/web`).
 *
 * Conventions shared by every method:
 * - timestamps are ISO 8601 strings, milestone dates are `YYYY-MM-DD`;
 * - users are referred to by login (GitLab username);
 * - pull requests (GitHub) and merge requests (GitLab) are never returned as issues;
 * - an unknown or inaccessible repository, issue, comment or milestone throws `ForgeNotFoundError`;
 *   a refused token throws `ForgeAuthError`, a refused action `ForgePermissionError`, a reached rate limit `ForgeRateLimitError`, any
 *   other failure `ForgeError`;
 * - an `assignee` that names no user the forge can assign to the repository's issues throws
 *   `ForgeUnknownAssigneeError` (`createIssue`, `updateIssue`), before anything is written.
 */

/** A repository as the forge returns it. */
export interface ForgeRepository {
  readonly path: string;
  readonly defaultBranch: string;
  /** Web page of the repository (`https://github.com/acme/api`). */
  readonly webUrl: string;
}

/** Fields of a new issue. */
export interface NewIssue {
  readonly title: string;
  readonly body: string;
  readonly labels: readonly string[];
  /** Login of the single assignee, in any case: forge logins are case-insensitive. */
  readonly assignee?: string;
}

/** Changes to an issue. A field left out is not changed. */
export interface IssueUpdate {
  readonly title?: string;
  readonly body?: string;
  readonly state?: 'open' | 'closed';
  /**
   * With `state: 'closed'`: true closes the issue as "not planned", false as "completed" (GitHub
   * `state_reason`), which also changes the reason of an issue already closed. Left out, GitHub
   * applies its default. GitLab has no equivalent and ignores it: KanbAI marks abandoned tasks
   * with the `abandoned` label.
   */
  readonly closeAsNotPlanned?: boolean;
  /** Title of the milestone to assign, null to remove the milestone. */
  readonly milestone?: string | null;
  /**
   * Login of the single assignee, in any case (forge logins are case-insensitive), null to remove
   * every assignee. The issue returned carries the login as the forge spells it.
   */
  readonly assignee?: string | null;
  /**
   * Id of the native status to set, one of `listNativeStatuses`. The forge closes or reopens the
   * issue as the status's category calls for (Done and Canceled close it, the others open it), so
   * `state` is not sent with it. Set it only where `listNativeStatuses` gives statuses: a client
   * without them (GitHub) ignores it, and the fake forge throws `ForgeError` for a repository
   * without statuses.
   */
  readonly status?: string;
}

/** A label of a repository. `color` is written `#rrggbb`. */
export interface ForgeLabel {
  readonly name: string;
  readonly color: string;
  readonly description: string;
}

/** A comment (GitLab note) on an issue. System notes are never returned. */
export interface ForgeComment {
  /**
   * Opaque identifier, unique in the repository. Adapters may encode more than the forge id in it
   * (GitLab: the issue number and the note id).
   */
  readonly id: string;
  /** Login of the author. */
  readonly author: string;
  readonly body: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** A label added to or removed from an issue. */
export interface ForgeLabelEvent {
  readonly label: string;
  readonly action: 'added' | 'removed';
  /** Login of the user who changed the label. */
  readonly actor: string;
  readonly createdAt: string;
}

/** An issue closed or reopened. */
export interface ForgeStateEvent {
  readonly action: 'closed' | 'reopened';
  /** Login of the user who closed or reopened the issue, empty when the forge does not say. */
  readonly actor: string;
  readonly createdAt: string;
}

/** The native status of an issue set, by KanbAI or by anyone else. */
export interface ForgeStatusEvent {
  /** Name of the status set, as the forge recorded it. */
  readonly status: string;
  /**
   * Category of that status among the repository's statuses now, null when none has that name
   * any more (renamed or deleted since).
   */
  readonly category: NativeStatus['category'];
  /** Login of the user who set it, empty when the forge does not say. */
  readonly actor: string;
  readonly createdAt: string;
}

/** A milestone of a repository. Dates are `YYYY-MM-DD`. */
export interface ForgeMilestone {
  readonly title: string;
  readonly state: 'open' | 'closed';
  readonly description: string;
  /** Start date. Only GitLab stores one. */
  readonly startDate?: string;
  readonly dueDate?: string;
}

/** Fields of a new milestone. */
export interface NewMilestone {
  readonly title: string;
  readonly description: string;
  /** `YYYY-MM-DD`. Written on GitLab only; GitHub milestones have no start date. */
  readonly startDate?: string;
}

/** Changes to a milestone. A field left out is not changed. */
export interface MilestoneUpdate {
  readonly description?: string;
  /** `YYYY-MM-DD`, null to remove the due date. */
  readonly dueDate?: string | null;
  readonly state?: 'open' | 'closed';
}

/** A pull request (GitHub) or merge request (GitLab) linked to an issue. */
export interface ForgeChangeRequest {
  /** Web page of the request. */
  readonly url: string;
  /** Path of the request's repository: the issue's own, or another one that mentions it. */
  readonly path: string;
  /** Its number in its repository (`#n` on GitHub, `!n` on GitLab). */
  readonly number: number;
  readonly title: string;
  /** Merged; open otherwise (a request closed without being merged is never returned). */
  readonly merged: boolean;
  /**
   * The forge says the request closes the issue when merged, or closed it: `Closes #n` in a
   * request that targets the default branch, or a link made on the forge. False when it only
   * mentions the issue (`Refs #n`, or `Closes #n` in a request that targets another branch).
   */
  readonly closes: boolean;
}

/** An open pull request (GitHub) or merge request (GitLab), with its approvals. */
export interface ForgeOpenChangeRequest {
  /** Pull request number (GitHub) or merge request `iid` (GitLab). */
  readonly number: number;
  readonly title: string;
  /** Web page of the request. */
  readonly url: string;
  /** Login of the author. */
  readonly author: string;
  /** A draft: not ready for review. */
  readonly draft: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
  /**
   * Logins of the users whose approval counts now: the latest review of each user is an approval
   * (GitHub), the users in `approved_by` (GitLab). Sorted by login.
   */
  readonly approvedBy: readonly string[];
  /**
   * The forge says the request has the approvals it needs to be merged: GitHub `reviewDecision`
   * is `APPROVED` (false when no rule requires a review); GitLab `approved` when approval rules
   * require approvals (Premium, Ultimate), else at least one approval (Free).
   */
  readonly approved: boolean;
}

/** A file to store on the forge, for an issue of the repository to link it. */
export interface NewUpload {
  /** File name, as the user gave it (`screenshot.png`). */
  readonly name: string;
  readonly content: Uint8Array;
  /** Media type (`image/png`). Left out, the forge guesses it from the name. */
  readonly contentType?: string;
}

/** A file stored on the forge, as `uploadFile` returns it. */
export interface ForgeUpload {
  /** File name, as the forge stored it (GitLab replaces some characters). */
  readonly name: string;
  /**
   * Absolute web URL of the file, where a signed-in browser opens it (GitLab:
   * `https://<host>/-/project/<id>/uploads/<secret>/<file>`).
   */
  readonly url: string;
  /**
   * Where the browser opens the files of `markdown`: the `/uploads/…` path it links to, appended
   * to this URL, gives `url` (GitLab: `https://<host>/-/project/<id>`). Same as `uploadsUrl` of the
   * repository's issues.
   */
  readonly uploadsUrl: string;
  /**
   * Markdown that shows the file in an issue of the repository: an image for an image, else a
   * link. Written as the forge writes it when a file is dragged into an issue (GitLab:
   * `![name](/uploads/<secret>/name.png)`, relative to the project).
   */
  readonly markdown: string;
}

/** An issue of a sprint board bundle with its comments, oldest first. */
export interface IssueWithComments {
  readonly issue: IssueSnapshot;
  /** Null when they did not fit in the bundle: the caller reads them with `listComments`. */
  readonly comments: readonly ForgeComment[] | null;
}

/** What the backlog needs of a repository, read at once. */
export interface RepoBacklogBundle {
  readonly repository: ForgeRepository;
  /** The rules file on the default branch, null when missing. */
  readonly file: string | null;
  /** Present when asked (`includeLabels`). */
  readonly labels?: readonly ForgeLabel[];
  /** Present when asked (`includeMilestones`). */
  readonly milestones?: readonly ForgeMilestone[];
  readonly openIssues: readonly IssueSnapshot[];
}

/** What the sprint board needs of a repository, read at once. */
export interface RepoSprintBoardBundle {
  readonly repository: ForgeRepository;
  readonly file: string | null;
  readonly labels?: readonly ForgeLabel[];
  /** Every milestone, as `listMilestones` gives them. */
  readonly milestones: readonly ForgeMilestone[];
  /**
   * The issues of open sprint milestones of the user's team (`team` of the options), by milestone
   * title, as `listIssuesByMilestone` gives them: those of the active sprint at least, never those
   * of other teams. Any other milestone is missing, as is one with too many issues for the bundle:
   * the caller reads its issues with `listIssuesByMilestone`.
   */
  readonly milestoneIssues: Readonly<Record<string, readonly IssueWithComments[]>>;
}

/** What the task screen needs of a task and its repository, read at once. */
export interface TaskDetailBundle {
  readonly repository: ForgeRepository;
  readonly file: string | null;
  /** Present when asked (`includeLabels`). */
  readonly labels?: readonly ForgeLabel[];
  /** Null when the repository has no issue with that number (a pull or merge request included). */
  readonly issue: IssueSnapshot | null;
  readonly comments: readonly ForgeComment[];
  readonly labelEvents: readonly ForgeLabelEvent[];
  readonly stateEvents: readonly ForgeStateEvent[];
  /**
   * As `listStatusEvents` gives them. Left out by a client without native statuses, and by one that
   * could not read them all in the bundle (GitLab, when the issue has more notes than one page):
   * the caller then reads them with `listStatusEvents`.
   */
  readonly statusEvents?: readonly ForgeStatusEvent[];
  readonly milestones: readonly ForgeMilestone[];
  readonly linkedChangeRequests: readonly ForgeChangeRequest[];
}

/** A repository and its rules file, from a batched read. */
export interface RepoRulesRead {
  readonly repository: ForgeRepository;
  readonly file: string | null;
}

/** Outcome of one repository of a batched read: each one succeeds or fails alone. */
export type RepoBatchItem<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: unknown };

export interface ReadRepoBacklogOptions {
  readonly rulesFile: string;
  readonly includeLabels: boolean;
  readonly includeMilestones: boolean;
}

export interface ReadRepoSprintBoardOptions {
  readonly rulesFile: string;
  readonly includeLabels: boolean;
  /** Team of the user, null without team: the bundle reads the issues of its sprints only. */
  readonly team: string | null;
}

export interface ReadTaskBundleOptions {
  readonly rulesFile: string;
  readonly includeLabels: boolean;
}

/** Access to the repositories of one forge host. See the conventions at the top of this file. */
export interface ForgeClient {
  /** Forge kind of the host. */
  readonly forge: ForgeKind;
  /** Host this client talks to (`github.com`, `gitlab.example.com`). */
  readonly host: string;

  /**
   * Whether `uploadFile` can store files. GitLab can (`POST /projects/:id/uploads`, the storage
   * of files dragged into an issue); GitHub cannot: it has no public API for issue attachments.
   */
  readonly supportsUploads: boolean;

  /** The user the token belongs to (`GET /user` on both forges). */
  getCurrentUser(): Promise<ForgeUser>;

  /**
   * The repository at `path`. Throws `ForgeNotFoundError` when it does not exist or the user
   * cannot see it.
   */
  getRepository(path: string): Promise<ForgeRepository>;

  /**
   * Content of the file `filePath` (relative to the repository root, such as `.kanbai.yaml`) on
   * the default branch, decoded as UTF-8. Null when the file does not exist.
   */
  readFile(path: string, filePath: string): Promise<string | null>;

  /** Every open issue of the repository, pull/merge requests excluded, in no particular order. */
  listOpenIssues(path: string): Promise<IssueSnapshot[]>;

  /**
   * The issue `number`. Throws `ForgeNotFoundError` when there is no such issue, including when
   * the number is a pull request.
   */
  getIssue(path: string, number: number): Promise<IssueSnapshot>;

  /**
   * Every issue, open and closed, assigned to the milestone titled `milestoneTitle`. Empty when
   * the repository has no milestone with that title. Pull/merge requests excluded.
   */
  listIssuesByMilestone(path: string, milestoneTitle: string): Promise<IssueSnapshot[]>;

  /**
   * Creates an issue, authored by the current user. Labels missing from the repository are
   * created by the forge with a default color. Throws `ForgeUnknownAssigneeError` when `assignee`
   * names no user the forge can assign.
   */
  createIssue(path: string, issue: NewIssue): Promise<IssueSnapshot>;

  /**
   * Updates an issue and returns it. Throws `ForgeNotFoundError` when the issue does not exist,
   * or when `milestone` names a milestone the repository does not have. Throws
   * `ForgeUnknownAssigneeError` when `assignee` names no user the forge can assign; nothing is
   * written then.
   */
  updateIssue(path: string, number: number, update: IssueUpdate): Promise<IssueSnapshot>;

  /**
   * Adds labels to an issue. Labels it already has are left alone; labels missing from the
   * repository are created by the forge with a default color.
   */
  addLabels(path: string, number: number, labels: readonly string[]): Promise<void>;

  /** Removes labels from an issue. Labels it does not have are ignored. */
  removeLabels(path: string, number: number, labels: readonly string[]): Promise<void>;

  /** Every label of the repository. */
  listLabels(path: string): Promise<ForgeLabel[]>;

  /**
   * Creates a label in the repository. Throws `ForgeError` when a label with that name exists
   * (compared case-insensitively on GitHub).
   */
  createLabel(path: string, label: ForgeLabel): Promise<ForgeLabel>;

  /** Comments of an issue, oldest first. */
  listComments(path: string, number: number): Promise<ForgeComment[]>;

  /** Posts a comment on an issue, as the current user. */
  createComment(path: string, number: number, body: string): Promise<ForgeComment>;

  /**
   * Users who can be assigned to the repository's issues (GitHub assignees, GitLab project
   * members), sorted by login.
   */
  listAssignableUsers(path: string): Promise<ForgeUser[]>;

  /** Every label added to or removed from an issue, oldest first. */
  listLabelEvents(path: string, number: number): Promise<ForgeLabelEvent[]>;

  /**
   * Every time the issue was closed or reopened, oldest first, whoever did it (a merged pull
   * request that closes the issue included).
   */
  listStateEvents(path: string, number: number): Promise<ForgeStateEvent[]>;

  /*
   * Native issue statuses (optional): only a client that reads them (GitLab) has these methods,
   * and only it gives `IssueSnapshot.status`. See docs/forge-conventions.md, "Native status".
   */

  /**
   * The native statuses the repository's issues can be in, in the forge's order. Null when the
   * repository has none (GitLab Free, or a GitLab too old to have them): KanbAI then uses the
   * `status:in-progress` label.
   */
  listNativeStatuses?(path: string): Promise<NativeStatus[] | null>;

  /** Every native status set on the issue, oldest first, whoever did it. */
  listStatusEvents?(path: string, number: number): Promise<ForgeStatusEvent[]>;

  /** Every milestone of the repository, open and closed. */
  listMilestones(path: string): Promise<ForgeMilestone[]>;

  /** Creates an open milestone. Throws `ForgeError` when a milestone with that title exists. */
  createMilestone(path: string, milestone: NewMilestone): Promise<ForgeMilestone>;

  /**
   * Updates the milestone titled `title` and returns it. Throws `ForgeNotFoundError` when there
   * is no such milestone.
   */
  updateMilestone(path: string, title: string, update: MilestoneUpdate): Promise<ForgeMilestone>;

  /**
   * Pull/merge requests linked to the issue: those that will close it or closed it (`closes`),
   * then those that only mention it. Open or merged, never one closed without being merged, each
   * request once. A hint only: the forges do not always know it.
   */
  getLinkedChangeRequests(path: string, number: number): Promise<ForgeChangeRequest[]>;

  /** Every open pull/merge request of the repository, drafts included, oldest first. */
  listOpenChangeRequests(path: string): Promise<ForgeOpenChangeRequest[]>;

  /**
   * Stores a file in the repository's uploads, the place files dragged into an issue go, and
   * returns the Markdown that links it. The file is not attached to any issue until an issue
   * body or comment links it. Throws `ForgeError` when the forge has no such API
   * (`supportsUploads` false) or refuses the file (too large).
   */
  uploadFile(path: string, file: NewUpload): Promise<ForgeUpload>;

  /*
   * Bundle reads (optional): what a task screen needs, in as few requests as the forge allows
   * (GraphQL on GitHub and GitLab). Each gives what the fine-grained methods above would; a list
   * too long for the bundle is read with them. A forge client without them, or a bundle that
   * fails, leaves the services to the fine-grained methods. In a batched read (`readMulti…`,
   * `listMulti…`), each repository has its own outcome, keyed by its path as given: one that
   * cannot be read never fails the others.
   */

  /**
   * One task and its repository. Rejects with `ForgeNotFoundError` when the repository is not
   * found; a missing issue (or a pull or merge request) gives `issue: null`.
   */
  readTaskBundle?(
    path: string,
    number: number,
    options: ReadTaskBundleOptions,
  ): Promise<TaskDetailBundle>;

  /** The backlog bundle of each repository. */
  readMultiRepoBacklog?(
    paths: readonly string[],
    options: ReadRepoBacklogOptions,
  ): Promise<ReadonlyMap<string, RepoBatchItem<RepoBacklogBundle>>>;

  /** The sprint board bundle of each repository. */
  readMultiRepoSprintBoard?(
    paths: readonly string[],
    options: ReadRepoSprintBoardOptions,
  ): Promise<ReadonlyMap<string, RepoBatchItem<RepoSprintBoardBundle>>>;

  /**
   * The issues of the milestone `title` in each repository, with their comments, as
   * `listIssuesByMilestone` gives them; null for a repository where they do not all fit in the
   * bundle (the caller reads them with `listIssuesByMilestone`). For a sprint board whose
   * milestones are known already: on GitLab, the second step of `readMultiRepoSprintBoard` alone.
   */
  readMultiRepoMilestoneIssues?(
    paths: readonly string[],
    title: string,
  ): Promise<ReadonlyMap<string, RepoBatchItem<readonly IssueWithComments[] | null>>>;

  /** The milestones of each repository, as `listMilestones` gives them. */
  listMultiRepoMilestones?(
    paths: readonly string[],
  ): Promise<ReadonlyMap<string, RepoBatchItem<readonly ForgeMilestone[]>>>;

  /** Each repository and its rules file, as `getRepository` and `readFile` give them. */
  readMultiRepoRules?(
    paths: readonly string[],
    rulesFile: string,
  ): Promise<ReadonlyMap<string, RepoBatchItem<RepoRulesRead>>>;
}
