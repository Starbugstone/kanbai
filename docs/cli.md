# KanbAI CLI

`kanbai` calls the `@kanbai/core` services directly and reads and writes GitHub or GitLab with the
`gh` / `glab` login: no server needs to run. Everything the web UI does is a command, except
starting and closing a sprint: those stay in the web UI (`kanbai serve`) on purpose, as team
decisions nobody scripts. It is written for humans (text output) and for AI agents (`--json`). The contract below (commands, exit codes, JSON
shapes) is stable; fields are only ever added. The text output is for humans and may change.

Implemented in `packages/cli/src/`. The JSON shapes are TypeScript types exported from `kanbai`
(`packages/cli/src/output.ts`); the types they reference (`TaskDetail`, `BacklogItem`,
`RepoWarning`, `FollowedRepository`, …) are the ones of `@kanbai/core`. The workflow an agent
follows with these commands is in [agent-guide.md](agent-guide.md), also printed by
`kanbai help agents`.

`packages/cli/src/docs.test.ts` checks that the commands and flags of the headings below, and the
`kanbai` commands of the agent guide, are the ones `kanbai --help` lists.

## Conventions

- **Task reference**: `<repo-path>#<number>` (`acme/api#12`, `group/sub/web#7`). Prefix it with
  `<host>/` (`gitlab.example.com/group/sub/web#7`) only when two followed repositories share the
  path; otherwise the CLI exits 2 with `ambiguous-repo`. Hosts and paths compare
  case-insensitively.
- **Repository** (`--repo` of `create`, `backlog`, `sprint show` and `sprint report`,
  `repo remove`, `repo rename`, `repo users`): its path, its host and path, or a repository URL.
- **`--json`** on every command: stdout is then one JSON document, pretty-printed. Warnings are in
  the document, not on stderr.
- **Errors**: on stderr. With `--json`, one line `{"error":{"code":"...","message":"...","details":...}}`
  (`CliErrorOutput`); `details` depends on the code, `null` when there is nothing more.
- **Reads write to the forge.** `list`, `backlog`, `get` and `sprint show` bring each task they
  read in line: its `ready` label, and on a GitLab project with native statuses an open issue that
  still has `status:in-progress` gets an In progress status and loses the label (see Native status
  in [forge-conventions.md](forge-conventions.md)), whichever tasks the command then shows. A
  failure is a warning (`readiness-sync-failed`, `status-migration-failed`), not an error.
- **Finishing a task.** A task worked on in a branch is finished by a pull/merge request whose
  description contains `Closes #<number>`; merging it closes the issue, which makes the task Done.
  `kanbai --help`, `kanbai list` and `kanbai start` say so. `kanbai done` is for a task finished
  without one.

### Exit codes

