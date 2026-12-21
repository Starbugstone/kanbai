import {
  activeSprintNumber,
  sprintMilestoneTitle,
  type ForgeClient,
  type ForgeLabel,
  type ForgeMilestone,
  type IssueSnapshot,
  type IssueWithComments,
  type RepoBacklogBundle,
  type RepoBatchItem,
  type RepoSprintBoardBundle,
  type TaskDetailBundle,
} from '@kanbai/core';
import { z } from 'zod';
import {
  gqlIssueComplete,
  graphqlPages,
  runAliasedBatch,
  type BatchShape,
} from '../graphql-batch.js';
import { compactQuery, gitlabComplexity } from '../graphql-cost.js';
import {
  gqlComments,
  gqlMilestoneOf,
  gqlRules,
  labelOf,
  parseGidNumber,
  project,
  uploadsUrl,
} from './convert.js';
import type { GitLabHttp } from './http.js';
import { nativeStatusOf, statusEventsOf, type NativeStatuses } from './native-status.js';
import {
  GITLAB_BATCH_PROJECTS,
  GITLAB_BATCH_SHAPES,
  GITLAB_BATCH_SHAPES_WITH_STATUS,
  GITLAB_COMPLEXITY_BUDGET,
  GITLAB_OPEN_ISSUES_PAGE_QUERY,
  GITLAB_OPEN_ISSUES_PAGE_QUERY_WITH_STATUS,
  GITLAB_TASK_BUNDLE_QUERY,
  GITLAB_TASK_BUNDLE_QUERY_WITH_STATUS,
  gitlabBatchQuery,
} from './queries.js';
import {
  glGqlBacklogProjectSchema,
  glGqlMilestonesProjectSchema,
  glGqlOpenIssuesPageSchema,
  glGqlRulesProjectSchema,
  glGqlSprintBoardProjectSchema,
  glGqlSprintIssuesProjectSchema,
  glGqlTaskProjectSchema,
  type GitLabGqlIssue,
  type GitLabGqlProject,
} from './schemas.js';

/** What the bundle reads take from the client that serves them. */
export interface GitLabBundleContext {
  readonly host: string;
  readonly http: GitLabHttp;
  /** The client, whose own reads take what did not fit in a bundle. */
  readonly client: ForgeClient;
  /** The client's native statuses: whether the host has them, and those of a project. */
  readonly statuses: NativeStatuses;
}

/** The screen bundles: the reads that take in one GraphQL query what REST reads in many. */
export type GitLabBundleReads = Required<
  Pick<
    ForgeClient,
    | 'readTaskBundle'
    | 'readMultiRepoBacklog'
    | 'readMultiRepoSprintBoard'
    | 'readMultiRepoMilestoneIssues'
    | 'listMultiRepoMilestones'
    | 'readMultiRepoRules'
  >
>;

const shapesFor = (hasStatuses: boolean) =>
  hasStatuses ? GITLAB_BATCH_SHAPES_WITH_STATUS : GITLAB_BATCH_SHAPES;

/**
 * The screen bundles of the GitLab client (`readTaskBundle` and the reads of several projects in
 * one query): GraphQL, with the client's REST reads for what a bundle could not hold or GraphQL
 * does not give (resource events, merge request links).
 */
