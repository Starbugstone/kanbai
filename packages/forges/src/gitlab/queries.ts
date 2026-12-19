import { batchQuery, type BatchShape } from '../graphql-batch.js';

/*
 * The GraphQL queries of the GitLab adapter: the screen bundles with their page sizes and
 * batching, and the reads and writes of native statuses.
 */

/**
 * Page sizes of the bundle reads (task screens). GitLab refuses an authenticated query that scores
 * over 250 (`gitlabComplexity`): each field scores, and a connection of 100 items doubles the score
 * of what it selects. A list longer than its page is read again on its own: the backlog's open
 * issues by cursor, the rest over REST.
 */
export const GITLAB_BUNDLE_PAGES = {
  /** Labels and milestones of a project, its open issues, the issues of one sprint milestone. */
  list: 100,
  issueLabels: 20,
  /** GitLab Free assigns one user to an issue. */
  issueAssignees: 5,
  /** Comments of the task of the task screen. */
  taskNotes: 100,
  /** Comments of each issue of the sprint board. */
  sprintNotes: 30,
} as const;

/**
 * Most projects in one batched query, and the highest score KanbAI gives one query: GitLab's limit
 * of 250, with a margin for what the score does not foresee.
 */
export const GITLAB_BATCH_PROJECTS = 5;
export const GITLAB_COMPLEXITY_BUDGET = 200;

const G = GITLAB_BUNDLE_PAGES;

/** The native status of an issue: only asked from a host that has them (`KanbaiStatusSupport`). */
const GL_STATUS_SELECTION = 'status { id name category }';

const glIssueFragment = (withStatus: boolean): string => `fragment KanbaiIssue on Issue {
  iid title description state createdAt updatedAt webUrl${withStatus ? `\n  ${GL_STATUS_SELECTION}` : ''}
  author { username }
  milestone { title groupMilestone }
  labels(first: ${String(G.issueLabels)}) { pageInfo { hasNextPage } nodes { title } }
  assignees(first: ${String(G.issueAssignees)}) {
    pageInfo { hasNextPage }
    nodes { username name avatarUrl }
  }
}`;

const GL_NOTE_FRAGMENT = `fragment KanbaiNote on Note {
  id system author { username } body createdAt updatedAt
}`;

const GL_MILESTONE_FRAGMENT = `fragment KanbaiMilestone on Milestone {
  title state description startDate dueDate
}`;

const GL_PROJECT_FRAGMENT = `fragment KanbaiProject on Project {
  id fullPath webUrl
  repository { rootRef blobs(paths: $rulesPaths) { nodes { rawBlob } } }
}`;

/** The labels of the project and of its ancestor groups, as REST lists them. */
const GL_LABELS_SELECTION = `labels(first: ${String(G.list)}, includeAncestorGroups: true) @include(if: $includeLabels) {
  pageInfo { hasNextPage }
  nodes { title color description }
}`;

/** Milestones of the project itself: parent groups' milestones are not sprints. */
const GL_MILESTONES_SELECTION = `milestones(first: ${String(G.list)}, includeAncestors: false) {
  pageInfo { hasNextPage }
  nodes { ...KanbaiMilestone }
}`;

const glTaskBundleQuery = (withStatus: boolean): string => `query KanbaiTask(
  $fullPath: ID!
  $iid: String!
  $rulesPaths: [String!]!
  $includeLabels: Boolean!
) {
  project(fullPath: $fullPath) {
    ...KanbaiProject
    ${GL_LABELS_SELECTION}
    ${GL_MILESTONES_SELECTION}
    issue(iid: $iid) {
      ...KanbaiIssue
      notes(first: ${String(G.taskNotes)}) { pageInfo { hasNextPage } nodes { ...KanbaiNote } }
    }
  }
}
${GL_PROJECT_FRAGMENT}
${GL_MILESTONE_FRAGMENT}
${glIssueFragment(withStatus)}
${GL_NOTE_FRAGMENT}`;

export const GITLAB_TASK_BUNDLE_QUERY = glTaskBundleQuery(false);
export const GITLAB_TASK_BUNDLE_QUERY_WITH_STATUS = glTaskBundleQuery(true);

/** What a batched query reads of each project (`a<i>: project(fullPath: $p<i>)`). */
const glBacklogShape = (withStatus: boolean): BatchShape => ({
  operation: 'KanbaiBacklog',
  unitVariables: '',
  sharedVariables:
    '$rulesPaths: [String!]!, $includeLabels: Boolean!, $includeMilestones: Boolean!',
  fields: `...KanbaiProject
    ${GL_LABELS_SELECTION}
    milestones(first: ${String(G.list)}, includeAncestors: false) @include(if: $includeMilestones) {
      pageInfo { hasNextPage }
      nodes { ...KanbaiMilestone }
    }
    openIssues: issues(state: opened, first: ${String(G.list)}) {
      pageInfo { hasNextPage endCursor }
      nodes { ...KanbaiIssue }
    }`,
  fragments: [GL_PROJECT_FRAGMENT, GL_MILESTONE_FRAGMENT, glIssueFragment(withStatus)],
});