| Code | Meaning                                                                                                                                                                                                                                                                                                                                                                                                             |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0`  | Success.                                                                                                                                                                                                                                                                                                                                                                                                            |
| `1`  | Business refusal: the code of the service (`missing-rules`, `not-followed`, `task-not-found`, `assigned-to-someone-else`, `already-blocked`, `unknown-type`, `no-active-sprint`, `missing-story-points`, `sprint-not-found`, …), `no-sprint`, `label-case-conflict`, or what a poker room refuses (`not-seated`, `room-closed`, `round-changed`, `round-revealed`, `spectator`, `wait-timeout`, …).                 |
| `2`  | Usage error: `usage` (commander errors, missing or conflicting options), `invalid-ref`, `invalid-repo`, `invalid-repo-url`, `ambiguous-repo`, `file-unreadable`, `invalid-forge-mode`, `invalid-fake-seed`, `invalid-config`, `port-in-use`, `port-unavailable`, `web-app-missing`, and for the poker commands: `poker-url-missing`, `invalid-poker-url`, `invalid-card`, `invalid-reason`, `reason-not-allowed`.   |
| `3`  | Forge or authentication error (`forge-auth`, `forge-forbidden`, `forge-rate-limit`, `forge-not-found`, `forge-error`), a write stopped half way (`sprint-start-incomplete`, `sprint-close-incomplete`, `sprint-add-incomplete`), `poker-unreachable` or `poker-error` (the poker room does not answer, or answers something else), or `internal-error` for anything unexpected (secrets redacted from the message). |

`forge-auth` details carry `login`, the command to run (`gh auth login --hostname <host>` /
`glab auth login --hostname <host>`), when logging in again is the fix. `forge-forbidden` means the
forge accepted the token but refused the action (the account lacks the permission): no `login`.

A forge error does not mean nothing was written. `sprint-start-incomplete` and
`sprint-close-incomplete` carry `details.progress`, what was written per repository.
`sprint-add-incomplete` (`kanbai create --active-sprint`) means the task was created:
`details.task` names it, `details.step` says how far it went. Never run the creation again, which
would create a second issue; the message says what is left to do on that task.

### Environment

| Variable              | Effect                                                                                                                  |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `KANBAI_CONFIG`       | Configuration file (the followed repositories). See [architecture.md](architecture.md#user-configuration).              |
| `KANBAI_TOKEN_<HOST>` | Token for a host, instead of `gh` / `glab`.                                                                             |
| `KANBAI_DOCKER`       | `1` in the Docker image: tokens come from `KANBAI_TOKEN_<HOST>` only, never from `gh` / `glab`.                         |
| `KANBAI_FORGE`        | `real` (default) or `fake`.                                                                                             |
| `KANBAI_FAKE_SEED`    | With `KANBAI_FORGE=fake`: JSON seed of the in-memory fake forge (`FakeForgeSeed`). Writes last as long as the command.  |
| `KANBAI_POKER_URL`    | `kanbai serve` links the room origin, with `POKER_HOST_KEY` only. Poker commands use the full team link.                |
| `POKER_HOST_KEY`      | `kanbai serve` only, with `KANBAI_POKER_URL`. Signs one-time poker launches: the same random value as the poker server. |
| `KANBAI_POKER_TOKEN`  | The seat of the poker commands, as `kanbai poker join` printed it (`--token` wins).                                     |
| `KANBAI_URL`          | `kanbai poker join --local` only: the running `kanbai serve` (default `http://127.0.0.1:4242`, `--kanbai-url` wins).    |

## Commands

### `kanbai repo add <url> [--forge github|gitlab]`

Follows a repository. `--forge` is required for hosts other than `github.com` and `gitlab.com`.
A URL whose host is not a host name with an optional port (user info such as
`git@gitlab.com@evil.example:acme/api`, characters other than letters, digits, dots and hyphens) is
refused with `invalid-repo-url` (exit 2).
Prints `RepoAddOutput`:

```ts
interface RepoAddOutput {
  repo: RepoRef; // as saved, path spelled the way the forge returns it
  alreadyFollowed: boolean;
  rules: RepoRules;
  labels: ProvisionLabelsResult; // { created, caseConflicts }
}
```

A repository without `.kanbai.yaml` is refused (exit 1, `missing-rules`): the text output prints
where to commit the file (root of the default branch) and the default `.kanbai.yaml`; with
`--json`, `details` carries `file`, `defaultBranch` and `defaultRules`. An invalid file is refused
with `invalid-rules`, `details.errors` listing the problems.

### `kanbai repo list`

`RepoListOutput`: `{ repos: FollowedRepository[] }`, in configuration order, each with its display `name` (null when none) and its rules
read again: `{ status: 'ok', rules }`, `missing-rules` (with `file`, `defaultBranch` and
`defaultRules`), `invalid-rules` (with `errors`) or
`unreachable` (with `message`).

### `kanbai repo remove <repo>`

`RepoRemoveOutput`: `{ repo: RepoRef }`. Refused with `not-followed`.

### `kanbai repo rename <repo> [<name>] [--clear]`

Sets the display name of a followed repository, shown by the web UI instead of its path, or
removes it with `--clear`. Exactly one of `<name>` and `--clear`, otherwise exit 2. Only the
configuration file changes. `RepoRenameOutput`: `{ repo: RepoRef; name: string | null }`. Refused
with `not-followed`.

### `kanbai repo users <repo>`

`RepoUsersOutput`: `{ repo: RepoRef; users: ForgeUser[] }`, the users a task of the repository can
be assigned to (`kanbai assign`).

### `kanbai team [<key>] [--clear]`

Shows the team of the user, sets it with `<key>` (lowercase kebab-case: a team key of the `teams`
of a `.kanbai.yaml`, or a team whose sprint milestones run in repositories without `teams`), or removes it with `--clear`; `<key>` and `--clear` together exit 2. Only
the configuration file changes. In a repository shared by several teams, the backlog, `list` and
the sprints then show the tasks and the sprints of that team (see Teams in
[forge-conventions.md](forge-conventions.md)). `TeamOutput`: `{ team: string | null }`. Refused
with `invalid-team`.

