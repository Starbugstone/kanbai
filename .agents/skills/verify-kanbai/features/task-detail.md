# Task screen

The task screen shows one issue as a KanbAI task: title, status, badges, description and
Definition of Done, side panel fields, linked pull/merge requests, and a History tab with
comments, generated KanbAI comments, block cycles and sprint history. The user edits every field
here and moves the task through its workflow.

## Sub-features

- `task-fields` edits title, type, priority, story points, assignee and team when the repository declares teams.
- `task-content` edits the description and Definition of Done.
- `task-uploads` attaches a file in the GitLab description editor. On GitHub the editor links to the issue.
- `task-comment` posts a Markdown comment from the History tab.
- `task-workflow` offers Start (To do task of the active sprint), Block with a reason, Unblock, Abandon with a reason, Reopen (Done or Abandoned task), Pause, Resume, Back to To do, Add to active sprint.
- `task-problem` explains a reference that is invalid, ambiguous or of a repository not followed.

## How to get to it (user POV)

- Click a backlog row, a Kanban card or a report row.
- Open `/tasks/<repo-path>%23<number>` directly, such as `/tasks/acme/api%236`.

## Driving it with verify-kanbai

Preconditions:

- Fields and comments: a fresh run on the `basic` seed. `acme/api#6` `Paginate the audit log` is
  open, 3 SP, unassigned.
- Workflow: a fresh run on `e2e:ACTIVE_SPRINT_SEED`, where `acme/api#2` is To do in Sprint 2.

- **Edit fields and comment.** Run `vk journey --run <id> .agents/skills/verify-kanbai/journeys/task-detail-edit.js`.
  It edits the title (`title-edit`, `title-input`, `title-save`), sets 5 in
  `field-story-points` and presses Enter (`field-story-points-status` saved), clicks
  `assign-me` (`assignee-login` reads `alice`), and posts a comment from `tab-history`
  (`comment-box`, `markdown-input`, `comment-post`).
- **Read it back.** After a reload the title, 5 SP, `alice` and the comment (with its `<strong>`)
  are there, and the backlog row of `acme/api#6` shows the new title and estimate.
- **Start, block, unblock.** On `e2e:ACTIVE_SPRINT_SEED` open `/tasks/acme/api%232`, click
  `action-start` (`task-status` reads `In progress`, and `assignee-login` reads `alice`: Start
  assigns the current user to an unassigned task), then `action-block` › `confirm-trigger`,
  fill `block-reason` inside `getByRole('dialog')` (History's block cycles carry the same test id), `confirm-confirm` (`badge-blocked` appears), then `action-unblock`.
  `tab-history` shows one `block-cycle` and generated titles `KanbAI · Sprint 2 · start` (already
  in the seed), `KanbAI · Blocked`, `KanbAI · Unblocked`. Adapt
  `../journeys/task-detail-edit.js`; the steps mirror `e2e/tests/journeys.spec.ts` ("in the
  active sprint").
- **Bad references.** Open `/tasks/not-a-reference`: `task-problem` reads `Not a task
reference`. Open `/tasks/acme/unknown%231`: `Repository not followed`.
- **GitLab attachment.** Launch with `--seed e2e:GITLAB_REVIEWS_SEED --follow acme/api` and run
  `vk journey --run <id> .agents/skills/verify-kanbai/journeys/gitlab-upload.js`.
  Attach `export mockup.png` to issue 2. Check the Markdown, save and reload. The image URL
  includes the GitLab project ID and `export_mockup.png`. External image fetches are blocked,
  so this checks the link and its alternative text.

## Gotchas

- Start appears only for a To do task attached to the active sprint's milestone. On the `basic`
  seed most open tasks are outside Sprint 2.
- There is no Done button: a merged pull/merge request closes the issue. Reopen appears on any
  task that is neither To do nor In progress: Done or Abandoned (`acme/api#2` on `basic`).
- The tabs are `Overview` and `History (N)`. Comments are posted from History; `Details` is the
  side panel's heading, not a tab.
- A forge write can be partial; read the task back after a reload rather than trusting the
  saved indicator.
