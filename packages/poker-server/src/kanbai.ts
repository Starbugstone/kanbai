import { sprintTitle } from '@kanbai/sprint-planning';
import { z } from 'zod';
import type {
  SprintBoard,
  SprintPreview,
  SprintRow,
  SprintStarted,
  SprintTask,
  SprintTaskRef,
  TaskDetails,
  TaskSummary,
} from './protocol.js';

const taskSchema = z.object({
  ref: z.string(),
  repo: z.object({ host: z.string(), path: z.string() }),
  number: z.number().int().positive(),
  title: z.string(),
  url: z.url({ protocol: /^https?$/ }),
  type: z.string().nullable(),
  priority: z.string(),
  estimate: z.number().nullable(),
  missingStoryPoints: z.boolean(),
});

const taskDetailSchema = taskSchema.extend({
  status: z.string(),
  assignee: z.object({ login: z.string(), name: z.string().nullable() }).nullable(),
  description: z.string(),
  definitionOfDone: z.object({ text: z.string().nullable() }),
  uploadsUrl: z.string().nullable(),
});

const backlogSchema = z.object({ items: z.array(taskSchema) });
const taskBodySchema = z.object({ task: taskSchema });
const taskDetailBodySchema = z.object({ task: taskDetailSchema, types: z.array(z.string()) });
const messageSchema = z.object({ code: z.string(), message: z.string() });
const sprintRowSchema = taskSchema.extend({
  status: z.string(),
  ready: z.boolean(),
  readyReasons: z.array(messageSchema),
  milestone: z.string().nullable(),
  otherSprint: z.string().nullable().default(null),
  nextSprint: z.boolean(),
});
const sprintBacklogSchema = z.object({ items: z.array(sprintRowSchema) });
const activeSprintSchema = z.object({
  sprint: z.object({ number: z.number(), name: z.string() }).nullable(),
  tasks: z.array(sprintRowSchema.extend({ planned: z.boolean() })),
});
const sprintsSchema = z.object({
  sprints: z.array(z.object({ number: z.number() })),
  activeSprint: z.number().nullable(),
});
const teamSchema = z.object({ team: z.string().nullable() });
const capacitySchema = z.object({
  sprints: z.array(z.object({ sprint: z.number(), plannedDoneSp: z.number() })),
});
const sprintPreviewSchema = z.object({
  sprint: z.number(),
  totalPlannedSp: z.number(),
  selections: z.array(
    z.object({
      violations: z.array(messageSchema),
    }),
  ),
  warnings: z.array(messageSchema),
  errors: z.array(messageSchema),
  canStart: z.boolean(),
});
const sprintStartedSchema = z.object({ sprint: z.number(), totalPlannedSp: z.number() });
const errorSchema = z.object({
  error: z.object({ code: z.string(), message: z.string(), details: z.unknown() }),
});

export class KanbaiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details: unknown = undefined,
  ) {
    super(message);
  }
}

/** A content edit, with the content it started from so KanbAI refuses it over a newer change. */
export interface ContentEdit {
  readonly title?: string | undefined;
  readonly description?: string | undefined;
  /** One criterion per entry; `- [x] text` keeps it ticked. */
  readonly definitionOfDone?: readonly string[] | undefined;
  readonly base: {
    readonly title: string;
    readonly description: string;
    readonly definitionOfDone: string | null;
  };
}

export interface KanbaiClient {
  /** The open tasks of KanbAI's backlog, in backlog order. */
  listTasks(): Promise<TaskSummary[]>;
  /** `fresh` reads the issue from the forge again, past KanbAI's read cache. */
  getTaskDetails(task: TaskSummary, options?: { fresh?: boolean }): Promise<TaskDetails>;
  /** Writes the estimate (the `sp:*` label) and returns the task as KanbAI reads it back. */
  setStoryPoints(task: TaskSummary, points: number): Promise<TaskSummary>;
  editContent(task: TaskSummary, edit: ContentEdit): Promise<void>;
  setType(task: TaskSummary, type: string): Promise<void>;
  setPriority(task: TaskSummary, priority: string): Promise<void>;
  sprintBoard(): Promise<Omit<SprintBoard, 'interrupted'>>;
  activeSprintNumber(): Promise<number | null>;
  /** `resume` checks the finishing of an interrupted start of that sprint. */
  previewSprint(tasks: readonly SprintTask[], resume?: number): Promise<SprintPreview>;
  /**
   * Starts the next sprint, or with `resume` finishes an interrupted start of that sprint.
   * `confirmations` are the codes of the preview warnings accepted.
   */
  startSprint(
    tasks: readonly SprintTask[],
    confirmations: readonly string[],
    resume?: number,
  ): Promise<SprintStarted>;
  /** Adds the task to the active sprint, Not planned unless it was taken out of it before. */
  addToActiveSprint(task: SprintTaskRef): Promise<void>;
  removeFromActiveSprint(task: SprintTaskRef): Promise<void>;
}

export interface KanbaiClientOptions {
  readonly baseUrl: string;
  readonly fetch?: typeof fetch;
  /** How long an estimate write may take: the room refuses other decisions meanwhile. */
  readonly estimateTimeoutMs?: number;
}

