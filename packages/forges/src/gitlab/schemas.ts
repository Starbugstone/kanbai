import { z } from 'zod';
import { cursorPage, page } from '../graphql-batch.js';

/*
 * The fields KanbAI reads from GitLab REST API v4 responses. Objects are not strict: GitLab
 * returns many more fields, and adds new ones over time.
 */

export const userSchema = z.object({
  id: z.number(),
  username: z.string(),
  name: z.string().nullish(),
  avatar_url: z.string().nullish(),
});
export type GitLabUser = z.infer<typeof userSchema>;

export const projectSchema = z.object({
  path_with_namespace: z.string(),
  /** Null for an empty repository. */
  default_branch: z.string().nullish(),
  web_url: z.string(),
});

/** Response of `POST /projects/:id/uploads`. */
export const uploadSchema = z.object({
  /** Relative to the project: `/uploads/<secret>/<file name>`. */
  url: z.string().startsWith('/'),
  /**
   * Where the browser opens the file, from the host: `/-/project/<id>/uploads/<secret>/<file>`
   * since GitLab 17.1. The project-path form (`/<namespace>/<project>/uploads/…`) answers 404 for
   * new uploads.
   */
  full_path: z.string().regex(/^\/.*\/uploads\/[^/]+\/[^/]+$/),
  /** `![alt](/uploads/…)` for an image, `[name](/uploads/…)` otherwise. */
  markdown: z.string(),
});

export const issueSchema = z.object({
  /** Global numeric id: the work item id KanbAI sets the native status with. */
  id: z.number().optional(),
  iid: z.number(),
  /** Numeric id of the project, where the browser opens its uploads (`/-/project/<id>/uploads`). */
  project_id: z.number(),
  title: z.string(),
  description: z.string().nullish(),
  state: z.enum(['opened', 'closed']),
  labels: z.array(z.string()),
  assignees: z.array(userSchema).nullish(),
  author: userSchema,
  created_at: z.string(),
  updated_at: z.string(),
  /** `group_id` is set for a milestone of a parent group, `project_id` for a project's own. */
  milestone: z
    .object({ id: z.number(), title: z.string(), group_id: z.number().nullish() })
    .nullish(),
  web_url: z.string(),
});
export type GitLabIssue = z.infer<typeof issueSchema>;

export const labelSchema = z.object({
  name: z.string(),
  color: z.string(),
  description: z.string().nullish(),
});

export const noteSchema = z.object({
  id: z.number(),
  body: z.string(),
  author: userSchema,
  created_at: z.string(),
  updated_at: z.string(),
  system: z.boolean(),
});
export type GitLabNote = z.infer<typeof noteSchema>;

export const labelEventSchema = z.object({
  user: userSchema.nullish(),
  created_at: z.string(),
  /** Null when the label was deleted since. */
  label: z.object({ name: z.string() }).nullish(),
  action: z.enum(['add', 'remove']),
});

export const stateEventSchema = z.object({
  user: userSchema.nullish(),
  created_at: z.string(),
  /** `opened`, `closed`, `reopened`, `locked`… */
  state: z.string(),
});

export const milestoneSchema = z.object({
  id: z.number(),
  title: z.string(),
  description: z.string().nullish(),
  state: z.enum(['active', 'closed']),
  start_date: z.string().nullish(),
  due_date: z.string().nullish(),
  /** Set for a milestone of a parent group (listed with `include_ancestors`), null for the project's. */
  group_id: z.number().nullish(),
});
export type GitLabMilestone = z.infer<typeof milestoneSchema>;

export const mergeRequestSchema = z.object({
  iid: z.number(),
  title: z.string(),
  state: z.string(),
  web_url: z.string(),
  /** `full`: `group/project!12`. */
  references: z.object({ full: z.string() }),
});
export type GitLabMergeRequest = z.infer<typeof mergeRequestSchema>;

/**
 * An issue a merge request closes when merged (`/merge_requests/:iid/closes_issues`). An issue of
 * an external tracker (Jira) comes as `{ id, title }`, without `references`.
 */
export const closingIssueSchema = z.object({
  /** `full`: `group/project#12`. */
  references: z.object({ full: z.string() }).optional(),
});

export const openMergeRequestSchema = z.object({
  iid: z.number(),
  title: z.string(),
  web_url: z.string(),
  draft: z.boolean(),
  author: userSchema,
  created_at: z.string(),
  updated_at: z.string(),
});

export const mergeRequestApprovalsSchema = z.object({
  /**
   * Premium and Ultimate: the approval rules are met. Free has no rules (a paid feature): true
   * as soon as one user approved.
   */
  approved: z.boolean(),
  /** Approvals the rules require, 0 without rules (always on Free). */
  approvals_required: z.number().nullish(),
  approved_by: z.array(z.object({ user: userSchema })),
});

// ---------------------------------------------------------------------------------------------
// GraphQL bundle reads of the task screens (`GITLAB_BATCH_SHAPES`, `GITLAB_TASK_BUNDLE_QUERY`)

