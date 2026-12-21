import type { InferResponseType } from 'hono/client';
import { z } from 'zod';
import type { ApiClient } from '../../api.js';
import type { PillTone } from '../ui/pill.js';
import { FORGE_NAMES, repoHostPath, type RepoRef } from '../repositories/repositories.js';
import { sprintTitle } from '@kanbai/sprint-planning';

type TaskEndpoint = ApiClient['api']['tasks'][':host'][':path{.+}'][':number{[1-9][0-9]*}'];

const assigneesSchema = z.object({ assignees: z.array(z.object({ login: z.string() })) });

/**
 * Logins of `details.assignees` of a 409 `assigned-to-someone-else`; empty when they cannot be
 * read, the take-over question is then asked without names.
 */
export function assigneesOf(details: unknown): string[] {
  const parsed = assigneesSchema.safeParse(details);
  return parsed.success ? parsed.data.assignees.map((user) => user.login) : [];
}

/** Body of every route that reads or writes one task: `{ task, warnings }`. */
export type TaskBody = InferResponseType<TaskEndpoint['$get'], 200>;
/** A task as `GET /api/tasks/…` gives it: the backlog item plus content and history. */
export type TaskDetail = TaskBody['task'];
export type RepoWarning = TaskBody['warnings'][number];
export type TaskStatus = TaskDetail['status'];
export type Priority = TaskDetail['priority'];
export type TaskComment = TaskDetail['comments'][number];
export type CommentRecord = NonNullable<TaskComment['record']>;
export type BlockCycle = TaskDetail['blockHistory'][number];
export type SprintParticipation = TaskDetail['sprintHistory'][number];
export type ForgeUser = NonNullable<TaskDetail['assignee']>;

/** Route parameters of a task in the API: `/api/tasks/<host>/<path>/<number>`. */
export interface TaskParam {
  readonly host: string;
  readonly path: string;
  readonly number: string;
}

export function taskParam(task: Pick<TaskDetail, 'repo' | 'number'>): TaskParam {
  return { host: task.repo.host, path: task.repo.path, number: String(task.number) };
}

/** `PUT …/type` of a task: an empty type removes it. */
export function typeWrite(task: Pick<TaskDetail, 'repo' | 'number'>, type: string | null) {
  return (api: ApiClient) =>
    taskEndpoint(api).type.$put({ param: taskParam(task), json: { type: type ?? '' } });
}

/** A choice of a type select: a type key, marked when `.kanbai.yaml` does not list it. */
export interface TypeChoice {
  readonly value: string;
  readonly label: string;
}

/**
 * The choices of a type select: the repository's types, plus the task's own when `.kanbai.yaml`
 * does not list it (`bugfix (unknown)`), so that the select still shows it. Without types (rules
 * not known), the task's own type is not marked: nothing says it is unknown.
 */
export function typeChoices(types: readonly string[], current: string | null): TypeChoice[] {
  const keys = current === null || types.includes(current) ? types : [...types, current];
  const unknown = (key: string) => types.length > 0 && !types.includes(key);
  return keys.map((key) => ({ value: key, label: unknown(key) ? `${key} (unknown)` : key }));
}

/** The endpoints of one task in the typed client. */
export function taskEndpoint(api: ApiClient): TaskEndpoint {
  return api.api.tasks[':host'][':path{.+}'][':number{[1-9][0-9]*}'];
}

/** Web app path of a task: its reference with the `#` percent-encoded (`/tasks/acme/api%2312`). */
export function taskPath(ref: string): string {
  return `/tasks/${ref.replace(/#/g, '%23')}`;
}

/** `<repo>#<number>`, where `<repo>` is a repository path, prefixed with its host when needed. */
const TASK_REF = /^(.+)#(\d+)$/;

/** A task reference read from the URL, its repository not resolved yet. */
export interface ParsedTaskRef {
  /** `acme/api` or `github.com/acme/api`. */
  readonly repo: string;
  readonly number: number;
}

/** Parses `acme/api#12` or `gitlab.example.com/group/web#7`. Null when it is not a reference. */
export function parseTaskRef(input: string): ParsedTaskRef | null {
  const match = TASK_REF.exec(input.trim());
  const repo = match?.[1];
  const number = Number(match?.[2]);
  if (repo === undefined || !Number.isSafeInteger(number) || number < 1) return null;
  return { repo, number };
}

const normalize = (text: string) =>
  text
    .trim()
    .replace(/^\/+|\/+$/g, '')
    .toLowerCase();

/**
 * The followed repositories a reference names, the way the CLI resolves it: host and path first,
 * else the path alone. Several matches mean the reference needs its host.
 */
