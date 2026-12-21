# KanbAI JSON API

The local server started by `kanbai serve` answers on `http://127.0.0.1:<port>` (default 4242).
The web app calls it through the typed client `hc<AppType>` (`packages/web/src/api.ts`). Routes are
in `packages/server/src/app.ts` and `packages/server/src/routes/`.

## Conventions

- **Origin.** Requests must be sent to `127.0.0.1:<port>` or `localhost:<port>`. Every method other
  than GET and HEAD needs `Origin: http://127.0.0.1:<port>` (or the `localhost` one). An API
  request whose `Sec-Fetch-Site` is `cross-site` or `same-site` is refused whatever its method,
  since some GET routes write to the forge. Otherwise: 403 `forbidden-host` / `forbidden-origin` /
  `forbidden-site`.
- **Bodies** are JSON (`Content-Type: application/json`). Routes that take a body require one, `{}`
  included, and refuse fields they do not know.
- **Errors** are `{ "error": { "code", "message", "details" } }`. `message` is English and can be
  shown as is.

| Status | When                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 400    | `invalid-request`: params, query or body do not match the route schema. `details.issues` lists `{ path, message }`, `path` starting with `param.`, `query.` or `json.` (`query.priority.1` is the second `priority` value). Unknown parameters and body fields are refused (a typo is never ignored), and so is a body route called without a JSON `Content-Type`. `bad-request`: malformed JSON.                                                                                                       |
| 404    | `task-not-found`: the repository has no issue with that number. `sprint-not-found`: no followed repository has the `Sprint <N>` milestone. `not-found`: no such route (a task or sprint number that is not a positive integer included).                                                                                                                                                                                                                                                                |
| 409    | A refusal that conflicts with the current state: `not-followed`, `unknown-repo`, `assigned-to-someone-else`, `already-blocked`, `not-blocked`, `label-case-conflict`; for sprints `active-sprint-exists`, `resume-mismatch`, `sprint-started-meanwhile`, `confirmation-required`, `no-active-sprint`, `not-ready`, `other-team`, `in-other-sprint`, `already-in-sprint`, `sprint-milestone-closed`, `sprint-mismatch`.                                                                                  |
| 422    | A refusal of the request as written: `invalid-host`, `forge-required`, `forge-mismatch`, `repo-not-found`, `missing-rules`, `invalid-rules`, `invalid-repo-url`, `invalid-title`, `unknown-type`, `dod-required`, `invalid-story-points`, `invalid-priority`, `invalid-assignee`, `reason-required`, `empty-comment`, `conflicting-start-options`; for sprints `empty-selection`, `invalid-selection`, `task-unavailable`, `missing-story-points`, `invalid-entries`, `ambiguous-repo`, `invalid-repo`. |
| 401    | `forge-auth`: the forge refused the token, or `gh` / `glab` could not give one. `details.login` is the command to run when logging in is the fix.                                                                                                                                                                                                                                                                                                                                                       |
| 403    | `forge-forbidden`: the forge accepted the token but refused the action (the account lacks the permission, a locked issue, a missing token scope). Logging in again does not help: `details` carries `forge` and `host`, no `login`.                                                                                                                                                                                                                                                                     |
| 429    | `forge-rate-limit`, with `Retry-After` when the forge gave a reset time.                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 502    | `sprint-start-incomplete` / `sprint-close-incomplete`: a sprint start or closing stopped half way, `details.progress` says what was written. `sprint-add-incomplete`: a task was created in the active sprint but not returned, `details.task` names it and `details.step` how far it went (`created`, `attached`, `added`). `forge-error`: any other forge failure. 500 `invalid-config` / `internal-error` for local problems.                                                                        |

### Repositories and tasks in URLs

A repository is `/<host>/<path>`, its path **with its slashes, unencoded**; a task adds its issue
number: `/<host>/<path>/<number>`. Actions come after the number.

```
/api/repos/github.com/acme/api
/api/tasks/github.com/acme/api/12
/api/tasks/gitlab.example.com/group/sub/web/7/start
/api/tasks/gitlab.example.com:8443/group/web/7
```

Nested GitLab groups need no encoding, and the typed client fills the `:path{.+}` parameter with
the path as is. The issue number is the last segment before the action and must be a positive
integer, so a repository segment named like an action (`group/start`) is never read as one. Hosts
and paths compare case-insensitively. The forge kind is not in the URL: the repository must be
followed, and its kind is read from the configuration. A repository that is not followed is
refused with 409 `not-followed`.

### Task bodies

Every route that reads or writes one task answers `{ "task": TaskDetail, "warnings": RepoWarning[] }`,
the task as read from the forge right after the write (Ready for work brought in line). `TaskDetail`
is the backlog item plus the content and history:

```json
{
  "task": {
    "ref": "acme/api#12",
    "repo": { "forge": "github", "host": "github.com", "path": "acme/api" },
    "number": 12,
    "title": "Fix the login",
    "url": "https://github.com/acme/api/issues/12",
    "createdAt": "2026-11-01T09:00:00Z",
    "updatedAt": "2026-11-03T10:00:00Z",
    "status": "in-progress",
    "blocked": false,
    "paused": false,
    "type": "bugfix",
    "team": null,
    "priority": "high",
    "estimate": 3,
    "assignee": { "login": "me", "name": "Me", "avatarUrl": "https://…" },
    "milestone": "Sprint 4",
    "otherSprint": null,
    "nextSprintTeams": [],
    "nextSprint": false,
    "missingStoryPoints": false,
    "ready": true,
    "readyReasons": [],
    "anomalies": [],
    "authorLogin": "alice",
    "description": "Some context.",
    "uploadsUrl": null,
    "definitionOfDone": {
      "text": "- [ ] It works",
      "criteria": [{ "text": "It works", "checked": false }]
    },
    "comments": [],
    "blockHistory": [],
    "sprintHistory": [],
    "linkedChangeRequests": [],
    "timeTracking": {
      "running": true,
      "intervals": [
        { "from": "2026-11-03T10:00:00.000Z", "to": "2026-11-03T12:30:00.000Z" },
        { "from": "2026-11-04T08:00:00.000Z", "to": null }
      ]
    }
  },
  "warnings": []
}
```

