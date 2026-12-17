import { rulesForType, rulesTeams } from '../config/repo-rules.js';
import { userTeam } from '../config/user-config.js';
import {
  closeOpenBlock,
  formatIssueBody,
  isBlank,
  parseIssueBody,
  rewriteIssueBody,
  validateNewTaskBody,
} from '../domain/issue-body.js';
import {
  isStoryPointsLabel,
  parsePriorityLabel,
  parseTeamLabel,
  parseTypeLabel,
  priorityLabel,
  storyPointsLabel,
  teamLabel,
  typeLabel,
} from '../domain/labels.js';
import { formatStoryPoints } from '../domain/story-points.js';
import {
  DEFAULT_PRIORITY,
  PRIORITIES,
  isStoryPoints,
  type ForgeKind,
  type Priority,
  type RepoRef,
  type StoryPoints,
  type TaskRef,
} from '../domain/types.js';
import type { ForgeUpload, IssueUpdate, NewUpload } from '../forge/forge-client.js';
import { ensureStoryPointsLabel } from './labels.js';
import { describeRepo, refusal, type Refusal } from './common.js';
import { REPO_RULES_FILE, type RepoNotFoundRefusal } from './repositories.js';
import {
  createTaskAccessor,
  refusingUnknownAssignee,
  type TaskAccess,
  type TaskAccessOptions,
  type TaskAccessRefusal,
  type TaskRulesRefusal,
  type TaskWriteResult,
  type TaskWritten,
  type UnknownRepoRefusal,
} from './task-access.js';
import type { InvalidAssigneeRefusal } from './tasks-workflow.js';
import type { TaskReadService } from './tasks-read.js';

/** The title is empty or holds only blank characters. */
export type InvalidTitleRefusal = Refusal<'invalid-title', Record<string, never>>;

/** The type is not defined in the repository's `.kanbai.yaml`. */
export type UnknownTypeRefusal = Refusal<
  'unknown-type',
  { readonly type: string; readonly knownTypes: readonly string[] }
>;

/** The team is not declared in the repository's `.kanbai.yaml` (or it declares no team). */
export type UnknownTeamRefusal = Refusal<
  'unknown-team',
  { readonly team: string; readonly knownTeams: readonly string[] }
>;

/** The Definition of Done has no criterion with text. */
export type DodRequiredRefusal = Refusal<'dod-required', Record<string, never>>;

/** A content field the caller changes was changed on the forge since the caller read it. */
export type ContentChangedRefusal = Refusal<
  'content-changed',
  { readonly task: TaskRef; readonly fields: readonly ContentField[] }
>;

/** Story points are negative, not a finite number, or too large to be written. */
export type InvalidStoryPointsRefusal = Refusal<
  'invalid-story-points',
  { readonly value: unknown }
>;

/** The priority is not one of `critical`, `high`, `normal`, `low`. */
export type InvalidPriorityRefusal = Refusal<'invalid-priority', { readonly value: unknown }>;

/** The repository's forge has no API to upload files (GitHub). */
export type UploadsUnsupportedRefusal = Refusal<
  'uploads-unsupported',
  { readonly repo: RepoRef; readonly forge: ForgeKind }
>;

/** The file has no name, or no content. */
export type InvalidFileRefusal = Refusal<
  'invalid-file',
  { readonly name: string; readonly size: number }
>;

/** The file is larger than `MAX_UPLOAD_BYTES`. */
export type FileTooLargeRefusal = Refusal<
  'file-too-large',
  { readonly name: string; readonly size: number; readonly maxSize: number }
>;

/**
 * Largest file KanbAI uploads: 100 MB, the limit of gitlab.com. A self-managed GitLab may set a
 * lower one, and then refuses the file itself.
 */
export const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;

export type UploadFileResult =
  | { readonly ok: true; readonly file: ForgeUpload }
  | UnknownRepoRefusal
  | TaskRulesRefusal
  | RepoNotFoundRefusal
  | UploadsUnsupportedRefusal
  | InvalidFileRefusal
  | FileTooLargeRefusal;

export type AttachFileResult =
  | (TaskWritten & { readonly file: ForgeUpload })
  | TaskAccessRefusal
  | UploadsUnsupportedRefusal
  | InvalidFileRefusal
  | FileTooLargeRefusal;

