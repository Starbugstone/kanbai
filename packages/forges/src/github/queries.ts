import { batchQuery, type BatchShape } from '../graphql-batch.js';

/*
 * The GraphQL queries of the GitHub adapter: the paginated reads of one issue or repository, and
 * the screen bundles with their page sizes and batching.
 */

export const TIMELINE_QUERY = `query IssueTimeline($owner: String!, $name: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    issue(number: $number) {
      timelineItems(first: 100, after: $cursor, itemTypes: [LABELED_EVENT, UNLABELED_EVENT]) {
        pageInfo { hasNextPage endCursor }
        nodes {
          __typename
          ... on LabeledEvent { createdAt actor { __typename login } label { name } }
          ... on UnlabeledEvent { createdAt actor { __typename login } label { name } }
        }
      }
    }
  }
}`;

export const STATE_EVENTS_QUERY = `query IssueStateEvents($owner: String!, $name: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    issue(number: $number) {
      timelineItems(first: 100, after: $cursor, itemTypes: [CLOSED_EVENT, REOPENED_EVENT]) {
        pageInfo { hasNextPage endCursor }
        nodes {
          __typename
          ... on ClosedEvent { createdAt actor { __typename login } }
          ... on ReopenedEvent { createdAt actor { __typename login } }
        }
      }
    }
  }
}`;

export const CLOSING_QUERY = `query ClosingPullRequests($owner: String!, $name: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    issue(number: $number) {
      closedByPullRequestsReferences(first: 100, after: $cursor, includeClosedPrs: true) {
        pageInfo { hasNextPage endCursor }
        nodes { url number title merged state repository { nameWithOwner } }
      }
    }
  }
}`;

/*
 * Every pull request or issue whose description or comment mentions the issue (`Refs #n`), in
 * this repository or another one. `closedByPullRequestsReferences` says which ones close it.
 */
export const REFERENCING_QUERY = `query ReferencingPullRequests($owner: String!, $name: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    issue(number: $number) {
      timelineItems(itemTypes: [CROSS_REFERENCED_EVENT], first: 100, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        nodes {
          ... on CrossReferencedEvent {
            source { __typename ... on PullRequest { url number title merged state repository { nameWithOwner } } }
          }
        }
      }
    }
  }
}`;

/*
 * `latestOpinionatedReviews` holds the latest approval or change request of each reviewer;
 * a dismissed review is left out. 100 reviewers per pull request are read, more are ignored.
 */
export const OPEN_PULL_REQUESTS_QUERY = `query OpenPullRequests($owner: String!, $name: String!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: OPEN, first: 50, after: $cursor, orderBy: { field: CREATED_AT, direction: ASC }) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number
        title
        url
        isDraft
        createdAt
        updatedAt
        author { __typename login }
        reviewDecision
        latestOpinionatedReviews(first: 100) { nodes { state author { __typename login } } }
      }
    }
  }
}`;

/**
 * Page sizes of the bundle reads (task screens). GitHub refuses a query over 500,000 nodes, counted
 * as the product of the `first` of nested connections (`githubNodeCount`): an issue list of 100
 * issues asks 100 times the labels, assignees and comments of one issue. A list longer than its
 * page is read again on its own (the backlog's open issues by cursor, the history through the
 * paginated timeline reads, the rest over REST), so these sizes only decide how often that happens.
 */
const GITHUB_BUNDLE_PAGES = {
  /** Labels and milestones of a repository, its open issues, the issues of one sprint milestone. */
  list: 100,
  issueLabels: 30,
  /** GitHub assigns at most 10 users to an issue. */
  issueAssignees: 10,
  /** Comments, events and pull requests of the task of the task screen. */
  taskDetail: 100,
  /** Comments of each issue of the sprint board. */
  sprintComments: 40,
  /**
   * Open sprint milestones of the user's team whose issues the sprint board reads, latest created
   * first; others over REST. Sprints are created in order, so the first is the active sprint.
   */
  openMilestones: 2,
} as const;

/** Most repositories in one batched query, and the most nodes such a query may ask. */
export const GITHUB_BATCH_REPOS = 5;
export const GITHUB_BATCH_NODE_BUDGET = 250_000;

const P = GITHUB_BUNDLE_PAGES;

const ISSUE_FRAGMENT = `fragment KanbaiIssue on Issue {
  number title body state createdAt updatedAt url
  author { __typename login }
  milestone { title }
  labels(first: ${String(P.issueLabels)}) { pageInfo { hasNextPage } nodes { name } }
  assignees(first: ${String(P.issueAssignees)}) {
    pageInfo { hasNextPage }
    nodes { login name avatarUrl }
  }
}`;

const COMMENT_FRAGMENT = `fragment KanbaiComment on IssueComment {
  databaseId author { __typename login } body createdAt updatedAt
}`;

const MILESTONE_FRAGMENT = `fragment KanbaiMilestone on Milestone {
  number title state description dueOn
}`;

const REPO_FRAGMENT = `fragment KanbaiRepo on Repository {
  nameWithOwner url defaultBranchRef { name }
  rulesFile: object(expression: $rulesExpr) { ... on Blob { text } }
}`;

const LABELS_SELECTION = `labels(first: ${String(P.list)}) @include(if: $includeLabels) {
  pageInfo { hasNextPage }
  nodes { name color description }
}`;

