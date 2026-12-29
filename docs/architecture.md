# KanbAI v2 architecture

What KanbAI v2 is, its stack, packages, local configuration, forge access, CLI contract, local server and testing rules. The rules for the data KanbAI reads and writes on the forges are in [forge-conventions.md](forge-conventions.md).

Source: reference issue [#3](https://github.com/Rezouce/kanbai/issues/3). When a task issue and this document disagree, the task wins for its own scope; report the conflict in the pull request description.

## What KanbAI v2 is

KanbAI v2 is a rewrite, from scratch, of the Symfony application kept on the branch [`legacy/symfony`](https://github.com/Rezouce/kanbai/tree/legacy/symfony). It no longer stores tasks. Tasks are **issues on GitHub or GitLab** (the "forge"). KanbAI is a local tool, run by one user on their own machine, that:

- follows a list of repositories (1 KanbAI project = 1 repository);
- reads and writes issues, labels, milestones and comments through the forge APIs;
- computes what the forge cannot (Ready for work, sprint history, capacity, meeting report);
- offers a web UI on `localhost` and a CLI (`kanbai`) used by humans and AI agents.

Guiding principle: **KanbAI adapts to what the forges allow, never the reverse. The forge is the authority.** KanbAI reads state from the forge and never refuses to display something because it was changed outside KanbAI. It may warn.

Only features available on **both GitHub and GitLab Free** are required. A paid feature is used only on top, where KanbAI falls back to the common one without it: GitLab Premium's native issue status, with the `status:in-progress` label elsewhere (see Native status in `docs/forge-conventions.md`). Not used: GitHub Projects, GitHub issue types, GitHub sub-issues/dependencies, GitLab scoped labels, GitLab iterations, GitLab weight, GitLab multiple assignees, GitLab blocking links.

No users, no accounts, no MCP server, no anonymization.

Files in a task description are stored on the forge. One exception to the rule above, decided in
[#94](https://github.com/Rezouce/kanbai/issues/94): KanbAI uploads files on GitLab only, to the
project's uploads (`POST /projects/:id/uploads`, where the GitLab UI puts a file dragged into an
issue), and writes their Markdown in the description. GitHub has no public API to upload issue
attachments: there, the description editor links to the issue on GitHub, where users drag files
in. KanbAI renders whatever Markdown the issue contains.

All UI text, generated forge content, code and docs are in **English**.

## Stack

- TypeScript (strict), Node 24 LTS minimum, ESM only.
- pnpm workspaces monorepo. `corepack enable` provides pnpm.
- Front: Vue 3 + Vite + Vue Router + Tailwind CSS v4.
- Back: Hono on Node (`@hono/node-server`), typed client for the front with Hono RPC (`hc`).
- CLI: `commander`.
- Validation: `zod`. YAML: `yaml`. Markdown preview: `markdown-it` + `dompurify`.
- Tests: Vitest everywhere, Playwright for end-to-end. **No test touches the network**: tests use the in-memory fake forge.
- Lint/format: ESLint (typescript-eslint, eslint-plugin-vue) + Prettier.
- Pin exact dependency versions in `package.json`.

## Packages

| Path                       | Name                      | Content                                                                                                                                                                                                                                        |
| -------------------------- | ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/core`            | `@kanbai/core`            | Domain types, label conventions, `.kanbai.yaml`, issue template, comment formats, rules, services, `ForgeClient` interface, fake forge. No HTTP server, no Vue.                                                                                |
| `packages/forges`          | `@kanbai/forges`          | GitHub and GitLab implementations of `ForgeClient`, token discovery through `gh` / `glab`, `createServices` (composition root of the CLI and the server), `describeError`.                                                                     |
| `packages/server`          | `@kanbai/server`          | Hono app exposing the services as a JSON API, serving the built web app. Exports its `AppType` for `hc`.                                                                                                                                       |
| `packages/web`             | `@kanbai/web`             | Vue app.                                                                                                                                                                                                                                       |
| `packages/cli`             | `kanbai`                  | The only published package. Bin `kanbai`: task, repo and sprint commands, which need no server, and `kanbai serve` (starts the server with the bundled web app).                                                                               |
| `packages/poker-server`    | `@kanbai/poker-server`    | Scrum poker room for the LAN (Hono, in memory, live updates by SSE). Reads the backlog and writes estimates through KanbAI's HTTP API; holds no forge token. Private.                                                                          |
| `packages/poker-web`       | `@kanbai/poker-web`       | Vue app of the poker room, served by `poker-server`. Private.                                                                                                                                                                                  |
| `packages/markdown`        | `@kanbai/markdown`        | Forge Markdown rendered to HTML safe for `v-html` (markdown-it, DOMPurify, relative URLs resolved against the issue), and the styles of that HTML (`markdown.css`). Browser only: DOMPurify needs `window`. Private.                           |
| `packages/sprint-planning` | `@kanbai/sprint-planning` | Sprint helpers shared by `web`, `poker-web` and `poker-server`: sprint names, capacity average, story points as typed, why a task cannot join a sprint. No dependency. Private.                                                                |
| `packages/docker-up`       | `@kanbai/docker-up`       | Host side of `docker-up.sh` (see [Scrum poker](#scrum-poker)): configuration folder, forge tokens, poker key and LAN origin for `docker compose`. One bundled `docker-up.mjs`, exported by the `docker-up` stage of the `Dockerfile`. Private. |

Dependency direction: `core` ← `forges` ← `server` ← `cli`; `web` depends only on `server` types (for `hc`), on `markdown`, `sprint-planning` and on its own code. `poker-server` reaches KanbAI over HTTP only (its dev and test dependencies on `core`, `forges` and `server` start a KanbAI on the fake forge); `poker-web` imports only `@kanbai/poker-server/protocol`, which has no Node import, `@kanbai/markdown`, `@kanbai/sprint-planning`, and the type `PokerAppType` from `@kanbai/poker-server` for `hc`. `sprint-planning` (sprint names, capacity average, story points as typed, why a task cannot join a sprint) depends on nothing and runs anywhere: `web`, `poker-web` and `poker-server` share it, and `kanbai` bundles it. `markdown` depends on no workspace package and needs a browser: `core`, `forges`, `server`, `cli` and `poker-server` never import it. `cli` imports `@kanbai/poker-server/protocol` too (bundled like the other workspace packages, its tests start a room in memory) and reaches a poker room over HTTP only, for the `kanbai poker` commands. `docker-up` imports `core` and `forges` and inlines them in its bundle; no package imports it.

How a call travels at run time (the dependency direction above says which package imports which):

```mermaid
flowchart TB
  user(["Terminal or agent"]) --> cli
  browser(["Browser"]) --> web

  cli["kanbai CLI<br/><code>packages/cli</code>"]
  web["Web app, Vue<br/><code>packages/web</code>"]
  server["Local server, Hono<br/><code>packages/server</code>"]
  compose["createServices<br/><code>packages/forges</code>"]
  services["Services<br/><code>packages/core</code>"]
  domain["Domain rules, no I/O<br/><code>packages/core</code>"]
  client["ForgeClient interface<br/><code>packages/core</code>"]
  github["GitHub client<br/><code>packages/forges</code>"]
  gitlab["GitLab client<br/><code>packages/forges</code>"]
  fake["Fake forge, in memory<br/><code>packages/core</code>"]
  githubApi[("GitHub API")]
  gitlabApi[("GitLab API")]

  cli -- "builds the services" --> compose
  compose -- "real or fake forge" --> services
  cli -- "calls, no server" --> services
  cli -- "kanbai serve starts it<br/>with the services" --> server
  web -- "JSON over HTTP, hc" --> server
  server -- "calls" --> services
  services --> domain
  services --> client
  client -. "implemented by" .-> github & gitlab & fake
  github --> githubApi
  gitlab --> gitlabApi
```

## Reusing the legacy app

Read legacy files with `git show legacy/symfony:<path>` (after `git fetch origin legacy/symfony`). Worth reusing:

- `frontend/src/styles/theme.css`: design tokens (colors, radii, shadows, fonts, dark mode). Port them into the Tailwind theme.
- `frontend/src/components/ui/AppIcon.vue`: stroke icon set.
- `frontend/src/views/*.vue`, `frontend/src/components/**`: layouts of the backlog, Kanban, task detail, sprint preparation, sprint closing, closed sprints and meeting report screens. Reuse layout and visual design, not logic (teams, approval rules, rich text are gone).
- `Kanbai.md`: the v1 specification, for the intent behind sprint rules (TASK 045 to 058).

## User configuration

File: `$XDG_CONFIG_HOME/kanbai/config.json`, else `~/.config/kanbai/config.json`; on Windows `%APPDATA%\kanbai\config.json`. Overridable with env `KANBAI_CONFIG`.

```json
{
  "version": 1,
  "team": "api",
  "repos": [
    { "forge": "github", "host": "github.com", "path": "acme/api" },
    { "forge": "gitlab", "host": "gitlab.example.com", "path": "group/sub/web" }
  ]
}
```

A repository entry may carry `"name": "Billing"`, its display name, set on the Repositories screen
and shown instead of `host/path` in the filters and task rows. `readUserConfig` gives the names
apart, in `UserConfig.names` (by `repoNameKey`, lowercased `host/path`), so that repository
references never carry it; `writeUserConfig` puts them back on their entries.

`team` is optional: the team of the user, a lowercase kebab-case key, declared in the `teams` of
a `.kanbai.yaml` or carried by sprint milestones (`Sprint 4 · api`) of repositories without
`teams`. In a
repository shared by several teams, the screens and the CLI show the tasks and the sprints of
that team (see Teams in [forge-conventions.md](forge-conventions.md#teams)). Set on the
Repositories screen or with `kanbai team`.

Changes are read-modify-write steps that hold the lock file `<config file>.lock` (created
exclusively, with the pid of the process), so CLI commands and the local server running at the
same time keep each other's changes. A lock whose process no longer runs, or older than 10
seconds, is removed; an update that cannot take the lock in 15 seconds fails with a message
naming the lock file. The file itself is written atomically (temporary file, then rename).

No other local state. No database. Tokens are never stored by KanbAI (a poker seat's token is printed by `kanbai poker join` and handed back by the caller).

A missing file is an empty list. Writes go to a temporary file next to it, then rename it over the file, creating the directory when needed. Implemented in `packages/core/src/config/user-config.ts`.

`RepositoryService` (`packages/core/src/services/repositories.ts`) follows and unfollows repositories. Following refuses, as a typed result `{ ok: false, code, message, details }`: `invalid-host` (a host that is not a host name with an optional port, user info redacted in `details.host`), `forge-required` (host other than `github.com` / `gitlab.com` without forge kind), `forge-mismatch`, `repo-not-found`, `missing-rules` (details carry the default `.kanbai.yaml`), `invalid-rules` (details carry the errors). Other forge errors are thrown. `list()` reads every repo's rules again and reports `ok`, `missing-rules`, `invalid-rules` or `unreachable`, with its display `name`, keeping valid rules in the rules cache and dropping refused ones; `listCached()` answers the same from that cache and reads only the repos it lacks (the task screens use it); `rename(repo, name)` saves or removes the display name; `getUserTeam()` / `setUserTeam(team)`
read and save the team of the user (`invalid-team` for a key that is not kebab-case); `getRules()` caches valid rules in memory until `refresh()`. A rules read fetches the repository and its `.kanbai.yaml` at the same time, and concurrent reads of a repository (`getRules`, `list`, `follow`) share one, never across a `refresh()`. Until its labels are provisioned, `getRules` also lists the repository's labels at the same time as its rules (one list shared by concurrent calls) and hands them to label provisioning, which then does not wait for them. Rules that `list()` or `listCached()` put in the cache are not provisioned there: the first `getRules` of their types since the last `refresh()` creates their missing labels, and the reads made while it runs wait for it and get its result (labels created, or the provisioning error). `rulesRefused(repo)` tells whether the last rules read of a repository was refused or failed, until one succeeds or `refresh()`: its labels and its task reads are then not read ahead. Configuration changes (`follow`, `unfollow`, `rename`, `setUserTeam`) are read-modify-write steps queued per `UserConfigStore`: in one process (the local server answering concurrent requests), each one reads the configuration after the previous one has written it, so none is lost; each keeps the fields it does not change. Across processes (CLI commands and the local server), each step also runs inside `UserConfigStore.exclusive`, which the file store implements with a lock file (see User configuration).

Services share two modules that import no other service: `services/common.ts` (refusals, repository keys and names, `RepoWarning`, `createLimiter`, reference formatting) and `services/sprint-model.ts` (sprint types, milestone titles, `activeSprintOf`, the one definition of the active sprint: the highest sprint with at least one open milestone). Services import each other without cycles.

`TaskReadService` (`packages/core/src/services/tasks-read.ts`) serves the reads of the UI and the CLI. `listBacklog(filters, sort)` returns the open issues of every followed repository with valid rules, in backlog order or in the order of `sort` (`BACKLOG_SORTS`: creation or update date, ties in backlog order), with status, type, priority, estimate, assignee, milestone, Ready and anomalies; filters are multi-valued and combine (repo, type, priority, status, assignee with `null` for unassigned, ready, blocked, milestone with `null` for none, sprint number, anomalies only). Repositories that cannot be read (`missing-rules`, `invalid-rules`, `repo-not-found`, `unreachable`) and failed label provisioning are reported in `warnings`, never thrown. When the milestones of a repository cannot be listed to tell whether a task sits in an open sprint of another team, `otherSprint` stays null and the backlog warns `other-sprints-unreadable` (the sprint start checks again). `listAvailableForAgents()` returns the To do, unassigned, not blocked tasks of the active sprint (injected `activeSprint`, by default the highest N with an open `Sprint <N>` milestone: `activeSprintNumber`, the same rule as `SprintService.getActiveSprint`). `listSprintTasks(n, filters)` returns the issues of the `Sprint <N>` milestones, open and closed, with the backlog filters and in backlog order, each with `planned` (a start comment of sprint N, no added comment and no unreadable start or added comment, the rule of the closing and the reports): the Kanban. `getTask(ref)` adds the description, the Definition of Done, comments (KanbAI-generated ones flagged and parsed), block cycles (from `blocked` label events, reason from the nearest `KanbAI · Blocked` comment of the cycle), sprint history (start, added, removed and closing records per sprint, Not planned by the same rule as `planned`; a sprint the task was removed from and not added back to is marked `removed`) linked pull/merge requests (`linkedChangeRequests`: open or merged, those that close the issue first, then those that only mention it, each with `closes`) and time tracking (`timeTracking`, from the label, state and native status events; the status events come with the GitLab task bundle, else from `listStatusEvents`); refusals are `not-followed`, `task-not-found` and the rules refusals. Every task returned had its readiness synchronized, at most 16 at a time (`DEFAULT_READ_CONCURRENCY`), one sync per issue at a time: `readReadiness` (computed from the issue alone, no forge read) then `writeReadiness` (the `ready` label); when the write fails, the computed Ready is kept and the task comes with a `readiness-sync-failed` warning. Before it, in a repository that uses native statuses, an open issue that still has `status:in-progress` is moved to the In progress status, then loses the label (`migrateInProgressLabel`, a GitLab write); a failure is a `status-migration-failed` warning and the label keeps the task In progress. Forge reads that do not depend on the rules start at the same time as the rules read, not after it: the open issues of the backlog, the issues of a sprint milestone, and the issue, comments, label and state events, milestones and linked change requests of a task detail (a missing issue still answers `task-not-found`, whatever the other reads answer). When the rules read is refused or fails, these reads are forgotten, so that the screens read the forge again once the rules are fixed, and the repository's screens read nothing ahead until a rules read succeeds or `refreshAll()`. A sprint read skips a repository whose milestones are already read and lack the sprint; when they are not read, it lists the milestone's issues at once (none when the milestone is missing). Reads are cached in memory per repository until `invalidate(repo)`; `listMilestones(repo)` returns the cached milestones of a repository (read once, shared with the Kanban and the sprint of a task by `SprintService`); `noteAttached(repo, sprint, numbers)` (called by the sprint start and by adding to the active sprint) makes the sprint reads fetch those issues one by one while the forge does not list them in the milestone yet (GitHub lists them a few seconds late), for 5 minutes at most; `attachedLately(repo, sprint)` returns those numbers, so that the sprint closing (`prepareClosing`, `validateClosing`, `close`) includes them too; `noteCreated(repo, number)` (called by `createTask`) makes the backlog reads fetch a created issue by number while the forge does not list it yet, dropped once closed or deleted, for 5 minutes at most, so that `listBacklog` orders and filters it like any other; `refreshAll()` also clears the rules cache.

`ReviewService` (`packages/core/src/services/reviews.ts`) serves the Reviews screen and `kanbai reviews`. `listPendingReviews({ hideApproved })` returns the open pull/merge requests of every followed repository (rules or not) that are not drafts, not authored by the current user of their host, and not approved by them, oldest first, each with `ref` (`acme/api#12`, `group/web!12` for a merge request, the host added when two followed repositories share the path), its forge URL, author, approvers and `approved`: what the forge says about the approvals needed to merge (GitHub review decision `APPROVED`, never when no branch rule requires a review; GitLab `approved` when approval rules require approvals, on Premium and Ultimate; without rules, Free included, as soon as one user approved). `hideApproved` leaves out the `approved` ones. A repository that cannot be read is a `repo-not-found` or `unreachable` warning. Nothing is cached: every call reads the forges again.

## Forge access

- Hosts: `github.com`, `gitlab.com`, and self-hosted hosts (GitHub Enterprise Server, self-managed GitLab). For a host other than the two public ones, the forge kind must be given explicitly when following a repo.
- API base: GitHub `https://api.github.com` for github.com, `https://<host>/api/v3` (REST) and `https://<host>/api/graphql` otherwise. GitLab `https://<host>/api/v4` (REST) and `https://<host>/api/graphql`.
- Token: obtained at runtime from the official CLIs, run with `execFile` (no shell, 10 s timeout), and cached in memory per process. Never stored, never logged, never part of an error message. GitHub: `gh auth token --hostname <host>`. GitLab: `glab config get token --host <host>`, which reads the config file, the OS keyring and `GITLAB_TOKEN` in current `glab` versions; when it prints nothing (older versions do not read the keyring), the token line of `glab auth status --hostname <host> --show-token` is parsed. Missing CLI or not logged in → error telling the exact command to run (install URL, or `gh auth login --hostname <host>` / `glab auth login --hostname <host>`).
- Token override for CI and power users: env `KANBAI_TOKEN_<HOST>`, with the host upper-cased and every non-alphanumeric character replaced by `_` (`KANBAI_TOKEN_GITHUB_COM`, `KANBAI_TOKEN_GITLAB_EXAMPLE_COM`). It wins over the CLIs.
- Repository URLs accepted when following a repo: `https://github.com/acme/api`, `git@github.com:acme/api.git`, `ssh://git@host:2222/group/web.git`, `gitlab.example.com/group/sub/web`. Implemented in `packages/forges/src/auth/`.
- A host is a host name (DNS name or IPv4, or a bracketed IPv6 address) with an optional port, nothing else (`isForgeHost` in `packages/core/src/domain/host.ts`): no user info, path, query or fragment, which would send the token to another origin. Parsing a repository URL, following a repository, reading the user configuration and building the API base URL all refuse any other host.
- The current user is read from the forge (`GET /user` on both).
- Both adapters have the same files: `client.ts` (the `ForgeClient` factory, `createGitHubClient` / `createGitLabClient`, its caches and the reads and writes of one issue or repository), `bundles.ts` (the screen bundles below, over GraphQL), `queries.ts` (GraphQL query texts, page sizes, batching), `convert.ts` (pure conversions of forge answers to KanbAI types), `http.ts` (requests, retries, error mapping) and `schemas.ts` (zod schemas of the answers). GitLab adds `native-status.ts` (native statuses: whether the host has them, reading and writing them). The token option is `token` on both.
- GitHub adapter (`packages/forges/src/github/`, `createGitHubClient`): plain `fetch`, REST for issues, labels, comments, milestones and files; GraphQL for the issue timeline (label events), the linked pull requests (`getLinkedChangeRequests`: `closedByPullRequestsReferences` for those that close the issue, the `CROSS_REFERENCED_EVENT` timeline items whose source is a pull request for those that only mention it) and the open pull requests (`listOpenChangeRequests`: `isDraft`, `reviewDecision`, the approvals of `latestOpinionatedReviews`, so a review dismissed by a new push no longer counts). `supportsUploads` is false and `uploadFile` throws a `ForgeError`: GitHub has no API for issue attachments. Milestone titles are resolved to numbers through a per-repository cache: a cached milestone is read again before each use, and the list is reloaded when it was deleted or renamed. A read of a milestone's issues takes a list read less than 5 seconds ago as it is (a screen lists the milestones, then reads one): a milestone in it is not read again, and a title missing from it has no issue, without a reload. A write always reads the milestone again. GitHub milestones have no start date; a due date is written at 12:00 UTC because GitHub stores it as a US Pacific date.
- GitLab adapter (`packages/forges/src/gitlab/`, `createGitLabClient`): `fetch` against `/api/v4`, token sent as `Authorization: Bearer` (works for personal and OAuth tokens from `glab`). Project id = URL-encoded path (`group%2Fsub%2Fweb`), issue number = `iid`. Comment ids are `<iid>:<note id>`, since GitLab needs the issue to update a note. `closeAsNotPlanned` is ignored: the `abandoned` label carries the meaning. On a host with native statuses (GitLab 18.4 or later, asked once per client with `KanbaiStatusSupport`), the issues read over REST get their status from one GraphQL query per 100 (`KanbaiIssueStatuses`), the statuses of a project are kept one minute (`KanbaiNativeStatuses`), and a status is written with the `workItemUpdate` mutation. The notes of an issue are kept ten seconds, so that its status events reuse the notes read for its comments; the comments are always read again, and a write by the client forgets them. `getLinkedChangeRequests` reads `/issues/:iid/closed_by` (merge requests that close the issue when merged: a closing pattern in one that targets the default branch) and `/issues/:iid/related_merge_requests` (every merge request that mentions the issue, closing ones included), the project path from `references.full`. `closed_by` lists only the issue's own project, so for each related merge request of another project, open or merged, it also reads `/projects/:path/merge_requests/:iid/closes_issues` and counts the request as closing when the issue is there (usually no such request, so no extra call; these reads share the limit of the approvals reads below). Both adapters merge their two lists with `mergeLinkedChangeRequests` from core: closing ones first, each once, without those closed unmerged. `listOpenChangeRequests` lists the opened merge requests, then reads `/merge_requests/:iid/approvals` of each (at most 4 requests at a time per host, every repository included, shared with the `closes_issues` reads; every merge request is read) for `approved`, `approvals_required` and `approved_by`: `approved` is trusted only when `approvals_required` > 0.
- Transient errors are retried by both adapters (`packages/forges/src/retry.ts`), 3 attempts in all. A rate limit answer (429, or a GitHub 403 with `Retry-After` or `x-ratelimit-remaining: 0`) is retried whatever the method, since the forge did not act on the request. A 502 or 503 is retried only for idempotent requests (GET, PUT, DELETE, GraphQL queries): a POST may have been applied. The wait is the one the forge gives (`Retry-After`, then the rate limit reset), else 1 s then 2 s; a wait over 60 s (a primary rate limit spent for the hour) is not taken, and the `ForgeRateLimitError` comes at once. GitHub GraphQL `errors` are validated with zod: a malformed one is a `ForgeError`.
- Screen bundles (`packages/core/src/forge/forge-client.ts`, optional methods): a task screen reads in one GraphQL query per host what it would read with many REST calls. GitHub uses `/graphql`, GitLab `/api/graphql`. `readTaskBundle` reads the repository, `.kanbai.yaml`, labels, milestones, the issue and its comments; on GitHub the same query also reads the timeline and closing pull requests, while GitLab reads label and state events and closing merge requests over REST next to the query. `readMultiRepoBacklog`, `readMultiRepoSprintBoard`, `listMultiRepoMilestones` and `readMultiRepoRules` alias the repositories of one host (`a0:`, `a1:`, …) in one query (`runAliasedBatch`, `packages/forges/src/graphql-batch.ts`).
  - Sizes: at most 5 repositories per query. GitHub allows 500,000 nodes per query (the sum over connections of the product of the nested `first`); KanbAI keeps a batch under 250,000. GitLab's limit is not published per query: KanbAI assumes the documented complexity limit of 250 for an authenticated request, scored as GitLab does (1 per field, +1 with arguments, a connection's children multiplied by 1 + its page size / 100), and keeps a query at 200 or less. A query that would go over the budget is split. `githubNodeCount` and `gitlabComplexity` (`packages/forges/src/graphql-cost.ts`) compute both; tests assert every query stays under them.
  - Pages: 100 per list. Issue labels: 30 on GitHub, 20 on GitLab; assignees: 10 and 5; Kanban comments: 40 and 30 per issue. Any list with a next page is read again on its own (`hasNextPage`) by the adapter's paginated reads: REST, and on GitHub the paginated GraphQL timeline reads for the history and linked pull requests; Kanban comments that do not fit come back as `null` and are read with `listComments`, in parallel through the request limiter. The open issues of the backlog bundle are the exception: the bundle's 100 are kept and the next pages are read with the GraphQL cursor of that list (`KanbaiOpenIssues`, one repository per query); the list is read over REST only when one of its issues has more labels or assignees than the bundle reads, or a page gives no cursor. The sprint board bundle reads the issues of the sprints of the user's team only (`team` of the options): on GitHub the 2 latest open milestones whose title contains the team key (`query`, `Sprint` without team) and is a sprint of the team, on GitLab the active sprint of the team. A sprint milestone with more issues than one page, or an issue with more labels or assignees than the bundle reads, or any other milestone, is left out of `milestoneIssues`, and its issues are read over REST when a screen shows it.
  - Isolation: an error whose `path` starts at one repository's alias, or data for it that fails zod validation, fails that repository only. An error with no alias, or a query refused whole (an HTTP error, the cost limit), retries each repository of the chunk alone; rate-limit, authentication and network errors are not retried. Chunks run in parallel and do not depend on each other.
  - REST fallback: a repository whose bundle part failed or answered no repository (`null`, as for a renamed GitLab project) is read with the REST methods (`readRepoRules`, `listMilestones`, `listOpenIssues`, …), so a bundle never makes a repository look missing and never puts its failure in the cached rules or milestones. A task bundle without the issue (a pull or merge request number) is refused as not a task.
  - Caches (`TaskReadService`): a bundle fills the caches of a repository only where nothing is cached or being read (milestones, open issues): a screen opened after another starts no read for what the first one cached. A sprint board bundle writes its issues into the repository cache of the moment it started, so an answer that arrives after an `invalidate` or `refreshAll` (a write during the load) fills a dropped cache and the next read goes to the forge. The open milestones a sprint board bundle answered without their issues are remembered in the repository cache: an open Kanban does not send the bundle again for them. A Kanban opened when the milestones are cached (after the Backlog) asks for the issues of the active sprint alone, in the repositories that list its milestone and do not have them cached: with `readMultiRepoMilestoneIssues` when the forge has it (GitLab), else with the sprint board bundle. A sprint it cannot give is read over REST by the screen, which caches it, an empty list for a milestone deleted since: it is not asked again.
  - GitLab: labels are read with `includeAncestorGroups: true`; a group milestone keeps its title, as over REST. An `avatarUrl` that GraphQL gives as a path of the host (an uploaded avatar) is made absolute (`https://<host>/…`), as REST gives it. The Kanban reads in two steps, since a GitLab milestone has no issues connection: first the projects with their labels and milestones, then the issues of the active sprint of the user's team (the highest sprint with an open milestone among the projects of the host) by `milestoneTitle`, in the projects that have its milestone, without the issues of a group milestone of the same title. The issues of the projects of a first-step query are asked as soon as it answers (`settled` of `runAliasedBatch`), with the active sprint known so far; once every project answered, a project read for another title is asked again. When the milestones are cached, `readMultiRepoMilestoneIssues` sends the second step alone.
  - Labels read in a bundle serve label provisioning, so a screen does not list them again over REST.
- Both adapters' tests replay recorded HTTP exchanges (`packages/forges/test/fixture-fetch.ts`, fixtures in `packages/forges/test/fixtures/<forge>/`) and run the shared contract suite `@kanbai/core/test/forge-contract`.

## CLI contract (for agents)

`kanbai <command> [--json]`. Task reference: `<repo-path>#<number>` (e.g. `acme/api#12`, `group/sub/web#7`); prefix with `<host>/` only when two followed repos share the path. Exit codes: `0` success, `1` business refusal, `2` usage error, `3` forge or authentication error. With `--json`, stdout is one JSON document; errors go to stderr as `{"error":{"code":"...","message":"..."}}`.

Commands, JSON shapes and error codes: [cli.md](cli.md). Everything the web UI does is a command (tasks, repositories, sprint reads and additions), except starting and closing a sprint, which stay in the web UI on purpose. The CLI calls the services of `@kanbai/core` directly, built by `createServices` of `@kanbai/forges`, with no server running; it loads `@kanbai/server` only for `kanbai serve`. Failures go through `describeError` of `@kanbai/forges`, which the server also uses: a category (`refusal`, `forge`, `config`) the CLI maps to its exit code and the server to an HTTP status. Its entry `runCli(argv, runtime)` returns the exit code; tests run it in-process against the fake forge.

## Local server

`kanbai serve [--port 4242] [--no-open]` binds `127.0.0.1` only. It rejects requests whose `Host` is not `127.0.0.1:<port>` or `localhost:<port>`, non-GET requests whose `Origin` is not that origin, and API requests a browser marks as sent from another site (`Sec-Fetch-Site`) (protection against DNS rebinding and CSRF, since the server acts with the user's forge tokens). Every response carries `X-Frame-Options: DENY` and `Content-Security-Policy: frame-ancestors 'none'`, so no page can frame the app (clickjacking). Forge reads are cached in memory per repo; any write to a repo, even one that fails halfway (a label removed, its replacement refused), and `POST /api/refresh` clear the cache. The UI reads on screen open and has a Refresh button. No polling.

Implemented in `packages/server/src/`:

- `createServices({ forge: 'real' | 'fake', seedFile? })` of `@kanbai/forges` is the composition root, shared with the CLI; it builds the services with `createKanbaiServices` of `@kanbai/core`. Real: clients from `createForgeProvider()` of `@kanbai/forges`, one per forge kind and host, tokens from `KANBAI_TOKEN_<HOST>` or `gh` / `glab`. Fake: one fake forge loaded from `seedFile`, else env `KANBAI_FAKE_SEED`, serving the seed's host; any other host gets an empty fake forge, so nothing reaches the network. Both modes read the configuration file (`KANBAI_CONFIG` points a fake run at its own file). `refresh()` clears the rules cache and the token cache, and in real mode builds new forge clients (their milestone and user caches go with them); fake forges are kept, since they are the forge.
- `createApp({ services, staticDir?, port?, log?, poker? })` returns the Hono app; `AppType` is its type. `startServer({ services, port, host: '127.0.0.1', poker? })` listens and gives the actual port (port 0 picks one). `poker: { url, key }` is the scrum poker room, one option for both halves: `pokerRoom()` (`routes/poker.ts`) keeps the URL's origin and the trimmed key, or drops the room when the URL is not HTTP(S) without credentials or the key is blank. Without a room, health gives `pokerUrl: null` and both poker routes answer 404 `poker-not-configured`, so the sidebar never links a room it cannot open as facilitator. `kanbai serve` builds the option from `KANBAI_POKER_URL` and `POKER_HOST_KEY`, and names the variable in a warning when only one is set or the URL is unusable. The warning goes to stderr in text mode and into the `warnings` array with `--json`.
- Requests to a `Host` other than `127.0.0.1:<port>` / `localhost:<port>` get 403 `forbidden-host`. Requests other than GET and HEAD without that `Origin` (missing included) get 403 `forbidden-origin`. `/api` requests whose `Sec-Fetch-Site` is `cross-site` or `same-site` get 403 `forbidden-site`, whatever the method: the readiness sync of `GET /api/backlog` and `GET /api/tasks/…` writes labels, and `GET /api/me` runs `gh` / `glab`, so a foreign page's `<img>` must not reach them. `same-origin`, `none` (a URL the user opened) and a missing header (not a browser) pass; web app pages stay reachable from links. `noFraming()` (`security.ts`), mounted before those checks, sets the anti-framing headers on every response, refusals and errors included.
- Errors are answered `{ "error": { "code", "message", "details" } }`. Routes throw a service refusal with `refuse(refusal)` (or `unwrap(result)`, both from `@kanbai/core`): 404 for `task-not-found` and `sprint-not-found`; 422 for the refusals of the request as written (`invalid-host`, `forge-required`, `forge-mismatch`, `repo-not-found`, `missing-rules`, `invalid-rules`, `invalid-repo-url`, `invalid-title`, `unknown-type`, `unknown-team`, `invalid-team`, `dod-required`, `invalid-story-points`, `invalid-priority`, `invalid-assignee`, `reason-required`, `empty-comment`, `conflicting-start-options`, `empty-selection`, `invalid-selection`, `task-unavailable`, `missing-story-points`, `invalid-entries`, `ambiguous-repo`, `invalid-repo`, `uploads-unsupported`, `invalid-file`, `file-too-large`); 409 for any other code. An upload body over the size limit gets 413 `file-too-large` before it is read. Params, query and bodies are validated with zod through `validate()` (`validation.ts`, a `@hono/zod-validator` wrapper): a mismatch → 400 `invalid-request` with `details.issues`. `LabelCaseConflictError` → 409 `label-case-conflict`. Forge `ForgeAuthError` → 401 `forge-auth`, `details.login` carrying `gh auth login --hostname <host>` / `glab auth login --hostname <host>`; a token that `gh` / `glab` cannot give → 401 `forge-auth` with the token provider's message, `details` carrying `forge`, `host`, `reason`, and `login` only when the reason is `not-logged-in`. `ForgePermissionError` (a 403 that is not a rate limit: the account lacks the permission) → 403 `forge-forbidden`, no `login`. `ForgeRateLimitError` → 429 `forge-rate-limit` with `Retry-After`. `ForgeNotFoundError` → 404 `forge-not-found`. `SprintStartIncompleteError` / `SprintCloseIncompleteError` → 502 `sprint-start-incomplete` / `sprint-close-incomplete`, `details.progress` telling what was written per repo. SprintAddAfterCreateError`→ 502`sprint-add-incomplete`, `details.task`naming the task created and`details.step` how far it went (`created`, `attached`, `added`). Other `ForgeError`→ 502`forge-error`. `UserConfigError`→ 500`invalid-config`. Anything else → 500 `internal-error` with a generic message; the detail goes to stderr, with anything shaped like a token redacted.
- Routes: `GET /api/health` (`pokerUrl`: the room's origin or `null`), `POST /api/poker/launch` (303 to the room with a facilitator ticket) and `POST /api/poker/invite` (an invitation ticket for `kanbai poker join --local`), both in `routes/poker.ts`, `GET /api/me` (current user of every followed host, each `{ ok: true, user }` or `{ ok: false, error }`, so one host failing does not hide the others), `POST /api/refresh`, the repository routes (`routes/repos.ts`), `GET /api/backlog` (`routes/backlog.ts`), `GET /api/reviews` (`routes/reviews.ts`), the task routes (`routes/tasks.ts`), and the sprint routes and `GET /api/capacity` (`routes/sprints.ts`), and `GET` / `PUT /api/team` and `GET /api/team/sprint-teams` (`routes/team.ts`). Every route, with request and response examples, is in [api.md](api.md). Unknown `/api/*` paths get a JSON 404.
- Task URLs: `/api/tasks/<host>/<repository path>/<number>[/<action>]`, the path with its slashes unencoded (`:path{.+}`), so nested GitLab groups survive; the forge kind comes from the followed repository in the configuration. `Services` carries `taskReads`, `taskWrites`, `taskWorkflow` and `sprints`; `refresh()` runs `taskReads.refreshAll()`.
- The app uses Hono's `PatternRouter`. The default router cannot hold `:path{.+}` followed by more segments next to `/sprints/active/…` and `/sprints/:number/…`: its regular expression refuses the set, and its trie fallback then misses the task routes. Every route test runs against the whole app, so a router change that breaks one shows.
- `staticDir` is served for every other path. A GET that matches no file gets `index.html` (client-side routes) when it is a page navigation (`Accept: text/html`) or its last segment has no file extension, never under `/assets/`; any other miss answers 404, so a stale asset hash fails as a 404, not as HTML with a MIME error.
- The web app imports `AppType` with `import type` only (`packages/web/src/api.ts`, `hc<AppType>`). ESLint refuses value imports from `@kanbai/server`, any import of `@kanbai/core`, `@kanbai/forges` or `node:*`, and Node globals in `packages/web/src`. The web tsconfig loads Node types only because the server sources it type-checks use them.

### Scrum poker

The room (`@kanbai/poker-server`) is a second server next to `kanbai serve`. It writes estimates
through KanbAI's HTTP API and holds no forge token. Open it with **Scrum poker** in the local
sidebar and invite participants with **Copy team link**.

**With Docker.** `./docker-up.sh` needs Docker with BuildKit and Node.js 20 or later on the host. It builds the
image, takes the launcher out of it (`packages/docker-up`, one file that the
`docker-up` stage of the `Dockerfile` exports) and runs it with the host's node, where `gh`, `glab` and
the KanbAI configuration are. The launcher starts `compose.yaml` with:

- the configuration folder `kanbai` uses on this host, mounted read-write: `KANBAI_CONFIG_DIR`
  when set, else the folder of `resolveUserConfigPath` (`%APPDATA%\kanbai` on Windows,
  `$XDG_CONFIG_HOME/kanbai`, else `~/.config/kanbai`). The container uses `config.json` in that
  folder. When `KANBAI_CONFIG` names another file, set `KANBAI_CONFIG_DIR` to a folder that holds
  only the KanbAI configuration: the launcher does not mount the folder around the file.
- a `KANBAI_TOKEN_<HOST>` for github.com and for each forge host followed in that configuration,
  found by `createTokenProvider` of `@kanbai/forges`, as `kanbai serve` finds them: the variable
  when set, else `gh auth token`, or `glab config get token` then `glab auth status --show-token`.
  Every other `KANBAI_TOKEN_<HOST>` set on the host is passed too, so a repository of a host not
  followed yet can be followed from the container.
  The image has neither `gh` nor `glab`, and sets `KANBAI_DOCKER=1`: KanbAI then reads tokens from
  `KANBAI_TOKEN_<HOST>` only, and a host without one gets the `no-token-variable` reason, with a
  message that gives the steps on the host. The tokens reach `docker compose` through its
  environment only: `compose.tokens.yaml` in `$XDG_CONFIG_HOME/kanbai-poker` (else
  `~/.config/kanbai-poker`) lists their names.
  A followed host without a token gets a warning. If two hosts use the same token variable,
  the launcher stops before reading any tokens. With `KANBAI_FORGE=fake`, it skips token discovery.
- `KANBAI_PORT` (4242) on loopback and `POKER_PORT` (4343) on `POKER_LAN_BIND` (0.0.0.0).
- a fresh `POKER_HOST_KEY` shared by the two containers, and `KANBAI_POKER_URL` on
  `http://localhost:<POKER_PORT>`.
- `POKER_PUBLIC_URL` on `http://<LAN address>:<POKER_PORT>`. On Windows and WSL (detected by
  `WSL_DISTRO_NAME`), Docker Desktop publishes ports on Windows. The launcher asks Windows
  PowerShell for the address. Elsewhere it uses the only IPv4 address outside loopback,
  link-local, Docker, VM and VPN interfaces. With no address, or several, the launcher stops and asks for `POKER_PUBLIC_URL`,
  which must be an `http://` or `https://` origin.

Tokens are read at start only. To follow a repository on a new host, either log in to its CLI
and run `kanbai repo add <url>` on the host, or set its `KANBAI_TOKEN_<HOST>`; then run
`./docker-up.sh` again. Running `docker compose` directly requires `KANBAI_CONFIG_DIR` and the variables above.

KanbAI binds `127.0.0.1` inside its container. A `socat` relay listens on the container's address
and accepts connections from the gateway of the container's network only, the source Docker gives
published ports (docker-proxy or its NAT). A container on the same network, or a LAN host that
routes to the container's address (Docker Engine before 28 lets it), is refused before it reaches
KanbAI. A container on another network of the same Docker host is not: Docker masquerades its
connection to a published port behind that same gateway (seen on Docker Desktop 29.9.2, WSL 2
backend), so the relay cannot tell it from the host. Run no untrusted container on the Docker host
of this stack. Without a default gateway, the container stops at start. With a setup that delivers
published ports from another source, the relay fails closed: the host gets an empty reply from
KanbAI.

**Manual start.** Build once with `pnpm build`. Give both servers the same `POKER_HOST_KEY`
(32 random bytes, base64url), set `KANBAI_POKER_URL` on KanbAI to the room origin the
facilitator's browser opens, then start the room with `pnpm --filter @kanbai/poker-server start`:

```bash
export POKER_HOST_KEY="$(node -p "require('node:crypto').randomBytes(32).toString('base64url')")"
KANBAI_POKER_URL=http://localhost:4343 kanbai serve --port 5000 &
KANBAI_URL=http://127.0.0.1:5000 pnpm --filter @kanbai/poker-server start
```

In PowerShell, start the room in a second process and keep KanbAI in the foreground.

```powershell
$env:POKER_HOST_KEY = node -p "require('node:crypto').randomBytes(32).toString('base64url')"
$env:KANBAI_POKER_URL = 'http://localhost:4343'
$env:KANBAI_URL = 'http://127.0.0.1:5000'
$room = Start-Process node -ArgumentList 'packages/poker-server/dist/main.js' -PassThru
try { kanbai serve --port 5000 } finally { $room.Kill() }
```

The room uses only the origin of each HTTP(S) URL. It rejects URLs with credentials.
The room reads (`packages/poker-server/src/main.ts`):

| Variable           | Default                             | Meaning                                                                                   |
| ------------------ | ----------------------------------- | ----------------------------------------------------------------------------------------- |
| `POKER_HOST_KEY`   | none, required                      | The key KanbAI signs launch tickets with.                                                 |
| `KANBAI_URL`       | `http://127.0.0.1:4242`             | The local KanbAI it writes through, on `127.0.0.1` or `localhost`, which KanbAI requires. |
| `POKER_PORT`       | `4343`                              | Port of the room.                                                                         |
| `POKER_BIND`       | `0.0.0.0`                           | Address the room listens on.                                                              |
| `POKER_PUBLIC_URL` | `http://<first LAN address>:<port>` | Origin of the team link.                                                                  |
| `POKER_WEB_DIR`    | `packages/poker-web/dist`           | The built poker web app.                                                                  |

During development, build `@kanbai/web` and run the poker server and poker web dev commands.
The poker dev API prints its own fake KanbAI URL. Open the sidebar there and set
`KANBAI_POKER_URL` if Vite uses a port other than 5173. The poker dev API listens on
`POKER_DEV_PORT` (4343), where the poker web dev server proxies `/api`; `POKER_DEV_HOST` is the
address that dev server listens on (`localhost`).

KanbAI signs single-use launch tickets valid for 60 seconds. A new launch replaces the previous
facilitator session. The poker app clears URL fragments and uses HttpOnly SameSite=Strict cookies
for seats and a two-hour facilitator session scoped to `/api/host`. Leaving signs the facilitator
out. Relaunch from KanbAI to resume. The lobby sees only the session name, open flag and seat
count. Anyone with the current invitation can join and see issues and results. The pending queue
is private to the facilitator. Replacing the link or removing a player invalidates outstanding
invitations and preserves other seats. Ending the session clears all seats and both grants.

The facilitator's lists show each task's priority. The backlog arrives in KanbAI's backlog
order, critical first. **Sort by priority** sorts the queue, keeping the order within one
priority. **Plan the sprint** opens the sprint planner, a dialog with two columns: the open
backlog tasks with an estimate on the left, the sprint on the right, with its total and the
average capacity of the last closed sprints (`GET /api/capacity`). Tasks move between them with
their arrow or by drag and drop, and nothing reaches KanbAI before the facilitator confirms.
Without an active sprint, the planner starts with the Ready tasks queued for the next sprint,
asks `POST /api/sprints/preview` on every change, shows what keeps a task out and the warnings
to accept, then starts the sprint with `POST /api/sprints`, the planned SP as typed (the
estimate by default). While a sprint is active, it starts from the sprint's tasks
(`GET /api/sprints/active`); Apply sends each addition and removal to
`POST`/`DELETE /api/sprints/active/tasks`, checking before each one that the sprint is still the
active one: 409 `sprint-changed` with nothing written when it changed before the first, the rest
refused when it changed half way. An added task joins as Not planned; a closed task stays in its sprint;
a refused change stays staged under KanbAI's message. A start that stops half way
(502 `sprint-start-incomplete`) keeps what it wrote; the room remembers its sprint and tasks in
memory, and the planner then opens as `Finish starting Sprint N` with the same tasks and planned
SP, and starts again with `resume`. The room forgets it once the start succeeds, or once KanbAI
reports another sprint to start or finish. The facilitator can also turn emotes and thrown items
off, or pause them for 5 or 15 minutes. The room then refuses them (409 `interactions-off`) until
they come back, and turns them back on when the session ends.

`POST /api/poker/invite` signs a second kind of single-use ticket, over an `invite.` prefix: the
room trades it (`POST /api/invite`) for the current team invitation only, so an agent on the
facilitator's machine joins with `kanbai poker join --local` without the team link. It grants
nothing a local process could not already get from the launcher, and less: no facilitator session.

The CLI joins with the invitation in the team link and reads the seat token from the
`poker-seat` cookie. Only `kanbai poker join` prints this token. The CLI keeps no cookie jar.
The room requires a seat for `GET /api/seat` and `GET /api/details`. An AI player stays
present by polling, expires after four hours and explains each vote. The room hides the
explanation along with the card until reveal.

Issue edits from the room carry the content, type and priority they started from. The room reads
the issue past KanbAI's cache before it writes a label and refuses a field changed on the forge
since (`content-changed`). It checks for stale labels before it writes the content, then writes
the labels. A later label failure can leave earlier writes in place.

Facilitator commands (reveal, revote, skip, timer, decide) name their round and are refused
with `round-changed` once the table has moved on, and with `room-closed` while the room is closed.

The default Docker mapping exposes poker over HTTP on the LAN. Use it only on a trusted network.
For private work use an HTTPS reverse proxy, set `POKER_PUBLIC_URL` to its HTTPS origin and
`POKER_LAN_BIND=127.0.0.1` for a proxy on the same host. Preserve the Host header, disable SSE
buffering and keep KanbAI itself on loopback. HTTPS team cookies carry the Secure flag.

## Packaging

`kanbai` (`packages/cli`) is the only published package. It is published as a GitHub release of
`Rezouce/kanbai`, with the tarball attached, not on npm.

- `pnpm build` builds the web app with Vite (`packages/web/dist`), then bundles the CLI and the
  server with tsdown (`packages/cli/tsdown.config.ts`) into `packages/cli/dist` (`bin.js`,
  `index.js` and its `index.d.ts`), and copies the web app into `packages/cli/dist/web`.
  `kanbai serve` serves that directory (`defaultWebDir()` in `packages/cli/src/serve.ts`). It
  also copies `docs/agent-guide.md` to `packages/cli/dist/agent-guide.md`, which
  `kanbai help agents` prints (`packages/cli/src/agent-guide.ts`; from the sources it reads
  `docs/`).
- Licenses: `LICENSE` (MIT) sits at the root and, as a copy, in `packages/cli`, since npm ships
  only the one in the package directory. Vite writes the licenses of the libraries inlined in
  the web app to `packages/web/dist/THIRD-PARTY-LICENSES.md` (`build.license`), which lands in
  `packages/cli/dist/web` with the rest of the app.
- The workspace packages (`@kanbai/core`, `@kanbai/forges`, `@kanbai/server`, and `@kanbai/web`
  for the build order) are devDependencies of `kanbai`, inlined in the bundle. Its
  `dependencies` are the npm packages they use, at the same versions; `src/package.test.ts`
  checks it, and the build fails when the bundle would import or inline anything else
  (`deps.onlyImport`, `deps.onlyBundle`). `publishConfig.exports` drops the `@kanbai/source`
  condition from the published manifest.
- `pnpm smoke` (`scripts/smoke.js`, after `pnpm build`, also run by CI): packs `kanbai` as
  `kanbai.tgz`, installs it with `npm install --global` into a temporary prefix, checks that it
  ships `LICENSE` and `dist/web/THIRD-PARTY-LICENSES.md`, runs `kanbai --version` and
  `kanbai help agents`, then `kanbai serve --no-open` on a free port with `KANBAI_FORGE=fake`,
  fetches `/`, a script of the web app and `/api/health`, and stops it. Last, it runs
  `kanbai serve` on the real forge with an empty configuration and GitHub's answer (a newer
  version) replaced by a preloaded module (`NODE_OPTIONS=--import`), and waits for the update
  notice (none for a pre-release); then again with a late answer and stderr closed by the reader,
  and checks that the server still answers. pnpm and npm run with no shell when their JavaScript
  entry or pnpm's own executable is found, through the shell otherwise. It needs the npm
  registry, for the dependencies; any other request of the installed kanbai fails. With
  `KANBAI_RELEASE_DIR` (set by CI on every push), it copies the `kanbai.tgz` that passed every
  check there, and checks the copy as `publish-release.js` will (`tarballVersion`).
- Versions (`packages/cli/src/version.ts`): `readVersion`, `parseReleaseVersion` (`x.y.z`),
  `compareVersions`, `tagRefusal`, `tarballVersion` (the version a package tarball holds) and
  `RELEASE_PACKAGE` (`kanbai.tgz`, the one file a release attaches). It imports only Node and uses erasable types, so the release scripts import the
  `.ts` file directly (Node type stripping), with no build.
- Releases (`.github/workflows/release.yml`): set the version in `packages/cli/package.json`,
  merge it, then push the tag `v<version>` on that commit. Only stable versions are released, as
  ordinary GitHub releases: the version must be one `kanbai serve` compares (`x.y.z`) and the tag
  `v<version>` (`scripts/release-check.js`). The repository forbids moving or deleting a `v*` tag:
  a tag pushed by mistake (wrong commit, version not changed) uses up its version, and the fix is
  released under the next one. The workflow calls the CI workflow (`workflow_call`), whose token
  is read-only: on a tag each of its jobs checks the tag before installing anything, and keeps the `kanbai.tgz` that `pnpm smoke` tested as an
  artifact (30 days, as long as a failed job can be re-run). Only the `publish` job may write, and it installs nothing: its
  actions are pinned to a commit, its checkout fetches two files (`scripts/publish-release.js`,
  `packages/cli/src/version.ts`) with the job's token and does not keep it, and its last step
  gets the token as `GH_TOKEN`. Publish jobs run one at a time, in the order they reach the queue
  (`concurrency` with `queue: max`: up to 100 waiting; past that, GitHub cancels the new
  arrival, whose run is re-run by hand). `publish-release.js` publishes only a file named
  `kanbai.tgz` that holds the kanbai package of the tag's version (the rule of
  `release-check.js`). It refuses a tag that does not lead to the tested commit. It creates the
  release as a draft with that file and generated notes (a re-run puts its own file in the draft
  it finds). After the upload it checks the tag again, then that the draft's file has the tested
  file's sha256 digest, then publishes it as a stable release, marked "Latest" only when it is newer than every published stable release
  (all the pages of the list, read after the upload). A re-run on a release already public with
  the same file stops with success; without it, or as a pre-release, the job fails and says how
  to fix it. A draft is never the latest release, so for the releases this workflow makes,
  `releases/latest/download/kanbai.tgz` (the README's install command) never points at a
  release without its package. A release made by hand on GitHub has no such check.
  `packages/cli/src/publish-release.test.ts` runs both scripts against a fake `gh`, and checks
  that the workflows hand the tested file to them. Enabled on the repository: a tag ruleset that
  forbids moving or deleting `v*` tags, and immutable releases, so that a published package can
  never be replaced.
- Update check (`packages/cli/src/update-check.ts`, the request in
  `packages/forges/src/github/latest-release.ts`): on the real forge and without `--json`, once
  the server listens and its URL is printed, `kanbai serve` asks
  `GET https://api.github.com/repos/Rezouce/kanbai/releases/latest` in the background, with no
  token and no redirect followed. When that release is newer than the running version, it prints
  on stderr the release and `npm install --global` with the URL of its `kanbai.tgz`, or, when
  that file is not uploaded, the release page and how to build that tag from the sources. It
  reads only the tag and the names of the uploaded files, and builds the URLs from the
  repository and the tag as GitHub gives it. It waits 3 seconds at most, stops when the server
  closes, and stays silent on any failure (network, redirect, rate limit, no release, a closed
  stderr). Drafts and pre-releases are never the latest release; a version that is not `x.y.z`
  is not compared.
- `scripts/bench/` (after `pnpm build`, never run by CI) times the cold load of the task screens:
  `task-reads.js` makes, with fresh services each run, the forge calls the backlog, the Kanban and
  the task detail make when they open, the rules read through the cached repository list (not the
  current user the task detail also asks for, one request per forge host alongside them; the task
  detail first finds its repository in the configuration, which reads no forge, so the scenario
  starts from the task reference), and writes the median time and number of forge requests of
  each; `trace.js` lists the requests of one load with their start times; `chart.js` draws
  `results/chart.svg` from the results of issue #234 in `results/`. Without `--fake`, they read
  the forges of the user's configuration with the `gh` token, and opening the screens may write
  the `ready` label there, as the app does. With `--fake`, they read the fake forge of a seed
  (`--seed`, by default the basic seed of the core tests), each forge call waiting `--latency`
  ms (250 by default): no network, nothing written outside the process. `eval-bench.js` times the
  same screens against the mock forges of `mock-forges.js` (simulated latency, the GraphQL cost
  limits enforced, every load checked complete), plus `cli`, what `kanbai get` does (the
  configuration, then the task alone); `report-html.js` draws
  `docs/perf/task-loading-analysis.html` from its results, formatted with Prettier.

## Web app

Implemented in `packages/web/src/`:

- Theme: Tailwind CSS v4 (`@tailwindcss/vite`), tokens in the `@theme` block of `styles/main.css`, ported from the v1 `theme.css` with the same light and dark (`prefers-color-scheme`) values: `--color-*` (page, surface, text, border, accent, success, danger, warning, tints, backdrop), `--radius-control` / `-card` / `-dialog`, `--shadow-popover`, `--font-sans`, `--font-mono`. The default Tailwind palette is removed, so components can only use tokens (`bg-surface`, `text-text-secondary`, `bg-tint-violet-bg`); `test/theme.test.ts` refuses hardcoded colors in `.vue` files.
- Shell (`App.vue`): side navigation (Backlog, Kanban, Reports, Reviews, Repositories), header with the current user of each followed host (`GET /api/me`, one failing host shows its error with the login command) and the Refresh button. Refresh calls `POST /api/refresh`, then mounts the current screen again, so a screen reads its data when it mounts and needs nothing else to support Refresh. A form holding input not saved yet declares it with `useUnsavedChanges` (closing form, sprint start selection, open New task dialog): Refresh, leaving for another path and closing or reloading the tab then ask before discarding it. Input declared `keptOnRefresh` lives in `useKeptState` (`composables/useKeptState.ts`, set up by the shell with `provideKeptState`: the sprint planning selection), held in memory and saved in `sessionStorage` with the path of its screen, validated when read back: Refresh and a reload of the tab keep it and do not ask; leaving for another path drops it.
- Routes (`router.ts`): `/backlog` (default), `/kanban`, `/reports`, `/sprints/close`, `/reports/:number`, `/reports/:number/report` (`:number` a positive integer without leading zero: anything else is Page not found), `/tasks/:ref(.*)` (the `#` of the reference percent-encoded: `/tasks/acme/api%2312`), `/reviews`, `/repositories`. `meta.title` names the screen, `meta.section` the highlighted navigation item. Sprint closing stays under `/sprints` (an action, not a report) although `/sprints` itself is Page not found; the Backlog and the Kanban open it with `?from=backlog` / `?from=kanban`, which picks the highlighted section (`sectionFrom()` in `navigation.ts`, which declares the route meta apart from the router so that a screen does not import it; for the sections of `meta.openedFrom`) and the closing's way back; without it, it highlights its own `meta.section` (Kanban).
- API: `useApi()` (`composables/useApi.ts`) gives the `hc<AppType>` client provided by `provideApi`, `loading`, `error`, `call(request)` (body, or `undefined` with `error` set) and `send(request)` (throws). Failures become `ApiError` (`api.ts`): `status`, `code`, `message`, `details`, and `loginCommand` for forge authentication errors; `status` 0 with `network-error` when the server cannot be reached.
- UI primitives (`components/ui/`): `AppIcon` (v1 icon set without teams, developers and invitations; paths in `icons.ts`), `AppButton`, `AppLinkButton`, `AppPill` (tones and tints), `AppDialog` (modal, focus trap, Escape and backdrop close, focus restored), `ConfirmDialog` (v1 `ConfirmedAction`; without `triggerLabel`, opened by `show()`; its slot gets `pending` to lock its fields), `ErrorBanner` (login hint on 401), `EmptyState`, `UserAvatar`.
- Backlog (`views/BacklogView.vue`, `components/backlog/`): rows of `GET /api/backlog` (priority, repository, number, title, type, estimate, assignee). The whole card opens the task screen. A band on its left tells the state, the most urgent first: red Blocked, yellow Needs attention (an anomaly, or To do but not Ready), blue In progress, green Ready (`rowState()` in `backlog.ts`); its tooltip and a screen reader text name every state that applies, with the anomalies and the reasons it is not Ready. The repository shows its display name when it has one. The filters are kept in the URL query with the names and values of `GET /api/backlog` (`?priority=high&assignee=`), and sent as is; a value a closed filter does not know is dropped. The page does not offer the `anomalies` filter of the API (an old `?anomalies=true` is dropped): after the drop-downs, a Needs attention button (`aria-pressed`) sets Ready to Not ready and Blocked to Not blocked, and clears both when they are exactly that (`isNotReadyNotBlocked()`, `toggleNotReadyNotBlocked()` in `backlog.ts`; not the yellow band, which also marks Ready tasks with an anomaly; `kanbai backlog --no-ready --no-blocked` in the CLI); the other filters stay. The Kanban, which shares the filters bar without these two filters, does not show the button. A Sort select next to the filters orders the list (`BACKLOG_SORTS` in `backlog.ts`: priority, the default, creation date or date of the last change, newest or oldest first); it is kept in the URL as `?sort=`, left out for `priority`, an unknown value reads as `priority`, and Clear filters keeps it. Repositories that cannot be read are listed in a banner linking to `/repositories`. "New task" (`NewTaskDialog.vue`) offers the repositories with valid rules and their types (the first one chosen until changed), marks story points "(optional)" only when the type allows it, has an optional assignee field that suggests the users of `GET /api/repos/…/users` for the chosen repository (read on its first focus, `LoginCombobox`), and gives a field refused by `POST /api/tasks` a red border, its reason in the tooltip and for screen readers. Once created, the backlog is read again, with a notice that goes after two seconds; the server lists the task at its place in the sort and filters shown even when the forge does not list it yet (`noteCreated`), so the web app never orders tasks itself. The priority and the type are pill-shaped selects and the story points a small field, edited in place with `useOptimisticField()` (`composables/useOptimisticField.ts`): the new value shows at once, `SaveStatus` shows a spinner while the forge is written, then a check for two seconds, or a cross with the old value back and the refusal in the banner; a write reads the backlog again. A right click on a row, or its ⋯ button, opens the sprint menu (`TaskSprintMenu.vue`, entries from `sprintActions()` in `sprint-actions.ts`): add the task to the active sprint or remove it from it, queue it for the next sprint or take it out of the queue (the `next-sprint` label), each after a confirmation that says what it writes on the forge. An entry the task cannot use is disabled, with its reason under it. The confirmation is a `ConfirmDialog` opened without trigger (`show()`); a refusal stays in it and reads the backlog again, and once it closes the focus goes to the row's ⋯ button, whose `aria-expanded` tells whether its menu is open. Shift + right click, or a right click in a field, keeps the browser menu. The menu takes the focus when it opens, the arrow keys move in it, and Escape gives the focus back. Once written, a notice shows for three seconds and the backlog is read again. A row in the active sprint shows its name, and a queued row a Next sprint pill. When a complete sprint read finds none active, the toolbar opens sprint planning in the backlog. When the read finds an active sprint, the toolbar names it and links to `/sprints/close?from=backlog` (Close the sprint). The tasks of the active sprint are then hidden by default: the last drop-down of the filters bar (`Sprint N tasks: hidden / shown`) shows them, kept in the URL as `?sprintTasks=shown` (left out when hidden, never sent to the API: the page filters the rows it read, `withoutActiveSprint()` in `sprint-actions.ts`). Clear filters keeps that choice; the count next to the toolbar says how many tasks are hidden, and a backlog whose listed tasks are all in the sprint says so with a button that shows them (the list then gets the focus). While they are hidden, the list waits for the sprints read (or its failure, which hides nothing), so that no row shows and goes. A task added to the active sprint from its menu leaves the list: the focus goes to the row now at its place (the one before when it was the last), else to the empty state, unless the user moved it elsewhere meanwhile. Sprint planning lists every task. Each drop-down of the filters bar is a `FilterDropdown`; the rows listed, the wait and the focus come from `useListedTasks()` (`components/backlog/`). A failed or partial read of sprint milestones shows an error or the repository warnings. After closing, the Backlog consumes the closed sprint from the navigation state (`takeClosedSprint`, `components/sprints/closed-sprint.ts`) and shows its name and a link to its report. Another notice, a refused edit or remounting the Backlog clears it. The filter drop-downs are built by `backlogFilterGroups()` (`backlog.ts`).
- Sprint closing (`views/SprintCloseView.vue`, `components/sprints/closing.ts`): `/sprints/close` lists the tasks of `GET /api/sprints/active/closing` (title, repository, assignee, type, current status, Planned / Not planned, estimate at start, planned SP) with the Done SP and Remaining SP inputs; Remaining is 0 and read-only for a Done task, and both are 0 and read-only for an Abandoned task, which counts for nothing (`fixedSp()`; no comment either). A task still To do is prefilled with nothing done: Done 0 and Remaining its estimate (the current one, else the estimate at start; left empty without an estimate above 0), so that it usually needs no typing; a current estimate that differs from the estimate at start still asks for the comment. The status of a task without closing comment is a pill-shaped select (`components/sprints/ClosingStatusSelect.vue`) written on the forge at once with the workflow routes: To do, Start with `keepAssignee` (closing a sprint takes no task over) and `alreadyStarted` (a task started meanwhile already has the status asked), Done, and Abandon after a `ConfirmDialog` that asks for the reason, on one line, which Enter confirms once it is filled; from the confirmation until the forge answers (a wait behind a type write of the task included), the dialog and its reason are locked (the `pending` of its slot) and it sends the reason confirmed; a refusal shows under the select, which goes back to the status read. The type is a pill-shaped select too (`ClosingTypeSelect.vue`, on the `TypePillSelect.vue` of the backlog rows, cut past a width so that the table keeps its frame), under the title of the task, among the types of the repository's rules (`GET /api/repos?cached=true`, plus the task's own when they do not list it, `typeChoices()`; disabled while the rules cannot be read: a warning above the table names the repositories whose rules cannot be read, with a link to Repositories, and a failed read of the repositories is a banner with a button to read them again), written with `PUT …/type` at any time, even after an interrupted closing posted the task's comment: the closing writes the types read from the forge in the milestone descriptions. The status and the type of a task share one write queue. "Close sprint" waits for the status and type writes on their way. A changed status updates the row, status and assignee (values the form prefilled and the user left untouched follow the new status, so a task moved back to To do is prefilled and a started one is emptied; otherwise a Done task left open again gets an empty Remaining instead of its 0), and checks the entries again, since the closing writes the status read from the forge. Every change is checked with `POST /api/sprints/active/closing/validate` 300 ms after the last keystroke (an answer for older entries is dropped); the violations give their field a red border and are read by screen readers only; the revised total and the comment field are computed in the page (`localRevisedTotal()`, `needsComment()`), so they answer at once: the field shows while the revised total differs from the estimate at start, never for a task without estimate at start (the comment is sent only while it shows). The first empty field gets the focus, and Enter opens the closing confirmation once the entries are checked. A task whose closing comment an interrupted closing already posted shows its values read-only and sends no entry. Tasks with an unreadable sprint comment need `acceptCorruptedRecords`, a checkbox. A failed check offers "Check again". Refused checks that say the sprint changed on the forge (a task the table does not show, or `not-in-sprint`) are listed in a banner whose button reads the sprint again, keeping what was typed; so does a 409 `no-active-sprint` or `sprint-mismatch` from validate or close. When the sprint read again has another number, what was typed is dropped. Next to "Close sprint", the Done SP typed so far, of the planned tasks and of the Not planned ones apart, as the capacity of the next sprint start counts them (`doneTotals()`: a posted closing comment counts its Done SP, an empty, invalid or negative field nothing). "Close sprint" is enabled when the latest check of the entries shown has no violation, and asks for a confirmation naming the number of repositories whose milestone closes (the active sprint's repositories of `GET /api/sprints`). A closed sprint opens `/backlog`, where the next sprint starts. A 502 `sprint-close-incomplete` lists `details.progress` per repository and reads the sprint again; a 422 `invalid-entries` stays in the confirmation and shows `details.checks`.
- Sprint start (planning mode of `views/BacklogView.vue`, `components/sprint/useSprintStart.ts`): "Start a sprint" in the backlog toolbar adds `?plan=1` to the URL, kept with the filters and the sort; "Cancel planning" removes it, asking first when tasks are selected ("Drop the selected tasks?"), and drops the selection; planning left any other way (the Backlog link, Back) asks the same question, then drops it too. On entry, planning preselects the eligible tasks queued for the next sprint among the tasks shown. The guard asks before discarding changes to the selection, and a single prompt names the new task draft too when leaving the backlog would discard both. Filter and sort changes keep the selection. Changing only the planning mode uses the current backlog results. Planning can start while no sprint is active (`GET /api/sprints`, or an `active-sprint-exists` error of the preview; a start refused with `active-sprint-exists` or `sprint-started-meanwhile` reads the sprints again): the backlog then leaves the planning, names the active sprint and, while `?plan=1` is still asked, says why in a banner (one sprint at a time, the server's refusal), with links to the Kanban and the closing and "Back to the backlog". While planning, each backlog row (`BacklogRow`, its edits in place kept) gets a checkbox; a click on the card ticks it. The checkbox is disabled, with "Not ready" (or "Cannot be planned") next to it, unless the task is Ready, and when its type requires story points and it has no estimate; the reasons are in the tooltip and in `aria-describedby`. The title of a row, and of a selected task, opens the task screen in a new tab, so the selection in progress stays. The header Refresh and a reload of the tab keep the selection, its planned SP and a start to resume (`useKeptState`), without asking; the selected tasks take the values of each new backlog read, a new estimate (edited in the row or on the forge) becoming the planned SP, and the selection is checked again. A row edit uses the saved task returned by the server, even when the new value hides it from the filtered list. The panel keeps the selection when filters hide tasks. Each one has a planned SP field prefilled with the estimate. Every selection change, and each planned SP edit after 300 ms, sends `POST /api/sprints/preview`; the newest answer wins. Its violations are shown under their task, in `SprintSelectionPanel` beside the list, with its total, sprint number, capacity (the last closed sprints, Not planned Done SP apart, the average) and warnings. Start is disabled while a preview is pending, with a violation or a blocking error, or a planned SP that is not a number. With warnings, a dialog lists them and the start sends their `confirmations`; a 409 `confirmation-required` opens it again with the warnings the server names plus the ones already confirmed, all sent again. A 502 `sprint-start-incomplete` offers to finish the start once a preview with `resume` passes. It stays available after Refresh or a tab reload when the partial sprint is active. Requests keep that sprint number until a start succeeds or the server answers `resume-mismatch` (the sprints are then read again). While a planned SP is not a number, the previous answer is dropped and the total is the local sum. A started sprint opens `/kanban`, unless the start returned warnings (`sprint-milestone-not-created`): the backlog then leaves planning, reads the tasks again to update their sprint badges and actions, and shows the result (`SprintStartedNotice.vue`), which lists the warnings and links to the Kanban.
- Task detail (`views/TaskDetailView.vue`): `TaskActions` offers Start only for a To do task of the active sprint (attached to its milestone), "Add to active sprint" for an open task outside it, and shows the refusal; a Start refused with `already-in-progress` (the task was started meanwhile) closes the take-over dialog when it is open, says so in words of the web (`startErrorShown()` in `components/task/task.ts`: Assign me takes a task assigned to nobody) and reads the task again to show it as it is. A Start the forge failed on is remembered (`useResumableStart.ts`): when the next Start of that task is refused with `already-in-progress` and nobody assigned, it is sent again with `alreadyStarted`, which finishes it; a refusal of the server (404, 409 or 422 but not the forge error `forge-not-found`, `ApiError.isRefusal`), which wrote nothing, or a success forgets it; there is no Done action, a merged pull/merge request closes the issue. `TaskChangeRequests` lists the linked pull/merge requests on every tab (`#12` or `!12` from the request's `number`, its `path` added when it is another repository's, open or merged, title, and whether it closes the task or only mentions it); hidden when there is none. In a `ConfirmDialog` (Block, Abandon), Enter in a one-line field confirms. `TaskSidePanel` writes the type, the priority, the story points (on blur or Enter) and the assignee with `useOptimisticField()`, the status inside the field. The login field suggests the users of `GET /api/tasks/…/assignees` (a `datalist`, read on its first focus), next to Assign and Assign me. Above the milestone, a Sprints summary lists every sprint the task was in (one removed from shows "(removed)"), never the next sprint, which has not started (the backlog row shows it). Under the fields, a Ready for work card says whether the task is Ready, lists why not (`readyReasons`), and reads the task again with `POST …/refresh`.
- Definition of Done (`components/task/TaskContent.vue`, `components/markdown/DodEditor.vue`, `markdown/dod.ts`): shown and edited as a plain list, without the checkboxes of the issue body. A criterion ticked on the forge stays ticked when the section is saved: the editor carries its state without showing it and sends it as `- [x] text`. While editing as Markdown, each line is compared with the criteria the mode opened with (`parseEditedDod`): a line with the same text keeps its tick, wherever it moved (unchanged lines are paired in order first, so that among criteria with the same text each keeps its own); any other line, a reworded criterion included, is a new criterion, not ticked. The list mode keeps the tick of a criterion whatever its new text.
- Files in descriptions (`components/markdown/MarkdownEditor.vue`, given the task's `repo`): on GitLab, an Attach files button, a drop or a paste of files (not text copied from an office app with its picture: plain text next to HTML or RTF pastes as text) uploads each one with `POST /api/repos/…/uploads`; a placeholder (`[Uploading name…]()`, numbered `[Uploading name (2)…]()` when another upload of a file with the same name is running, so each file lands where it was added) stands at the cursor until the Markdown of the stored file replaces it, or is removed with the error shown under the editor. Save and Create are disabled while files upload (`v-model:uploading`, back to false when the editor closes mid-upload). In the New task dialog, the repository cannot change while files upload (`uploaded` gives the project a file went to), the preview resolves `/uploads/…` under the project id of the uploaded files (`uploadsUrl` of the upload answer; a task's own `uploadsUrl` everywhere else), and a warning names the project of files still in the description when another repository is chosen, since GitLab uploads belong to one project. On GitHub, the editor says files are added on GitHub and links to the issue (no link yet in the New task dialog); a file dragged over or pasted only highlights that hint (the drop is refused, so the browser does not open the file).
- Kanban (`views/KanbanView.vue`, `components/kanban/`): the tasks of `GET /api/sprints/active` in three columns, filtered by repository, type and assignee (the columns are the statuses). Every card has the same height and the band of the backlog for an open task. Its repository and number link to the issue on the forge in a new tab (`ForgeLink`, shared with the task screen); the rest of the card opens the task. Blocking and unblocking happen on the task screen. A line under the sprint name says that, without dragging, a task is started or moved back to To do from its screen. An open card dropped on another column moves there at once with a spinner while the forge is written: In progress starts it (a task assigned to someone else asks whether to take it over or keep the assignee; a drag resumes a Start the forge failed on and words `already-in-progress` as the task screen does, and that refusal closes the take-over dialog), To do moves it back, Done closes it; a refusal puts it back and shows why; the board is read again after each write. No notice: the card shows where it went. Close the sprint, next to New task in the header, opens `/sprints/close?from=kanban`; the empty board links to `/backlog?plan=1`. New task opens the dialog of the backlog (`NewTaskDialog` with `sprint`), which posts to `POST /api/sprints/active/tasks/new`; the board is then read again, with a notice linking to the task. A 502 `sprint-add-incomplete` closes the dialog (sending it again would create a second issue), shows the message and reads the board again.
- Reviews (`views/ReviewsView.vue`, `components/reviews/`): the requests of `GET /api/reviews`, oldest first, each card a link that opens the request on the forge in a new tab (title, repository display name, `#12` or `!12`, author, how long ago it was opened, approvals count or "Enough approvals" with the approvers in the tooltip, a green band when the forge says it has enough approvals, else yellow). "Hide those with enough approvals" is kept in the URL query (`?hideApproved=true`) and sent as is. Repositories that cannot be read are listed in a banner. KanbAI does not approve pull/merge requests: that is done on the forge.
- URL state and requests: `useQueryState()` (`composables/useQueryState.ts`) keeps a screen's filters in the URL query and reads the screen again when the query changes (Backlog with its sprint planning, Kanban, sprint screen, Reviews). `useLatestRequest()` (`composables/useLatestRequest.ts`) makes the latest request win, with an optional debounce: the sprint start preview and the closing checks, while the user types.
- Repository names (`composables/useRepoNames.ts`): the display names of `GET /api/repos/names`, read once per API client and shared by every screen (task header, sprint list, reports, sprint start, closing, Kanban); `setName` updates them after a rename on the Repositories screen.
- Reports (`views/SprintsView.vue`, `SprintView.vue`, `SprintReportView.vue`, `components/sprints/`): `/reports` lists `GET /api/sprints` (number, state, dates, repositories, sprint and repository warnings); sprints are started and closed from the Backlog and the Kanban, not from these screens; the planned SP (planned tasks) and Done SP (every task, Not planned part shown apart, `-` until a closing) of each row are summed by the server (`GET /api/sprints?totals=true`). Above the list, the trends of the last 8 closed sprints (`SprintTrends.vue`, `TrendChart.vue`), computed by `@kanbai/core` from the same reads and sent in the same answer: velocity, Not planned share and estimate gap as HTML columns that each carry their value, then as a table. A single closed sprint shows the table alone; a sprint that cannot be read shows `-`, an incomplete one a paler column and `*`. `/reports/:number` shows the report rows as task cards (status at start → at end, SP values, relevant comments) with the mismatches of `GET /api/sprints/:number/consistency` and the report warnings, each message once. `/reports/:number/report` is the meeting report table of the whole sprint (project, issue, title, type, assignee, status at end, expected status, comments; `Unassigned` for a task without one, `-` when its issue cannot be read; no story points or status at start: the sprint screen has them), sorted on the column whose header was clicked (again for the reverse order), a Not planned task expecting `-`, never the Definition of Done. Projects and types are pills tinted by `valueTones` (one tint per distinct value, in alphabetical order), statuses by their status tone. Only the sprint screen takes the report filters (`repo`, `type`, `assignee`, `status`, one value each, empty `type` / `assignee` for none) from the URL query and sends them as is; the meeting report has none and ignores the query, and the links between both screens carry no filters. "Copy for Confluence" on the meeting report reads `GET /api/sprints/:number/report/confluence` (with `sort` and `order=desc`, the sort of the screen) and puts its `html`, the table of `formatReportForConfluence` (`@kanbai/core`, `services/report-export.ts`, shared with `kanbai sprint report --format confluence`), on the clipboard as `text/html`, tab-separated text as `text/plain`; pasted in Confluence (Cloud or Data Center) it is a native table. Each row of `/reports` has the same button (`ConfluenceCopyButton.vue`, same endpoint, no `sort`: the report's default order), named after its sprint; only the row whose copy succeeded last shows its message, and every row's button is disabled while the listing has a repository warning (a repository whose milestones or issues cannot be read), the reason said once above the table, so that no copy silently misses its tasks.
- Development: `pnpm dev` at the root runs the API dev server (`packages/server/dev/serve.ts`, tsx on the sources, port 4242 or `KANBAI_DEV_API_PORT`, `KANBAI_FORGE=fake` with `packages/core/test/fixtures/basic-seed.json` and an in-memory configuration following the seed's repositories unless `KANBAI_CONFIG` is set) and Vite (5173, or the next free port), which proxies `/api` to the same port and rewrites the `Origin` of its own pages to the API origin.

## Testing rules

- Every service is tested against the fake forge (`@kanbai/core` `createFakeForge()`).
- Forge adapters are tested with recorded HTTP fixtures (mocked `fetch`), never the real network.
- Every `ForgeClient` runs the shared contract suite `describeForgeContract()` from `packages/core/test/forge-contract.ts` (imported as `@kanbai/core/test/forge-contract`, source only). The fake forge runs it on `contractSeed()`; an adapter runs it on recorded fixtures of the same world (`packages/forges/test/fixtures/<forge>/contract-world.json`). Recorded fixtures answer every read with the world as recorded, so the read-back checks of write cases (`readsBackWrites`) run against the fake forge only; an adapter's own tests check the requests its writes send. Issue lists come in no particular order: the fake forge returns them newest first, as both forges do by default, so that code relying on number order fails in tests.
- UI components: Vitest + `@vue/test-utils`. Journeys: Playwright against `kanbai serve` started with `KANBAI_FORGE=fake` and `KANBAI_FAKE_SEED=<json file>`.
- Journeys live in `e2e/` (private workspace package `@kanbai/e2e`), run by `pnpm e2e` after `pnpm build`, on Chromium in the light theme; CI runs them in a job of its own and uploads the HTML report when they fail. The `kanbai` fixture (`e2e/tests/fixtures.ts`) starts one `kanbai serve --no-open --port 0` per test, built CLI from `packages/cli/dist`, with its own seed (`e2e/tests/seeds.ts`, written to a JSON file) and configuration file, so tests are independent and run in parallel. It also sets `baseURL`.
- What other users do on the forge goes through test-only routes under `/api/fake` (`packages/server/src/routes/fake.ts`), mounted by `createApp` only when `services.mode` is `fake` (`Services.fakeForges` is undefined in real mode): in real mode they are the JSON 404 of unknown API routes. `POST /api/fake/tasks/<host>/<repository path>/<number>/labels` with `{ "user": "bob", "add": ["priority:high"], "remove": ["priority:low"] }` changes the labels of the issue as `user` (label events carry `user` as actor), and clears the read cache of the repository. They are not part of `AppType`.
- A task is done when `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm build` pass at the root.