export interface CreateTaskRequest {
  readonly repo: RepoRef;
  readonly title: string;
  /** Type key, defined in the repository's `.kanbai.yaml`. */
  readonly type: string;
  /** One of `PRIORITIES`, default `normal`. Refused with `invalid-priority` otherwise. */
  readonly priority?: string;
  /** Free Markdown. Default empty. */
  readonly description?: string;
  /** At least one criterion with text. */
  readonly definitionOfDone: readonly string[];
  /** Estimate, written as a `sp:*` label. None when left out. */
  readonly storyPoints?: StoryPoints;
  /**
   * Team key, declared in the `teams` of the repository's `.kanbai.yaml`. Default: the user's
   * team when the repository declares it, else none.
   */
  readonly team?: string;
  /**
   * Login of the single assignee, in any case (forge logins are case-insensitive). Default:
   * nobody. A login the forge does not know is the forge's to refuse or drop.
   */
  readonly assignee?: string;
}

export type CreateTaskResult = TaskWriteResult<
  | InvalidTitleRefusal
  | UnknownRepoRefusal
  | TaskRulesRefusal
  | RepoNotFoundRefusal
  | UnknownTypeRefusal
  | UnknownTeamRefusal
  | InvalidStoryPointsRefusal
  | InvalidPriorityRefusal
  | InvalidAssigneeRefusal
>;

/** Content changes. A field left out is kept as it is on the forge. */
export interface ContentUpdate {
  readonly title?: string;
  readonly description?: string;
  /** Entries as `formatIssueBody` takes them: write `- [x] text` to keep a criterion checked. */
  readonly definitionOfDone?: readonly string[];
  /**
   * The content the edit started from, as `TaskReadService.getTask` gave it: `title`,
   * `description`, and `definitionOfDone` as the section text (`definitionOfDone.text`, null when
   * the body has no such section). A field changed by this update whose base is given, and which
   * the forge has changed since (it differs from both the base and the new value), refuses the
   * whole update with `content-changed`. Without a base, the field is written over what the forge
   * has.
   */
  readonly base?: ContentBase;
}

/** The content fields `updateContent` writes. */
export type ContentField = 'title' | 'description' | 'definitionOfDone';

/** See `ContentUpdate.base`. */
export interface ContentBase {
  readonly title?: string;
  readonly description?: string;
  readonly definitionOfDone?: string | null;
}

export type UpdateContentResult = TaskWriteResult<
  TaskAccessRefusal | InvalidTitleRefusal | DodRequiredRefusal | ContentChangedRefusal
>;
export type SetTypeResult = TaskWriteResult<TaskAccessRefusal | UnknownTypeRefusal>;
export type SetTeamResult = TaskWriteResult<TaskAccessRefusal | UnknownTeamRefusal>;
export type SetPriorityResult = TaskWriteResult<TaskAccessRefusal | InvalidPriorityRefusal>;
export type SetStoryPointsResult = TaskWriteResult<TaskAccessRefusal | InvalidStoryPointsRefusal>;

/**
 * Several changes of one task at once (`TaskWriteService.editTask`). A field left out is not
 * written. `content` is an `updateContent` update; it counts when it has at least one field.
 */
export interface TaskEdit {
  readonly content?: ContentUpdate;
  readonly type?: string;
  readonly team?: string;
  readonly priority?: Priority;
  /** Null removes the estimate. */
  readonly storyPoints?: StoryPoints | null;
}

/** The parts of a `TaskEdit`, in the order `editTask` writes them. */
export type TaskEditPart = 'content' | 'type' | 'team' | 'priority' | 'story points';

/** Every refusal one of the writes of `editTask` can return. */
export type TaskEditRefusal = Exclude<
  UpdateContentResult | SetTypeResult | SetTeamResult | SetPriorityResult | SetStoryPointsResult,
  TaskWritten
>;

export type EditTaskResult =
  | (TaskWritten & {
      /** The parts written, in order. */
      readonly changed: readonly TaskEditPart[];
    })
  | TaskEditRefusal
  | Refusal<'nothing-to-change', Record<string, never>>;

export interface TaskWriteServiceOptions extends TaskAccessOptions {
  /** `noteCreated` too: the backlog lists a created task before the forge does. */
  readonly taskReads: Pick<TaskReadService, 'getTask' | 'invalidate' | 'noteCreated'>;
}