export function createKanbaiClient(options: KanbaiClientOptions): KanbaiClient {
  const baseUrl = options.baseUrl.replace(/\/+$/, '');
  const fetchFn = options.fetch ?? fetch;
  const estimateTimeoutMs = options.estimateTimeoutMs ?? 30_000;

  async function call(path: string, init: RequestInit = {}): Promise<unknown> {
    let response: Response;
    try {
      response = await fetchFn(`${baseUrl}${path}`, {
        ...(init.method === undefined ? { signal: AbortSignal.timeout(30_000) } : {}),
        ...init,
        headers: { accept: 'application/json', origin: baseUrl, ...init.headers },
      });
    } catch {
      throw new KanbaiError(502, 'kanbai-unreachable', `KanbAI does not answer on ${baseUrl}.`);
    }
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const error = errorSchema.safeParse(body);
      throw error.success
        ? new KanbaiError(
            response.status,
            error.data.error.code,
            error.data.error.message,
            error.data.error.details,
          )
        : new KanbaiError(
            response.status,
            'kanbai-error',
            `KanbAI answered ${String(response.status)}.`,
          );
    }
    return body;
  }

  function taskPath(task: TaskSummary, action = ''): string {
    const repoPath = task.path.split('/').map(encodeURIComponent).join('/');
    return `/api/tasks/${encodeURIComponent(task.host)}/${repoPath}/${String(task.number)}${action}`;
  }

  function write(
    method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    body: unknown,
    signal?: AbortSignal,
  ): Promise<unknown> {
    return call(path, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      ...(signal === undefined ? {} : { signal }),
    });
  }

  return {
    async listTasks() {
      const body = backlogSchema.parse(await call('/api/backlog'));
      return body.items.map(toSummary);
    },
    async getTaskDetails(task, options = {}) {
      if (options.fresh === true) await call(taskPath(task, '/refresh'), { method: 'POST' });
      const body = taskDetailBodySchema.parse(await call(taskPath(task, '?includeTypes=true')));
      return {
        ...toSummary(body.task),
        status: body.task.status,
        assignee: body.task.assignee,
        description: body.task.description,
        definitionOfDone: body.task.definitionOfDone.text,
        uploadsUrl: body.task.uploadsUrl,
        types: body.types,
      };
    },
    async setStoryPoints(task, points) {
      const body = taskBodySchema.parse(
        await write(
          'PUT',
          taskPath(task, '/story-points'),
          { storyPoints: points },
          AbortSignal.timeout(estimateTimeoutMs),
        ),
      );
      return toSummary(body.task);
    },
    async editContent(task, edit) {
      await write('PATCH', taskPath(task), edit);
    },
    async setType(task, type) {
      await write('PUT', taskPath(task, '/type'), { type });
    },
    async setPriority(task, priority) {
      await write('PUT', taskPath(task, '/priority'), { priority });
    },
    async sprintBoard() {
      const [active, backlog, sprints, team, capacity] = await Promise.all([
        call('/api/sprints/active').then((body) => activeSprintSchema.parse(body)),
        call('/api/backlog').then((body) => sprintBacklogSchema.parse(body)),
        call('/api/sprints').then((body) => sprintsSchema.parse(body)),
        call('/api/team').then((body) => teamSchema.parse(body)),
        call('/api/capacity').then((body) => capacitySchema.parse(body)),
      ]);
      const members = active.tasks.map((task) => toSprintRow(task, task.planned));
      const inSprint = new Set(members.map((task) => task.ref));
      const next = (sprints.sprints[0]?.number ?? 0) + 1;
      return {
        active: active.sprint,
        next: { number: next, name: sprintTitle(next, team.team) },
        members,
        candidates: backlog.items
          .filter((task) => task.estimate !== null && !inSprint.has(task.ref))
          .map((task) => toSprintRow(task, null)),
        capacity: capacity.sprints,
      };
    },
    async activeSprintNumber() {
      return sprintsSchema.parse(await call('/api/sprints')).activeSprint;
    },
    async previewSprint(tasks, resume) {
      const body = sprintPreviewSchema.parse(
        await write('POST', '/api/sprints/preview', { selections: tasks.map(selection), resume }),
      );
      return {
        sprint: body.sprint,
        totalPlannedSp: body.totalPlannedSp,
        // KanbAI answers each selection at the index it was sent at.
        problems: body.selections.flatMap(({ violations }, index) => {
          const ref = tasks[index]?.ref;
          return ref === undefined || violations.length === 0
            ? []
            : [{ ref, messages: violations.map((violation) => violation.message) }];
        }),
        warnings: body.warnings,
        errors: body.errors,
        canStart: body.canStart,
      };
    },
    async startSprint(tasks, confirmations, resume) {
      return sprintStartedSchema.parse(
        await write('POST', '/api/sprints', {
          selections: tasks.map(selection),
          confirmations,
          resume,
        }),
      );
    },
    async addToActiveSprint(task) {
      await write('POST', '/api/sprints/active/tasks', taskRefBody(task));
    },
    async removeFromActiveSprint(task) {
      await write('DELETE', '/api/sprints/active/tasks', taskRefBody(task));
    },
  };
}

function taskRefBody(task: SprintTaskRef) {
  return { repo: { host: task.host, path: task.path }, number: task.number };
}

function selection(task: SprintTask) {
  return { ...taskRefBody(task), plannedSp: task.plannedSp };
}

function toSprintRow(task: z.infer<typeof sprintRowSchema>, planned: boolean | null): SprintRow {
  return {
    ...toSummary(task),
    status: task.status,
    ready: task.ready,
    readyReasons: task.readyReasons,
    otherSprint: task.otherSprint,
    nextSprint: task.nextSprint,
    planned,
  };
}

function toSummary(task: z.infer<typeof taskSchema>): TaskSummary {
  return {
    ref: task.ref,
    host: task.repo.host,
    path: task.repo.path,
    number: task.number,
    title: task.title,
    url: task.url,
    type: task.type,
    priority: task.priority,
    estimate: task.estimate,
    missingStoryPoints: task.missingStoryPoints,
  };
}
