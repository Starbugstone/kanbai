import { z } from 'zod';
import type { TaskDetails, TaskSummary } from './protocol.js';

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
const errorSchema = z.object({ error: z.object({ code: z.string(), message: z.string() }) });

export class KanbaiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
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
}

export interface KanbaiClientOptions {
  readonly baseUrl: string;
  readonly fetch?: typeof fetch;
}

export function createKanbaiClient(options: KanbaiClientOptions): KanbaiClient {
  const baseUrl = options.baseUrl.replace(/\/+$/, '');
  const fetchFn = options.fetch ?? fetch;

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
        ? new KanbaiError(response.status, error.data.error.code, error.data.error.message)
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

  function write(method: 'PUT' | 'PATCH', path: string, body: unknown): Promise<unknown> {
    return call(path, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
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
        await write('PUT', taskPath(task, '/story-points'), { storyPoints: points }),
      );
      return toSummary(body.task);
    },
    async editContent(task, edit) {
      await write('PATCH', taskPath(task), {
        ...(edit.title === undefined ? {} : { title: edit.title }),
        ...(edit.description === undefined ? {} : { description: edit.description }),
        ...(edit.definitionOfDone === undefined ? {} : { definitionOfDone: edit.definitionOfDone }),
        base: edit.base,
      });
    },
    async setType(task, type) {
      await write('PUT', taskPath(task, '/type'), { type });
    },
    async setPriority(task, priority) {
      await write('PUT', taskPath(task, '/priority'), { priority });
    },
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
