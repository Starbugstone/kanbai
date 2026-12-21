import { isBlank } from '../domain/issue-body.js';
import {
  ABANDONED_LABEL,
  BLOCKED_LABEL,
  IN_PROGRESS_LABEL,
  PAUSED_LABEL,
} from '../domain/labels.js';
import { isNativeInProgress } from '../domain/native-status.js';
import {
  formatAbandonedComment,
  formatBlockedComment,
  formatUnblockedComment,
} from '../domain/sprint-records.js';
import { deriveStatus, sameLogin } from '../domain/task.js';
import type {
  ForgeUser,
  NativeStatus,
  NativeStatusCategory,
  RepoRef,
  TaskRef,
} from '../domain/types.js';
import type { IssueUpdate } from '../forge/forge-client.js';
import { refusal, type Refusal } from './common.js';
import { nativeStatusToSet } from './native-status.js';
import {
  createTaskAccessor,
  refusingUnknownAssignee,
  type TaskAccess,
  type TaskAccessOptions,
  type TaskAccessRefusal,
  type TaskWriteResult,
  type TaskWritten,
} from './task-access.js';

/** Someone else is assigned to the task: starting it would take it from them. */
export type AssignedToSomeoneElseRefusal = Refusal<
  'assigned-to-someone-else',
  {
    readonly task: TaskRef;
    /** Assignees other than the current user. */
    readonly assignees: readonly ForgeUser[];
    /** Login of the current user. */
    readonly currentUser: string;
  }
>;

/** `takeOver` and `keepAssignee` were both given to `start`: they ask for opposite things. */
export type ConflictingStartOptionsRefusal = Refusal<
  'conflicting-start-options',
  Record<string, never>
>;

/** The block or abandon reason is empty or holds only blank characters. */
export type ReasonRequiredRefusal = Refusal<'reason-required', Record<string, never>>;

/** The comment is empty or holds only blank characters. */
export type EmptyCommentRefusal = Refusal<'empty-comment', Record<string, never>>;

/**
 * The assignee login is empty or holds only blank characters, or names no user the forge can
 * assign (`value` is then the login as given).
 */
export type InvalidAssigneeRefusal = Refusal<'invalid-assignee', { readonly value: string }>;

/** The task already has the `blocked` label. */
export type AlreadyBlockedRefusal = Refusal<'already-blocked', { readonly task: TaskRef }>;

/** The task does not have the `blocked` label. */
export type NotBlockedRefusal = Refusal<'not-blocked', { readonly task: TaskRef }>;

/** Only an In progress task can be paused. */
export type NotInProgressRefusal = Refusal<'not-in-progress', { readonly task: TaskRef }>;

/** The In progress task already has the `paused` label. */
export type AlreadyPausedRefusal = Refusal<'already-paused', { readonly task: TaskRef }>;

/** The task does not have the `paused` label. */
export type NotPausedRefusal = Refusal<'not-paused', { readonly task: TaskRef }>;

export type WorkflowResult = TaskWriteResult<TaskAccessRefusal>;
export type PauseResult = TaskWriteResult<
  TaskAccessRefusal | NotInProgressRefusal | AlreadyPausedRefusal
>;
export type ResumeResult = TaskWriteResult<TaskAccessRefusal | NotPausedRefusal>;
export type StartResult = TaskWriteResult<
  TaskAccessRefusal | AssignedToSomeoneElseRefusal | ConflictingStartOptionsRefusal
>;
export type AssignResult = TaskWriteResult<TaskAccessRefusal | InvalidAssigneeRefusal>;
export type BlockResult = TaskWriteResult<
  TaskAccessRefusal | ReasonRequiredRefusal | AlreadyBlockedRefusal
>;
export type UnblockResult = TaskWriteResult<TaskAccessRefusal | NotBlockedRefusal>;
export type AbandonResult = TaskWriteResult<TaskAccessRefusal | ReasonRequiredRefusal>;
export type CommentResult = TaskWriteResult<TaskAccessRefusal | EmptyCommentRefusal>;