/**
 * The only way KanbAI creates tasks, and the writes on their content and labels. Every write is
 * checked first; a business refusal is returned, forge errors are thrown as `ForgeError`. After
 * each write, the repository's cached reads are invalidated and the task is read again with
 * `TaskReadService.getTask`, which runs `syncReadiness` on it.
 * Tasks of the active sprint can be edited like any other.
 */
export interface TaskWriteService {
  /**
   * Creates an issue with the template body (`formatIssueBody`) and the labels `type:<key>`,
   * `priority:<p>`, `team:<key>` in a repository with teams (the user's team by default), and,
   * when story points are given, `sp:<n>`. With `assignee`, the issue is created assigned to that
   * user; a login the forge cannot assign is refused with `invalid-assignee` and no issue is
   * created. The backlog lists the new task at once, even before the forge does
   * (`TaskReadService.noteCreated`).
   */
  createTask(request: CreateTaskRequest): Promise<CreateTaskResult>;
  /**
   * Changes the title, the description and/or the Definition of Done. The body is written again
   * with the template; sections added on the forge are kept after the Definition of Done. A
   * field equal to what the forge has is not written.
   * The sections the update leaves out keep what the forge has when the update is applied; a
   * section it changes refuses with `content-changed` when the forge changed it since
   * `update.base` (see `ContentUpdate.base`).
   */
  updateContent(ref: TaskRef, update: ContentUpdate): Promise<UpdateContentResult>;
  /** Sets the `type:*` label, removing the other ones. */
  setType(ref: TaskRef, type: string): Promise<SetTypeResult>;
  /** Sets the `team:*` label, removing the other ones. The repository must declare the team. */
  setTeam(ref: TaskRef, team: string): Promise<SetTeamResult>;
  /**
   * Sets the `priority:*` label, removing the other ones. Refused with `invalid-priority` when
   * `priority` is not one of `PRIORITIES`.
   */
  setPriority(ref: TaskRef, priority: string): Promise<SetPriorityResult>;
  /** Sets the `sp:*` label, removing the other ones; null removes the estimate. */
  setStoryPoints(ref: TaskRef, value: StoryPoints | null): Promise<SetStoryPointsResult>;
  /**
   * Stores a file in the repository's uploads on the forge (GitLab only: GitHub has no API for
   * it) and returns the Markdown that links it. No issue changes: the caller puts the Markdown in
   * a description, before or after the issue exists.
   */
  uploadFile(repo: RepoRef, file: NewUpload): Promise<UploadFileResult>;
  /**
   * Uploads a file like `uploadFile`, then adds its Markdown at the end of the task's
   * description, in a paragraph of its own. The issue is read again after the upload, so that an edit made on the forge meanwhile is kept.
   */
  attachFile(ref: TaskRef, file: NewUpload): Promise<AttachFileResult>;
  /**
   * Writes several changes of a task, one forge write per part, in this order: content, type,
   * team, priority, story points. A refusal stops there: the parts written before stay on the
   * forge, and the refusal's message names them (`Already written: content, type.`). Refuses
   * with `nothing-to-change` when the edit changes nothing.
   */
  editTask(ref: TaskRef, edit: TaskEdit): Promise<EditTaskResult>;
}