### `kanbai list`

The tasks an agent may take: To do, unassigned, not blocked tasks of the active sprint of the
user's team, in backlog order. `AvailableTasksOutput`:

```ts
interface AvailableTasksOutput {
  sprint: number | null; // null: no active sprint, items is empty
  team: string | null; // the team of the sprint, null when the user has none
  items: BacklogItem[];
  warnings: RepoWarning[];
  finish: string; // how to finish a task
}
```

### `kanbai backlog [--repo …] [--type …] [--untyped] [--priority …] [--status …] [--assignee …] [--unassigned] [--ready | --no-ready] [--blocked | --no-blocked] [--sort …]`

Every open task of every readable followed repository, in backlog order unless `--sort` says otherwise, without the tasks of
other teams (see `kanbai team`), with the filters of the backlog screen of the web UI. `--repo`, `--type`, `--priority`, `--status` and `--assignee` can be
repeated or given comma-separated values (`--priority high,critical`); values of one filter
combine with "or", filters with "and". `--untyped` adds the tasks without a type to the `--type`
values (the "No type" choice of the UI), `--unassigned` adds the unassigned tasks to the
`--assignee` values (a leading `@` is dropped; `@me` is you, the user of the `gh` / `glab` login of each
host of the repositories in scope, as with `gh --assignee @me`, matched on the repositories of
that host only; a host where your user cannot be
read is left out, and the command fails only when no host answers). `--priority`: `critical`, `high`, `normal`, `low`.
`--status`: `todo`, `in-progress` (the backlog holds open tasks only). The Needs attention button of
the backlog screen is `--no-ready --no-blocked`. `--sort`, the sort choices of the backlog screen: `priority` (backlog
order, the default), `newest` or `oldest` (creation date), `recently-updated` or
`least-recently-updated` (date of the last change on the forge); ties of a date sort stay in
backlog order. `BacklogOutput`: `{ items: BacklogItem[]; warnings: RepoWarning[] }`.

Repositories that cannot be read are reported in `warnings` (on stderr in text mode), never as
an error.

### `kanbai reviews [--hide-approved]`

The open pull requests (GitHub) and merge requests (GitLab) of every readable followed
repository that wait for your approval: not drafts, not authored by you, and without your
approval, oldest first. Your approval is your latest review on GitHub (an approval dismissed by a
new push no longer counts) and your approval on GitLab. `--hide-approved` leaves out the
requests the forge says have the approvals they need to be merged: on GitHub, the review
decision is Approved (never when no branch rule requires a review); on GitLab, the approval rules
are met (Premium, Ultimate), or at least one user approved when no rule requires approvals
(Free). `ReviewsOutput`: `{ items: PendingReview[]; warnings: RepoWarning[] }`, where
`PendingReview` is
`{ ref, repo, number, title, url, author, createdAt, updatedAt, approvedBy: string[], approved: boolean }`
and `ref` is `acme/api#12` for a pull request, `group/web!12` for a merge request. The text
output prints one line per request: reference, approvals (`2 approvals`, or `approved`), author,
title and link. Repositories that cannot be read are reported in `warnings`.

### `kanbai get <ref>`

`TaskOutput`: `{ task: TaskDetail; warnings: RepoWarning[] }`, the full detail (description,
Definition of Done criteria, comments with parsed KanbAI records, block history, sprint
history, linked pull/merge requests, time tracking). The text output prints the title, status
(with `paused` and `blocked`), labels (type, team, priority, estimate, blocked, ready), assignee,
milestone, the working hours tracked (`running` while it counts), Ready for work, anomalies,
the linked pull/merge requests (one `Pull request: <url> (open|merged, closes the task|mentions the task)`
line each, `Merge request:` on GitLab: the open or merged ones that close the issue, then those that
only mention it; in `--json`, `task.linkedChangeRequests` is
`{ url: string; path: string; number: number; title: string; merged: boolean; closes: boolean }[]`:
`path` is the request's repository, another one when a request elsewhere mentions the task, and
`closes` false when it only mentions it), description, the Definition of Done as a checklist and the comments. `task.timeTracking` is
`{ running: boolean; intervals: { from: string; to: string | null }[] }`: the periods the task
was In progress and neither paused nor blocked, the last one with `to: null` while it runs. Only
working hours count (Monday to Friday, 09:00 to 17:00).