/** The users who can be assigned to the tasks of a repository. */
export type AssignableUsersResult =
  | { readonly ok: true; readonly users: readonly ForgeUser[] }
  | Exclude<TaskAccessRefusal, { readonly code: 'task-not-found' }>;

export interface StartOptions {
  /** Replace the assignee when someone else is assigned. Default false. */
  readonly takeOver?: boolean;
  /**
   * Start without changing the assignees when someone else is assigned. Default false. With
   * nobody assigned, the current user is assigned all the same. Refused with
   * `conflicting-start-options` together with `takeOver`.
   */
  readonly keepAssignee?: boolean;
}

export type TaskWorkflowServiceOptions = TaskAccessOptions;

/**
 * Status, assignment, blocking, abandoning and commenting. The forge is the authority: there is
 * no transition restriction, any action works from any status. Business refusals are returned,
 * forge errors are thrown as `ForgeError`. After each action, the repository's cached reads are
 * invalidated and the task is read again with `TaskReadService.getTask`, which synchronizes its
 * readiness.
 *
 * Closing and reopening keep the status labels coherent with the derived status: an issue that
 * is reopened, started or marked Done loses `abandoned`, so that closing it again later does not
 * make it Abandoned; an issue that is closed loses `status:in-progress`.
 *
 * The actions below are described with the `status:in-progress` label. In a repository with
 * native statuses (`ForgeClient.listNativeStatuses`, GitLab Premium), each one that changes the
 * status writes a native status instead, which opens or closes the issue, and removes
 * `status:in-progress`: Start sets an In progress status, To do a To do (else Triage) status,
 * Done a Done status, Abandon a Canceled status (closed as without native statuses when the
 * project has none), Reopen of a closed issue an In progress status. A status already in the
 * right category is kept (Start leaves `In review` alone). See docs/forge-conventions.md,
 * "Native status".
 */
export interface TaskWorkflowService {
  /**
   * Adds `status:in-progress` and reopens the issue when closed. Assigns the current user when
   * nobody is assigned. When someone else is assigned, refuses with `assigned-to-someone-else`,
   * unless `takeOver`: the current user then becomes the only assignee, or `keepAssignee`: the
   * assignees are left as they are. Giving both is refused with `conflicting-start-options`,
   * before the forge is read.
   */
  start(ref: TaskRef, options?: StartOptions): Promise<StartResult>;
  /**
   * Pauses the time tracking of an In progress task: adds `paused`. Refused with
   * `not-in-progress` for a task in another status, `already-paused` when it is paused.
   */
  pause(ref: TaskRef): Promise<PauseResult>;
  /** Resumes the time tracking: removes `paused`. Refused with `not-paused` without it. */
  resume(ref: TaskRef): Promise<ResumeResult>;
  /** Removes `status:in-progress` and `paused`, and reopens the issue when closed. */
  moveToTodo(ref: TaskRef): Promise<WorkflowResult>;
  /**
   * Closes the issue and removes `status:in-progress` and `paused`. An abandoned issue loses
   * `abandoned` and is closed again as completed.
   */
  markDone(ref: TaskRef): Promise<WorkflowResult>;
  /**
   * Reopens the issue and removes `abandoned`. Without native statuses, `status:in-progress` is
   * kept: a task closed with it (by a merged pull request, for example) is In progress again,
   * otherwise To do. With them, a closed task is reopened In progress (see above).
   */
  reopen(ref: TaskRef): Promise<WorkflowResult>;
  /**
   * Sets exactly that assignee; null removes every assignee. Refuses with `invalid-assignee` a
   * blank login, or one the forge cannot assign (nothing is written then).
   */
  assign(ref: TaskRef, login: string | null): Promise<AssignResult>;
  /** Sets the current user as the only assignee. */
  assignMe(ref: TaskRef): Promise<WorkflowResult>;
  /**
   * Posts the `KanbAI · Blocked` comment with the reason, then adds `blocked`. The status labels
   * are not touched. Refused with `already-blocked` when the task has `blocked`.
   */
  block(ref: TaskRef, reason: string): Promise<BlockResult>;
  /**
   * Removes `blocked`, then posts the `KanbAI · Unblocked` comment. Refused with `not-blocked`
   * when the task does not have `blocked`.
   */
  unblock(ref: TaskRef): Promise<UnblockResult>;
  /**
   * Posts the `KanbAI · Abandoned` comment with the reason, adds `abandoned`, removes
   * `status:in-progress` and `paused`, then closes the issue as not planned.
   */
  abandon(ref: TaskRef, reason: string): Promise<AbandonResult>;
  /** Posts a Markdown comment, as written. */
  comment(ref: TaskRef, markdown: string): Promise<CommentResult>;
  /** Users the forge lets assign to the repository's tasks, for an assignee picker. */
  listAssignableUsers(repo: RepoRef): Promise<AssignableUsersResult>;
}