export function createTaskWriteService(options: TaskWriteServiceOptions): TaskWriteService {
  const { openRepo, openTask, afterWrite, writeTask } = createTaskAccessor(options);

  /**
   * Replaces the labels `isOfKind` matches with `wanted` (none when null). Writes nothing when
   * the issue already has exactly that. When the add fails after the remove, the cached reads
   * are dropped all the same, so that the next reads show the issue without the old label.
   */
  const replaceLabels = async (
    access: TaskAccess,
    isOfKind: (label: string) => boolean,
    wanted: string | null,
  ): Promise<TaskWritten> => {
    const { client, repo, issue } = access;
    const toRemove = issue.labels.filter((label) => isOfKind(label) && label !== wanted);
    const toAdd = wanted !== null && !issue.labels.includes(wanted) ? [wanted] : [];
    if (toRemove.length === 0 && toAdd.length === 0) {
      return afterWrite(access, issue.number);
    }
    return writeTask(access, issue.number, [
      ...(toRemove.length > 0
        ? [() => client.removeLabels(repo.path, issue.number, toRemove)]
        : []),
      ...(toAdd.length > 0 ? [() => client.addLabels(repo.path, issue.number, toAdd)] : []),
    ]);
  };

  const checkFile = (file: NewUpload) => checkUpload(file.name, file.content.byteLength);

  const uploadsUnsupported = (repo: RepoRef) =>
    refusal(
      'uploads-unsupported',
      `${repo.forge === 'github' ? 'GitHub' : 'This forge'} has no API to upload files: add them to the issue on ${repo.host}, by dragging them into its description.`,
      { repo, forge: repo.forge },
    );

  const service: TaskWriteService = {
    async uploadFile(repo, file) {
      const invalid = checkFile(file);
      if (invalid !== null) return invalid;
      const access = await openRepo(repo);
      if (!access.ok) return access;
      if (!access.client.supportsUploads) return uploadsUnsupported(access.repo);
      const uploaded = await access.client.uploadFile(access.repo.path, file);
      return { ok: true, file: uploaded };
    },

    async attachFile(ref, file) {
      const invalid = checkFile(file);
      if (invalid !== null) return invalid;
      const access = await openTask(ref);
      if (!access.ok) return access;
      const { client, repo } = access;
      if (!client.supportsUploads) return uploadsUnsupported(repo);
      const uploaded = await client.uploadFile(repo.path, file);
      // The upload can take minutes: the body is read again so that an edit made meanwhile stays.
      const issue = await client.getIssue(repo.path, access.issue.number);
      const { description } = parseIssueBody(issue.body);
      await client.updateIssue(repo.path, issue.number, {
        body: rewriteIssueBody(issue.body, {
          description: isBlank(description)
            ? uploaded.markdown
            : `${closeOpenBlock(description)}

${uploaded.markdown}`,
        }),
      });
      return { ...(await afterWrite(access, issue.number)), file: uploaded };
    },

    async createTask(request) {
      if (isBlank(request.title)) {
        return refusal('invalid-title', 'The title cannot be empty.', {});
      }
      if (request.assignee !== undefined && isBlank(request.assignee)) {
        return refusal('invalid-assignee', 'The assignee login cannot be empty.', {
          value: request.assignee,
        });
      }
      const access = await openRepo(request.repo);
      if (!access.ok) return access;
      const knownTypes = Object.keys(access.rules.types);
      if (rulesForType(access.rules, request.type) === null) {
        return unknownType(request.type, knownTypes, access.repo);
      }
      const knownTeams = rulesTeams(access.rules) ?? [];
      let team: string | null = null;
      if (request.team !== undefined) {
        if (!knownTeams.includes(request.team)) {
          return unknownTeam(request.team, knownTeams, access.repo);
        }
        team = request.team;
      } else {
        const mine = userTeam(await options.config.read());
        if (mine !== null && knownTeams.includes(mine)) team = mine;
      }
      const priority = request.priority ?? DEFAULT_PRIORITY;
      if (!isPriority(priority)) return invalidPriority(priority);
      const body = {
        description: request.description ?? '',
        definitionOfDone: request.definitionOfDone,
      };
      // The Definition of Done may come later: without it the task is not Ready.
      const labels = [typeLabel(request.type), priorityLabel(priority)];
      if (team !== null) labels.push(teamLabel(team));
      if (request.storyPoints !== undefined) {
        const label = storyPointsLabelOf(request.storyPoints);
        if (label === null) return invalidStoryPoints(request.storyPoints);
        // Created as a managed label, or refused when GitHub has it under another case.
        labels.push(
          await ensureStoryPointsLabel(access.client, access.repo.path, request.storyPoints),
        );
      }

      const created = await refusingUnknownAssignee(access.repo, () =>
        access.client.createIssue(access.repo.path, {
          title: request.title.trim(),
          body: formatIssueBody(body),
          labels,
          ...(request.assignee === undefined ? {} : { assignee: request.assignee.trim() }),
        }),
      );
      if ('ok' in created) return created;
      options.taskReads.noteCreated(access.repo, created.number);
      return afterWrite(access, created.number);
    },

    async updateContent(ref, update) {
      if (update.title !== undefined && isBlank(update.title)) {
        return refusal('invalid-title', 'The title cannot be empty.', {});
      }
      if (update.definitionOfDone !== undefined) {
        const [bodyError] = validateNewTaskBody({
          description: '',
          definitionOfDone: update.definitionOfDone,
        });
        if (bodyError !== undefined) return refusal(bodyError.code, bodyError.message, {});
      }
      const access = await openTask(ref);
      if (!access.ok) return access;
      const { client, repo, issue } = access;

      const conflicts = changedSinceBase(issue.title, issue.body, update);
      if (conflicts.length > 0) {
        return refusal(
          'content-changed',
          `The ${describeFields(conflicts)} of ${repo.path}#${String(issue.number)} changed on the forge since you read it. Read the task again, then make your change on what it has now.`,
          { task: { repo, number: issue.number }, fields: conflicts },
        );
      }

      const changes: { -readonly [K in keyof IssueUpdate]: IssueUpdate[K] } = {};
      const title = update.title?.trim();
      if (title !== undefined && title !== issue.title) changes.title = title;
      if (update.description !== undefined || update.definitionOfDone !== undefined) {
        const body = rewriteIssueBody(issue.body, {
          ...(update.description === undefined ? {} : { description: update.description }),
          ...(update.definitionOfDone === undefined
            ? {}
            : { definitionOfDone: update.definitionOfDone }),
        });
        // Compared with the current body written the same way, not with the raw body: a body
        // that differs from the template only in form (CRLF line endings, spacing) is unchanged.
        if (body !== rewriteIssueBody(issue.body, {})) changes.body = body;
      }
      if (Object.keys(changes).length === 0) return afterWrite(access, issue.number);
      await client.updateIssue(repo.path, issue.number, changes);
      return afterWrite(access, issue.number);
    },

    async setType(ref, type) {
      const access = await openTask(ref);
      if (!access.ok) return access;
      if (rulesForType(access.rules, type) === null) {
        return unknownType(type, Object.keys(access.rules.types), access.repo);
      }
      return replaceLabels(access, (label) => parseTypeLabel(label) !== null, typeLabel(type));
    },

    async setTeam(ref, team) {
      const access = await openTask(ref);
      if (!access.ok) return access;
      const knownTeams = rulesTeams(access.rules) ?? [];
      if (!knownTeams.includes(team)) return unknownTeam(team, knownTeams, access.repo);
      return replaceLabels(access, (label) => parseTeamLabel(label) !== null, teamLabel(team));
    },

    async setPriority(ref, priority) {
      if (!isPriority(priority)) return invalidPriority(priority);
      const access = await openTask(ref);
      if (!access.ok) return access;
      return replaceLabels(
        access,
        (label) => parsePriorityLabel(label) !== null,
        priorityLabel(priority),
      );
    },

    async setStoryPoints(ref, value) {
      const label = value === null ? null : storyPointsLabelOf(value);
      if (value !== null && label === null) return invalidStoryPoints(value);
      const access = await openTask(ref);
      if (!access.ok) return access;
      // Created as a managed label, or refused when GitHub has it under another case.
      if (value !== null && label !== null && !access.issue.labels.includes(label)) {
        await ensureStoryPointsLabel(access.client, access.repo.path, value);
      }
      return replaceLabels(access, isStoryPointsLabel, label);
    },

    async editTask(ref, edit) {
      const { content } = edit;
      const steps: [TaskEditPart, () => Promise<TaskWritten | TaskEditRefusal>][] = [];
      if (content !== undefined && hasContentChange(content)) {
        steps.push(['content', () => service.updateContent(ref, content)]);
      }
      const { type, team, priority, storyPoints } = edit;
      if (type !== undefined) steps.push(['type', () => service.setType(ref, type)]);
      if (team !== undefined) steps.push(['team', () => service.setTeam(ref, team)]);
      if (priority !== undefined) {
        steps.push(['priority', () => service.setPriority(ref, priority)]);
      }
      if (storyPoints !== undefined) {
        steps.push(['story points', () => service.setStoryPoints(ref, storyPoints)]);
      }
      if (steps.length === 0) {
        return refusal(
          'nothing-to-change',
          'Nothing to change: give a title, a description, a Definition of Done, a type, a team, a priority or story points.',
          {},
        );
      }
      const changed: TaskEditPart[] = [];
      let written: TaskWritten | null = null;
      for (const [part, write] of steps) {
        const result = await write();
        if (!result.ok) {
          // The parts written before stay on the forge: say which, so nobody writes them again.
          return changed.length === 0
            ? result
            : { ...result, message: `${result.message} Already written: ${changed.join(', ')}.` };
        }
        written = result;
        changed.push(part);
      }
      if (written === null) throw new Error('No change was written.');
      return { ...written, changed };
    },
  };
  return service;
}