### `kanbai create --repo <repo> --title <t> --type <key> [--team <key>] [--priority p] [--story-points n] [--assignee <login>] [--description <md> | --description-file <path>] [--dod <criterion>… | --dod-file <path>] [--active-sprint]`

Creates a task. The Definition of Done is optional, from `--dod` (repeatable) or `--dod-file`, not both: without it the body has no Definition of Done section, so the task needs attention and is not Ready until one is added. A `--dod-file`
holds either one criterion per line (blank lines ignored, a leading list marker such as `- ` or `1. ` removed), or a Markdown checklist: when the file
has checkbox items (`- [ ] …`, `* [x] …`, `1. [ ] …`), only those are criteria, as written (a
ticked item stays ticked), and its other lines are ignored. File paths are relative to the
current directory. In a repository with `teams`, the task gets the `team:*` label of `--team`,
else of the user's team when the repository declares it, else none. `--assignee` creates the task
assigned to that user (a leading `@` is dropped, `@me` is you, the user of the `gh` / `glab` login of
the repository's host; `kanbai repo users` lists the logins); without it, the task is unassigned.
Prints `TaskOutput` for the new task. Refusals: `unknown-type`, `unknown-team`, `invalid-title`,
`invalid-story-points`, `invalid-assignee` (blank, or a login the forge cannot assign), …

With `--active-sprint`, the task is also added to the active sprint, as Not planned, without the
Ready check (as `sprint add`), and the output is `SprintAddOutput` (see `sprint
add`). Refused before anything is written with `no-active-sprint`, `missing-story-points` (the
type requires story points), `other-team` or `sprint-milestone-closed`. A task created but not
returned fails with `sprint-add-incomplete`, `details.task` naming it and `details.step` the last
step done (`created`, `attached` or `added`): do not run the command again.

### `kanbai edit <ref> [--title <t>] [--description <md> | --description-file <path>] [--dod <criterion>… | --dod-file <path>] [--type <key>] [--team <key>] [--priority p] [--story-points n | --no-story-points]`

Changes what is given, and only that. `--dod` and `--dod-file` read like those of `create` and
replace every criterion; write `- [x] text` to keep a criterion ticked. `--no-story-points`
removes the estimate. Each part is one forge write, in this order: content (title, description,
Definition of Done), type, team, priority, story points. A refusal stops there, and the parts already
written stay; the refusal message ends with what was already written (`Already written: content.`).
Exits 2 when nothing is given. `TaskOutput`, as read
after the last write. Refusals: `invalid-title`, `unknown-type`, `unknown-team`,
`invalid-story-points`, …

### `kanbai start <ref> [--take-over | --keep-assignee]`

Moves the task to In progress and assigns it to the current user. Refused with
`assigned-to-someone-else` when someone else is assigned, unless `--take-over` (you become the
only assignee) or `--keep-assignee` (the assignees are left as they are). Both: exits 2. `StartOutput`:
`TaskOutput` plus `finish`, how to finish this task (`Closes #<number>`).

### `kanbai pause <ref>` / `kanbai resume <ref>`

`pause` stops the time tracking of a task In progress (adds `paused`), for example when you
switch to another task; `resume` starts it again (removes `paused`). `start`, `todo`, `done` and
`abandon` remove `paused` too. A blocked task is not tracked either. On the forge, adding or
removing the `paused` label does the same. `TaskOutput`. Refused with `not-in-progress`, `already-paused`,
`not-paused`.

### `kanbai todo <ref>` / `kanbai done <ref>` / `kanbai reopen <ref>`

`todo` moves the task back to To do (removes `status:in-progress`, reopens a closed issue). `done`
closes the issue as completed: for a task finished without a pull/merge request. `reopen` reopens
a Done or Abandoned task: In progress when it still has `status:in-progress`, To do otherwise.
In a GitLab project with native statuses (Premium), these commands, `start` and `abandon` set the
issue's status instead of the label, and `reopen` of a closed task gives In progress. `reopen` of
an open task keeps its status; one that still has `status:in-progress` gets the In progress status
at the next read, like any other (see Native status in [forge-conventions.md](forge-conventions.md)).
`TaskOutput`.

### `kanbai abandon <ref> --reason <text>`

Posts the reason, adds `abandoned` and closes the issue as not planned. `TaskOutput`. Refused with
`reason-required`.

### `kanbai assign <ref> [<login>] [--me] [--none]`

Exactly one of `<login>` (a leading `@` is dropped), `--me` and `--none` (removes every assignee);
otherwise exit 2. `kanbai repo users` lists the logins. `TaskOutput`. Refused with
`invalid-assignee` for a blank login or one the forge cannot assign (`details.value` is the login).

### `kanbai comment <ref> (--body <md> | --body-file <path>)`

Posts a Markdown comment. `TaskOutput`. Refused with `empty-comment`.

### `kanbai attach <ref> <file>`

Uploads the file to the forge, then adds its Markdown at the end of the description, in a
paragraph of its own (an image for an image). GitLab only: the file goes to the project's uploads,
like a file dragged into the issue. `AttachOutput`:
`TaskOutput` plus `file: { name, url, uploadsUrl, markdown }` (`ForgeUpload` of `@kanbai/core`),
`name` as the forge stored it, `url` where a signed-in browser opens it
(`https://<host>/-/project/<id>/uploads/<secret>/<file>`). Refused with `uploads-unsupported` on GitHub (no API to upload issue attachments:
add the file on GitHub), `invalid-file` (empty file), `file-too-large` (over 100 MB), both checked
before a regular file is read. An unreadable file exits 2 with `file-unreadable`.

### `kanbai block <ref> --reason <text>` / `kanbai unblock <ref>`

Posts the `KanbAI · Blocked` comment and adds `blocked` / removes `blocked` and posts
`KanbAI · Unblocked`. `TaskOutput`. Refused with `already-blocked`, `not-blocked`,
`reason-required`.

### `kanbai sprint list`

`SprintListOutput`: `{ sprints: Sprint[]; warnings: SprintWarning[]; repoWarnings: RepoWarning[] }`,
highest number first. Only the sprints of the user's team (see `kanbai team`) are listed; without a
team, when the repositories have only sprints of teams, a `team-not-set` warning names them. A sprint
is `active`, `closed` or `mixed` (some milestones open, some closed), with its `team`, its `name`
(the milestone title: `Sprint 12 · api`, `Sprint 12` without team), its repositories and dates.

### `kanbai sprint show [number] [--repo …] [--type …] [--untyped] [--assignee …] [--unassigned]`

The tasks of the active sprint, or of sprint `number`: the Kanban board. `SprintShowOutput`:

```ts
interface SprintShowOutput {
  sprint: Sprint | null; // null: no active sprint and no number given, tasks is empty
  tasks: SprintTaskItem[]; // BacklogItem plus planned (false: added during the sprint)
  sprintWarnings: SprintWarning[];
  warnings: RepoWarning[];
}
```

The filters are those of the Kanban of the web UI, read like those of `kanbai backlog`. The text
output groups the tasks by status. Refused with `sprint-not-found`.

### `kanbai sprint add <ref>`

Adds a task to the active sprint, Ready or not, as Not planned (the `KanbAI · Added to sprint`
comment).
A task taken out of the sprint before is put back with the state it had (Planned or Not planned),
without comment, and `restored` is true.
`SprintAddOutput`: `{ sprint; team; milestoneCreated; restored; task: TaskDetail; warnings }`. Refusals:
`no-active-sprint`, `other-team` (the task belongs to another team), `in-other-sprint` (the task
is in the open sprint of another team),
`missing-story-points`, `already-in-sprint`, `sprint-milestone-closed`.

### `kanbai sprint remove <ref>`

Takes a task out of the active sprint: posts the `KanbAI · Sprint <N> · removed` comment, then
removes the milestone from the issue. The closing no longer sees it; its sprint history shows it
removed. `SprintRemoveOutput`: `{ sprint; team; task: TaskDetail; warnings }`. Refusals:
`no-active-sprint`, `not-in-sprint`, `sprint-milestone-closed`, `task-unavailable`.

### `kanbai sprint queue <ref>` / `kanbai sprint unqueue <ref>`

Queues an open task for the next sprint of your team, or takes it out: adds or removes the
`next-sprint` label (`next-sprint:<team>` with a team). The sprint start preselects these tasks.
`SprintQueueOutput`: `{ team; label; task: TaskDetail; warnings }`. Refusals of `queue`:
`task-closed`, `other-team`, `in-other-sprint`, `already-in-sprint` (the task is in the active
sprint: its closing queues it when it is not done), `already-in-next-sprint`, `task-unavailable`;
of `unqueue`: `not-in-next-sprint`, `task-unavailable`.

### `kanbai sprint report [number] [--repo <repo>] [--type <key>] [--assignee <login> | --unassigned] [--status <status>] [--format text|confluence]`

The meeting report of sprint `number`, by default the highest one (the active sprint, else the
last closed). `SprintReportOutput`: `{ sprint; team; state; startedOn; closedOn; rows:
MeetingReportRow[]; totals: SprintTotals; warnings: ReportWarning[]; sprintWarnings; repoWarnings }`.
`totals` sums the rows, the filters applied: `{ plannedSp; doneSp; notPlannedDoneSp }`, `plannedSp`
over the planned tasks, `doneSp` null while no row has its closing values, `notPlannedDoneSp` the
part of `doneSp` done on Not planned tasks. Each row has the
planned flag, the statuses at start and end, the expected status, the story points (estimate at
start, planned, Done, Remaining, revised total) and the block, abandon and closing comments. The
filters keep the rows of one repository, type, assignee or status at end (`todo`, `in-progress`,
`done`, `abandoned`). Refused with `sprint-not-found`, or `no-sprint` when there is none.
`--format confluence` prints the rows as one XHTML table instead of the text (Project, Issue
linked to the forge, Title, Type, Assignee, Status at end, Expected status, Comments), the
repositories under their display names, a task without assignee as `Unassigned` (`-` when its
issue cannot be read): valid Confluence storage format for its REST API, and a native table once
rendered and pasted in a Confluence page. It cannot be combined with `--json` (exit 2).

### `kanbai sprint time [number]`

The working hours spent during sprint `number`, by default the highest one. `SprintTimeOutput`:

```ts
interface SprintTimeOutput {
  sprint: number;
  team: string | null;
  state: SprintState;
  source: 'closing' | 'live'; // closing: written in the milestones; live: computed up to now
  users: SprintTimeUser[]; // { login: string | null; trackedHours }
  groups: SprintTimeGroup[]; // { repo; type: string | null; trackedHours }
  tasks: SprintTimeTask[]; // { ref; title; type; assignee; trackedHours }
  warnings: TimeReportWarning[];
  repoWarnings: RepoWarning[];
}
```

Hours are decimal numbers (`12.5`) of working hours (Monday to Friday, 09:00 to 17:00). A user
(`login: null` for the tasks without assignee) gets the hours of the tasks assigned to them. For a
closed sprint, the hours are those confirmed or corrected at closing. The hours each person really
worked are not stored: the web sprint report asks for them to spread them over repositories and
types. Refused with `sprint-not-found`, or `no-sprint` when there is none.

### `kanbai sprint capacity`

`SprintCapacityOutput` (`CapacityHistory`): `{ sprints: CapacitySprint[]; warnings: ReportWarning[] }`,
the last 4 closed sprints of the user's team, most recent first, with the Done SP of the planned tasks (the capacity)
and of the Not planned ones apart.

### `kanbai sprint check <number>`

Compares the closing comments of a sprint with the summaries of its milestones.
`SprintCheckOutput`: `{ sprint; team; mismatches: SprintMismatch[]; repoWarnings }`. Refused with
`sprint-not-found`.

### Scrum poker

The poker commands use the room over HTTP and need no forge access. Give the full link from
**Copy team link** with `--url <url>` or `KANBAI_POKER_URL`. Keep the invitation private.
Only `join` sends its `#invite=` value, in the request body. An absent or replaced invitation
returns `invite-required`. Ask the facilitator for a fresh link. Commands after joining can
use the room origin. Without a URL, exit 2 with `poker-url-missing`.

On the machine that runs `kanbai serve` with the room, `kanbai poker join --local` needs no team
link: the CLI asks that KanbAI for a single-use invitation ticket (`POST /api/poker/invite`), trades
it at the room for the current invitation and joins with it. The ticket opens a seat only, never the
facilitator. The room is the one KanbAI links (`url` of the output): give it to the next commands.

KanbAI stores no seat. `kanbai poker join` prints the seat's token (the room's player token); the
other commands take it from `--token <token>`, else `KANBAI_POKER_TOKEN`, and ask the room who it
seats. Anyone holding the token plays from the seat: keep it out of logs. An AI seat's token works
for 4 hours from its join (`expiresAt`), then the room refuses it and removes the seat; join again
for a new one. A seat the room no longer knows (expired, the facilitator removed it) exits 1 with
`not-seated`, `details.reason` being the room's code (`seat-expired`, `unknown-player`). When the
facilitator ended the session (closing clears every seat), it exits 1 with `room-closed` instead.

