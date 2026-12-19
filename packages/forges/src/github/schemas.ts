import { z } from 'zod';
import { cursorPage, page } from '../graphql-batch.js';

/*
 * The fields KanbAI reads from GitHub responses. Objects are not strict: GitHub returns many more
 * fields, and adds new ones.
 */

/** A user that may have been deleted: GitHub then returns null, shown as `ghost`. */
const userRef = z.object({ login: z.string() }).nullable();

/**
 * An actor read over GraphQL. GraphQL gives a bot's login without the `[bot]` suffix that REST
 * gives (`github-actions` for `github-actions[bot]`): it is added back, so a login is the same
 * whichever API read it.
 */
const gqlActor = z
  .object({ __typename: z.string(), login: z.string() })
  .nullable()
  .transform((actor) =>
    actor === null
      ? null
      : { login: actor.__typename === 'Bot' ? `${actor.login}[bot]` : actor.login },
  );

const GHOST = 'ghost';
export const loginOf = (user: { login: string } | null): string => user?.login ?? GHOST;

export const userSchema = z.object({
  login: z.string(),
  name: z.string().nullable().optional(),
  avatar_url: z.string(),
});

export const repositorySchema = z.object({
  full_name: z.string(),
  default_branch: z.string(),
  html_url: z.string(),
});

export const contentSchema = z.object({
  type: z.string(),
  encoding: z.string().optional(),
  content: z.string().optional(),
});

export const labelSchema = z.object({
  name: z.string(),
  color: z.string(),
  description: z.string().nullable().optional(),
});

export const milestoneSchema = z.object({
  number: z.number().int(),
  title: z.string(),
  state: z.enum(['open', 'closed']),
  description: z.string().nullable(),
  due_on: z.string().nullable(),
});
export type GitHubMilestone = z.output<typeof milestoneSchema>;

export const issueSchema = z.object({
  number: z.number().int(),
  title: z.string(),
  body: z.string().nullable().optional(),
  state: z.enum(['open', 'closed']),
  labels: z.array(z.union([z.string(), z.object({ name: z.string() })])),
  assignees: z.array(userSchema).nullable().optional(),
  user: userRef,
  milestone: z.object({ title: z.string() }).nullable(),
  created_at: z.string(),
  updated_at: z.string(),
  html_url: z.string(),
  /** Present on pull requests only: the issues endpoints return them too. */
  pull_request: z.unknown().optional(),
});
export type GitHubIssue = z.output<typeof issueSchema>;

export const commentSchema = z.object({
  id: z.number().int(),
  user: userRef,
  body: z.string().nullable().optional(),
  created_at: z.string(),
  updated_at: z.string(),
});

const labelEventNode = z.object({
  __typename: z.enum(['LabeledEvent', 'UnlabeledEvent']),
  createdAt: z.string(),
  actor: gqlActor,
  label: z.object({ name: z.string() }),
});
export type GitHubLabelEventNode = z.output<typeof labelEventNode>;

const stateEventNode = z.object({
  __typename: z.enum(['ClosedEvent', 'ReopenedEvent']),
  createdAt: z.string(),
  actor: gqlActor,
});
export type GitHubStateEventNode = z.output<typeof stateEventNode>;

export const timelineSchema = z.object({
  repository: z.object({
    issue: z.object({
      timelineItems: cursorPage(labelEventNode),
    }),
  }),
});
export const stateEventsSchema = z.object({
  repository: z.object({
    issue: z.object({
      timelineItems: cursorPage(stateEventNode),
    }),
  }),
});

export const linkedPullRequestSchema = z.object({
  url: z.string(),
  number: z.number(),
  title: z.string(),
  merged: z.boolean(),
  state: z.enum(['OPEN', 'CLOSED', 'MERGED']),
  repository: z.object({ nameWithOwner: z.string() }),
});

export const closingPullRequestsSchema = z.object({
  repository: z.object({
    issue: z.object({
      closedByPullRequestsReferences: cursorPage(linkedPullRequestSchema),
    }),
  }),
});

/** The source of a cross-reference: a pull request, or an issue (left out). */
const crossReferenceSource = z.union([
  linkedPullRequestSchema.extend({ __typename: z.literal('PullRequest') }),
  z.object({ __typename: z.string() }),
]);

