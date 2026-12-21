import type {
  ForgeClient,
  ForgeLabel,
  ForgeMilestone,
  IssueSnapshot,
  IssueWithComments,
  RepoBacklogBundle,
  RepoBatchItem,
  RepoSprintBoardBundle,
  TaskDetailBundle,
} from '@kanbai/core';
import { parseSprintMilestoneTitle } from '@kanbai/core';
import type { z } from 'zod';
import {
  gqlIssueComplete,
  graphqlPages,
  runAliasedBatch,
  type GraphqlErrorEntry,
} from '../graphql-batch.js';
import { byCreation } from '../forge-http.js';
import { compactQuery, githubNodeCount } from '../graphql-cost.js';
import {
  gqlCommentOf,
  gqlToRestMilestone,
  gqlRules,
  issueWhat,
  labelOf,
  milestoneOf,
  repoWhat,
  timelineOf,
} from './convert.js';
import type { GitHubHttp } from './http.js';
import {
  GITHUB_BATCH_NODE_BUDGET,
  GITHUB_BATCH_REPOS,
  GITHUB_BATCH_SHAPES,
  GITHUB_OPEN_ISSUES_PAGE_QUERY,
  GITHUB_TASK_BUNDLE_QUERY,
  githubBatchQuery,
} from './queries.js';
import {
  gqlBacklogRepoSchema,
  gqlMilestonesRepoSchema,
  gqlOpenIssuesPageSchema,
  gqlRulesRepoSchema,
  gqlSprintBoardRepoSchema,
  gqlTaskRepoSchema,
  loginOf,
  type GitHubGqlIssue,
  type GitHubGqlRepo,
  type GitHubMilestone,
} from './schemas.js';

/** What the bundle reads take from the client that serves them. */
export interface GitHubBundleContext {
  readonly host: string;
  readonly http: GitHubHttp;
  /** The client, whose own reads take what did not fit in a bundle. */
  readonly client: ForgeClient;
  /** Owner and name of a repository path; a path that is not owner/name is not found. */
  readonly split: (path: string) => { owner: string; name: string; prefix: string };
  /** Records an issue number read as an issue: reading its comments skips the pull request check. */
  readonly markKnownIssue: (path: string, number: number) => void;
  /** Caches the milestone list of a repository, read just now. */
  readonly recordMilestones: (path: string, milestones: readonly GitHubMilestone[]) => void;
}

/** The screen bundles: the reads that take in one GraphQL query what REST reads in many. */
export type GitHubBundleReads = Required<
  Pick<
    ForgeClient,
    | 'readTaskBundle'
    | 'readMultiRepoBacklog'
    | 'readMultiRepoSprintBoard'
    | 'listMultiRepoMilestones'
    | 'readMultiRepoRules'
  >
>;

/**
 * The screen bundles of the GitHub client (`readTaskBundle` and the reads of several repositories in
 * one query): GraphQL, with the client's REST reads for what a bundle could not hold.
 */