An **AI seat** (`join --ai`) is shown as AI at the table, and every card it plays needs `--reason`:
which story points it chose and why, in at most 2 sentences and 400 characters (a sentence ends with
`.`, `!`, `?` or `…` followed by a space; `0.5` ends nothing). The room keeps every card and every
reason hidden until the facilitator reveals the cards, so nobody is anchored, then shows the
reasons to everyone. A human seat gives no reason. The steps an agent follows are in
[agent-guide.md](agent-guide.md#scrum-poker).

A room that does not answer exits 3 with `poker-unreachable`, one that answers something else
with `poker-error`. What the room refuses exits 1 with the room's code (`room-closed`,
`round-revealed`, `round-changed`, `spectator`, …), a request it finds malformed exits 2.

The types of the shapes below (`RoomSnapshot`, `TaskSummary`, `TaskDetails`, `Decision`, `Card`)
are those of `@kanbai/poker-server/protocol`; `PlayerView` carries `ai` and `reason` (null until
the reveal, always null for a human).

```ts
interface PokerSeatView {
  playerId: string;
  name: string;
  ai: boolean;
  seated: boolean; // false once the room forgot the seat
  spectator: boolean;
  voted: boolean; // the room hides every card, yours included, until the reveal
  expiresAt: string | null; // when an AI seat's token stops working (ISO 8601), null for a human
}
```