`team` is the key of the single `team:*` label (null when none or several, and always in a
repository without `teams`). `otherSprint` names the open sprint of another team the task is
attached to (`Sprint 3 · web`), null when it is in none: such a task cannot enter a sprint of the
user's team (`in-other-sprint`). `nextSprintTeams` lists the teams whose next sprint the task is
queued for, from its `next-sprint` labels (null for the label without team); `nextSprint` is true
when it is queued for the next sprint of the user's team. `missingStoryPoints` is true when the task has no estimate and
its type requires story points (a type without `storyPoints: optional`, or no type): it cannot
enter a sprint (`missing-story-points`). `paused` is true for an In progress task with the `paused` label.
`sprintHistory` has one entry per sprint the task was part of, with `removed` true when it was
taken out of that sprint (a removed comment with no start, added or closing comment after it).
`timeTracking` gives the periods the task was tracked (open, In progress, unpaused and unblocked), oldest first,
`to` null for the period still running (see
[forge-conventions.md](forge-conventions.md#time-tracking)). `uploadsUrl` is where the browser
opens the files the description and comments link as `/uploads/<secret>/<file>` (files dragged into
a GitLab issue): `https://<host>/-/project/<project id>`, null on GitHub.
`linkedChangeRequests` lists the open or merged pull/merge requests linked to the issue, those that
close it first: `{ url, path, number, title, merged, closes }`, `path` being the request's
repository (another one when a request elsewhere mentions the issue) and `closes` false when it
only mentions the issue.

Later examples show `{ "task": { … }, "warnings": [] }` for that body.

## Server

### `GET /api/health`

```json
{ "ok": true, "name": "KanbAI", "mode": "real", "pokerUrl": null }
```

`pokerUrl` is the origin of the scrum poker room, or `null` when the server has none. `kanbai serve`
has one only with both `KANBAI_POKER_URL` (an HTTP(S) URL without credentials) and a non-blank
`POKER_HOST_KEY` (`poker: { url, key }` of `createApp`). Health never carries the key.

Without a room, both poker routes below answer 404 `poker-not-configured`.

### `POST /api/poker/launch`

The local sidebar submits a form with no fields. The server answers 303 to
`<room origin>/#launch=<ticket>`: a single-use facilitator ticket valid for 60 seconds,
`<stamp>.<nonce>.<signature>`, the signature being the HMAC-SHA256 (base64url) of
`<stamp>.<nonce>` with the key. `Cache-Control: no-store`. Keep redirect locations out of
diagnostics.

### `POST /api/poker/invite`

For `kanbai poker join --local`, from this machine (local `Origin` required, like every write).
Answers `{ "pokerUrl": "http://localhost:4343", "ticket": "…" }`: a single-use invitation ticket
valid for 60 seconds, signed with `POKER_HOST_KEY` over a distinct `invite.` prefix, so the room
trades it for the team invitation (`POST /api/invite` of the room) and never for the facilitator.
404 `poker-not-configured` without a room. Never log the ticket.

### `GET /api/me`

The current user of every followed host. One host failing does not hide the others.

```json
{
  "hosts": [
    { "ok": true, "forge": "github", "host": "github.com", "user": { "login": "me", "name": "Me", "avatarUrl": "https://…" } },
    { "ok": false, "forge": "gitlab", "host": "gitlab.example.com", "error": { "code": "forge-auth", "message": "…", "details": { "login": "glab auth login --hostname gitlab.example.com" } } }
  ]
}
```

### `POST /api/refresh`

Forgets every cached forge read (tasks, rules, tokens). Body: none.

```json
{ "ok": true }
```

## Repositories

### `GET /api/repos`

Followed repositories, in configuration order, with their rules read again. With `cached=true`
(what the task screens ask for), valid rules read since the last `POST /api/refresh` are reused
and only the others are read from the forge; the Repositories screen leaves it out, to see a
change of `.kanbai.yaml` at once.

```json
{
  "repos": [
    {
      "repo": { "forge": "github", "host": "github.com", "path": "acme/api" },
      "rules": { "status": "ok", "rules": { "version": 1, "types": { "bugfix": { "storyPoints": "required" } } } }
    },
    {
      "repo": { "forge": "gitlab", "host": "gitlab.example.com", "path": "group/web" },
      "rules": { "status": "missing-rules", "file": ".kanbai.yaml", "defaultBranch": "main", "defaultRules": "# KanbAI repository rules.\nversion: 1\n…" }
    }
  ]
}
```

`rules.status` is `ok`, `missing-rules` (with the `file` to commit at the root of
`defaultBranch` and its default content `defaultRules`), `invalid-rules` (with `errors`, each
prefixed with the YAML path of the faulty value: `types.bugfix.storyPoints: …`) or `unreachable`
(with `message`).

### `POST /api/repos`

Follows a repository. `url` accepts what a user pastes (`https://github.com/acme/api`,
`git@github.com:acme/api.git`, `gitlab.example.com/group/sub/web`). `forge` (`github` | `gitlab`) is
required for hosts other than github.com and gitlab.com.

```json
{ "url": "https://gitlab.example.com/group/sub/web", "forge": "gitlab" }
```

201 when newly followed, 200 when already followed:

```json
{
  "repo": { "forge": "gitlab", "host": "gitlab.example.com", "path": "group/sub/web" },
  "rules": { "version": 1, "types": { "bugfix": { "storyPoints": "required" } } },
  "alreadyFollowed": false,
  "labels": {
    "created": [{ "name": "type:bugfix", "color": "#1d76db", "description": "…" }],
    "caseConflicts": []
  }
}
```

Refusals: 422 `invalid-repo-url`, `invalid-host`, `forge-required`, `forge-mismatch`, `repo-not-found`,
`invalid-rules`, and `missing-rules`, whose details carry the file to commit:

```json
{
  "error": {
    "code": "missing-rules",
    "message": "gitlab.example.com/group/sub/web has no .kanbai.yaml. Commit this file at the root of its default branch (main), then follow it again.",
    "details": {
      "repo": { "forge": "gitlab", "host": "gitlab.example.com", "path": "group/sub/web" },
      "file": ".kanbai.yaml",
      "defaultBranch": "main",
      "defaultRules": "# KanbAI repository rules.\nversion: 1\ntypes:\n  …"
    }
  }
}
```

### `GET /api/repos/followed`

`{ "repos": [{ "forge": "github", "host": "github.com", "path": "acme/api" }] }`: the followed
repositories of the configuration, in order, without reading the forge. The task detail finds its
repository there before it starts its forge reads.

### `GET /api/repos/names`

`{ "names": [{ "host": "github.com", "path": "acme/api", "name": "Billing" }] }`: the display names of the configuration, without reading the forge (repositories without a name are left out).

### `PATCH /api/repos/:host/:path`

`{ "name": "Billing" }` saves the display name of a followed repository in the configuration;
`{ "name": null }` or a blank name removes it → 200 `{ "repo": { … }, "name": "Billing" }`. Screens
show it instead of `host/path`. `GET /api/repos` gives each repository its `name` (null when
none). Refusal: 409 `not-followed`.

### `GET /api/repos/:host/:path/users`

`{ "users": [{ "login": "alice", "name": "Alice", "avatarUrl": "https://…" }] }`: the users the forge
lets assign to the repository's issues, as `GET /api/tasks/:host/:path/:number/assignees` gives
them, for the New task dialog. Refusal: 409 `not-followed`.

### `POST /api/repos/:host/:path/uploads`

Stores a file in the uploads of a followed GitLab project, where the GitLab UI puts a file dragged
into an issue. The body is `multipart/form-data` with the file in the field `file`. No issue
changes: the caller writes the Markdown in a description (the web editor puts it at the cursor).
→ 201:

```json
{
  "file": {
    "name": "login_screen.png",
    "url": "https://gitlab.example.com/-/project/1234/uploads/66dbcd21ec5d24ed6ea225176098d52b/login_screen.png",
    "uploadsUrl": "https://gitlab.example.com/-/project/1234",
    "markdown": "![login_screen](/uploads/66dbcd21ec5d24ed6ea225176098d52b/login_screen.png)"
  }
}
```

`name` is the file name as GitLab stored it, `markdown` the link GitLab writes itself (an image
for an image), relative to the project. `url` is where a signed-in browser opens the file, GitLab's
`full_path`; `uploadsUrl` followed by the `/uploads/…` path of `markdown` gives it. Refusals: 409 `not-followed`; 422 `uploads-unsupported`
(a GitHub repository: GitHub has no API to upload issue attachments, `details.forge`),
`invalid-file` (no name or no content), `file-too-large` (over 100 MB, `details.maxSize`); 413
`file-too-large` when the request body itself is over the limit, before it is read; 400
`invalid-request` without a file. A limit of a self-managed GitLab answers 502 `forge-error` with
GitLab's message.

### `DELETE /api/repos/:host/:path`

Unfollows a repository: `DELETE /api/repos/gitlab.example.com/group/sub/web`.

```json
{ "repo": { "forge": "gitlab", "host": "gitlab.example.com", "path": "group/sub/web" } }
```

Refusal: 409 `not-followed`.

## Team

### `GET /api/team`

`{ "team": "api" }`: the team of the user from the configuration, `null` when they have none. In
a repository shared by several teams (`teams` in `.kanbai.yaml`), the backlog and the sprints are
those of this team (see Teams in [forge-conventions.md](forge-conventions.md#teams)).

### `GET /api/team/sprint-teams`

The teams found in the sprint milestones (`Sprint 4 · api`, open or closed) of the followed
repositories that declare no `teams` in `.kanbai.yaml`, so that the user can choose one that no
rules file lists:

```json
{
  "teams": [{ "team": "api", "repos": [{ "forge": "github", "host": "github.com", "path": "acme/api" }] }],
  "warnings": []
}
```

`teams` is sorted by key, each with the repositories where it has a sprint, in configuration
order. A repository whose rules are refused is left out; one whose rules or milestones cannot be
read gives an `unreachable` warning. The milestones are cached like the other sprint reads, until
`POST /api/refresh`.

### `PUT /api/team`

`{ "team": "api" }` saves the team of the user; `{ "team": null }` or a blank key removes it →
200 `{ "team": "api" }`. The key is not checked against the followed repositories. Refusal: 422
`invalid-team` (not lowercase kebab-case).

## Backlog

### `GET /api/backlog`

Open issues of every followed repository with valid rules, without the tasks of other teams, in
backlog order (priority, then oldest first) unless `sort` says otherwise. A repository with `teams` that does not declare the
team of the user gives the warning `team-not-declared`. Every parameter is optional. The filters are repeatable: values of one parameter are alternatives,
different parameters combine. `sort` is given once.

Reading writes to the forge: each task's `ready` label is brought in line, and on a GitLab project
with native statuses an open issue that still has `status:in-progress` gets an In progress status
and loses the label (see "Native status" in `docs/forge-conventions.md`). A failure of either gives
a warning (`readiness-sync-failed`, `status-migration-failed`), never an error.

| Parameter   | Values                                                                                                                                                                     |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `repo`      | `acme/api` or `github.com/acme/api`, case-insensitive                                                                                                                      |
| `type`      | a type key; empty (`type=`) for tasks without a single type                                                                                                                |
| `priority`  | `critical`, `high`, `normal`, `low`                                                                                                                                        |
| `status`    | `todo`, `in-progress` (closed tasks are not in the backlog)                                                                                                                |
| `assignee`  | a login; empty (`assignee=`) for unassigned tasks                                                                                                                          |
| `ready`     | `true`, `false`                                                                                                                                                            |
| `blocked`   | `true`, `false`                                                                                                                                                            |
| `sprint`    | sprint number: tasks of the `Sprint <N>` milestone                                                                                                                         |
| `anomalies` | `true`: only tasks with an anomaly. The last value wins.                                                                                                                   |
| `sort`      | `priority` (backlog order, the default), `newest`, `oldest` (creation date), `recently-updated`, `least-recently-updated` (date of the last change); ties in backlog order |

Each `repo` value must name a followed repository, as the CLI `--repo` does (`resolveRepoFilter`
of `@kanbai/core`): its path, or its host and path when two followed repositories share the path.
Refusals: 409 `not-followed` (details `{ repo }`, the value as given) for a value that names no
followed repository, instead of an empty list; 422 `ambiguous-repo` (details `{ candidates }`, the
`host/path` of each match) for a path that needs its host; 422 `invalid-repo` for a value that
names no repository at all (`repo=/`).

`GET /api/backlog?status=todo&priority=critical&priority=high&assignee=`

```json
{
  "items": [
    {
      "ref": "acme/api#12",
      "repo": { "forge": "github", "host": "github.com", "path": "acme/api" },
      "number": 12,
      "title": "Fix the login",
      "status": "todo",
      "priority": "high",
      "assignee": null,
      "ready": false,
      "readyReasons": [{ "code": "missing-dod", "message": "…" }],
      "anomalies": []
    }
  ],
  "warnings": [
    { "repo": { "forge": "gitlab", "host": "gitlab.example.com", "path": "group/web" }, "code": "missing-rules", "message": "…" }
  ]
}
```

Items have every field of `TaskDetail` up to `anomalies` (shortened above). A repository that cannot
be read becomes a warning, never an error. A repository whose milestones cannot be listed gives the
warning `other-sprints-unreadable`: its tasks in a sprint of another team come with `otherSprint`
null. Refusal: 400 `invalid-request` for a value outside the
table (`priority=urgent`, `sprint=0`).

## Reviews

### `GET /api/reviews`

Open pull requests (GitHub) and merge requests (GitLab) of every followed repository that wait
for the current user's approval: not drafts, not authored by the user, not approved by the user
(the latest review of the user on GitHub, `approved_by` on GitLab), oldest first. `approved` is
what the forge says about the approvals needed to merge: GitHub review decision `APPROVED` (false
when no branch rule requires a review), GitLab `approved` when approval rules require approvals
(Premium, Ultimate), else true as soon as one user approved (Free, or no rule). Read from the forges on every call, never cached.

| Parameter      | Values                                                           |
| -------------- | ---------------------------------------------------------------- |
| `hideApproved` | `true`: leave out the requests with `approved`. Default `false`. |

`GET /api/reviews?hideApproved=true`

```json
{
  "items": [
    {
      "ref": "group/web!4",
      "repo": { "forge": "gitlab", "host": "gitlab.example.com", "path": "group/web" },
      "number": 4,
      "title": "Move to Postgres",
      "url": "https://gitlab.example.com/group/web/-/merge_requests/4",
      "author": "carol",
      "createdAt": "2026-11-01T09:00:00.000Z",
      "updatedAt": "2026-11-02T09:00:00.000Z",
      "approvedBy": [],
      "approved": false
    }
  ],
  "warnings": [
    { "repo": { "forge": "github", "host": "github.com", "path": "acme/api" }, "code": "unreachable", "message": "…" }
  ]
}
```

`ref` is `<path>#<number>` for a pull request and `<path>!<number>` for a merge request, prefixed
with the host when two followed repositories share the path. A repository that cannot be read
becomes a `repo-not-found` or `unreachable` warning, never an error. Refusal: 400
`invalid-request` for another parameter or value.

## Tasks

### `GET /api/tasks/:host/:path/:number`

`GET /api/tasks/github.com/acme/api/12` → `{ "task": { … }, "warnings": [] }`, open or closed.
Add `?includeTypes=true` to include `types`, the type keys from this repository's rules.

Like the backlog, the read syncs the `ready` label and moves `status:in-progress` to the native
status, with the same warnings.

Refusals: 404 `task-not-found`, 409 `not-followed`, 422 `repo-not-found`, `missing-rules`,
`invalid-rules`.

### `POST /api/tasks/:host/:path/:number/refresh`

Clears the read cache of the task's repository, then answers like `GET`: the labels and comments as
the forge has them now. No body.

### `GET /api/tasks/:host/:path/:number/sprint`

The active sprint (a `Sprint`, see [Sprints](#sprints); null when none) and whether the task is
attached to its milestone, where work can start:

```json
{ "activeSprint": { "number": 4, "name": "Sprint 4 · api", … }, "inActiveSprint": true, "warnings": [] }
```

The task is read as `GET` reads it, so this read also syncs its `ready` label and moves
`status:in-progress` to the native status. `warnings` holds only the repositories whose milestones
cannot be read: a failed sync shows at the next `GET`. Refusals: those of `GET`.

### `GET /api/tasks/:host/:path/:number/assignees`

`{ "users": [{ "login": "alice", "name": "Alice", "avatarUrl": "https://…" }] }`: the users the forge
lets assign to the repository's issues (GitHub assignees, GitLab project members), sorted by login.
Refusals: those of `GET` except `task-not-found`.

### `POST /api/tasks`

Creates an issue with the template body and the `type:*`, `priority:*`, `team:*` and `sp:*`
labels.

```json
{
  "repo": { "host": "github.com", "path": "acme/api" },
  "title": "Fix the login",
  "type": "bugfix",
  "priority": "high",
  "description": "Users cannot log in with SSO.",
  "definitionOfDone": ["SSO login works", "A test covers it"],
  "storyPoints": 3
}
```

`priority` (default `normal`), `description`, `storyPoints` and `team` are optional (`team`
defaults to the user's team when the repository declares it; a repository without `teams` gets
no team label), and `definitionOfDone` may be empty (no Definition of Done section: the task is not Ready until it has one). 201
`{ "task": { … }, "warnings": [] }`.

Refusals: 409 `not-followed`, `label-case-conflict` (details `expected`, `existing`: GitHub has the
`sp:*` label only under another case); 422 `invalid-title`, `unknown-type` (details `type`, `knownTypes`),
`unknown-team` (details `team`, `knownTeams`),
`invalid-priority`, `invalid-story-points`, `invalid-rules`, `repo-not-found`.

### `PATCH /api/tasks/:host/:path/:number`

Changes the content. Fields left out are kept; a field equal to the forge's is not written. Write `- [x] text` to keep a criterion checked.

```json
{ "title": "Fix the SSO login", "description": "…", "definitionOfDone": ["- [x] SSO login works", "A test covers it"] }
```

`base` (optional) is the content the edit started from, as `GET` gave it:
`{ "title": "…", "description": "…", "definitionOfDone": "<definitionOfDone.text, or null>" }`, each
field optional. A field the request changes whose base is given, and which the forge has changed
since (to something else than the new value), refuses the whole request with 409
`content-changed`, `details` `{ task, fields }` (`title`, `description`, `definitionOfDone`): nothing
is written. The web app always sends it.

200 `{ "task": { … }, "warnings": [] }`. Refusals: 422 `invalid-title`, `dod-required`, 409
`content-changed`, and the task refusals of `GET`.

### `PUT /api/tasks/:host/:path/:number/type`

`{ "type": "technical-debt" }` → 200 `{ "task": { … }, "warnings": [] }`. Refusal: 422
`unknown-type`.

### `PUT /api/tasks/:host/:path/:number/team`

`{ "team": "web" }` → 200 `{ "task": { … }, "warnings": [] }`: the `team:*` label, the other ones
removed. Refusal: 422 `unknown-team` (the repository does not declare the team, or declares no
team).

### `PUT /api/tasks/:host/:path/:number/priority`

`{ "priority": "critical" }` → 200. Refusal: 422 `invalid-priority`.

### `PUT /api/tasks/:host/:path/:number/story-points`

`{ "storyPoints": 5 }`, or `{ "storyPoints": null }` to remove the estimate → 200. Refusals: 422
`invalid-story-points`; 409 `label-case-conflict` (details `expected`, `existing`: GitHub has the
`sp:*` label only under another case). A missing `sp:*` label is created as a managed label.

## Workflow actions

Every action answers 200 `{ "task": { … }, "warnings": [] }` (201 for comments), and can be refused
with the task refusals of `GET`. There is no transition restriction: the forge is the authority.

The table describes the `status:in-progress` label. On a GitLab project with native statuses,
these actions write a status of a category instead of the label, which opens or closes the issue,
and remove `status:in-progress`: start an In progress status, todo a To do one (else Triage), done a Done one,
reopen an In progress one for a closed task, abandon a Canceled one. An action keeps the status the
issue already has in that category (start leaves a custom `In review`), and reopen keeps the status
of an open task. When the project has no status in the category (no Canceled status), the action
opens or closes the issue as without native statuses. Check the task's `status` in the answer, not
its labels. See "Native status" in `docs/forge-conventions.md`.

| Route                                          | Body                                                       | Effect                                                                                                                                                                              | Refusals                                                                                             |
| ---------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `POST /api/tasks/:host/:path/:number/start`    | `{ "takeOver": true }`, `{ "keepAssignee": true }` or `{}` | `status:in-progress`, reopened when closed, assigned to the current user. `takeOver` replaces someone else; `keepAssignee` leaves someone else assigned. Both together are refused. | 409 `assigned-to-someone-else` (details `assignees`, `currentUser`); 422 `conflicting-start-options` |
| `POST /api/tasks/:host/:path/:number/todo`     | none                                                       | Removes `status:in-progress`, reopens.                                                                                                                                              |                                                                                                      |
| `POST /api/tasks/:host/:path/:number/done`     | none                                                       | Closes as completed, removes `status:in-progress`.                                                                                                                                  |                                                                                                      |
| `POST /api/tasks/:host/:path/:number/reopen`   | none                                                       | Reopens, removes `abandoned`.                                                                                                                                                       |                                                                                                      |
| `POST /api/tasks/:host/:path/:number/pause`    | none                                                       | Adds `paused`: the time tracking stops.                                                                                                                                             | 409 `not-in-progress`, `already-paused`                                                              |
| `POST /api/tasks/:host/:path/:number/resume`   | none                                                       | Removes `paused`: the time tracking runs again.                                                                                                                                     | 409 `not-paused`                                                                                     |
| `POST /api/tasks/:host/:path/:number/assign`   | `{ "login": "alice" }` or `{ "login": null }`              | Exactly that assignee; `null` removes every assignee.                                                                                                                               | 422 `invalid-assignee`                                                                               |
| `POST /api/tasks/:host/:path/:number/block`    | `{ "reason": "Waiting for the API key" }`                  | Posts `KanbAI · Blocked`, adds `blocked`.                                                                                                                                           | 409 `already-blocked`, 422 `reason-required`                                                         |
| `POST /api/tasks/:host/:path/:number/unblock`  | none                                                       | Removes `blocked`, posts `KanbAI · Unblocked`.                                                                                                                                      | 409 `not-blocked`                                                                                    |
| `POST /api/tasks/:host/:path/:number/abandon`  | `{ "reason": "Superseded by #14" }`                        | Posts `KanbAI · Abandoned`, adds `abandoned`, closes as not planned.                                                                                                                | 422 `reason-required`                                                                                |
| `POST /api/tasks/:host/:path/:number/comments` | `{ "body": "Markdown" }`                                   | Posts the comment as written. 201.                                                                                                                                                  | 422 `empty-comment`                                                                                  |

Example: `POST /api/tasks/github.com/acme/api/12/start` with `{}`, when alice is assigned:

```json
{
  "error": {
    "code": "assigned-to-someone-else",
    "message": "acme/api#12 is assigned to alice. Take it over or keep the assignee to start it.",
    "details": {
      "task": { "repo": { "forge": "github", "host": "github.com", "path": "acme/api" }, "number": 12 },
      "assignees": [{ "login": "alice", "name": "Alice", "avatarUrl": "https://…" }],
      "currentUser": "me"
    }
  }
}
```

## Sprints

A sprint is the milestone `Sprint <N>`, `Sprint <N> · <team>` for a user with a team, of every
followed repository that has one (see [forge-conventions.md](forge-conventions.md#sprints)). Only
the sprints of the user's team are read: every sprint route works on them, and their bodies carry
`team` (`null` without team). Story points are JSON numbers, `null` for
none. In a body, a task is `{ "repo": { "host", "path" }, "number" }`; its repository must be
followed (409 `not-followed`). `Sprint` is:

```json
{
  "number": 4,
  "team": "api",
  "name": "Sprint 4 · api",
  "state": "active",
  "repos": [
    {
      "repo": { "forge": "gitlab", "host": "gitlab.example.com", "path": "group/web" },
      "state": "open",
      "startedOn": "2026-11-02",
      "closedOn": null
    }
  ],
  "startedOn": "2026-11-02",
  "closedOn": null
}
```

`state` is `active` (every milestone open), `closed` or `mixed`. Sprint warnings: `multiple-open`
(several numbers have open milestones; the highest is the active one), `mixed-state` (the
milestones of one sprint disagree) and `team-not-set` (no team is configured and the followed
repositories have only sprints of teams, listed in `teams`).

### `GET /api/sprints`

Every sprint, highest number first, and `activeSprint`, the number of the active sprint (the
highest number with an open milestone; null when every sprint is closed). A repository whose
milestones cannot be read is in `repoWarnings`, and its sprints are missing.

The Kanban (`GET /api/sprints/active`) and the sprint of a task reuse the milestones the task
reads keep until `POST /api/refresh`: a milestone changed on the forge shows there after a refresh.
This list, starting and closing a sprint read the milestones again.

Each sprint has `totals`, null unless `totals=true` is given: then the story points totals of its
meeting report (see `GET /api/sprints/:number/report`). Reading them reads the sprint comments of
every task of every sprint. A sprint with a repository that cannot be read keeps `totals: null`,
and the repository is in `repoWarnings`.

`GET /api/sprints?totals=true`

```json
{
  "sprints": [
    {
      "number": 4,
      "state": "active",
      …,
      "totals": { "plannedSp": 8, "doneSp": null, "notPlannedDoneSp": 0 }
    }
  ],
  "activeSprint": 4,
  "warnings": [],
  "repoWarnings": []
}
```

### `GET /api/sprints/active`

The Kanban: the active sprint (the highest number with an open milestone) and its tasks, open and
closed, in backlog order. Takes the backlog filters (`repo`, `type`, `priority`, `status`, here with
`done` and `abandoned` too, `assignee`, `ready`, `blocked`, `anomalies`), not `sprint`. Each task
is a backlog item plus `planned`, false for a task added during the sprint or attached to the
milestone on the forge (Not planned). The `repo` filter is refused like the backlog's (409
`not-followed`, 422 `ambiguous-repo`, 422 `invalid-repo`). Like the backlog, reading the sprint
writes to the forge: the `ready` label, and `status:in-progress` moved to the native status, with
the same warnings.

```json
{
  "sprint": { "number": 4, "state": "active", … },
  "tasks": [
    {
      "ref": "group/web#12",
      "number": 12,
      "status": "in-progress",
      "blocked": true,
      "assignee": { "login": "alice", … },
      "planned": true,
      …
    }
  ],
  "sprintWarnings": [],
  "warnings": []
}
```

Without an active sprint: `{ "sprint": null, "tasks": [], … }`. A repository that cannot be read is
a warning, never an error.

### `POST /api/sprints/preview`

Checks a start without writing anything. `resume: N` (optional) continues a start that stopped half
way.

```json
{
  "selections": [
    { "repo": { "host": "gitlab.example.com", "path": "group/web" }, "number": 12, "plannedSp": 3 },
    { "repo": { "host": "gitlab.example.com", "path": "group/web" }, "number": 13, "plannedSp": null }
  ]
}
```

200:

```json
{
  "sprint": 5,
  "selections": [
    {
      "ref": { "repo": { "forge": "gitlab", … }, "number": 12 },
      "plannedSp": 3,
      "task": { "title": "Fix the login", "status": "todo", "type": "bugfix", "estimate": 3, "ready": true, "milestone": null },
      "violations": []
    }
  ],
  "totalPlannedSp": 3,
  "capacity": {
    "sprints": [{ "sprint": 4, "closedOn": "2026-11-16", "plannedDoneSp": 5, "notPlannedDoneSp": 1 }],
    "warnings": []
  },
  "warnings": [
    { "code": "tasks-without-story-points", "tasks": [{ "repo": { … }, "number": 13 }], "message": "1 selected task has no planned story points." },
    { "code": "capacity-deviation", "plannedSp": 3, "averageSp": 5, "deviation": 0.4, "sprints": [4], "message": "…" }
  ],
  "errors": [],
  "canStart": true
}
```

- `violations[].code`: `task-unavailable` (the task cannot be read, `task` is null), `duplicate`,
  `other-team` (with `team`), `in-other-sprint` (with `sprint`, the name of that open sprint),
  `not-ready` (with `reasons`), `missing-story-points`, `planned-invalid`, `planned-negative`,
  `planned-above-estimate`, `planned-required`.
- `errors[].code` prevent any start: `active-sprint-exists` (with `sprint`), `empty-selection`,
  `resume-mismatch`.
- `warnings` need a confirmation to start. `canStart`: no error and no violation.

### `POST /api/sprints`

Starts the sprint. The body of the preview, plus the codes of the preview warnings the user
confirmed (a code of a warning that is not there is ignored):

```json
{
  "selections": [ … ],
  "confirmations": ["tasks-without-story-points", "capacity-deviation"]
}
```

201, what was written in each repository:

```json
{
  "sprint": 5,
  "totalPlannedSp": 3,
  "repos": [
    { "repo": { "forge": "gitlab", … }, "milestoneCreated": true, "assigned": [12, 13], "commented": [12, 13], "complete": true }
  ]
}
```

Refusals, with nothing written: 409 `active-sprint-exists`, `resume-mismatch`,
`sprint-started-meanwhile` (details `sprint`: another start created that sprint after the checks,
not returned with `resume`), `confirmation-required` (details `warnings`, the ones not confirmed); 422 `empty-selection`,
`invalid-selection` (details `selections`, the checks of the preview). A forge failure half way
answers 502 `sprint-start-incomplete`. Nothing is rolled back; the same request with `resume`
finishes the start:

```json
{
  "error": {
    "code": "sprint-start-incomplete",
    "message": "Sprint 5 was only partly started: … Start again with the same selection and resume 5 to finish.",
    "details": {
      "forge": "gitlab",
      "host": "gitlab.example.com",
      "status": 503,
      "sprint": 5,
      "progress": [{ "repo": { … }, "milestoneCreated": true, "assigned": [12], "commented": [], "complete": false }]
    }
  }
}
```

### `POST /api/sprints/active/tasks`

Adds a task to the active sprint, as Not planned: creates the milestone in its repository
when missing, attaches the issue, posts the added comment. Ready for work is not checked. A task
that was in the sprint and was taken out (a start or added comment of the sprint) is put back with
the state it had, Planned or Not planned, without added comment: `restored` is then true.

`{ "repo": { "host": "gitlab.example.com", "path": "group/web" }, "number": 14 }` → 200, the task
read back:

```json
{ "sprint": 5, "team": "api", "milestoneCreated": false, "restored": false, "task": { … }, "warnings": [] }
```

Refusals: 409 `no-active-sprint`, `other-team` (details `team`: the task belongs to another team),
`in-other-sprint` (details `sprint`: the task is in the open sprint of another team),
`already-in-sprint`,
`sprint-milestone-closed`; 422 `task-unavailable`, `missing-story-points`.

### `DELETE /api/sprints/active/tasks`

Takes a task out of the active sprint: posts the removed comment, then removes the milestone from
the issue. Body `{ "repo": { "host", "path" }, "number" }` → 200, the task read back:

```json
{ "sprint": 5, "team": "api", "task": { … }, "warnings": [] }
```

Refusals: 409 `no-active-sprint`, `not-in-sprint`, `sprint-milestone-closed`; 422
`task-unavailable`.

### `POST /api/sprints/next/tasks` / `DELETE /api/sprints/next/tasks`

Queues an open task for the next sprint of the user's team, or takes it out of it: adds or removes
the `next-sprint` label (`next-sprint:<team>` with a team). Body as above → 200:

```json
{ "team": "api", "label": "next-sprint:api", "task": { … }, "warnings": [] }
```

Refusals of `POST`: 409 `task-closed`, `other-team`, `in-other-sprint`, `already-in-sprint` (the
task is in the active sprint), `already-in-next-sprint`; of `DELETE`: 409 `not-in-next-sprint`;
both 422 `task-unavailable`.

### `POST /api/sprints/active/tasks/new`

Creates a task and adds it to the active sprint, as Not planned: the body of `POST /api/tasks`.
As for `POST /api/sprints/active/tasks`, Ready for work is not checked. 201, the body of
`POST /api/sprints/active/tasks`:

```json
{ "sprint": 5, "team": "api", "milestoneCreated": false, "restored": false, "task": { … }, "warnings": [] }
```

Refusals, before anything is written: those of `POST /api/tasks`, 409 `no-active-sprint`,
`other-team` (details `team`: the team given is another team's), `sprint-milestone-closed`; 422
`missing-story-points` (details `type`: the type requires story points and none are given). A task
created but not returned answers 502 `sprint-add-incomplete`, `details.task` naming it and
`details.step` the last step done: `created` (it stays in the backlog), `attached` (on the sprint
milestone, Not planned, without its added comment) or `added` (fully in the sprint, only reading it
back failed). Sending the request again would create a second issue.

### `GET /api/sprints/active/closing`

The tasks of the active sprint, as the closing form needs them.

```json
{
  "sprint": 5,
  "startedOn": "2026-11-02",
  "tasks": [
    {
      "ref": { "repo": { … }, "number": 12 },
      "title": "Fix the login",
      "webUrl": "https://…",
      "type": "bugfix",
      "assignee": "alice",
      "status": "done",
      "estimate": 3,
      "estimateAtStart": 3,
      "plannedSp": 3,
      "planned": true,
      "statusAtStart": "todo",
      "closing": null,
      "corruptedRecords": false
    }
  ],
  "time": {
    "tasks": [
      { "ref": { … }, "title": "Fix the login", "type": "bugfix", "assignee": "alice", "trackedHours": 12.5 }
    ]
  },
  "warnings": []
}
```

`type` is the key of the task's single `type:*` label, null without one or with several.
`closing` is the closing comment an interrupted closing already posted: such a task needs no entry.
`time.tasks` lists the tracked working hours of each task. The closing form allows corrections
before saving the confirmed hours. Besides the sprint warnings, `warnings` has a
`next-sprint-label-conflict` (`repo`, `label`, `existing`) for each repository where GitHub has the
next sprint label only under another case (`Next-Sprint`): the closing cannot queue its unfinished
tasks for the next sprint.
Refusal: 409 `no-active-sprint`.

### `POST /api/sprints/active/closing/validate`

The checks of a closing, without writing anything, for the form to show while the user types.

```json
{
  "sprint": 5,
  "entries": [
    { "repo": { "host": "gitlab.example.com", "path": "group/web" }, "number": 12, "doneSp": 3, "remainingSp": 0 },
    { "repo": { "host": "gitlab.example.com", "path": "group/web" }, "number": 13, "doneSp": 1, "remainingSp": 4, "comment": "Bigger than it looked." }
  ],
  "hours": [{ "repo": { "host": "gitlab.example.com", "path": "group/web" }, "number": 12, "hours": 9.5 }]
}
```

`sprint` (optional) is the sprint the entries were made for. `acceptCorruptedRecords: true` accepts
tasks whose sprint comment cannot be read; they are closed as Not planned. The optional
`hours` array replaces the tracked working hours of the specified tasks. 200:

```json
{
  "sprint": 5,
  "checks": [
    { "ref": { "repo": { … }, "number": 12 }, "task": { … }, "entry": { … }, "violations": [], "revisedTotal": 3 },
    {
      "ref": { "repo": { … }, "number": 14 },
      "task": { … },
      "entry": null,
      "violations": [{ "code": "missing-entry", "message": "Enter the Done and Remaining story points." }],
      "revisedTotal": null
    }
  ],
  "hoursChecks": [{ "ref": { "repo": { … }, "number": 12 }, "hours": 9.5, "violations": [] }],
  "canClose": false
}
```

The checks list the entries for tasks outside the sprint first (`task: null`), then every task of
the sprint. `violations[].code`: `done-required`, `done-invalid`, `done-negative`,
`done-must-be-zero` (an Abandoned task counts for nothing), `remaining-required`,
`remaining-invalid`, `remaining-must-be-positive`, `remaining-must-be-zero` (a Done or Abandoned
task), `comment-required` (the revised total differs from the estimate at start; never for an
Abandoned task), `missing-entry`,
`duplicate`, `not-in-sprint`, `corrupted-records`. `revisedTotal` is what the closing would write
(Remaining 0 for a Done task, 0 for an Abandoned one); null while the story points are missing or refused. `hoursChecks`
has one check per task hours entry, with codes `hours-invalid` (negative, non-finite or too large to write as a decimal),
`hours-not-in-sprint` and `hours-duplicate`. `canClose` counts them too.

Refusals: 409 `no-active-sprint`, `sprint-mismatch` (details `requested`, `active`).

### `POST /api/sprints/active/close`

Closes the active sprint, with the body of `validate`: posts the closing comments, writes the
summary and the time section in each milestone description, sets the due date to today and closes
the milestones.

```json
{
  "sprint": 5,
  "closedOn": "2026-11-16",
  "repos": [{ "repo": { … }, "commented": [12, 13, 14], "reestimated": [13], "partlyReestimated": [], "carriedOver": [13], "milestoneClosed": true, "complete": true }]
}
```

Refusals: 409 `no-active-sprint`, `sprint-mismatch`; 422 `invalid-entries` (details `checks`, as
`validate` answers them; nothing written), `invalid-hours` (details `checks`, the `hoursChecks`;
nothing written). A forge failure half way answers 502
`sprint-close-incomplete`, with `details.sprint` and `details.progress`
(`{ repo, commented, reestimated, partlyReestimated, carriedOver, milestoneClosed, complete }` per
repository; `partlyReestimated` lists the issues whose carry-over was begun but not finished,
`carriedOver` the open issues not Done this call queued for the next sprint). Closing again keeps the closing
comments already posted.

### `GET /api/sprints/:number/time`

The time of sprint N, for every task whatever the filters.

```json
{
  "sprint": 4,
  "team": null,
  "state": "closed",
  "source": "closing",
  "users": [
    { "login": "robert", "trackedHours": 20 }
  ],
  "groups": [
    { "repo": { … }, "type": "feature", "trackedHours": 20 }
  ],
  "tasks": [
    { "ref": { … }, "title": null, "type": "feature", "assignee": "robert", "trackedHours": 20 }
  ],
  "warnings": [],
  "repoWarnings": []
}
```

`source` is `live` for an open sprint (computed up to now) and `closing` for a closed one
(confirmed task hours read from the milestones). The web report computes the effective shares
locally using the worked hours entered there. Warnings: `missing-time` and `corrupted-time`
(with `repo`). Refusal: 404 `sprint-not-found`.

### `GET /api/sprints/:number/consistency`

Compares the closing comments of sprint N with its milestone summaries.

```json
{
  "sprint": 4,
  "team": null,
  "mismatches": [
    {
      "code": "differing-values",
      "task": { "repo": { … }, "number": 12 },
      "fields": ["doneSp", "revisedTotal"],
      "comment": { … },
      "row": { … },
      "message": "The Sprint 4 closing comment of group/web#12 and the milestone summary disagree on doneSp, revisedTotal."
    }
  ],
  "repoWarnings": []
}
```

Mismatch codes: `missing-summary`, `corrupted-summary` (with `repo`), `missing-comment`,
`corrupted-comment`, `missing-row`, `differing-values` (with `task`). Refusal: 404
`sprint-not-found`.

### `GET /api/sprints/:number/report`

The meeting report of sprint N, active or closed. Every parameter is optional and takes one value.

| Parameter  | Values                                                                                     |
| ---------- | ------------------------------------------------------------------------------------------ |
| `repo`     | `group/web`, or `gitlab.example.com/group/web` when two followed repositories share a path |
| `type`     | a type key; empty (`type=`) for tasks without type                                         |
| `assignee` | a login; empty (`assignee=`) for unassigned tasks                                          |
| `status`   | status at end, `todo`, `in-progress`, `done` or `abandoned`; while active, the current one |

`GET /api/sprints/4/report?assignee=alice`

```json
{
  "sprint": 4,
  "state": "closed",
  "startedOn": "2026-11-02",
  "closedOn": "2026-11-16",
  "rows": [
    {
      "ref": { "repo": { … }, "number": 12 },
      "title": "Fix the login",
      "webUrl": "https://…",
      "type": "bugfix",
      "assignee": "alice",
      "planned": true,
      "statusAtStart": "todo",
      "statusAtEnd": "done",
      "expectedStatus": "done",
      "estimatedSpAtStart": 3,
      "plannedSp": 3,
      "doneSp": 3,
      "remainingSp": 0,
      "revisedTotal": 3,
      "comments": [{ "kind": "closing", "text": "…", "createdAt": "2026-11-16T10:00:00Z" }]
    }
  ],
  "totals": { "plannedSp": 3, "doneSp": 3, "notPlannedDoneSp": 0 },
  "warnings": [],
  "sprintWarnings": [],
  "repoWarnings": []
}
```

For an active sprint, `statusAtEnd`, `doneSp`, `remainingSp` and `revisedTotal` are null.
`totals` sums the rows returned, the filters applied: `plannedSp` over the planned tasks, `doneSp`
over every task (null while no row has its closing values), `notPlannedDoneSp` the part of
`doneSp` done on Not planned tasks. The
Definition of Done is never in the report. Refusals: 404 `sprint-not-found`; for `repo`, like the
backlog's: 409 `not-followed`, 422 `ambiguous-repo` and `invalid-repo`; 400 `invalid-request` for a status outside the table.

### `GET /api/sprints/:number/report/confluence`

The rows of the meeting report as one XHTML table, for "Copy for Confluence": a native table once
pasted in Confluence (Cloud or Data Center), and valid storage format for its REST API. It takes
the parameters of `GET /api/sprints/:number/report`, plus:

| Parameter | Values                                                                                                                          |
| --------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `sort`    | the column the rows are sorted on: `project`, `issue`, `title`, `type`, `assignee`, `statusAtEnd`, `expectedStatus`, `comments` |
| `order`   | `asc` (default) or `desc`                                                                                                       |

Without `sort`, the rows keep the order of the report; with it, ties keep it too. The columns are
Project (display name, else path, else `host/path` when two followed repositories share it),
Issue (linked to the forge), Title, Type, Assignee (`Unassigned` when none, `-` when the issue
cannot be read), Status at end, Expected status (`-` for a Not planned task) and Comments (one
paragraph per relevant comment). A report without rows gives the header row alone.

`GET /api/sprints/4/report/confluence?sort=issue&order=desc`

```json
{
  "sprint": 4,
  "team": null,
  "html": "<table><tbody><tr><th>Project</th>…</tr><tr><td>web</td><td><a href=\"https://…\">#12</a></td>…</tr></tbody></table>\n"
}
```

Refusals: those of `GET /api/sprints/:number/report`, and 400 `invalid-request` for a `sort` or
`order` outside the table.

## Capacity

### `GET /api/capacity`

Done SP of the last 4 closed sprints (fewer when fewer exist), most recent first, planned and Not
planned apart. Read from the closing comments, or from the milestone summary, with a warning, when a
comment is missing.

```json
{
  "sprints": [{ "sprint": 4, "closedOn": "2026-11-16", "plannedDoneSp": 5, "notPlannedDoneSp": 1 }],
  "warnings": []
}
```