/** Whether a content update names at least one field (`base` alone changes nothing). */
function hasContentChange(update: ContentUpdate): boolean {
  return (
    update.title !== undefined ||
    update.description !== undefined ||
    update.definitionOfDone !== undefined
  );
}

/**
 * Fields of `update` that the forge changed since `update.base`: the forge's value differs from the
 * base, and from the new value (an edit made on both sides to the same value is no conflict).
 */
function changedSinceBase(
  title: string,
  body: string,
  update: ContentUpdate,
): readonly ContentField[] {
  const { base } = update;
  if (base === undefined) return [];
  const current = parseIssueBody(body);
  const conflicts: ContentField[] = [];
  const newTitle = update.title?.trim();
  if (
    newTitle !== undefined &&
    base.title !== undefined &&
    title !== base.title &&
    title !== newTitle
  ) {
    conflicts.push('title');
  }
  if (
    update.description !== undefined &&
    base.description !== undefined &&
    current.description !== base.description &&
    current.description !== update.description.trim()
  ) {
    conflicts.push('description');
  }
  if (
    update.definitionOfDone !== undefined &&
    base.definitionOfDone !== undefined &&
    current.definitionOfDone !== base.definitionOfDone
  ) {
    conflicts.push('definitionOfDone');
  }
  return conflicts;
}