### `kanbai poker state [--url <url>] [--token <token>]`

The output is `{ url: string; room: (RoomSnapshot & { queue: [] }) | Lobby; you: PokerSeatView | null }`.
Without a valid seat, `you` is null and `room` contains only `open`, `name` and `playerCount`.
Seated players see the current task, players, round, votes and decisions. Cards and reasons
stay hidden until reveal. Only the facilitator can read the queue. The CLI keeps `queue: []` for seated players.

### `kanbai poker task [--url <url>] [--token <token>]`

Requires a seat. Returns the information needed for an estimate. `PokerTaskOutput`:

```ts
interface PokerTaskOutput {
  url: string;
  phase: 'voting' | 'revealed';
  round: number; // pass it to vote --round
  task: TaskSummary | null; // null in a free round: nothing to estimate
  details: TaskDetails | null; // description, definitionOfDone (Markdown), status, assignee, types
  detailsError: string | null; // why details is null although there is a task
  cards: Card[]; // 0 0.5 1 2 3 5 8 13 20 40 100 ? coffee
  reasonRules: { maxSentences: number; maxLength: number }; // 2, 400
  decisions: Decision[]; // estimates decided in this session, newest first: the team's scale
  you: PokerSeatView | null;
  next: string; // what to do next: the vote command line when it is your turn (without credentials)
}
```

