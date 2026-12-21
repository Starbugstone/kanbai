import {
  ForgeError,
  type ForgeStatusEvent,
  type IssueSnapshot,
  type NativeStatus,
  type NativeStatusCategory,
} from '@kanbai/core';
import { compactQuery } from '../graphql-cost.js';
import { createTimedReads } from '../timed-reads.js';
import { byCreation } from '../forge-http.js';
import { project } from './convert.js';
import type { GitLabHttp } from './http.js';
import {
  GITLAB_BUNDLE_PAGES,
  GITLAB_ISSUE_STATUSES_QUERY,
  GITLAB_NATIVE_STATUSES_QUERY,
  GITLAB_SET_STATUS_MUTATION,
  GITLAB_STATUS_SUPPORT_QUERY,
} from './queries.js';
import {
  glGqlIssueStatusesSchema,
  glGqlNativeStatusesSchema,
  glGqlSetStatusSchema,
  glGqlStatusSupportSchema,
  type GitLabGqlStatus,
  type GitLabIssue,
} from './schemas.js';

/*
 * GitLab native work item statuses (GitLab 18.4 or later): whether the host has them, the statuses
 * of a project and of issues, the status events of an issue, and the write of a status.
 */

/** How long the statuses of a project are kept: a group rarely changes them. */
const NATIVE_STATUSES_TTL_MS = 60_000;

/** A GitLab system note that records a status set (`set status to **In progress**`). */
const STATUS_NOTE = /^set status to \*\*(.+)\*\*$/;

const GITLAB_STATUS_CATEGORIES: Readonly<Record<string, NativeStatusCategory>> = {
  triage: 'triage',
  to_do: 'to-do',
  in_progress: 'in-progress',
  done: 'done',
  canceled: 'canceled',
};

/** The KanbAI category of a GitLab status category, null for one KanbAI does not know. */
function categoryOf(category: string | null | undefined): NativeStatusCategory | null {
  const key = (category ?? '').toLowerCase();
  return Object.hasOwn(GITLAB_STATUS_CATEGORIES, key)
    ? (GITLAB_STATUS_CATEGORIES[key] ?? null)
    : null;
}

/** A GitLab status as KanbAI reads it: an unknown category says nothing. */
export function nativeStatusOf(status: GitLabGqlStatus): NativeStatus {
  return {
    id: status.id,
    name: status.name,
    category: categoryOf(status.category),
  };
}

/**
 * The status events of an issue, from its system notes: the category is that of the project's
 * status with that name now (case ignored), null when it has none any more.
 */
export function statusEventsOf<
  N extends {
    readonly system: boolean;
    readonly body: string;
    readonly author: { username: string };
  },
>(
  notes: readonly N[],
  createdAt: (note: N) => string,
  statuses: readonly NativeStatus[] | null,
): ForgeStatusEvent[] {
  return notes
    .flatMap((note): ForgeStatusEvent[] => {
      if (!note.system) return [];
      const name = STATUS_NOTE.exec(note.body.trim())?.[1];
      if (name === undefined) return [];
      const wanted = name.toLowerCase();
      const status = statuses?.find((candidate) => candidate.name.toLowerCase() === wanted);
      return [
        {
          status: name,
          category: status?.category ?? null,
          actor: note.author.username,
          createdAt: createdAt(note),
        },
      ];
    })
    .sort(byCreation);
}

/**
 * `issue` with its status among `statuses` (null when it has none), unchanged on a host without
 * native statuses (`statuses` undefined).
 */
export const withStatusFrom = (
  issue: IssueSnapshot,
  statuses: ReadonlyMap<number, NativeStatus | null> | undefined,
): IssueSnapshot =>
  statuses === undefined ? issue : { ...issue, status: statuses.get(issue.number) ?? null };

export interface NativeStatusesOptions {
  readonly host: string;
  readonly http: GitLabHttp;
  /** Whether the host has native statuses, when the caller knows it: then never asked. */
  readonly nativeStatuses: boolean | undefined;
}