const glGqlMilestoneSchema = z.object({
  title: z.string(),
  state: z.enum(['active', 'closed']),
  description: z.string().nullish(),
  startDate: z.string().nullish(),
  dueDate: z.string().nullish(),
});
export type GitLabGqlMilestone = z.output<typeof glGqlMilestoneSchema>;

const glGqlNoteSchema = z.object({
  id: z.string(),
  system: z.boolean(),
  author: z.object({ username: z.string() }),
  body: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type GitLabGqlNote = z.output<typeof glGqlNoteSchema>;

/** A work item status (`WorkItemStatus`). `category` is lowercase (`in_progress`). */
export const glGqlStatusSchema = z.object({
  id: z.string(),
  name: z.string(),
  category: z.string().nullish(),
});
export type GitLabGqlStatus = z.output<typeof glGqlStatusSchema>;

const glGqlIssueSchema = z.object({
  /** Read only when the host has native statuses (GitLab 18.4 or later). */
  status: glGqlStatusSchema.nullish(),
  iid: z.string(),
  title: z.string(),
  description: z.string().nullish(),
  state: z.enum(['opened', 'closed']),
  createdAt: z.string(),
  updatedAt: z.string(),
  webUrl: z.string(),
  author: z.object({ username: z.string() }),
  /** `groupMilestone` is true for a milestone of a parent group. */
  milestone: z.object({ title: z.string(), groupMilestone: z.boolean() }).nullish(),
  labels: page(z.object({ title: z.string() })),
  assignees: page(
    z.object({
      username: z.string(),
      name: z.string().nullish(),
      avatarUrl: z.string().nullish(),
    }),
  ),
});
export type GitLabGqlIssue = z.output<typeof glGqlIssueSchema>;

const glGqlIssueWithNotesSchema = glGqlIssueSchema.extend({ notes: page(glGqlNoteSchema) });

const glGqlProjectShape = {
  id: z.string(),
  fullPath: z.string(),
  webUrl: z.string(),
  repository: z
    .object({
      rootRef: z.string().nullish(),
      blobs: z.object({ nodes: z.array(z.object({ rawBlob: z.string().nullish() })) }).nullish(),
    })
    .nullish(),
  labels: page(
    z.object({ title: z.string(), color: z.string(), description: z.string().nullish() }),
  ).optional(),
  milestones: page(glGqlMilestoneSchema).optional(),
};

export const glGqlRulesProjectSchema = z.object(glGqlProjectShape);
export type GitLabGqlProject = z.output<typeof glGqlRulesProjectSchema>;

export const glGqlTaskProjectSchema = z.object({
  ...glGqlProjectShape,
  milestones: page(glGqlMilestoneSchema),
  issue: glGqlIssueWithNotesSchema.nullable(),
});

export const glGqlBacklogProjectSchema = z.object({
  ...glGqlProjectShape,
  openIssues: cursorPage(glGqlIssueSchema),
});

/** A next page of the open issues of a backlog bundle (`GITLAB_OPEN_ISSUES_PAGE_QUERY`). */
export const glGqlOpenIssuesPageSchema = z.object({
  project: z.object({ issues: cursorPage(glGqlIssueSchema) }).nullable(),
});

export const glGqlSprintBoardProjectSchema = z.object({
  ...glGqlProjectShape,
  milestones: page(glGqlMilestoneSchema),
});

export const glGqlSprintIssuesProjectSchema = z.object({
  id: z.string(),
  issues: page(glGqlIssueWithNotesSchema),
});

export const glGqlMilestonesProjectSchema = z.object({
  milestones: page(glGqlMilestoneSchema),
});

// ---------------------------------------------------------------------------------------------
// Native statuses (GitLab work item status, Premium and Ultimate)

/** `KanbaiStatusSupport`: answers without error on a GitLab that has native statuses. */
export const glGqlStatusSupportSchema = z.object({
  workItemAllowedStatuses: z.object({ nodes: z.array(z.unknown()) }),
});

/** `KanbaiNativeStatuses`: the status widget of the project's Issue type. */
export const glGqlNativeStatusesSchema = z.object({
  project: z
    .object({
      workItemTypes: z
        .object({
          nodes: z.array(
            z.object({
              widgetDefinitions: z
                .array(
                  z.object({
                    type: z.string(),
                    allowedStatuses: z.array(glGqlStatusSchema).nullish(),
                  }),
                )
                .nullish(),
            }),
          ),
        })
        .nullish(),
    })
    .nullable(),
});

/** `KanbaiIssueStatuses`: the native status of issues, by iid. */
export const glGqlIssueStatusesSchema = z.object({
  project: z
    .object({
      issues: z.object({
        nodes: z.array(z.object({ iid: z.string(), status: glGqlStatusSchema.nullish() })),
      }),
    })
    .nullable(),
});

/** `KanbaiSetStatus`: `errors` lists what GitLab refused. */
export const glGqlSetStatusSchema = z.object({
  workItemUpdate: z
    .object({
      errors: z.array(z.string()),
      workItem: z
        .object({
          state: z.enum(['OPEN', 'CLOSED']),
          updatedAt: z.string(),
          widgets: z.array(
            z.looseObject({ type: z.string().optional(), status: glGqlStatusSchema.nullish() }),
          ),
        })
        .nullable(),
    })
    .nullable(),
});