The room reads the issue through KanbAI when a task is put on the table: the command waits up to
3 seconds for that read to finish.

### `kanbai poker join --name <name> [--ai] [--avatar <avatar>] [--local] [--kanbai-url <url>] [--url <url>] [--token <token>]`

Takes a seat, once the facilitator has opened the room (`room-closed` before), and prints its token.
`--ai` seats an AI agent. `--avatar` is a seat buddy id of the room (`owl`, `fox`, `panda`, …),
picked by the room by default. When the given token still holds a seat, it is kept and nothing is
joined. `--local` invites you through the KanbAI on this machine instead of a team link (`--url`
with it exits 2, `invalid-option`, as does `--kanbai-url` without it). `--kanbai-url` (default
`KANBAI_URL`, else `http://127.0.0.1:4242`) is that KanbAI: exit 3 `kanbai-unreachable` when it
does not answer, exit 1 `poker-not-configured` when it links no room, `invalid-invite-ticket` when
the room does not share its key. `PokerJoinOutput`:
`{ url; you: PokerSeatView; alreadySeated: boolean; token: string; expiresAt: string | null }`.
Without `--json`, the last line is `export KANBAI_POKER_TOKEN=<token>`.

### `kanbai poker wait [--timeout <seconds>] [--url <url>] [--token <token>]`

Waits until a task on the table needs your card (voting, not voted yet, not watching), then prints
`PokerTaskOutput` as `kanbai poker task` does. It asks the room every 2 seconds, which also keeps the
seat in use: the room removes an AI seat that makes no request for 3 minutes. `--timeout` (default 900, at most 86400) ends it with exit 1 `wait-timeout`. Exits 1
with `room-closed` when the facilitator closes the room, `not-seated` without a token or once the
seat is gone (expired included).