function describeFields(fields: readonly ContentField[]): string {
  const names = fields.map((field) =>
    field === 'definitionOfDone' ? 'Definition of Done' : field,
  );
  return names.length === 1
    ? (names[0] ?? '')
    : `${names.slice(0, -1).join(', ')} and ${names.at(-1) ?? ''}`;
}

/**
 * Refusal of a file KanbAI does not send to the forge (no name, empty, over `MAX_UPLOAD_BYTES`),
 * null when it can be sent. The CLI checks the size of a file this way before reading it.
 */
export function checkUpload(
  name: string,
  size: number,
): InvalidFileRefusal | FileTooLargeRefusal | null {
  if (isBlank(name) || size === 0) {
    return refusal(
      'invalid-file',
      isBlank(name) ? 'The file has no name.' : `The file "${name}" is empty.`,
      { name, size },
    );
  }
  if (size > MAX_UPLOAD_BYTES) {
    return refusal(
      'file-too-large',
      `The file "${name}" is ${formatMegabytes(size)}: files are limited to ${formatMegabytes(MAX_UPLOAD_BYTES)}.`,
      { name, size, maxSize: MAX_UPLOAD_BYTES },
    );
  }
  return null;
}

/** `2.5 MB`: a size in megabytes of 1024 × 1024 bytes, one decimal at most. */
function formatMegabytes(bytes: number): string {
  return `${String(Math.round((bytes / (1024 * 1024)) * 10) / 10)} MB`;
}

/** The `sp:*` label of `value`, null when it is not a valid story points value. */
function storyPointsLabelOf(value: unknown): string | null {
  if (!isStoryPoints(value)) return null;
  try {
    formatStoryPoints(value);
    return storyPointsLabel(value);
  } catch {
    return null;
  }
}

function isPriority(value: unknown): value is Priority {
  return PRIORITIES.some((priority) => priority === value);
}

function unknownType(type: string, knownTypes: readonly string[], repo: RepoRef) {
  return refusal(
    'unknown-type',
    `The type "${type}" is not defined in the ${REPO_RULES_FILE} of ${describeRepo(repo)}. Known types: ${knownTypes.join(', ')}.`,
    { type, knownTypes },
  );
}

function unknownTeam(team: string, knownTeams: readonly string[], repo: RepoRef) {
  return refusal(
    'unknown-team',
    knownTeams.length === 0
      ? `The ${REPO_RULES_FILE} of ${describeRepo(repo)} declares no team.`
      : `The team "${team}" is not declared in the ${REPO_RULES_FILE} of ${describeRepo(repo)}. Known teams: ${knownTeams.join(', ')}.`,
    { team, knownTeams },
  );
}

function invalidPriority(value: unknown) {
  return refusal(
    'invalid-priority',
    `Invalid priority "${String(value)}": expected ${PRIORITIES.join(', ')}.`,
    { value },
  );
}

function invalidStoryPoints(value: unknown) {
  return refusal(
    'invalid-story-points',
    `Invalid story points "${String(value)}": expected a number greater than or equal to 0.`,
    { value },
  );
}