/** Cross-references of an issue: from pull requests, or from issues (left out). */
export const referencingPullRequestsSchema = z.object({
  repository: z.object({
    issue: z.object({
      timelineItems: cursorPage(z.object({ source: crossReferenceSource })),
    }),
  }),
});

export const openPullRequestsSchema = z.object({
  repository: z.object({
    pullRequests: cursorPage(
      z.object({
        number: z.number(),
        title: z.string(),
        url: z.string(),
        isDraft: z.boolean(),
        createdAt: z.string(),
        updatedAt: z.string(),
        author: gqlActor,
        /** Null when no rule of the repository requires a review. */
        reviewDecision: z.enum(['APPROVED', 'CHANGES_REQUESTED', 'REVIEW_REQUIRED']).nullable(),
        latestOpinionatedReviews: z.object({
          nodes: z.array(z.object({ state: z.string(), author: gqlActor })),
        }),
      }),
    ),
  }),
});

// ---------------------------------------------------------------------------------------------
// GraphQL bundle reads of the task screens (`GITHUB_BATCH_SHAPES`, `GITHUB_TASK_BUNDLE_QUERY`)

export const gqlMilestoneSchema = z.object({
  number: z.number().int(),
  title: z.string(),
  state: z.enum(['OPEN', 'CLOSED']),
  description: z.string().nullable().optional(),
  dueOn: z.string().nullable().optional(),
});
export type GitHubGqlMilestone = z.output<typeof gqlMilestoneSchema>;

export const gqlCommentSchema = z.object({
  databaseId: z.number().int(),
  author: gqlActor,
  body: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type GitHubGqlComment = z.output<typeof gqlCommentSchema>;

export const gqlIssueSchema = z.object({
  number: z.number().int(),
  title: z.string(),
  body: z.string(),
  state: z.enum(['OPEN', 'CLOSED']),
  createdAt: z.string(),
  updatedAt: z.string(),
  url: z.string(),
  author: gqlActor,
  milestone: z.object({ title: z.string() }).nullable(),
  labels: page(z.object({ name: z.string() })),
  assignees: page(
    z.object({
      login: z.string(),
      name: z.string().nullable().optional(),
      avatarUrl: z.string(),
    }),
  ),
});
export type GitHubGqlIssue = z.output<typeof gqlIssueSchema>;

const gqlTimelineNode = z.union([
  labelEventNode,
  stateEventNode,
  z.object({ __typename: z.literal('CrossReferencedEvent'), source: crossReferenceSource }),
]);
export type GitHubGqlTimelineNode = z.output<typeof gqlTimelineNode>;

const gqlRepoShape = {
  nameWithOwner: z.string(),
  url: z.string(),
  defaultBranchRef: z.object({ name: z.string() }).nullable(),
  rulesFile: z.object({ text: z.string().nullable().optional() }).nullable().optional(),
  labels: page(labelSchema).optional(),
};

export const gqlRulesRepoSchema = z.object(gqlRepoShape);
/** What every repository bundle reads: the repository, its rules file and its labels. */
export type GitHubGqlRepo = z.output<typeof gqlRulesRepoSchema>;

export const gqlTaskRepoSchema = z.object({
  ...gqlRepoShape,
  milestones: page(gqlMilestoneSchema),
  issue: gqlIssueSchema
    .extend({
      comments: page(gqlCommentSchema),
      timelineItems: page(gqlTimelineNode),
      closedByPullRequestsReferences: page(linkedPullRequestSchema),
    })
    .nullable(),
});

export const gqlBacklogRepoSchema = z.object({
  ...gqlRepoShape,
  milestones: page(gqlMilestoneSchema).optional(),
  openIssues: cursorPage(gqlIssueSchema),
});

/** A next page of the open issues of a backlog bundle (`GITHUB_OPEN_ISSUES_PAGE_QUERY`). */
export const gqlOpenIssuesPageSchema = z.object({
  repository: z.object({ issues: cursorPage(gqlIssueSchema) }),
});

export const gqlSprintBoardRepoSchema = z.object({
  ...gqlRepoShape,
  milestones: page(gqlMilestoneSchema),
  openMilestones: z.object({
    nodes: z.array(
      z.object({
        title: z.string(),
        issues: page(gqlIssueSchema.extend({ comments: page(gqlCommentSchema) })),
      }),
    ),
  }),
});

export const gqlMilestonesRepoSchema = z.object({
  milestones: page(gqlMilestoneSchema),
});