### `kanbai poker vote <card> [--reason <text>] [--round <number>] [--url <url>] [--token <token>]`

Plays `<card>` this round, one of the deck (`invalid-card` otherwise, exit 2). An AI seat must give
`--reason`, checked before anything is sent (`invalid-reason`, exit 2, the message says what is
wrong); a human seat must not (`reason-not-allowed`). `--round`, the `round` of `kanbai poker
task`, makes the room refuse the card with `round-changed` once the table has moved on, instead of
playing it on another task. Without `--round`, the CLI reads the current round before voting. Playing again in the same round replaces the card. Refused with
`round-revealed` once the cards are revealed. `PokerVoteOutput`:
`{ url; card: Card; reason: string | null; round: number; task: TaskSummary | null }`, `reason` as
the room stores it (whitespace collapsed), null for a human.

### `kanbai poker leave [--url <url>] [--token <token>]`

Leaves the room; the token then seats nobody. `PokerLeaveOutput`: `{ url; left: boolean }`, `left`
false without a token or when the room no longer seated it.

### `kanbai serve [--port 4242] [--no-open]`

Starts the local server (the JSON API and the web UI) on `127.0.0.1` only, prints its URL and
opens it in the browser, unless `--no-open`. `--port 0` picks a free port. It runs until the
process stops (Ctrl+C). With `--json`, once the server listens, stdout gets `ServeOutput`:

```ts
interface ServeOutput {
  url: string; // http://127.0.0.1:<port>
  port: number;
  forge: 'real' | 'fake';
  warnings?: readonly string[];
}
```

The web app is the one built into the package (`dist/web`). Exits 2 with `port-in-use` when the
port is taken (the message suggests `--port`), `port-unavailable` when it needs privileges,
`web-app-missing` when the package has no built web app (run from the sources without
`pnpm build`), `usage` on a port that is not a number from 0 to 65535. A browser that cannot be
opened is not an error: the URL is printed. The server reads the same environment variables as
the other commands to reach the forges; with `KANBAI_FORGE=fake`, the fake forge's writes last as
long as the server.

It also reads two variables of its own for the [Scrum poker](#scrum-poker) room. With both
`KANBAI_POKER_URL` (the room's address: only its origin is kept) and `POKER_HOST_KEY` (the key the
room was started with), the sidebar shows **Scrum poker**, which opens the room as facilitator,
and `kanbai poker join --local` can ask this server for an invitation. With only one of them, a
blank key, or a URL that is not HTTP(S) without credentials, the server starts without the room
and names the variable in a warning without exposing its value. Text mode prints the warning on
stderr. With `--json`, the warning goes in the `warnings` array on stdout. Without either variable,
the server omits the warning and the array. The routes are in [api.md](api.md#post-apipokerlaunch).

On the real forge and without `--json`, `kanbai serve` also asks GitHub for the latest release of
KanbAI. When it is newer than the running version, stderr gets, after the URL:

```text
A new version of KanbAI is available: 0.2.0 (you have 0.1.0).
Install it with: npm install --global https://github.com/Rezouce/kanbai/releases/download/v0.2.0/kanbai.tgz
Then stop kanbai serve (Ctrl+C) and start it again.
```

When the release has no package uploaded, the install line gives way to its page and the commands
that fetch that version's sources (`refs/tags/`: the tag, even when a branch has the same name):

```text
Its package is not attached yet: see https://github.com/Rezouce/kanbai/releases/tag/v0.2.0. To build that version from the sources, run:
  git clone https://github.com/Rezouce/kanbai.git && cd kanbai
  git checkout refs/tags/v0.2.0
then, as its README says, enable Corepack and run the build commands that follow the clone.
```

The check runs in the background once the URL is printed: the command does not wait for it. It
waits 3 seconds at most and prints nothing when GitHub cannot be reached.

### `kanbai help [topic…]`

`kanbai help` prints the same text as `kanbai --help`, and `kanbai help` followed by a command
the same as that command's `--help` (`kanbai help repo add` as `kanbai repo add --help`), with
`--json` too (`kanbai repo add --help --json` prints the `HelpOutput` of `repo add`). `kanbai help agents` prints the agent guide
([agent-guide.md](agent-guide.md)) as Markdown. With `--json`, `HelpOutput`:

```ts
interface HelpOutput {
  topic: string | null; // 'agents', a command ('repo add'), null for the program
  text: string; // Markdown for 'agents', the help text otherwise
}
```

An unknown topic exits 2 with `usage`.