/** The open issues after `$cursor`: the pages that follow those of the backlog bundle. */
const glOpenIssuesPageQuery = (
  withStatus: boolean,
): string => `query KanbaiOpenIssues($fullPath: ID!, $cursor: String!) {
  project(fullPath: $fullPath) {
    issues(state: opened, first: ${String(G.list)}, after: $cursor) {
      pageInfo { hasNextPage endCursor }
      nodes { ...KanbaiIssue }
    }
  }
}
${glIssueFragment(withStatus)}`;

export const GITLAB_OPEN_ISSUES_PAGE_QUERY = glOpenIssuesPageQuery(false);
export const GITLAB_OPEN_ISSUES_PAGE_QUERY_WITH_STATUS = glOpenIssuesPageQuery(true);

/** First step of the sprint board: the project, its labels and milestones. */
const GL_SPRINT_BOARD_SHAPE: BatchShape = {
  operation: 'KanbaiSprintBoard',
  unitVariables: '',
  sharedVariables: '$rulesPaths: [String!]!, $includeLabels: Boolean!',
  fields: `...KanbaiProject
    ${GL_LABELS_SELECTION}
    ${GL_MILESTONES_SELECTION}`,
  fragments: [GL_PROJECT_FRAGMENT, GL_MILESTONE_FRAGMENT],
};

/** Second step of the sprint board: the issues and comments of one milestone. */
const glSprintIssuesShape = (withStatus: boolean): BatchShape => ({
  operation: 'KanbaiSprintIssues',
  unitVariables: '$t<i>: String!',
  sharedVariables: '',
  fields: `id
    issues(milestoneTitle: [$t<i>], first: ${String(G.list)}) {
      pageInfo { hasNextPage }
      nodes {
        ...KanbaiIssue
        notes(first: ${String(G.sprintNotes)}) { pageInfo { hasNextPage } nodes { ...KanbaiNote } }
      }
    }`,
  fragments: [glIssueFragment(withStatus), GL_NOTE_FRAGMENT],
});

const GL_MILESTONES_SHAPE: BatchShape = {
  operation: 'KanbaiMilestones',
  unitVariables: '',
  sharedVariables: '',
  fields: GL_MILESTONES_SELECTION,
  fragments: [GL_MILESTONE_FRAGMENT],
};

const GL_RULES_SHAPE: BatchShape = {
  operation: 'KanbaiRules',
  unitVariables: '',
  sharedVariables: '$rulesPaths: [String!]!',
  fields: '...KanbaiProject',
  fragments: [GL_PROJECT_FRAGMENT],
};

const glBatchShapes = (withStatus: boolean) =>
  ({
    backlog: glBacklogShape(withStatus),
    sprintBoard: GL_SPRINT_BOARD_SHAPE,
    sprintIssues: glSprintIssuesShape(withStatus),
    milestones: GL_MILESTONES_SHAPE,
    rules: GL_RULES_SHAPE,
  }) as const;

export const GITLAB_BATCH_SHAPES = glBatchShapes(false);
export const GITLAB_BATCH_SHAPES_WITH_STATUS = glBatchShapes(true);

/**
 * Answers without error on a GitLab that has native statuses (18.4 or later: the field is
 * unknown before). Not an introspection query: gitlab.com answers those from a cache of the
 * whole schema.
 */
export const GITLAB_STATUS_SUPPORT_QUERY = `query KanbaiStatusSupport {
  workItemAllowedStatuses(first: 1) { nodes { category } }
}`;

/** The statuses an issue of the project can be in: none on GitLab Free. */
export const GITLAB_NATIVE_STATUSES_QUERY = `query KanbaiNativeStatuses($fullPath: ID!) {
  project(fullPath: $fullPath) {
    workItemTypes(name: ISSUE) {
      nodes {
        widgetDefinitions {
          type
          ... on WorkItemWidgetDefinitionStatus { allowedStatuses { id name category } }
        }
      }
    }
  }
}`;

/** The native status of issues read over REST, which does not give it. */
export const GITLAB_ISSUE_STATUSES_QUERY = `query KanbaiIssueStatuses($fullPath: ID!, $iids: [String!]!) {
  project(fullPath: $fullPath) {
    issues(iids: $iids, first: ${String(G.list)}) { nodes { iid ${GL_STATUS_SELECTION} } }
  }
}`;

export const GITLAB_SET_STATUS_MUTATION = `mutation KanbaiSetStatus($id: WorkItemID!, $status: WorkItemsStatusesStatusID!) {
  workItemUpdate(input: { id: $id, statusWidget: { status: $status } }) {
    errors
    workItem { state updatedAt widgets { type ... on WorkItemWidgetStatus { ${GL_STATUS_SELECTION} } } }
  }
}`;

/** The batched query of `shape` for `count` projects, the i-th under `batchAlias(i)`. */
export function gitlabBatchQuery(shape: BatchShape, count: number): string {
  return batchQuery(shape, count, (i) => ({
    variables: `$p${i}: ID!`,
    field: `project(fullPath: $p${i})`,
  }));
}