/** The native statuses of one GitLab client: see `createNativeStatuses`. */
export interface NativeStatuses {
  /** Whether the host has native statuses (GitLab 18.4 or later), asked once per client. */
  readonly statusSupported: () => Promise<boolean>;
  /**
   * The native status of the issues `numbers` (null for one without), read over GraphQL.
   * Undefined on a host without native statuses.
   */
  readonly readIssueStatuses: (
    path: string,
    numbers: readonly number[],
  ) => Promise<Map<number, NativeStatus | null> | undefined>;
  /** Issues read over REST with their native status, on a host that has them. */
  readonly withStatuses: (path: string, issues: IssueSnapshot[]) => Promise<IssueSnapshot[]>;
  /** The native statuses of a project: see `ForgeClient.listNativeStatuses`. */
  readonly readNativeStatuses: (path: string) => Promise<NativeStatus[] | null>;
  /** One issue read over REST with its native status, on a host that has them. */
  readonly withIssueStatus: (path: string, issue: IssueSnapshot) => Promise<IssueSnapshot>;
  /** Sets a native status on an issue, and gives the issue as the status left it. */
  readonly setStatus: (
    path: string,
    raw: GitLabIssue,
    statusId: string,
  ) => Promise<Pick<IssueSnapshot, 'state' | 'updatedAt' | 'status'>>;
}

/**
 * The native statuses of one GitLab client, with what it keeps of them: the host's answer and the
 * statuses of each project.
 */
