import type {
  ForgeChangeRequest,
  ForgeComment,
  ForgeLabel,
  ForgeLabelEvent,
  ForgeMilestone,
  ForgeStateEvent,
  ForgeUser,
  IssueSnapshot,
  LinkedChangeRequestRead,
  RepoRulesRead,
} from '@kanbai/core';
import { mergeLinkedChangeRequests } from '@kanbai/core';
import type { z } from 'zod';
import { byCreation } from '../forge-http.js';
import {
  loginOf,
  type commentSchema,
  type labelSchema,
  type linkedPullRequestSchema,
  type userSchema,
  type GitHubGqlComment,
  type GitHubGqlIssue,
  type GitHubGqlMilestone,
  type GitHubGqlRepo,
  type GitHubGqlTimelineNode,
  type GitHubIssue,
  type GitHubLabelEventNode,
  type GitHubMilestone,
  type GitHubStateEventNode,
} from './schemas.js';

/*
 * How GitHub answers read as KanbAI types, REST and GraphQL alike, and how errors name a
 * repository or an issue. Pure functions, shared by the client and its bundles.
 */

/** A pull request of either list, as `mergeLinkedChangeRequests` reads it. */
export function linkedRead(
  pullRequest: z.output<typeof linkedPullRequestSchema>,
): LinkedChangeRequestRead {
  const { url, number, title, merged, state, repository } = pullRequest;
  return {
    url,
    path: repository.nameWithOwner,
    number,
    title,
    merged,
    abandoned: state === 'CLOSED' && !merged,
  };
}

/** `#rrggbb`, lower-cased, from GitHub's `rrggbb`. */
const colorOf = (color: string): string => `#${color.replace(/^#/, '').toLowerCase()}`;

/** `YYYY-MM-DD` of a GitHub `due_on`, which is a date stored as a timestamp. */
const dateOf = (dueOn: string): string => dueOn.slice(0, 10);

export const userOf = (user: z.output<typeof userSchema>): ForgeUser => ({
  login: user.login,
  name: user.name ?? null,
  avatarUrl: user.avatar_url,
});

export const labelEventOf = (node: GitHubLabelEventNode): ForgeLabelEvent => ({
  label: node.label.name,
  action: node.__typename === 'LabeledEvent' ? 'added' : 'removed',
  actor: loginOf(node.actor),
  createdAt: node.createdAt,
});

export const stateEventOf = (node: GitHubStateEventNode): ForgeStateEvent => ({
  action: node.__typename === 'ClosedEvent' ? 'closed' : 'reopened',
  actor: loginOf(node.actor),
  createdAt: node.createdAt,
});

export const repoWhat = (path: string): string => `Repository ${path}`;
export const issueWhat = (path: string, number: number): string =>
  `Issue ${path}#${String(number)}`;

export function snapshot(issue: GitHubIssue): IssueSnapshot {
  return {
    number: issue.number,
    title: issue.title,
    body: issue.body ?? '',
    state: issue.state,
    labels: issue.labels.map((label) => (typeof label === 'string' ? label : label.name)),
    assignees: (issue.assignees ?? []).map(userOf),
    authorLogin: loginOf(issue.user),
    createdAt: issue.created_at,
    updatedAt: issue.updated_at,
    milestone: issue.milestone?.title ?? null,
    webUrl: issue.html_url,
    uploadsUrl: null,
  };
}

export function milestoneOf(milestone: GitHubMilestone): ForgeMilestone {
  return {
    title: milestone.title,
    state: milestone.state,
    description: milestone.description ?? '',
    ...(milestone.due_on === null ? {} : { dueDate: dateOf(milestone.due_on) }),
  };
}

export function commentOf(comment: z.output<typeof commentSchema>): ForgeComment {
  return {
    id: String(comment.id),
    author: loginOf(comment.user),
    body: comment.body ?? '',
    createdAt: comment.created_at,
    updatedAt: comment.updated_at,
  };
}

export const labelOf = (label: z.output<typeof labelSchema>): ForgeLabel => ({
  name: label.name,
  color: colorOf(label.color),
  description: label.description ?? '',
});

export function gqlCommentOf(comment: GitHubGqlComment): ForgeComment {
  return {
    id: String(comment.databaseId),
    author: loginOf(comment.author),
    body: comment.body,
    createdAt: comment.createdAt,
    updatedAt: comment.updatedAt,
  };
}

export function gqlToRestMilestone(milestone: GitHubGqlMilestone): GitHubMilestone {
  return {
    number: milestone.number,
    title: milestone.title,
    state: milestone.state === 'OPEN' ? 'open' : 'closed',
    description: milestone.description ?? null,
    due_on: milestone.dueOn ?? null,
  };
}

/** The repository and the rules file of a bundle. */
export function gqlRules(repo: GitHubGqlRepo): RepoRulesRead {
  return {
    repository: {
      path: repo.nameWithOwner,
      defaultBranch: repo.defaultBranchRef?.name ?? '',
      webUrl: repo.url,
    },
    file: repo.rulesFile?.text ?? null,
  };
}

/** Whether the bundle has every label and assignee of an issue. */
export function issueComplete(issue: GitHubGqlIssue): boolean {
  return !issue.labels.pageInfo.hasNextPage && !issue.assignees.pageInfo.hasNextPage;
}

/** Label events, state events and linked pull requests from a complete issue timeline. */
export function timelineOf(
  nodes: readonly GitHubGqlTimelineNode[],
  closingNodes: readonly z.output<typeof linkedPullRequestSchema>[],
): {
  labelEvents: ForgeLabelEvent[];
  stateEvents: ForgeStateEvent[];
  linkedChangeRequests: ForgeChangeRequest[];
} {
  const labelEvents: ForgeLabelEvent[] = [];
  const stateEvents: ForgeStateEvent[] = [];
  const referencing: LinkedChangeRequestRead[] = [];
  for (const node of nodes) {
    if (node.__typename === 'LabeledEvent' || node.__typename === 'UnlabeledEvent') {
      labelEvents.push(labelEventOf(node));
    } else if (node.__typename === 'ClosedEvent' || node.__typename === 'ReopenedEvent') {
      stateEvents.push(stateEventOf(node));
    } else if (node.__typename === 'CrossReferencedEvent' && 'url' in node.source) {
      referencing.push(linkedRead(node.source));
    }
  }
  return {
    labelEvents: labelEvents.sort(byCreation),
    stateEvents: stateEvents.sort(byCreation),
    linkedChangeRequests: mergeLinkedChangeRequests(closingNodes.map(linkedRead), referencing),
  };
}