export function createGitLabBundles(context: GitLabBundleContext): GitLabBundleReads {
  const { host, http, client, statuses } = context;
  const { statusSupported, readNativeStatuses } = statuses;

  /**
   * An avatar URL as REST gives it. GraphQL gives the avatar a user uploaded as a path of the
   * GitLab host (`/uploads/-/system/user/avatar/…`), which a browser would ask KanbAI for.
   */
  const absoluteAvatarUrl = (url: string): string =>
    url.startsWith('/') && !url.startsWith('//') ? `https://${host}${url}` : url;

  /** An issue of a bundle, as `snapshot` gives it from REST. */
  function gqlSnapshot(projectNumber: number, issue: GitLabGqlIssue): IssueSnapshot {
    return {
      number: Number(issue.iid),
      title: issue.title,
      body: issue.description ?? '',
      state: issue.state === 'opened' ? 'open' : 'closed',
      labels: issue.labels.nodes.map((label) => label.title),
      assignees: issue.assignees.nodes.map((user) => ({
        login: user.username,
        name: user.name ?? null,
        avatarUrl: absoluteAvatarUrl(user.avatarUrl ?? ''),
      })),
      authorLogin: issue.author.username,
      createdAt: issue.createdAt,
      updatedAt: issue.updatedAt,
      // As over REST, the milestone of a parent group keeps its title: the issue is in it.
      milestone: issue.milestone?.title ?? null,
      webUrl: issue.webUrl,
      uploadsUrl: uploadsUrl(host, projectNumber),
      // Asked only from a host with native statuses, which answers null without one.
      ...(issue.status === undefined
        ? {}
        : { status: issue.status === null ? null : nativeStatusOf(issue.status) }),
    };
  }

  /** The labels of a bundle, over REST when they did not fit; undefined when not asked. */
  async function gqlLabels(project: GitLabGqlProject): Promise<ForgeLabel[] | undefined> {
    if (project.labels === undefined) return undefined;
    if (project.labels.pageInfo.hasNextPage) return client.listLabels(project.fullPath);
    return project.labels.nodes.map((label) => labelOf({ ...label, name: label.title }));
  }

  /** The milestones of a bundle, over REST when they did not fit. */
  async function gqlMilestones(
    path: string,
    milestones: GitLabGqlProject['milestones'],
  ): Promise<ForgeMilestone[]> {
    if (milestones === undefined || milestones.pageInfo.hasNextPage)
      return client.listMilestones(path);
    return milestones.nodes.map(gqlMilestoneOf);
  }

  /**
   * The issues of the milestone `title` in each project, with their comments: null for a project
   * where they go on past the page or one of them has more labels or assignees than the query
   * reads (read over REST by the caller).
   */
  async function milestoneIssues(
    paths: readonly string[],
    title: string,
  ): Promise<Map<string, RepoBatchItem<readonly IssueWithComments[] | null>>> {
    return runProjectBatch(
      shapesFor(await statusSupported()).sprintIssues,
      paths,
      {},
      glGqlSprintIssuesProjectSchema,
      (_path, found) => {
        if (found.issues.pageInfo.hasNextPage) return Promise.resolve(null);
        // GitLab filters by title: a parent group's milestone of that title is not this one.
        const own = found.issues.nodes.filter((issue) => issue.milestone?.groupMilestone !== true);
        if (!own.every(gqlIssueComplete)) return Promise.resolve(null);
        const projectNumber = parseGidNumber(found.id);
        return Promise.resolve(
          own.map((issue) => {
            const snapshot = gqlSnapshot(projectNumber, issue);
            return {
              issue: snapshot,
              // Comments that did not fit are read by the caller, with its limit on reads.
              comments: issue.notes.pageInfo.hasNextPage
                ? null
                : gqlComments(snapshot.number, issue.notes.nodes),
            };
          }),
        );
      },
      { unitVariables: (i) => ({ [`t${i}`]: title }) },
    );
  }

  /**
   * The open issues of a backlog bundle: those it read, then the next pages by cursor. When one of
   * them has more labels or assignees than the bundle reads, or a page gives no cursor to go on
   * with, the list is read over REST.
   */
  async function backlogIssues(
    path: string,
    projectNumber: number,
    first: z.output<typeof glGqlBacklogProjectSchema>['openIssues'],
    withStatus: boolean,
  ): Promise<IssueSnapshot[]> {
    const { nodes: issues, complete } = await graphqlPages(async (cursor) => {
      const { data, errors } = await http.graphqlAnswer(
        compactQuery(
          withStatus ? GITLAB_OPEN_ISSUES_PAGE_QUERY_WITH_STATUS : GITLAB_OPEN_ISSUES_PAGE_QUERY,
        ),
        { fullPath: path, cursor },
      );
      if (errors.length > 0) throw http.refused(errors);
      const next = http.parseGraphql(data, glGqlOpenIssuesPageSchema, path).project;
      if (next === null) throw http.notFound(`Not found on GitLab at ${host}: ${project(path)}.`);
      return next.issues;
    }, first);
    if (!complete || !issues.every(gqlIssueComplete)) return client.listOpenIssues(path);
    return issues.map((issue) => gqlSnapshot(projectNumber, issue));
  }

  /**
   * Reads `shape` for every project of `paths` with `runAliasedBatch`: at most `GITLAB_BATCH_PROJECTS`
   * projects and `GITLAB_COMPLEXITY_BUDGET` per query. A project fails alone when GitLab answers an
   * error at its alias, when it is null (missing, or renamed: GraphQL does not follow the redirect)
   * or invalid, or when a list that did not fit fails over REST. `unitVariables` gives the variables
   * of the project at index `i` besides `$p<i>`.
   */
  function runProjectBatch<TRaw, TOut>(
    shape: BatchShape,
    paths: readonly string[],
    sharedVariables: Record<string, unknown>,
    schema: z.ZodType<TRaw>,
    hydrate: (path: string, raw: TRaw) => Promise<TOut>,
    {
      settled,
      unitVariables,
    }: {
      settled?: (path: string, item: RepoBatchItem<TOut>) => void;
      unitVariables?: (i: string) => Readonly<Record<string, unknown>>;
    } = {},
  ): Promise<Map<string, RepoBatchItem<TOut>>> {
    const unitCost = gitlabComplexity(gitlabBatchQuery(shape, 1), sharedVariables);
    return runAliasedBatch<string, TOut>({
      units: paths,
      keyOf: (path) => path,
      maxUnits: GITLAB_BATCH_PROJECTS,
      costOf: () => unitCost,
      budget: GITLAB_COMPLEXITY_BUDGET,
      send: (units) => {
        const variables: Record<string, unknown> = { ...sharedVariables };
        units.forEach((path, index) => {
          const i = String(index);
          Object.assign(variables, { [`p${i}`]: path, ...unitVariables?.(i) });
        });
        return http.graphqlAnswer(compactQuery(gitlabBatchQuery(shape, units.length)), variables);
      },
      read: async (path, raw, errors) => {
        if (errors.length > 0) throw http.refused(errors);
        if (raw === null) throw http.notFound(`Not found on GitLab at ${host}: ${project(path)}.`);
        return hydrate(path, http.parseGraphql(raw, schema, path));
      },
      refused: (errors) => http.refused(errors),
      settled: (path, item) => settled?.(path, item),
    });
  }

  return {
    async readTaskBundle(path, number, options): Promise<TaskDetailBundle> {
      // Resource events and merge request links are REST only: read at the same time, without
      // waiting for the host's answer on native statuses.
      const events = Promise.all([
        client.listLabelEvents(path, number),
        client.listStateEvents(path, number),
        client.getLinkedChangeRequests(path, number),
      ]);
      // Unused when the issue is missing (a merge request number): their 404 is then nobody's.
      events.catch(() => undefined);
      const hasStatuses = await statusSupported();
      const query = hasStatuses ? GITLAB_TASK_BUNDLE_QUERY_WITH_STATUS : GITLAB_TASK_BUNDLE_QUERY;
      const answer = http.graphqlAnswer(compactQuery(query), {
        fullPath: path,
        iid: String(number),
        rulesPaths: [options.rulesFile],
        includeLabels: options.includeLabels,
      });
      const { data, errors } = await answer;
      if (errors.length > 0) throw http.refused(errors);
      const what = `issue ${String(number)} of ${path}`;
      const { project: found } = http.parseGraphql(
        data,
        z.object({ project: glGqlTaskProjectSchema.nullable() }),
        what,
      );
      // GraphQL does not follow the redirect of a renamed project: the caller reads it over REST.
      if (found === null) throw http.notFound(`Not found on GitLab at ${host}: ${project(path)}.`);
      const [labels, milestones] = await Promise.all([
        gqlLabels(found),
        gqlMilestones(path, found.milestones),
      ]);
      const base = { ...gqlRules(found), ...(labels === undefined ? {} : { labels }), milestones };
      const rawIssue = found.issue;
      if (rawIssue === null) {
        return {
          ...base,
          issue: null,
          comments: [],
          labelEvents: [],
          stateEvents: [],
          linkedChangeRequests: [],
        };
      }
      const notesComplete = !rawIssue.notes.pageInfo.hasNextPage;
      const [issue, comments, [labelEvents, stateEvents, linkedChangeRequests], statusEvents] =
        await Promise.all([
          gqlIssueComplete(rawIssue)
            ? gqlSnapshot(parseGidNumber(found.id), rawIssue)
            : client.getIssue(path, number),
          notesComplete
            ? gqlComments(number, rawIssue.notes.nodes)
            : client.listComments(path, number),
          events,
          // Status changes are system notes: from the bundle's notes when they all fit, else read
          // by the caller. None to read for an issue without status.
          hasStatuses && notesComplete && rawIssue.status
            ? readNativeStatuses(path).then((statuses) =>
                statusEventsOf(rawIssue.notes.nodes, (note) => note.createdAt, statuses),
              )
            : undefined,
        ]);
      return {
        ...base,
        issue,
        comments,
        labelEvents,
        stateEvents,
        ...(statusEvents === undefined ? {} : { statusEvents }),
        linkedChangeRequests,
      };
    },

    async readMultiRepoBacklog(paths, options) {
      const hasStatuses = await statusSupported();
      return runProjectBatch(
        shapesFor(hasStatuses).backlog,
        paths,
        {
          rulesPaths: [options.rulesFile],
          includeLabels: options.includeLabels,
          includeMilestones: options.includeMilestones,
        },
        glGqlBacklogProjectSchema,
        async (path, found): Promise<RepoBacklogBundle> => {
          const [labels, milestones, openIssues] = await Promise.all([
            gqlLabels(found),
            found.milestones === undefined ? undefined : gqlMilestones(path, found.milestones),
            backlogIssues(path, parseGidNumber(found.id), found.openIssues, hasStatuses),
          ]);
          return {
            ...gqlRules(found),
            ...(labels === undefined ? {} : { labels }),
            ...(milestones === undefined ? {} : { milestones }),
            openIssues,
          };
        },
      );
    },

    async readMultiRepoSprintBoard(paths, options) {
      // GitLab milestones have no issue list: first the milestones, then the issues of the active
      // sprint of the user's team only, so that past sprints and other teams' are never read.
      type Project = Omit<RepoSprintBoardBundle, 'milestoneIssues'>;
      type IssuesRead = RepoBatchItem<readonly IssueWithComments[] | null> | undefined;
      const known = new Map<string, Project>();
      const reads = new Map<string, { title: string; read: Promise<IssuesRead> }>();
      // The active sprint over the projects read so far: the highest with an open milestone.
      const activeTitle = (): string | null => {
        const active = activeSprintNumber(
          [...known.values()].flatMap((bundle) => bundle.milestones),
          options.team,
        );
        return active === null ? null : sprintMilestoneTitle(active, options.team);
      };
      const readIssues = (candidates: readonly string[], title: string | null): void => {
        const withSprint = candidates.filter((path) =>
          known.get(path)?.milestones.some((milestone) => milestone.title === title),
        );
        if (title === null || withSprint.length === 0) return;
        const batch = milestoneIssues(withSprint, title);
        for (const path of withSprint) {
          reads.set(path, { title, read: batch.then((items) => items.get(path)) });
        }
      };
      // The issues of the projects of a query are asked as soon as it answers, without waiting for
      // the queries of the other projects.
      let answered: string[] = [];
      let pending: ReturnType<typeof setImmediate> | undefined;
      const flush = (): void => {
        pending = undefined;
        readIssues(answered, activeTitle());
        answered = [];
      };
      // The milestones do not depend on native statuses: the host is asked about them meanwhile,
      // for the issues read next. A failure there fails those reads, which ask again.
      statusSupported().catch(() => undefined);
      const projects = await runProjectBatch(
        GITLAB_BATCH_SHAPES.sprintBoard,
        paths,
        { rulesPaths: [options.rulesFile], includeLabels: options.includeLabels },
        glGqlSprintBoardProjectSchema,
        async (path, found): Promise<Project> => {
          const [labels, milestones] = await Promise.all([
            gqlLabels(found),
            gqlMilestones(path, found.milestones),
          ]);
          return { ...gqlRules(found), ...(labels === undefined ? {} : { labels }), milestones };
        },
        {
          settled: (path, item) => {
            if (!item.ok) return;
            known.set(path, item.value);
            answered.push(path);
            pending ??= setImmediate(flush);
          },
        },
      );
      if (pending !== undefined) {
        clearImmediate(pending);
        flush();
      }
      // Over every project the active sprint may be another: the issues asked for another title
      // are asked again for this one.
      const title = activeTitle();
      readIssues(
        [...known.keys()].filter((path) => reads.get(path)?.title !== title),
        title,
      );
      const results = new Map<string, RepoBatchItem<RepoSprintBoardBundle>>();
      await Promise.all(
        paths.map(async (path) => {
          const bundle = known.get(path);
          if (bundle === undefined) {
            const failed = projects.get(path);
            results.set(path, {
              ok: false,
              error:
                failed?.ok === false
                  ? failed.error
                  : http.notFound(`Not found on GitLab at ${host}: ${project(path)}.`),
            });
            return;
          }
          // A milestone whose issues failed or did not all fit is left out: read over REST.
          const read = reads.get(path);
          const page = read?.title === title ? await read?.read : undefined;
          const entries = page?.ok === true ? page.value : null;
          results.set(path, {
            ok: true,
            value: {
              ...bundle,
              milestoneIssues: title === null || entries === null ? {} : { [title]: entries },
            },
          });
        }),
      );
      return results;
    },

    readMultiRepoMilestoneIssues(paths, title) {
      return milestoneIssues(paths, title);
    },

    listMultiRepoMilestones(paths) {
      return runProjectBatch(
        GITLAB_BATCH_SHAPES.milestones,
        paths,
        {},
        glGqlMilestonesProjectSchema,
        (path, found) => gqlMilestones(path, found.milestones),
      );
    },

    readMultiRepoRules(paths, rulesFile) {
      return runProjectBatch(
        GITLAB_BATCH_SHAPES.rules,
        paths,
        { rulesPaths: [rulesFile] },
        glGqlRulesProjectSchema,
        (_path, found) => Promise.resolve(gqlRules(found)),
      );
    },
  };
}