export function createNativeStatuses(options: NativeStatusesOptions): NativeStatuses {
  const { host, http } = options;

  /*
   * Native statuses. Whether the host has them is asked once per client (a host does not lose
   * them); the statuses of a project are kept `NATIVE_STATUSES_TTL_MS`.
   */
  const statusSupport = createTimedReads<boolean>(Infinity);
  const known = options.nativeStatuses;
  /**
   * Whether the host has native statuses: GitLab 18.4 or later, whatever the tier. Only an answer
   * is kept: a GitLab that does not know the field has none. Any other failure (HTTP, another
   * GraphQL error, an answer without the field) says nothing about the host: it fails the read
   * that asked, as a forge error, rather than read In progress tasks without their status, and the
   * next read asks again.
   */
  const statusSupported = (): Promise<boolean> =>
    known !== undefined
      ? Promise.resolve(known)
      : statusSupport.read(host, () =>
          http
            .graphqlAnswer(compactQuery(GITLAB_STATUS_SUPPORT_QUERY), {})
            .then(({ data, errors }) => {
              if (errors.some((error) => error.extensions?.code === 'undefinedField')) return false;
              if (errors.length > 0) throw http.refused(errors);
              if (!glGqlStatusSupportSchema.safeParse(data).success) {
                throw new ForgeError(
                  `GitLab at ${host} gave no answer to whether it has native statuses.`,
                  http.context(200),
                );
              }
              return true;
            }),
        );
  /** The host's answer when it came, so that status queries start before it when it has not. */
  const knownStatusSupport = (): boolean | undefined => known ?? statusSupport.answer(host)?.value;
  /** A query started before the answers that make it useless is then ignored. */
  const ignore = (): undefined => undefined;
  const nativeStatuses = createTimedReads<NativeStatus[] | null>(NATIVE_STATUSES_TTL_MS);

  /**
   * The native status of the issues `numbers` (null for one without), read over GraphQL.
   * Undefined on a host without native statuses.
   */
  async function readIssueStatuses(
    path: string,
    numbers: readonly number[],
  ): Promise<Map<number, NativeStatus | null> | undefined> {
    if (knownStatusSupport() === false) return undefined;
    // The host's answer, the project's statuses and the issues' statuses are asked at the same
    // time: a command starts with a new client, which knows none of them yet.
    const catalog = readNativeStatuses(path);
    catalog.catch(ignore);
    const early =
      numbers.length > 0 && nativeStatuses.answer(path.toLowerCase())?.value !== null
        ? queryIssueStatuses(path, numbers)
        : undefined;
    early?.catch(ignore);
    if (!(await statusSupported())) return undefined;
    // A project without statuses (GitLab Free): its issues have none.
    if (numbers.length === 0 || (await catalog) === null) return new Map();
    return early ?? queryIssueStatuses(path, numbers);
  }

  async function queryIssueStatuses(
    path: string,
    numbers: readonly number[],
  ): Promise<Map<number, NativeStatus | null>> {
    const statuses = new Map<number, NativeStatus | null>();
    for (let start = 0; start < numbers.length; start += GITLAB_BUNDLE_PAGES.list) {
      const iids = numbers.slice(start, start + GITLAB_BUNDLE_PAGES.list).map(String);
      const { data, errors } = await http.graphqlAnswer(compactQuery(GITLAB_ISSUE_STATUSES_QUERY), {
        fullPath: path,
        iids,
      });
      if (errors.length > 0) throw http.refused(errors);
      const found = http.parseGraphql(data, glGqlIssueStatusesSchema, path).project;
      if (found === null) throw http.notFound(`Not found on GitLab at ${host}: ${project(path)}.`);
      for (const node of found.issues.nodes) {
        statuses.set(Number(node.iid), node.status ? nativeStatusOf(node.status) : null);
      }
    }
    return statuses;
  }

  /**
   * Issues read over REST, which gives no native status, with their status read over GraphQL, on
   * a host that has them. Unchanged elsewhere.
   */
  async function withStatuses(path: string, issues: IssueSnapshot[]): Promise<IssueSnapshot[]> {
    if (issues.length === 0) return issues;
    const statuses = await readIssueStatuses(
      path,
      issues.map((issue) => issue.number),
    );
    return issues.map((issue) => withStatusFrom(issue, statuses));
  }

  /** The native statuses of a project: see `ForgeClient.listNativeStatuses`. */
  function readNativeStatuses(path: string): Promise<NativeStatus[] | null> {
    const key = path.toLowerCase();
    const read = nativeStatuses.read(key, async () => {
      if (knownStatusSupport() === false) return null;
      const ask = () =>
        http.graphqlAnswer(compactQuery(GITLAB_NATIVE_STATUSES_QUERY), { fullPath: path });
      // Asked with the host's answer when it is not known yet, not after it.
      const early = knownStatusSupport() === undefined ? ask() : undefined;
      early?.catch(ignore);
      if (!(await statusSupported())) return null;
      const { data, errors } = await (early ?? ask());
      if (errors.length > 0) throw http.refused(errors);
      const found = http.parseGraphql(data, glGqlNativeStatusesSchema, path).project;
      if (found === null) throw http.notFound(`Not found on GitLab at ${host}: ${project(path)}.`);
      // GitLab Free has no status widget, or one without statuses.
      const allowed = (found.workItemTypes?.nodes ?? [])
        .flatMap((type) => type.widgetDefinitions ?? [])
        .find((widget) => widget.type === 'STATUS')?.allowedStatuses;
      return allowed === undefined || allowed === null || allowed.length === 0
        ? null
        : allowed.map(nativeStatusOf);
    });
    // A copy: a caller that changes what it got does not change the kept statuses.
    return read.then((statuses) => statuses?.map((status) => ({ ...status })) ?? null);
  }

  async function withIssueStatus(path: string, issue: IssueSnapshot): Promise<IssueSnapshot> {
    const [read] = await withStatuses(path, [issue]);
    return read ?? issue;
  }

  /**
   * Sets the native status `statusId` on the work item of `raw` (the issue's global id), and gives
   * the issue as the status left it: the status may close or reopen it.
   */
  async function setStatus(
    path: string,
    raw: GitLabIssue,
    statusId: string,
  ): Promise<Pick<IssueSnapshot, 'state' | 'updatedAt' | 'status'>> {
    if (raw.id === undefined) {
      throw new ForgeError(
        `GitLab at ${host} did not give the id of issue ${String(raw.iid)} of ${path}.`,
        http.context(200),
      );
    }
    const { data, errors } = await http.graphqlAnswer(compactQuery(GITLAB_SET_STATUS_MUTATION), {
      id: `gid://gitlab/WorkItem/${String(raw.id)}`,
      status: statusId,
    });
    if (errors.length > 0) throw http.refused(errors);
    const result = http.parseGraphql(data, glGqlSetStatusSchema, path).workItemUpdate;
    if (result === null || result.errors.length > 0 || result.workItem === null) {
      const reason =
        result === null || result.errors.length === 0 ? 'no answer' : result.errors.join('; ');
      throw new ForgeError(
        `GitLab at ${host} did not set the status of issue ${String(raw.iid)} of ${path}: ${reason}.`,
        http.context(200),
      );
    }
    const { workItem } = result;
    const status = workItem.widgets.find((widget) => widget.status !== undefined)?.status;
    // The caller removes `status:in-progress` once the status is set: only GitLab's word that it
    // is lets it do so.
    if (status === undefined || status === null || status.id !== statusId) {
      throw new ForgeError(
        `GitLab at ${host} did not confirm the status of issue ${String(raw.iid)} of ${path}.`,
        http.context(200),
      );
    }
    return {
      state: workItem.state === 'CLOSED' ? 'closed' : 'open',
      updatedAt: workItem.updatedAt,
      status: nativeStatusOf(status),
    };
  }

  return {
    statusSupported,
    readIssueStatuses,
    withStatuses,
    readNativeStatuses,
    withIssueStatus,
    setStatus,
  };
}
