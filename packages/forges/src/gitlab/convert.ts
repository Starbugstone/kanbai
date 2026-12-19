import type {
  ForgeComment,
  ForgeLabel,
  ForgeMilestone,
  ForgeUser,
  RepoRulesRead,
} from '@kanbai/core';
import { byCreation } from '../forge-http.js';
import type {
  GitLabGqlIssue,
  GitLabGqlMilestone,
  GitLabGqlNote,
  GitLabGqlProject,
  GitLabMilestone,
  GitLabNote,
  GitLabUser,
} from './schemas.js';

/*
 * The paths and URLs of a GitLab project, and how GitLab answers read as KanbAI types, REST and
 * GraphQL alike. Pure functions, shared by the client, its bundles and its native statuses.
 */

/** Project id in a GitLab URL: the URL-encoded path (`group%2Fsub%2Fweb`). */
export function projectId(path: string): string {
  return encodeURIComponent(path);
}

export const project = (path: string): string => `/projects/${projectId(path)}`;
export const issuePath = (path: string, number: number): string =>
  `${project(path)}/issues/${String(number)}`;

/**
 * Where the browser opens the uploads of a project: GitLab writes them `/uploads/…` in the
 * Markdown and serves them under `/-/project/<id>`; the project-path URL answers 404.
 */
export const uploadsUrl = (host: string, projectNumber: number): string =>
  `https://${host}/-/project/${String(projectNumber)}`;

/** Separates the issue number and the note id in a comment id (`12:3456`). */
const COMMENT_ID_SEPARATOR = ':';

/** The comment id of note `noteId` of issue `number`. */
const commentIdOf = (number: number, noteId: number): string =>
  `${String(number)}${COMMENT_ID_SEPARATOR}${String(noteId)}`;

/** A label, from REST (`name`) or GraphQL (`title`, given as `name`). */
export const labelOf = (label: {
  readonly name: string;
  readonly color: string;
  readonly description?: string | null | undefined;
}): ForgeLabel => ({
  name: label.name,
  color: label.color.toLowerCase(),
  description: label.description ?? '',
});

/** A milestone, from GraphQL, or from REST through `milestoneOf`. */
export function gqlMilestoneOf(milestone: GitLabGqlMilestone): ForgeMilestone {
  return {
    title: milestone.title,
    state: milestone.state === 'active' ? 'open' : 'closed',
    description: milestone.description ?? '',
    ...(milestone.startDate ? { startDate: milestone.startDate } : {}),
    ...(milestone.dueDate ? { dueDate: milestone.dueDate } : {}),
  };
}

export const milestoneOf = (milestone: GitLabMilestone): ForgeMilestone =>
  gqlMilestoneOf({ ...milestone, startDate: milestone.start_date, dueDate: milestone.due_date });

export function parseGidNumber(gid: string): number {
  const match = /(\d+)$/.exec(gid);
  return match ? Number(match[1]) : 0;
}

export function userOf(user: GitLabUser): ForgeUser {
  return { login: user.username, name: user.name ?? null, avatarUrl: user.avatar_url ?? '' };
}

export function commentOf(number: number, note: GitLabNote): ForgeComment {
  return {
    id: commentIdOf(number, note.id),
    author: note.author.username,
    body: note.body,
    createdAt: note.created_at,
    updatedAt: note.updated_at,
  };
}

/** Whether the bundle has every label and assignee of an issue. */
export const gqlIssueComplete = (issue: GitLabGqlIssue): boolean =>
  !issue.labels.pageInfo.hasNextPage && !issue.assignees.pageInfo.hasNextPage;

export function gqlComments(number: number, notes: readonly GitLabGqlNote[]): ForgeComment[] {
  return notes
    .filter((note) => !note.system)
    .map((note) => ({
      id: commentIdOf(number, parseGidNumber(note.id)),
      author: note.author.username,
      body: note.body,
      createdAt: note.createdAt,
      updatedAt: note.updatedAt,
    }))
    .sort(byCreation);
}

/** The repository and rules file of a bundle, as `getRepository` and `readFile` give them. */
export function gqlRules(project: GitLabGqlProject): RepoRulesRead {
  const rootRef = project.repository?.rootRef;
  const blob = project.repository?.blobs?.nodes[0]?.rawBlob;
  return {
    repository: {
      path: project.fullPath,
      defaultBranch: rootRef ?? '',
      webUrl: project.webUrl,
    },
    // An empty repository has no default branch, hence no file.
    file: rootRef ? (blob ?? null) : null,
  };
}