export function createTaskWorkflowService(
  options: TaskWorkflowServiceOptions,
): TaskWorkflowService {
  const { openRepo, openTask, afterWrite, writeTask } = createTaskAccessor(options);

  /**
   * Writes the labels, then the state and assignee changes. Only what differs from the issue is
   * written. Labels go first so that a failure in between never leaves an abandoned issue
   * closed without `abandoned`, which would read as Done. With a native status, the labels to
   * remove go last instead: a refused status keeps `status:in-progress` and the other labels to
   * remove. The labels added and the comments written before it stay.
   */
  const apply = async (
    access: TaskAccess,
    change: {
      readonly state?: 'open' | 'closed';
      readonly closeAsNotPlanned?: boolean;
      /** A native status to set: it closes or reopens the issue, so `state` is not sent. */
      readonly status?: NativeStatus | null;
      readonly assignee?: string | null;
      readonly add?: readonly string[];
      readonly remove?: readonly string[];
    },
  ): Promise<TaskWritten> => {
    const { client, repo, issue } = access;
    const toRemove = (change.remove ?? []).filter((label) => issue.labels.includes(label));
    const toAdd = (change.add ?? []).filter((label) => !issue.labels.includes(label));
    const update: { -readonly [K in keyof IssueUpdate]: IssueUpdate[K] } = {};
    if (change.status !== undefined && change.status !== null) {
      update.status = change.status.id;
    } else {
      if (change.state !== undefined && change.state !== issue.state) update.state = change.state;
      // Sent even when the issue is already closed: GitHub then changes the close reason.
      if (change.state === 'closed' && change.closeAsNotPlanned !== undefined) {
        update.state = 'closed';
        update.closeAsNotPlanned = change.closeAsNotPlanned;
      }
    }
    if (change.assignee !== undefined && !hasExactlyAssignee(access, change.assignee)) {
      update.assignee = change.assignee;
    }
    const removing =
      toRemove.length > 0 ? [() => client.removeLabels(repo.path, issue.number, toRemove)] : [];
    const removeAfterStatus = update.status !== undefined;
    return writeTask(access, issue.number, [
      ...(removeAfterStatus ? [] : removing),
      ...(toAdd.length > 0 ? [() => client.addLabels(repo.path, issue.number, toAdd)] : []),
      ...(Object.keys(update).length > 0
        ? [() => client.updateIssue(repo.path, issue.number, update)]
        : []),
      ...(removeAfterStatus ? removing : []),
    ]);
  };

  const currentLogin = async (access: TaskAccess): Promise<string> =>
    (await access.client.getCurrentUser()).login;

  /**
   * The native status to write for an action, when the repository uses native statuses: the
   * status of the first of `categories` that has one, or null when the issue needs none (`keep`
   * says the issue already has a fitting status) or the repository has no status in those
   * categories (the state is then written as without native statuses). Undefined when the
   * repository does not use native statuses.
   */
  const nativeTarget = async (
    access: TaskAccess,
    categories: readonly NativeStatusCategory[],
    keep: (issue: TaskAccess['issue']) => boolean,
  ): Promise<NativeStatus | null | undefined> => {
    const { client, repo, issue } = access;
    const status = await nativeStatusToSet(client, repo.path, issue, categories);
    return status === undefined || !keep(issue) ? status : null;
  };

  const categoryOf = (issue: TaskAccess['issue']): NativeStatusCategory | null =>
    issue.status?.category ?? null;

  return {
    async start(ref, startOptions = {}) {
      if (startOptions.takeOver === true && startOptions.keepAssignee === true) {
        return refusal(
          'conflicting-start-options',
          'Take the task over or keep the assignee, not both.',
          {},
        );
      }
      const access = await openTask(ref);
      if (!access.ok) return access;
      const me = await currentLogin(access);
      const others = access.issue.assignees.filter((user) => !sameLogin(user.login, me));
      const takeOver = startOptions.takeOver === true;
      const keep = others.length > 0 && startOptions.keepAssignee === true;
      if (others.length > 0 && !takeOver && !keep) {
        const names = others.map((user) => user.login).join(', ');
        return refusal(
          'assigned-to-someone-else',
          `${access.repo.path}#${String(access.issue.number)} is assigned to ${names}. Take it over or keep the assignee to start it.`,
          { task: access.ref, assignees: others, currentUser: me },
        );
      }
      const status = await nativeTarget(
        access,
        ['in-progress'],
        (issue) => issue.state === 'open' && isNativeInProgress(issue.status),
      );
      return apply(access, {
        state: 'open',
        ...(keep ? {} : { assignee: me }),
        ...(status === undefined
          ? { add: [IN_PROGRESS_LABEL], remove: [ABANDONED_LABEL, PAUSED_LABEL] }
          : { status, remove: [IN_PROGRESS_LABEL, ABANDONED_LABEL, PAUSED_LABEL] }),
      });
    },

    async pause(ref) {
      const access = await openTask(ref);
      if (!access.ok) return access;
      const { repo, issue } = access;
      const name = `${repo.path}#${String(issue.number)}`;
      if (deriveStatus(issue) !== 'in-progress') {
        return refusal(
          'not-in-progress',
          `${name} is not In progress: only a task in progress can be paused.`,
          { task: access.ref },
        );
      }
      if (issue.labels.includes(PAUSED_LABEL)) {
        return refusal('already-paused', `${name} is already paused.`, { task: access.ref });
      }
      return apply(access, { add: [PAUSED_LABEL] });
    },

    async resume(ref) {
      const access = await openTask(ref);
      if (!access.ok) return access;
      const { repo, issue } = access;
      if (!issue.labels.includes(PAUSED_LABEL)) {
        return refusal('not-paused', `${repo.path}#${String(issue.number)} is not paused.`, {
          task: access.ref,
        });
      }
      return apply(access, { remove: [PAUSED_LABEL] });
    },

    async moveToTodo(ref) {
      const access = await openTask(ref);
      if (!access.ok) return access;
      const status = await nativeTarget(
        access,
        ['to-do', 'triage'],
        (issue) => issue.state === 'open' && !isNativeInProgress(issue.status),
      );
      return apply(access, {
        state: 'open',
        ...(status === undefined ? {} : { status }),
        remove: [IN_PROGRESS_LABEL, ABANDONED_LABEL, PAUSED_LABEL],
      });
    },

    async markDone(ref) {
      const access = await openTask(ref);
      if (!access.ok) return access;
      const status = await nativeTarget(
        access,
        ['done'],
        (issue) => issue.state === 'closed' && categoryOf(issue) === 'done',
      );
      return apply(access, {
        state: 'closed',
        ...(status === undefined ? {} : { status }),
        // An abandoned issue is already closed as not planned: close it again as completed.
        ...(access.issue.labels.includes(ABANDONED_LABEL) ? { closeAsNotPlanned: false } : {}),
        remove: [IN_PROGRESS_LABEL, ABANDONED_LABEL, PAUSED_LABEL],
      });
    },

    async reopen(ref) {
      const access = await openTask(ref);
      if (!access.ok) return access;
      // Closing set a Done or Canceled status, which says nothing of the status before: a closed
      // issue reopened goes back to In progress, as it does with the label kept on it.
      const status = await nativeTarget(access, ['in-progress'], (issue) => issue.state === 'open');
      return apply(access, {
        state: 'open',
        // The label goes only with a status that replaces it.
        ...(status === undefined || status === null
          ? { remove: [ABANDONED_LABEL] }
          : { status, remove: [ABANDONED_LABEL, IN_PROGRESS_LABEL] }),
      });
    },

    async assign(ref, login) {
      if (login !== null && isBlank(login)) {
        return refusal('invalid-assignee', 'The assignee login cannot be empty.', {
          value: login,
        });
      }
      const access = await openTask(ref);
      if (!access.ok) return access;
      // Only the assignee changes: an unknown login is refused before anything is written.
      return refusingUnknownAssignee(access.repo, () =>
        apply(access, { assignee: login === null ? null : login.trim() }),
      );
    },

    async assignMe(ref) {
      const access = await openTask(ref);
      if (!access.ok) return access;
      return apply(access, { assignee: await currentLogin(access) });
    },

    async block(ref, reason) {
      if (isBlank(reason)) return reasonRequired('block');
      const access = await openTask(ref);
      if (!access.ok) return access;
      const { client, repo, issue } = access;
      if (issue.labels.includes(BLOCKED_LABEL)) {
        return refusal(
          'already-blocked',
          `${repo.path}#${String(issue.number)} is already blocked.`,
          { task: access.ref },
        );
      }
      return writeTask(access, issue.number, [
        () => client.createComment(repo.path, issue.number, formatBlockedComment(reason)),
        () => client.addLabels(repo.path, issue.number, [BLOCKED_LABEL]),
      ]);
    },

    async unblock(ref) {
      const access = await openTask(ref);
      if (!access.ok) return access;
      const { client, repo, issue } = access;
      if (!issue.labels.includes(BLOCKED_LABEL)) {
        return refusal('not-blocked', `${repo.path}#${String(issue.number)} is not blocked.`, {
          task: access.ref,
        });
      }
      return writeTask(access, issue.number, [
        () => client.removeLabels(repo.path, issue.number, [BLOCKED_LABEL]),
        () => client.createComment(repo.path, issue.number, formatUnblockedComment()),
      ]);
    },

    async abandon(ref, reason) {
      if (isBlank(reason)) return reasonRequired('abandon');
      const access = await openTask(ref);
      if (!access.ok) return access;
      const { client, repo, issue } = access;
      const status = await nativeTarget(
        access,
        ['canceled'],
        (current) => current.state === 'closed' && categoryOf(current) === 'canceled',
      );
      await client.createComment(repo.path, issue.number, formatAbandonedComment(reason));
      return apply(access, {
        state: 'closed',
        closeAsNotPlanned: true,
        ...(status === undefined ? {} : { status }),
        add: [ABANDONED_LABEL],
        remove: [IN_PROGRESS_LABEL, PAUSED_LABEL],
      });
    },

    async comment(ref, markdown) {
      if (isBlank(markdown)) {
        return refusal('empty-comment', 'The comment cannot be empty.', {});
      }
      const access = await openTask(ref);
      if (!access.ok) return access;
      await access.client.createComment(access.repo.path, access.issue.number, markdown);
      return afterWrite(access, access.issue.number);
    },

    async listAssignableUsers(repo) {
      const access = await openRepo(repo);
      if (!access.ok) return access;
      return { ok: true, users: await access.client.listAssignableUsers(access.repo.path) };
    },
  };
}

/** Whether the issue has exactly that assignee (none for null). */
function hasExactlyAssignee(access: TaskAccess, login: string | null): boolean {
  const { assignees } = access.issue;
  if (login === null) return assignees.length === 0;
  return (
    assignees.length === 1 && assignees[0] !== undefined && sameLogin(assignees[0].login, login)
  );
}

function reasonRequired(action: 'block' | 'abandon') {
  return refusal('reason-required', `A reason is required to ${action} a task.`, {});
}
