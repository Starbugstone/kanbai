# KanbAI v2 forge conventions

Everything KanbAI reads from and writes to GitHub and GitLab: repository rules, labels, the task model, the issue template, Ready for work, sprints, generated comments and capacity. Generated formats are a contract: KanbAI parses them back. Read this document before touching forge data. Architecture and stack are in [architecture.md](architecture.md).

Source: reference issue [#3](https://github.com/Rezouce/kanbai/issues/3).

## Repository rules: `.kanbai.yaml`

At the root of the repository's default branch. A repository without a valid `.kanbai.yaml` **cannot be followed**; KanbAI explains why and prints the default file below.

```yaml
version: 1
types:
  feature: { storyPoints: required }
  bugfix: { storyPoints: optional }
  technical-debt: { storyPoints: required }
  test: { storyPoints: required }
  documentation: { storyPoints: required }
  migration: { storyPoints: required }
  deployment: { storyPoints: required }
teams: [api, web] # optional: only in a repository shared by several teams
```

- Type keys: lowercase kebab-case, `^[a-z0-9]+(-[a-z0-9]+)*$`, at least one type.
- `storyPoints`: `required` | `optional`.
- `teams`: optional list of team keys, same pattern as type keys, at least one, no duplicate. A repository with `teams` is **shared**: each task belongs to one team (see Teams below).
- Unknown keys are errors (strict schema), so typos are caught. Except `approvals` in a type: files written when KanbAI had approvals keep it, and it is accepted and ignored.
- Rule changes apply as soon as they reach the default branch.

## Labels

| Label                                                                      | Meaning                                                                                                                                          | Color                                         |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------- |
| `type:<key>`                                                               | Task type, key from `.kanbai.yaml`                                                                                                               | `#1d76db`                                     |
| `team:<key>`                                                               | Team of the task, key from `teams` of `.kanbai.yaml`; only in a repository with `teams`                                                          | `#006b75`                                     |
| `priority:critical` / `priority:high` / `priority:normal` / `priority:low` | Priority                                                                                                                                         | `#b60205` / `#d93f0b` / `#fbca04` / `#c2e0c6` |
| `sp:<number>`                                                              | Estimated story points. Canonical number: non-negative decimal, no sign, no trailing zeros, no leading zeros (`sp:0`, `sp:0.5`, `sp:3`, `sp:13`) | `#5319e7`                                     |
| `status:in-progress`                                                       | Status In progress, in a repository without native status (see Native status)                                                                    | `#0e8a16`                                     |
| `ready`                                                                    | Ready for work, set and removed by KanbAI                                                                                                        | `#2ea44f`                                     |
| `blocked`                                                                  | Blocked                                                                                                                                          | `#e11d21`                                     |
| `paused`                                                                   | Time tracking paused on an In progress task                                                                                                      | `#bfd4f2`                                     |
| `abandoned`                                                                | Closed without being done                                                                                                                        | `#6a737d`                                     |
| `next-sprint` / `next-sprint:<team>`                                       | Queued for the next sprint of the sprints without team / of team `<team>` (see Sprints)                                                          | `#c5def5`                                     |

`sp:*` and next sprint labels are created on demand. All others are created in every followed repo by KanbAI (label provisioning), when the repo is followed and again when its rules change, so that a type or team added to `.kanbai.yaml` gets its label. Labels KanbAI creates carry the description `Managed by KanbAI`. The `paused` label also explains how to pause and resume from the forge, and the next sprint labels that the sprint start preselects their tasks. Provisioning only creates missing labels: it never deletes, recolors or redescribes an existing one. Label names are matched exactly, but GitHub treats them as case-insensitive: when a GitHub repo has a required label only under another case (`Blocked`), KanbAI cannot create the exact one and GitHub would attach the variant, so provisioning reports it as a case conflict for the caller to warn about, and creating an `sp:*` or next sprint label in that situation is refused until the label is renamed.

## Task model, derived from the issue

- **Status**: closed + `abandoned` → `abandoned`; closed → `done`; open + `status:in-progress` → `in-progress`; open → `todo`. In a repository with native statuses (see Native status), a native status in the Canceled category also makes a closed issue `abandoned`, and one in the In progress category makes an open issue `in-progress`. A merged PR/MR that contains `Closes #n` closes the issue, which makes the task Done: this is intended. To start a task without KanbAI on a GitLab project with native statuses, set its In progress status (from the issue, or a status list of the issue board). On GitLab Free, add a list for the `status:in-progress` label to the project's issue board (label lists are in GitLab Free; on a project with native statuses, KanbAI moves the label to the status when it reads the issue, so such a list empties): dragging an issue into it from the Open list adds the label and nothing else (no assignment, unlike Start); from the Closed list it also reopens the issue; from another label list GitLab removes that list's label (from a `blocked` list, the task is unblocked without the Unblocked comment). KanbAI does not create that list. GitHub Projects columns set a project field, not a label, so they do not change the status.
- **Blocked**: has `blocked`. Independent of status. No restriction while blocked.
- **Paused**: In progress and has `paused` (ignored on a task that is not In progress). Only stops the time tracking (see Time tracking).
- **Type**: the single `type:*` label. **Team**: the single `team:*` label, none when missing; read only in a repository with `teams`, ignored elsewhere. **Priority**: the single `priority:*` label, `normal` when missing. **Estimate**: the single `sp:*` label, none when missing.
- **Assignee**: at most one (GitLab Free limit). KanbAI always sets 0 or 1 assignee; if the forge returns several, use the first and warn. A login the forge cannot assign is refused by both: GitLab has no user with that username (HTTP 404), GitHub rejects the login as an assignee of the repository (HTTP 422). `ForgeClient` reports both as `ForgeUnknownAssigneeError`, and the fake forge does the same for any login other than the current user and the seed's `users`.
- **Anomalies** (task flagged "needs attention", shown in UI and CLI): no type label, several type labels, type not in `.kanbai.yaml`, in a repository with `teams`: no team label (`missing-team`), several team labels (`multiple-teams`), team not in `teams` (`unknown-team`), several priority labels, several or invalid `sp:*` labels, missing Definition of Done section, several assignees.
- **When labels conflict** (anomalies above): several type labels → no type; a single type label whose key is not in `.kanbai.yaml` keeps its key (shown, never Ready); team labels likewise; several priority labels → the most urgent; several or invalid `sp:*` labels → no estimate. Label names are matched exactly (case-sensitive). A `priority:*` label with an unknown value (`priority:urgent`) is ignored.
- **Backlog** = every open issue (not pull/merge requests) of every followed repo. Sorted by priority (critical → low), then by creation date, oldest first, then by issue number. The backlog screen and `kanbai backlog --sort` can sort it instead on the creation date or on the date of the last change (newest or oldest first), ties in that backlog order; the other lists (Kanban, sprint preparation, `kanbai list`) keep the backlog order.
- **Workflow actions** (`TaskWorkflowService`): no transition restriction, any action works from any status. Start adds `status:in-progress`, reopens a closed issue, and assigns the current user when nobody is; when someone else is assigned it refuses with `assigned-to-someone-else` unless the user takes the task over, which makes them the only assignee, or keeps the assignee, which leaves the assignees as they are (the web UI asks which); asking for both is refused with `conflicting-start-options`. To do removes `status:in-progress` and reopens. Done closes and removes `status:in-progress`; an abandoned issue is closed again as completed (GitHub close reason). Reopen reopens and keeps `status:in-progress`, so an issue closed by a merged PR is In progress again. Reopening (by Start, To do or Reopen) and Done also remove `abandoned`, so that the derived status matches the action. Block posts the Blocked comment, then adds `blocked` (refused with `already-blocked`); unblock removes `blocked`, then posts the Unblocked comment (refused with `not-blocked`); neither touches the status labels. Abandon posts the Abandoned comment, adds `abandoned`, removes `status:in-progress`, then closes as not planned (labels before the close, so that a failure never leaves the issue closed without `abandoned`). Pause adds `paused` to an In progress task (refused with `not-in-progress` or `already-paused`); resume removes it (refused with `not-paused`). Start, To do, Done and Abandon also remove `paused`, so that a task never stays paused out of In progress. Block and abandon refuse a blank reason (`reason-required`), a comment cannot be blank (`empty-comment`), an assignee login cannot be blank nor name a user the forge cannot assign (`invalid-assignee`, nothing written). After each action, the task is read again and its readiness synced. In a repository with native statuses, Start, To do, Done, Reopen and Abandon write the native status instead of `status:in-progress` (see Native status).

## Native status

GitLab Premium and Ultimate have a status field on issues (work item status, GitLab 18.4 or later). Where a repository has it, KanbAI reads and writes the In progress status there instead of the `status:in-progress` label, so that the forge's boards, filters and automations see it. Everywhere else (GitLab Free, an older GitLab, GitHub), the label stays.

- **Detection**: the GitLab client asks the host once whether it has native statuses (`KanbaiStatusSupport`: the `workItemAllowedStatuses` field, unknown before 18.4; not an introspection query, which gitlab.com answers from a cache of its whole schema). On such a host, every issue it reads carries its status (`IssueSnapshot.status`, null without one), over GraphQL in the bundles and with one more GraphQL query (`KanbaiIssueStatuses`) after a REST read. Only an answer is kept: a host that does not know the field has none. Any other failure (an HTTP error, another GraphQL error, an answer without the field) fails the read that asked, as a forge error, rather than read In progress tasks without their status; the next read asks again. On a project without statuses (GitLab Free), a REST read does not ask for its issues' statuses: they are null. `ForgeClient.listNativeStatuses(path)` gives the statuses of the project's Issue type (the status widget of `workItemTypes(name: ISSUE)`), kept one minute; null on GitLab Free, which has no status widget. A repository **uses native statuses** when that list has a status in the In progress category (`usesNativeStatus`).
- **Mapping, by category, never by name**: a group can define its own statuses, each in a category. Triage and To do → To do; In progress → In progress; Done → Done; Canceled → Abandoned (Won't do, Duplicate). A status of a category KanbAI does not know says nothing: the state and the labels decide. `paused` and `blocked` stay labels. The `abandoned` label still counts, and Abandon still adds it.
- **Writes** (`IssueUpdate.status`, `workItemUpdate` with the status widget on the work item `gid://gitlab/WorkItem/<issue id>`; the other fields of the update go over REST first, without `state_event`): KanbAI picks, in the category it needs, the status with GitLab's default name (`In progress`, `To do`, `Done`, `Won't do`; case ignored), else the first of the category in the forge's order (`pickNativeStatus`). Start sets an In progress status, unless the issue is open with one already (a custom `In review` stays). To do sets a To do status (else Triage) when the issue is closed or In progress. Done sets a Done status. Reopen of a closed issue sets an In progress status: closing replaced the status, so KanbAI cannot tell what it was, and a task reopened after a merged merge request goes back to In progress, as it does with the label. Abandon posts its comment, adds `abandoned`, sets a Canceled status, then removes `status:in-progress` and `paused`, so `abandoned` still comes before the close. GitLab closes the issue for a Done or Canceled status and opens it for any other: KanbAI never sends a state with a status. Each of these actions also removes `status:in-progress`, after the status: a refused status leaves the label and the GitLab status as they were. What was written before the status stays: Abandon's comment and `abandoned`. KanbAI then reads the task from its state, status and labels as they are: an open issue stays open and keeps its status (In progress or To do) with `abandoned` on it, a closed one reads as Abandoned from that label; a retry sets the Canceled status. When the repository has no status in the category needed (a lifecycle without Canceled status), the action writes the state as without native statuses.
- **Moving from the label**: in a repository that uses native statuses, an open issue that still has `status:in-progress` (started before the repository had them, or labelled by hand) is moved when KanbAI reads it, just before it syncs its readiness (`migrateInProgressLabel`): an In progress status unless it has one, then the label is removed. The status goes first, so that a failure in between leaves the task In progress; a failure is reported as `status-migration-failed`. Until then, the label keeps the task In progress. Label provisioning still creates `status:in-progress`, the fallback when a project goes back to GitLab Free.
- **Closing a task**: on the forge, a Done or Canceled status closes the issue like closing it by hand. It changes nothing to the rules: an agent closes a task with `kanbai done`, never on the forge.
- **GitHub**: GitHub's issue statuses (public preview since 2026-11-23: `Issue.status`, `Repository.planningStatuses`, `setIssueStatus`) are not used yet. GitHub records no event when a status changes (neither the REST timeline nor GraphQL has one), so KanbAI could not replay the In progress periods of the time tracking. GitHub repositories keep the label until GitHub records status changes.

## Issue body template

KanbAI writes this body on creation. Parsing must tolerate edits made on the forge.

```markdown
<!-- kanbai:task v1 -->
## Description

Free Markdown, may be empty.

## Definition of Done

- [ ] First verifiable criterion
- [ ] Second verifiable criterion
```

- Sections are found by their `## Description` and `## Definition of Done` headings (case-insensitive, trimmed). Content of a section runs until the next `## ` heading or the end.
- Parsing details: CRLF line endings are accepted; a heading may be indented up to 3 spaces and end with closing `#`s, as on the forges; `## ` lines and checkbox items inside fenced code blocks and HTML comments (CommonMark rules) are neither headings nor criteria, since the forge does not show them, and `formatIssueBody` closes a code block or HTML comment left open in the description and writes its `## ` headings as `### `, so that the description reads back as one section; when a heading appears twice, the first section is used; without a `## Description` section, the description is the whole body except the Definition of Done section and the marker, its other `## ` sections included with their headings (an issue written on the forge with `## Context`, `## Proposal`… shows them all). Criteria are the checkbox list items of the Definition of Done section (`-`, `*`, `+` or numbered, `[ ]`, `[x]` or `[X]`).
- Files in the description are links to files stored on the forge, written as the forge writes them. On GitLab, KanbAI uploads them to the project's uploads (`TaskWriteService.uploadFile`, `attachFile`) and writes the Markdown GitLab returns (`![name](/uploads/<secret>/name.png)`, a link for a file that is not an image). GitLab serves these links, written relative to the project, under the project id: `https://<host>/-/project/<id>/uploads/<secret>/<file>` (the `full_path` of the upload). The project-path form `https://<host>/<namespace>/<project>/uploads/…` answers 404 for new uploads, so KanbAI opens uploads under the project id (`IssueSnapshot.uploadsUrl`, from the issue's `project_id`; `TaskDetail.uploadsUrl`). GitHub has no API for it: files are added on GitHub (refusal `uploads-unsupported`). Files are limited to 100 MB (`invalid-file` for an empty file, `file-too-large`).
- A missing `## Definition of Done` section is the `missing-dod` anomaly. A section without checkbox items is not.
- On creation, each Definition of Done entry becomes `- [ ] <text>` (an entry already written as a checkbox line is kept, blank entries are left out). Blank = only Unicode whitespace (category Z, plus tabs and line breaks) or zero-width characters (U+200B, U+200C, U+200D, U+2060, U+FEFF).
- On creation, the Definition of Done is optional: without a checkbox item with non-blank text (blank = only Unicode whitespace or zero-width characters), the body gets no `## Definition of Done` section, so the task has the `missing-dod` anomaly and is not Ready until one is added. An edit of the Definition of Done still needs one such item (`dod-required`).
- Both forges render `- [ ]` as checkboxes and allow ticking them.
- Content edits (`rewriteIssueBody`) write the body again with the template. The part not edited keeps its content (ticked criteria included). Text before `## Description` stays before it; every other `## ` section added on the forge (and a duplicate `## Description` or `## Definition of Done`) is kept, in order, after the Definition of Done. A body without `## Description` whose description has `## ` headings of its own is written back without that heading: the description first, headings kept (a `## Description` or `## Definition of Done` inside it becomes `### `, so that reading the body back gives the whole description), then the Definition of Done; without such headings it gets the template. A body without a Definition of Done section gets none unless the edit gives one. An edit that leaves the title and body unchanged writes nothing.
- Concurrent edits on the forge: neither GitHub nor GitLab Free can make an issue update conditional, so KanbAI never writes a body from an old copy. `attachFile` reads the issue again after the upload (which can take minutes) and adds the file to that body. `updateContent` **merges by section and refuses a conflict**: it rewrites the body read just before the write, so the sections it does not change keep what the forge has then; for a field it changes (`title`, `description`, `definitionOfDone`), the caller may give the value its edit started from (`base`), and when the forge has changed that field since, to something else than the new value, the whole update is refused with `content-changed` (`details.fields`) and nothing is written. The web app always sends the base; the CLI, which edits without showing the content first, does not, and writes over what the forge has. The milliseconds between that last read and the write stay unprotected.
- Tasks are created only by `TaskWriteService.createTask`, unassigned or assigned to the single user given (`assignee`, a login the forge checks). Refusal codes: `invalid-title`, `unknown-repo`, `invalid-rules` (missing or invalid `.kanbai.yaml`), `unknown-type`, `invalid-story-points`, `invalid-priority`, `invalid-assignee` (a blank login, or one the forge cannot assign: no issue is created); a content edit also `dod-required` and `content-changed`. Writes on an existing task can also refuse with `task-not-found`.

## Teams

A repository can be shared by several teams, each with its own backlog view and its own sprints.

- The repository declares its teams in `.kanbai.yaml` (`teams`); each task carries one `team:<key>` label. Tasks are created with the team of the user when the repository declares it, else without team (a `missing-team` anomaly to fix).
- The user picks their team once, in the user configuration (`team`, see `architecture.md`). The same key names the team in every repository, so a team key must be written the same way everywhere. The Repositories screen offers the teams the followed repositories declare, and those found in the sprint milestones (`Sprint <N> · <team>`) of the followed repositories that declare no `teams` (`SprintService.sprintTeams`): a team that only runs its sprints in such repositories is listed nowhere else.
- **Team scope**: with a team configured, a task of a repository with `teams` whose single team label names another team declared there is hidden from the backlog, the Kanban, the sprint selection and `kanbai list` / `backlog` / `next`. A task without team label, with several, or with a team the repository does not declare stays visible to everyone, with its anomaly: KanbAI never hides a task it cannot attribute. A hidden task is still shown when asked by reference (task page, `kanbai get`). Repositories without `teams` are never filtered. When the configured team is not in the `teams` of a repository, the backlog warns (`team-not-declared`).
- Without a configured team, nothing is filtered and sprints have no team. When the followed repositories then have only sprints of teams, the sprint list and the Kanban warn `team-not-set`, naming those teams.
- Sprints belong to the configured team: see Sprints. A task of another team cannot enter the sprint (`other-team`), nor a task still in the open sprint of another team (`in-other-sprint`).

## Ready for work

- **Ready for work** = open, not blocked, a `## Definition of Done` section (no `missing-dod` anomaly), exactly one known type label, in a repository with `teams` exactly one known team label. KanbAI has no approvals: a 👍 on an issue means nothing to it, and an `Approvals reset` comment posted by an older KanbAI is an ordinary comment. KanbAI adds or removes the `ready` label each time it computes Ready (backlog load, task detail, refresh, after any write). On GitHub, where label names ignore case, a `Ready` label attached to the issue counts as `ready`: it is neither added again nor left on a task that is not Ready.

## Sprints

- A sprint is a **milestone titled `Sprint <N>`** in every followed repo, `Sprint <N> · <team>` when the user has a team (whether the repo declares `teams` or not, so the sprint keeps one name). This title is the **sprint name**. N is global across followed repos and counted per team: next N = highest N among the milestones of the user's team (titles without team when the user has none), open or closed, + 1. Milestones of other teams are ignored: they are other sprints.
- Sprint milestones are milestones of the repository itself. On GitLab, a milestone of a parent group is not supported: KanbAI does not list it, does not count its issues as attached to the repository's milestone of the same title, and refuses to attach an issue to it or update it, with an error that says the milestone belongs to a parent group (a group milestone is shared by every project of the group, while each repository keeps its own summary). GitLab also refuses to create a project milestone with the title of a group milestone; KanbAI then gives an error that names the group milestone, and the sprint start gives a repo without selected task the `sprint-milestone-not-created` warning. Renaming the group milestone frees the sprint name. KanbAI looks a milestone up by its title before each write, so a milestone renamed meanwhile is never written to.
- One active sprint at a time. Active sprint = the highest N with at least one open milestone. Warn when another N is open too, or when the milestones of the active N disagree (some open, some closed).
- Start: KanbAI creates the milestone in every followed repo, with selected tasks or not (description `Started on YYYY-MM-DD.`; GitLab also `start_date`), assigns the selected issues to them, posts a start comment on each issue. The repos without selected task are written last; when the forge refuses their milestone for good (HTTP 403: an archived repo, read-only access; or 404), the start still succeeds, with a `sprint-milestone-not-created` warning for each one: adding a task of that repo to the sprint creates the milestone. Any other error (an outage) stops the start as incomplete, and a resume creates the milestone. No time of day anywhere, dates are `YYYY-MM-DD` in local time.
- Just before writing, a start (not a resume) reads the sprints again: when a sprint became active or the sprint number was taken since its checks, another start won the race, and it is refused with `sprint-started-meanwhile` before anything is written, rather than adding its tasks to the other start's sprint.
- An interrupted start (a forge error half way) is not rolled back: KanbAI reports what it wrote in each repository. Starting again with the same selection and `resume: N` keeps the milestones, assignments and start comments already there and writes the rest.
- Selection: all open backlog tasks are shown, filterable; a task can be selected only when Ready (otherwise refused with `not-ready`, which lists why). Planned SP per task: prefilled with the estimate, ≥ 0, ≤ estimate when the task has one (a task without estimate may be planned with any value), may be empty only when the type's `storyPoints` is `optional`. A task without estimate cannot be selected when its type requires story points. At least one task.
- Warnings that need explicit confirmation: selected tasks without story points (allowed by their type); capacity deviation (below).
- A task of another team (its single team label names another team the repository declares) cannot be selected or added (`other-team`). Nor can a task attached to the open milestone of a sprint of another team, or of a sprint without team (`in-other-sprint`): taking it would pull it out of that sprint. A repository without `teams` followed by two teams is the case: its tasks carry no team label.
- Adding a task to the active sprint: **Ready is not checked**, a task can always join the sprint under way; the story points its type requires (`missing-story-points`), the team (`other-team`), another team's open sprint (`in-other-sprint`) and a closed milestone (`sprint-milestone-closed`) are. KanbAI posts an "added" comment. Such a task is **Not planned**. A task attached to the milestone on the forge without any KanbAI comment is Not planned too. A task that has a start or added comment of the sprint but is no longer attached (removed from the sprint) is attached again without added comment: it keeps the state it had.
- Removing a task from the active sprint (`SprintService.removeFromActiveSprint`, the backlog context menu, `kanbai sprint remove`): KanbAI posts a "removed" comment, then removes the milestone from the issue (interrupted in between, the task is still in the sprint and removing it again finishes). The closing, the reports and the time tracking no longer see the task (they read the issues attached to the milestone). Its sprint history keeps the sprint, marked removed while the issue is not attached to the milestone again. A removal does not change whether the task is Planned: added back to the sprint (by KanbAI, which then posts no added comment, or by hand on the forge), the task keeps the state it had, Planned or Not planned, and its start values. Refused with `no-active-sprint`, `not-in-sprint` (the issue is not attached to the active sprint milestone), `sprint-milestone-closed`.
- **Next sprint**: the next sprint does not exist on the forge before its start (its milestones are created then). A task is queued for it with the `next-sprint` label, `next-sprint:<team>` for a user with a team (`SprintService.addToNextSprint` / `removeFromNextSprint`, the backlog context menu, `kanbai sprint queue` / `unqueue`). Only an open task can be queued (`task-closed`), not one of another team (`other-team`), in another team's open sprint (`in-other-sprint`) or in the active sprint (`already-in-sprint`: its closing queues it when it is not done), nor twice (`already-in-next-sprint`); taking out a task that is not queued is refused with `not-in-next-sprint`. The sprint start screen preselects the queued tasks (they still need to be Ready); the start removes the label from each task it starts and leaves it on the queued tasks it does not select. Adding a queued task to the active sprint removes the label too. A sprint never started has no milestone and no comment, so it never appears in a task's sprint history.
- Creating a task in the active sprint (`SprintService.createInActiveSprint`, the New task button of the Kanban, `kanbai create --active-sprint`): the task is created as by `createTask`, then added like above, as Not planned with an "added" comment. As for any addition, **Ready is not checked**; the rest is, before anything is written: an active sprint (`no-active-sprint`), story points when the type requires them (`missing-story-points`), a team that is not another team's (`other-team`), a milestone of the sprint that is not closed in the repository (`sprint-milestone-closed`). When the task is created but adding it fails, nothing is rolled back: `SprintAddAfterCreateError` names the task and its last step: `created` (it stays in the backlog), `attached` (in the sprint, Not planned, without its added comment) or `added` (fully in the sprint, only reading it back failed).
- Closing: for each task of the sprint, the user enters Done SP (required, ≥ 0, may exceed the estimate) and Remaining SP (required and > 0 when the task is not Done, must be 0 when Done). An **Abandoned task counts for nothing**: its Done SP and Remaining SP must both be 0 (the closing form shows them read-only), so its revised total is 0, and it needs no comment (its abandon reason is on the forge). The closing form fills a task still To do in advance: Done 0 and Remaining its current estimate (else its estimate at start). Revised total = Done + Remaining. A **comment is required** when the revised total differs from the estimate at start (compare with tolerance 1e-9); a task without estimate at start needs none, nor does an Abandoned task. KanbAI posts a closing comment on each issue; for an issue still open and not Done, its Remaining SP becomes its estimate: KanbAI posts the `KanbAI · Estimate carried over` comment, which marks the carry-over as begun, then replaces the `sp:*` label. A resumed closing that finds the comment of the sprint only writes a label still missing, and nothing once the estimate was changed by hand since the comment; then it writes a summary in each milestone description, sets the milestone due date to the closing day, closes the milestones. A resumed closing writes an estimate already carried over only once (`RepoCloseProgress.reestimated` lists the issues re-estimated by the call, `partlyReestimated` those whose carry-over the call began without finishing). Each issue still open and not Done is also queued for the next sprint: KanbAI adds the next sprint label of the team, unless the issue has it, or GitHub has the label only under another case (the task is then not queued, and `prepareClosing` warns `next-sprint-label-conflict` beforehand; `RepoCloseProgress.carriedOver` lists the issues queued by the call). The label is checked once per repository.
- Closing details (`SprintService.prepareClosing` / `validateClosing` / `close`, `packages/core/src/services/sprint-closing.ts`): the tasks are the issues attached to the active `Sprint <N>` milestones, open and closed, in every followed repo. A task is Planned when it has a start comment and no added comment, whether it was removed from the sprint and put back since or not. Estimate at start: for a Planned task the start comment's; for a Not planned task the added comment's, else the start comment's, and the current estimate only for a task without any start or added comment (attached on the forge). A recorded `-` stays empty, even when the task was estimated since. Status at end is the status read from the forge at closing time; Abandoned counts as not Done. Codes: `done-required`, `done-invalid`, `done-negative`, `done-must-be-zero` (an Abandoned task), `remaining-required`, `remaining-invalid`, `remaining-must-be-positive`, `remaining-must-be-zero` (a Done or Abandoned task), `comment-required`, plus `missing-entry`, `duplicate` and `not-in-sprint` for the entry list, and `corrupted-records` for a task whose start or added comment has an intact header but cannot be read (its start values are unknown; `acceptCorruptedRecords` closes it anyway, as Not planned). Values are written in the canonical SP format, so `0.1 + 0.2` is written `0.3`, and checked as written: a Remaining SP of `0.0000002` is written `0`, so it is refused for a task that is not Done. `validateClosing` makes the checks of `close` without writing, and gives each check the revised total the closing would write (Remaining counted 0 for a Done task, both counted 0 for an Abandoned one; the posted value for a task that already has its closing comment; null while the entry is missing or its story points are refused). Writes go repo by repo: closing comments, then one milestone update (description, due date, closed). A failure half way is not rolled back (`SprintCloseIncompleteError` reports what was written); closing again keeps the closing comments already posted (those tasks need no entry), writes the rest, and keeps the closing date of a milestone already closed.
- Consistency (`SprintService.checkConsistency(n)`, `packages/core/src/services/sprint-consistency.ts`): compares, per repo, the closing comments of sprint N with the milestone summary. Mismatches: `missing-summary` (closed milestone without summary), `corrupted-summary`, `missing-comment` (row without closing comment), `corrupted-comment`, `missing-row` (closing comment without row), `differing-values` (statuses, SP values or Planned). Titles are not compared, since they change. A repo whose issues or comments cannot be read is reported as a repo warning; the other repos are still checked.
- Sprint history is read back from the comments; the milestone summary is a second copy. When both disagree, KanbAI warns.

### Generated comments (exact format, visible)

KanbAI parses these back, so the format is a contract. Every header names the sprint by its sprint name: `**KanbAI · Sprint 12 · api · start**` for team `api`, `**KanbAI · Sprint 12 · start**` without team; the examples below use the form without team. A record belongs to a sprint when both the number and the team match. Empty values are written `-`. Statuses are written `To do`, `In progress`, `Done`, `Abandoned`, `Not planned`. Numbers use the canonical SP format.

Start:

```markdown
**KanbAI · Sprint 12 · start** (generated by KanbAI, do not edit)

| Status at start | Estimated SP | Planned SP |
|---|---|---|
| To do | 5 | 3 |
```

Added during the sprint:

```markdown
**KanbAI · Sprint 12 · added** (generated by KanbAI, do not edit)

| Status at entry | Estimated SP |
|---|---|
| In progress | 2 |
```

Removed from the sprint:

```markdown
**KanbAI · Sprint 12 · removed** (generated by KanbAI, do not edit)

| Status at removal |
|---|
| In progress |
```

Closing:

```markdown
**KanbAI · Sprint 12 · closing** (generated by KanbAI, do not edit)

| Status at start | Status at end | Estimated SP at start | Planned SP | Done SP | Remaining SP | Revised total |
|---|---|---|---|---|---|---|
| To do | Done | 5 | 3 | 5 | 0 | 5 |

Hours: 5.5

Comment: Estimate revised after the schema migration.
```

(`Comment:` line omitted when there is no comment. Older records omit the `Hours:` line. `Status at start` is `Not planned` for Not planned tasks.)

Block / unblock / abandon:

```markdown
**KanbAI · Blocked** (generated by KanbAI)

Waiting for the staging database.
```

```markdown
**KanbAI · Unblocked** (generated by KanbAI)
```

```markdown
**KanbAI · Abandoned** (generated by KanbAI)

Duplicate of #42.
```

Estimate carried over at sprint closing:

```markdown
**KanbAI · Estimate carried over** (generated by KanbAI)

Sprint 12 closed with 2 remaining story points: the estimate is now 2 (was 5).
```

The text starts with the sprint name (`Sprint 12 · api closed with …` for team `api`). A comment
written when KanbAI had approvals goes on with `Approvals are kept.` and a `Content changed before:`
line: both are ignored.

Milestone description after closing:

```markdown
Started on 2026-11-02. Closed on 2026-11-16.

**KanbAI · Sprint 12 · summary** (generated by KanbAI, do not edit)

| Issue | Title | Planned | Status at start | Status at end | Estimated SP at start | Planned SP | Done SP | Remaining SP | Revised total |
|---|---|---|---|---|---|---|---|---|---|
| #12 | Add login rate limit | yes | To do | Done | 5 | 3 | 5 | 0 | 5 |
```

When the sprint's start date is unknown, the description records only the closing date.

Reading these formats back (`packages/core/src/domain/sprint-records.ts`):

- A comment is a KanbAI record only when its first non-blank line is exactly a KanbAI header.
  Anything else, including human comments that mention a sprint, is ignored.
- Line endings (CRLF) and spaces around table cells are tolerated. Column names, statuses and
  numbers are strict: a sprint comment or summary with an intact header but an unreadable table is
  reported as corrupted so callers can warn.
- In the summary, `|` and `\` in a title are escaped as `\|` and `\\`, and line breaks become
  spaces. The closing `Comment:` runs to the end of the comment and may span several lines.
- In a milestone description, the dates and the summary are found anywhere in the text, so text
  added by hand around them does not break parsing. Writing the description replaces it whole, so
  that text is lost at sprint closing.

## Time tracking

KanbAI stores no timer: the forge history is the record (`packages/core/src/domain/time-tracking.ts`, `packages/core/src/services/sprint-time.ts`).

- A task is **tracked** while it is open, is In progress (`status:in-progress`, or a native status in the In progress category) and has neither `paused` nor `blocked`. The tracked periods are replayed from the label events, the close and reopen events of the issue (`ForgeClient.listLabelEvents`, `listStateEvents`: GitHub timeline `ClosedEvent` / `ReopenedEvent`, GitLab `resource_state_events`) and, for an issue with a native status, the native statuses set (`listStatusEvents`: the GitLab system notes `set status to **<name>**`, whose category is that of the project's status with that name now, case ignored; a status renamed or deleted since counts as not In progress). The events of one instant count as one change, so that the label removed when the status replaces it leaves no gap. The issue as it is now has the last word: a period the events leave open while the issue is not tracked any more ends at the last event.
- Only Monday to Friday, 09:00 to 17:00 in the local time zone, counts. On either forge, add the `paused` label to pause and remove it to resume. A blocked task accrues time again once it is unblocked and unpaused.
- **Time of a task in a sprint**: the tracked time from the sprint start (the earliest start comment, else the earliest added comment, else the milestone start date in the working-hours time zone), or from the closing comment of an earlier sprint posted on the task later, so that no time counts in two sprints, up to the closing (or now for an open sprint). Only the tasks attached to the sprint milestones count. The time goes to the task's current assignee; a task without assignee counts as unassigned.
- **Closing**: the tracked hours of each task can be corrected before closing (including setting them to zero). The closing request accepts optional hours overrides per issue. Invalid, duplicate or out-of-sprint entries prevent closing. The closing comment preserves the confirmed hours if writing the milestone fails. A retry keeps hours already confirmed by a closing comment.
- **Effective hours**: after closing, the web report accepts optional worked hours per person and allocates them in proportion to the confirmed task hours of that person. The report sums the shares by repository and type. It keeps the inputs only in the open page.
- Hours are rounded to 0.01 and written in the canonical number format (`7.5`, `12`).
- **Time report** (`SprintService.timeReport(n)`, `GET /api/sprints/:n/time`, `kanbai sprint time`): for an open sprint, computed live (`source: "live"`); for a closed sprint, read from the milestone time sections (`source: "closing"`). A closed milestone without time section gives `missing-time`, an unreadable one `corrupted-time`; its tasks are then missing.

The closing writes a time section in every milestone description, after the summary. It lists the repository's tasks with positive confirmed hours. Empty assignees and types are written as `-`.

```markdown
**KanbAI · Sprint 12 · time** (generated by KanbAI, do not edit)

| Issue | Type | Assignee | Hours |
|---|---|---|---|
| #12 | feature | robert | 20 |
```

It is read back like the summary: found anywhere in the description, strict columns and numbers, corrupted when the header is intact but the tables cannot be read.

## Capacity, expected status, meeting report

- Capacity history: for each of the last 4 closed sprints of the user's team (fewer if fewer exist), sum of Done SP of **planned** tasks across all repos; Not planned Done SP shown separately.
- Capacity warning: average = mean of those sums; warn when `abs(planned - average) / average > 0.1`; no warning when no closed sprint or average = 0.
- Expected status (meeting report): `Not planned` for Not planned tasks; `In progress` when planned SP < estimate at start, or when both are empty; otherwise `Done`. A block never changes it.
- Meeting report columns: repository, issue, title, type, assignee, status at start, status at end, expected status, relevant comments (block reasons during the sprint, closing comment, abandon reason), estimated and planned SP, Done SP, Remaining SP and revised total. Never the Definition of Done. Works for the active sprint (end values `-`) and closed sprints, with the current filters.
- Implementation (`SprintService.capacityHistory` / `meetingReport`, pure `capacityWarning` and `expectedStatus`, `packages/core/src/services/reports.ts`):
  - A sprint's tasks are the issues attached to its `Sprint <N>` milestones plus the issues of their summary rows, so that a task moved to a later sprint after the closing still counts. Planned = the closing record's `Status at start` is not `Not planned`.
  - Closing values come from the closing comment. When it is missing or corrupted, they come from the summary row, with a `summary-fallback` warning. A task of a closed milestone with neither is left out with `missing-closing`; a closed milestone without a readable summary gives `missing-summary` / `corrupted-summary`.
  - Only sprints whose milestones are all closed count. Capacity throws on forge errors (a partial capacity would be wrong); the meeting report reports an unreadable repository as a repo warning and shows the others.
  - `capacityWarning` compares with a tolerance of 1e-9, so exactly 10 % never warns. `SprintService.previewStart` returns the history it used (`capacity`) and raises `capacity-deviation` from it.
  - Expected status: when only one of planned SP and estimate at start is empty, the task is expected Done.
  - Relevant comments: `KanbAI · Blocked` reasons whose comment date (local) falls between the start and closing dates of the repository's milestone, the reason of the last `KanbAI · Abandoned` comment in that same window when the task ends Abandoned (a last one without reason gives none), and the closing comment. Without a closing record (active sprint), start values are read like the closing does.
  - Filters: repository, type (`null` = no type), assignee (`null` = unassigned), status at end. On a task not closed yet, the status at end filter uses the current status, which the closing will write.