export function createGitHubBundles(context: GitHubBundleContext): GitHubBundleReads {
  const { host, http, client, split, markKnownIssue, recordMilestones } = context;

  function gqlSnapshot(path: string, issue: GitHubGqlIssue): IssueSnapshot {
    markKnownIssue(path, issue.number);
    return {
      number: issue.number,
      title: issue.title,
      body: issue.body,
      state: issue.state === 'OPEN' ? 'open' : 'closed',
      labels: issue.labels.nodes.map((l) => l.name),
      assignees: issue.assignees.nodes.map((u) => ({
        login: u.login,
        name: u.name ?? null,
        avatarUrl: u.avatarUrl,
      })),
      authorLogin: loginOf(issue.author),
      createdAt: issue.createdAt,
      updatedAt: issue.updatedAt,
      milestone: issue.milestone?.title ?? null,
      webUrl: issue.url,
      uploadsUrl: null,
    };
  }

  /** The labels of a bundle, over REST when they did not fit; undefined when not asked. */
  async function labelsFrom(repo: GitHubGqlRepo): Promise<ForgeLabel[] | undefined> {
    if (repo.labels === undefined) return undefined;
    if (repo.labels.pageInfo.hasNextPage) return client.listLabels(repo.nameWithOwner);
    return repo.labels.nodes.map(labelOf);
  }

  /** The milestones of a bundle, over REST when they did not fit. */
  async function milestonesFrom(
    path: string,
    milestones: z.output<typeof gqlMilestonesRepoSchema>['milestones'],
  ): Promise<ForgeMilestone[]> {
    if (milestones.pageInfo.hasNextPage) return client.listMilestones(path);
    const converted = milestones.nodes.map(gqlToRestMilestone);
    recordMilestones(path, converted);
    return converted.map(milestoneOf);
  }

  /**
   * Reads `shape` for every repository of `paths` with `runAliasedBatch`: at most
   * `GITHUB_BATCH_REPOS` repositories and `GITHUB_BATCH_NODE_BUDGET` nodes per query. A repository
   * fails alone when GitHub answers an error at its alias (NOT_FOUND: not found), when its part of
   * the answer is null or invalid, or when a list that did not fit fails over REST.
   */
  function runBatch<TRaw, TOut>(
    paths: readonly string[],
    shape: (typeof GITHUB_BATCH_SHAPES)[keyof typeof GITHUB_BATCH_SHAPES],
    sharedVariables: Record<string, unknown>,
    schema: z.ZodType<TRaw>,
    hydrate: (path: string, raw: TRaw) => Promise<TOut>,
  ): Promise<ReadonlyMap<string, RepoBatchItem<TOut>>> {
    const unitCost = githubNodeCount(githubBatchQuery(shape, 1), sharedVariables);
    return runAliasedBatch<string, TOut>({
      units: paths,
      keyOf: (path) => path,
      maxUnits: GITHUB_BATCH_REPOS,
      costOf: () => unitCost,
      budget: GITHUB_BATCH_NODE_BUDGET,
      send: (units) => {
        const variables: Record<string, unknown> = { ...sharedVariables };
        units.forEach((path, index) => {
          // A path that is not owner/name answers "not found" for its repository alone.
          const [owner = '', name = ''] = path.split('/');
          variables[`o${String(index)}`] = owner;
          variables[`n${String(index)}`] = name;
        });
        return http.graphqlAnswer(
          compactQuery(githubBatchQuery(shape, units.length)),
          variables,
          `Repositories ${units.join(', ')}`,
        );
      },
      read: async (path, raw, errors) => {
        // Validates the path only: one that is not owner/name fails as not found, whatever GitHub
        // answered for the empty owner and name it was sent as.
        split(path);
        const refused = errors.filter((error) => error.type !== 'NOT_FOUND');
        if (refused.length > 0) throw http.refused(repoWhat(path), refused);
        if (raw === null) throw http.notFound(`${repoWhat(path)} not found on ${host}.`);
        return hydrate(path, http.parse(raw, schema, repoWhat(path)));
      },
      refused: (errors) => http.refused(`repositories ${paths.join(', ')}`, errors),
    });
  }

  /**
   * The open issues of a backlog bundle: those it read, then the next pages by cursor. When one of
   * them has more labels or assignees than the bundle reads, or a page gives no cursor to go on
   * with, the list is read over REST.
   */
  async function backlogIssues(
    path: string,
    first: z.output<typeof gqlBacklogRepoSchema>['openIssues'],
  ): Promise<IssueSnapshot[]> {
    const { nodes: issues, complete } = await graphqlPages(async (cursor) => {
      const { owner, name } = split(path);
      const next = await http.graphql(
        compactQuery(GITHUB_OPEN_ISSUES_PAGE_QUERY),
        { owner, name, cursor },
        repoWhat(path),
        gqlOpenIssuesPageSchema,
      );
      return next.repository.issues;
    }, first);
    if (!complete || !issues.every(gqlIssueComplete)) return client.listOpenIssues(path);
    return issues.map((issue) => gqlSnapshot(path, issue));
  }

  async function hydrateBacklogRepo(
    path: string,
    repo: z.output<typeof gqlBacklogRepoSchema>,
  ): Promise<RepoBacklogBundle> {
    const [labels, milestones, openIssues] = await Promise.all([
      labelsFrom(repo),
      repo.milestones === undefined ? undefined : milestonesFrom(path, repo.milestones),
      backlogIssues(path, repo.openIssues),
    ]);
    return {
      ...gqlRules(repo),
      ...(labels === undefined ? {} : { labels }),
      ...(milestones === undefined ? {} : { milestones }),
      openIssues,
    };
  }

  async function hydrateSprintBoardRepo(
    path: string,
    repo: z.output<typeof gqlSprintBoardRepoSchema>,
    team: string | null,
  ): Promise<RepoSprintBoardBundle> {
    const [labels, milestones] = await Promise.all([
      labelsFrom(repo),
      milestonesFrom(path, repo.milestones),
    ]);
    // A milestone whose issues did not all fit is left out: its issues are read over REST.
    const milestoneIssues: Record<string, readonly IssueWithComments[]> = {};
    for (const milestone of repo.openMilestones.nodes) {
      // Another team's sprint (or a title that only contains the team key) is not read.
      if (parseSprintMilestoneTitle(milestone.title, team) === null) continue;
      const { issues } = milestone;
      if (issues.pageInfo.hasNextPage || !issues.nodes.every(gqlIssueComplete)) continue;
      milestoneIssues[milestone.title] = issues.nodes.map((issue) => ({
        issue: gqlSnapshot(path, issue),
        // Comments that did not fit are read by the caller, with its limit on concurrent reads.
        comments: issue.comments.pageInfo.hasNextPage
          ? null
          : issue.comments.nodes.map(gqlCommentOf).sort(byCreation),
      }));
    }
    return {
      ...gqlRules(repo),
      ...(labels === undefined ? {} : { labels }),
      milestones,
      milestoneIssues,
    };
  }

  return {
    async readTaskBundle(path, number, options): Promise<TaskDetailBundle> {
      const { owner, name } = split(path);
      const what = issueWhat(path, number);
      const { data, errors } = await http.graphqlAnswer(
        GITHUB_TASK_BUNDLE_QUERY,
        {
          owner,
          name,
          number,
          rulesExpr: `HEAD:${options.rulesFile}`,
          includeLabels: options.includeLabels,
        },
        what,
      );
      // A missing issue, or a pull request, is a NOT_FOUND at `repository.issue`: the issue is
      // then null. Any other error fails the read.
      const missingIssue = (error: GraphqlErrorEntry): boolean =>
        error.type === 'NOT_FOUND' && error.path?.[0] === 'repository' && error.path[1] === 'issue';
      const refused = errors.filter((error) => !missingIssue(error));
      const repoData =
        typeof data === 'object' && data !== null && 'repository' in data ? data.repository : null;
      if (repoData === null || repoData === undefined) {
        if (refused.every((error) => error.type === 'NOT_FOUND')) {
          throw http.notFound(`${repoWhat(path)} not found on ${host}.`);
        }
        throw http.refused(what, refused);
      }
      if (refused.length > 0) throw http.refused(what, refused);
      const repo = http.parse(repoData, gqlTaskRepoSchema, what);
      const [labels, milestones] = await Promise.all([
        labelsFrom(repo),
        milestonesFrom(path, repo.milestones),
      ]);
      const base = {
        ...gqlRules(repo),
        ...(labels === undefined ? {} : { labels }),
        milestones,
      };
      const rawIssue = repo.issue;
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
      const timelineComplete =
        !rawIssue.timelineItems.pageInfo.hasNextPage &&
        !rawIssue.closedByPullRequestsReferences.pageInfo.hasNextPage;
      const [issue, comments, events] = await Promise.all([
        gqlIssueComplete(rawIssue) ? gqlSnapshot(path, rawIssue) : client.getIssue(path, number),
        rawIssue.comments.pageInfo.hasNextPage
          ? client.listComments(path, number)
          : rawIssue.comments.nodes.map(gqlCommentOf).sort(byCreation),
        timelineComplete
          ? timelineOf(rawIssue.timelineItems.nodes, rawIssue.closedByPullRequestsReferences.nodes)
          : Promise.all([
              client.listLabelEvents(path, number),
              client.listStateEvents(path, number),
              client.getLinkedChangeRequests(path, number),
            ]).then(([labelEvents, stateEvents, linkedChangeRequests]) => ({
              labelEvents,
              stateEvents,
              linkedChangeRequests,
            })),
      ]);
      return { ...base, issue, comments, ...events };
    },

    readMultiRepoBacklog(paths, options) {
      return runBatch(
        paths,
        GITHUB_BATCH_SHAPES.backlog,
        {
          rulesExpr: `HEAD:${options.rulesFile}`,
          includeLabels: options.includeLabels,
          includeMilestones: options.includeMilestones,
        },
        gqlBacklogRepoSchema,
        hydrateBacklogRepo,
      );
    },

    readMultiRepoSprintBoard(paths, options) {
      return runBatch(
        paths,
        GITHUB_BATCH_SHAPES.sprintBoard,
        {
          rulesExpr: `HEAD:${options.rulesFile}`,
          includeLabels: options.includeLabels,
          // `query` keeps the milestones whose title contains it: those of the team, the sprints
          // of every team without one. The titles are checked after.
          sprints: options.team ?? 'Sprint',
        },
        gqlSprintBoardRepoSchema,
        (path, repo) => hydrateSprintBoardRepo(path, repo, options.team),
      );
    },

    listMultiRepoMilestones(paths) {
      return runBatch(
        paths,
        GITHUB_BATCH_SHAPES.milestones,
        {},
        gqlMilestonesRepoSchema,
        (path, repo) => milestonesFrom(path, repo.milestones),
      );
    },

    readMultiRepoRules(paths, rulesFile) {
      return runBatch(
        paths,
        GITHUB_BATCH_SHAPES.rules,
        { rulesExpr: `HEAD:${rulesFile}` },
        gqlRulesRepoSchema,
        (_path, repo) => Promise.resolve(gqlRules(repo)),
      );
    },
  };
}