export const GITHUB_TASK_BUNDLE_QUERY = `query KanbaiTask(
  $owner: String!
  $name: String!
  $number: Int!
  $rulesExpr: String!
  $includeLabels: Boolean!
) {
  repository(owner: $owner, name: $name) {
    ...KanbaiRepo
    ${LABELS_SELECTION}
    milestones(first: ${String(P.list)}) {
      pageInfo { hasNextPage }
      nodes { ...KanbaiMilestone }
    }
    issue(number: $number) {
      ...KanbaiIssue
      comments(first: ${String(P.taskDetail)}) {
        pageInfo { hasNextPage }
        nodes { ...KanbaiComment }
      }
      timelineItems(
        first: ${String(P.taskDetail)}
        itemTypes: [LABELED_EVENT, UNLABELED_EVENT, CLOSED_EVENT, REOPENED_EVENT, CROSS_REFERENCED_EVENT]
      ) {
        pageInfo { hasNextPage }
        nodes {
          __typename
          ... on LabeledEvent { createdAt actor { __typename login } label { name } }
          ... on UnlabeledEvent { createdAt actor { __typename login } label { name } }
          ... on ClosedEvent { createdAt actor { __typename login } }
          ... on ReopenedEvent { createdAt actor { __typename login } }
          ... on CrossReferencedEvent {
            source {
              __typename
              ... on PullRequest { url number title merged state repository { nameWithOwner } }
            }
          }
        }
      }
      closedByPullRequestsReferences(first: ${String(P.taskDetail)}, includeClosedPrs: true) {
        pageInfo { hasNextPage }
        nodes { url number title merged state repository { nameWithOwner } }
      }
    }
  }
}
${REPO_FRAGMENT}
${MILESTONE_FRAGMENT}
${ISSUE_FRAGMENT}
${COMMENT_FRAGMENT}`;

/** What a batched query reads of each repository, and the fragments it uses. */
const BACKLOG_SHAPE: BatchShape = {
  operation: 'KanbaiBacklog',
  sharedVariables: '$rulesExpr: String!, $includeLabels: Boolean!, $includeMilestones: Boolean!',
  fields: `...KanbaiRepo
    ${LABELS_SELECTION}
    milestones(first: ${String(P.list)}) @include(if: $includeMilestones) {
      pageInfo { hasNextPage }
      nodes { ...KanbaiMilestone }
    }
    openIssues: issues(states: [OPEN], first: ${String(P.list)}) {
      pageInfo { hasNextPage endCursor }
      nodes { ...KanbaiIssue }
    }`,
  fragments: [REPO_FRAGMENT, MILESTONE_FRAGMENT, ISSUE_FRAGMENT],
};

/** The open issues after `$cursor`: the pages that follow those of the backlog bundle. */
export const GITHUB_OPEN_ISSUES_PAGE_QUERY = `query KanbaiOpenIssues($owner: String!, $name: String!, $cursor: String!) {
  repository(owner: $owner, name: $name) {
    issues(states: [OPEN], first: ${String(P.list)}, after: $cursor) {
      pageInfo { hasNextPage endCursor }
      nodes { ...KanbaiIssue }
    }
  }
}
${ISSUE_FRAGMENT}`;

const SPRINT_BOARD_SHAPE: BatchShape = {
  operation: 'KanbaiSprintBoard',
  sharedVariables: '$rulesExpr: String!, $includeLabels: Boolean!, $sprints: String!',
  fields: `...KanbaiRepo
    ${LABELS_SELECTION}
    milestones(first: ${String(P.list)}, orderBy: { field: NUMBER, direction: DESC }) {
      pageInfo { hasNextPage }
      nodes { ...KanbaiMilestone }
    }
    openMilestones: milestones(
      states: [OPEN]
      query: $sprints
      first: ${String(P.openMilestones)}
      orderBy: { field: NUMBER, direction: DESC }
    ) {
      nodes {
        title
        issues(first: ${String(P.list)}) {
          pageInfo { hasNextPage }
          nodes {
            ...KanbaiIssue
            comments(first: ${String(P.sprintComments)}) {
              pageInfo { hasNextPage }
              nodes { ...KanbaiComment }
            }
          }
        }
      }
    }`,
  fragments: [REPO_FRAGMENT, MILESTONE_FRAGMENT, ISSUE_FRAGMENT, COMMENT_FRAGMENT],
};

const MILESTONES_SHAPE: BatchShape = {
  operation: 'KanbaiMilestones',
  sharedVariables: '',
  fields: `milestones(first: ${String(P.list)}) {
      pageInfo { hasNextPage }
      nodes { ...KanbaiMilestone }
    }`,
  fragments: [MILESTONE_FRAGMENT],
};

const RULES_SHAPE: BatchShape = {
  operation: 'KanbaiRules',
  sharedVariables: '$rulesExpr: String!',
  fields: '...KanbaiRepo',
  fragments: [REPO_FRAGMENT],
};

/** The batched query of `shape` for `count` repositories, the i-th under `batchAlias(i)`. */
export function githubBatchQuery(shape: BatchShape, count: number): string {
  return batchQuery(shape, count, (i) => ({
    variables: `$o${i}: String!, $n${i}: String!`,
    field: `repository(owner: $o${i}, name: $n${i})`,
  }));
}

export const GITHUB_BATCH_SHAPES = {
  backlog: BACKLOG_SHAPE,
  sprintBoard: SPRINT_BOARD_SHAPE,
  milestones: MILESTONES_SHAPE,
  rules: RULES_SHAPE,
} as const;