export function matchRepos(name: string, followed: readonly RepoRef[]): RepoRef[] {
  const wanted = normalize(name);
  const byHost = followed.filter((repo) => normalize(repoHostPath(repo)) === wanted);
  return byHost.length > 0 ? byHost : followed.filter((repo) => normalize(repo.path) === wanted);
}

export const STATUS_LABELS: Readonly<Record<TaskStatus | 'not-planned', string>> = {
  todo: 'To do',
  'in-progress': 'In progress',
  done: 'Done',
  abandoned: 'Abandoned',
  'not-planned': 'Not planned',
};

export const STATUS_TONES: Readonly<Record<TaskStatus, PillTone>> = {
  todo: 'neutral',
  'in-progress': 'blue',
  done: 'success',
  abandoned: 'neutral',
};

/** Every status a task can have, derived from `STATUS_TONES` so a new status cannot be missed. */
export const TASK_STATUSES: readonly TaskStatus[] = Object.keys(STATUS_TONES).filter(
  (key): key is TaskStatus => Object.hasOwn(STATUS_TONES, key),
);

/** "Open on GitHub" / "Open on GitLab". */
export function forgeLinkLabel(repo: RepoRef): string {
  return `Open on ${FORGE_NAMES[repo.forge]}`;
}

/** Story points in the canonical format, `-` when empty. */
export function formatSp(value: number | null | undefined): string {
  return value === null || value === undefined ? '-' : String(value);
}

/** `2026-11-28` of a forge timestamp, in local time. `-` when there is none. */
export function formatDate(timestamp: string | null): string {
  if (timestamp === null) return '-';
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return timestamp;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** `2026-11-28 14:05` of a forge timestamp, in local time. */
export function formatDateTime(timestamp: string): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return timestamp;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${formatDate(timestamp)} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Title of a KanbAI-generated comment, as its header writes it (without `KanbAI · `). */
export function recordTitle(record: CommentRecord): string {
  switch (record.kind) {
    case 'start':
      return `${sprintTitle(record.sprint, record.team)} · start`;
    case 'added':
      return `${sprintTitle(record.sprint, record.team)} · added`;
    case 'removed':
      return `${sprintTitle(record.sprint, record.team)} · removed`;
    case 'closing':
      return `${sprintTitle(record.sprint, record.team)} · closing`;
    case 'corrupted':
      return `${sprintTitle(record.sprint, record.team)} · unreadable record`;
    case 'blocked':
      return 'Blocked';
    case 'unblocked':
      return 'Unblocked';
    case 'abandoned':
      return 'Abandoned';
    case 'estimate-carried-over':
      return 'Estimate carried over';
  }
}

/** The values a compact card shows for a generated comment, as `label: value` pairs. */
export function recordFacts(record: CommentRecord): { label: string; value: string }[] {
  switch (record.kind) {
    case 'start':
      return [
        { label: 'Status at start', value: STATUS_LABELS[record.statusAtStart] },
        { label: 'Estimated SP', value: formatSp(record.estimatedSp) },
        { label: 'Planned SP', value: formatSp(record.plannedSp) },
      ];
    case 'added':
      return [
        { label: 'Status at entry', value: STATUS_LABELS[record.statusAtEntry] },
        { label: 'Estimated SP', value: formatSp(record.estimatedSp) },
      ];
    case 'removed':
      return [{ label: 'Status at removal', value: STATUS_LABELS[record.statusAtRemoval] }];
    case 'closing':
      return [
        { label: 'Status at start', value: STATUS_LABELS[record.statusAtStart] },
        { label: 'Status at end', value: STATUS_LABELS[record.statusAtEnd] },
        { label: 'Estimated SP at start', value: formatSp(record.estimatedSpAtStart) },
        { label: 'Planned SP', value: formatSp(record.plannedSp) },
        { label: 'Done SP', value: formatSp(record.doneSp) },
        { label: 'Remaining SP', value: formatSp(record.remainingSp) },
        { label: 'Revised total', value: formatSp(record.revisedTotal) },
      ];
    default:
      return [];
  }
}

/** Free text of a generated comment: a reason, a closing comment, an explanation. */
export function recordText(record: CommentRecord): string | null {
  switch (record.kind) {
    case 'closing':
      return record.comment;
    case 'blocked':
    case 'abandoned':
      return record.reason;
    case 'estimate-carried-over':
      return `${sprintTitle(record.sprint, record.team)} closed with ${formatSp(record.estimate)} remaining story points: the estimate is now ${formatSp(record.estimate)} (was ${formatSp(record.previous)}).`;
    case 'corrupted':
      return 'KanbAI cannot read the table of this sprint comment. Check it on the forge.';
    default:
      return null;
  }
}
