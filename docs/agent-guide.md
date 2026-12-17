# KanbAI agent guide

How an AI agent takes, works on and finishes a KanbAI task. `kanbai help agents` prints this
guide. The full CLI contract (every command, exit code and JSON shape) is in
[`cli.md`](cli.md); the labels, issue template and generated comments are in
[`forge-conventions.md`](forge-conventions.md).

A task is an issue on GitHub or GitLab. KanbAI stores nothing else: the forge is the authority.
Run every command with `--json` and read stdout as one JSON document. Errors go to stderr as
`{"error":{"code":"...","message":"...","details":...}}`, with exit code `1` (refused: read the
code and the message, do not retry as is), `2` (usage error: fix the command) or `3` (forge or
authentication error: report it; `details.login` gives the login command to run). Exit 3 with
`sprint-add-incomplete` (`create --active-sprint`) means the task was created: never run the command
again, `details.task` names it.

A task reference is `<repo-path>#<number>`: `acme/api#12`, `group/sub/web#7`. Add `<host>/` in
front only when the CLI answers `ambiguous-repo`.

## Workflow

1. **Pick a task.**

   ```bash
   kanbai list --json
   ```

   The tasks you may take: To do, unassigned and not blocked tasks of the active sprint, in
   backlog order (priority first). `sprint` is `null` when no sprint is active: there is nothing
   to take; say so instead of picking from the backlog. Take the first item unless you were told
   which task to work on. Reading tasks also writes to the forge: KanbAI keeps the `ready` label in
   line and, on GitLab with native statuses, replaces `status:in-progress` by the In progress
   status. That is expected, not a change of yours.

2. **Read it.**

   ```bash
   kanbai get acme/api#12 --json
   ```

   `task.description` says what to do. `task.definitionOfDone.criteria` lists the criteria, each
   `{ text, checked }`: the task is done when every criterion is met. Read `task.comments` too (decisions,
   answers to questions) and `task.anomalies`: a task with anomalies needs a human first.

3. **Start it.**

   ```bash
   kanbai start acme/api#12 --json
   ```

   Moves the task to In progress (label `status:in-progress`, or the issue's status in a GitLab
   project that has native statuses) and assigns it to you (the user
   of the `gh` / `glab` login). Refused with `assigned-to-someone-else` when someone else has it:
   pick another task when you took it from `kanbai list`; when you were told to work on this
   task, say so and stop. `--take-over` takes it anyway and `--keep-assignee` starts it for the person assigned; use
   them only when you were asked to.
   `finish` in the output says how to finish this task.

4. **Work.** Make the change on a branch of the repository, with its tests.

5. **Tick the criteria as you verify them.** There is no KanbAI command for it: edit the issue
   body on the forge and change `- [ ]` to `- [x]` for each criterion you verified, nothing else.
   For example with `gh issue view 12 --repo acme/api --json body`, then
   `gh issue edit 12 --repo acme/api --body-file <file>` (GitLab:
   `glab issue update 12 --repo group/web --description …`), or tick the box in the forge UI.
   Keep the `<!-- kanbai:task v1 -->` marker, the `## Description` and `## Definition of Done`
   headings and every criterion's text as they are.

6. **Report progress.**

   ```bash
   kanbai comment acme/api#12 --body "Rate limit in place, tests next." --json
   kanbai comment acme/api#12 --body-file progress.md --json
   ```

   Comment when you finish a step, take a decision, or need an answer. `--body-file` is easier
   for multi-line Markdown.

7. **Finish.** Open a pull request (GitHub) or merge request (GitLab) whose description contains
   `Closes #12`. Merging it closes the issue, which makes the task Done. Do not close the issue
   yourself, and do not run `kanbai done` unless you were asked to: it is for a task finished
   without a pull request.

### Blocked

When you cannot go on (a missing access, a question nobody answered, another task first):

```bash
kanbai block acme/api#12 --reason "Waiting for the staging database." --json
kanbai unblock acme/api#12 --json
```

The reason is posted as a `KanbAI · Blocked` comment and shows in the sprint report. Unblock
when the cause is gone.

### Paused

KanbAI tracks the time a task spends In progress, for the sprint report. When you stop working on
a task to work on another one without finishing it, pause it, and resume it when you come back:

```bash
kanbai pause acme/api#12 --json
kanbai resume acme/api#12 --json
```

Pause works on an In progress task. On the forge, add the `paused` label to pause and remove it to
resume. A blocked task stops accruing time until it is unblocked. Only weekday working hours
(09:00 to 17:00 local time) count.

## Creating a task

```bash
kanbai create --repo acme/api --title "Add login rate limit" --type feature-development \
  --priority high --story-points 3 \
  --description "Users can retry passwords without limit." \
  --dod "Five failed logins within 10 minutes lock the account for 15 minutes" \
  --dod "The lock is logged with the user id and the IP address" \
  --json
```

- `--type` is a key of the repository's `.kanbai.yaml` (`kanbai repo list --json` shows them).
  `--story-points` may be required by the type.
- Always give a Definition of Done: repeat `--dod`, or give `--dod-file` with one criterion per
  line or a Markdown checklist. The CLI accepts a task without one, but that task has the
  `missing-dod` anomaly and cannot be Ready until someone adds it. `--description-file` reads the
  description from a file.
- Write **verifiable** criteria: each one is a fact someone can check, true or false, without
  asking you. "Five failed logins lock the account for 15 minutes" is verifiable; "Improve login
  security" or "Code is clean" is not. One behaviour per criterion; include the tests or docs
  that must exist when they matter.
- A new task is Ready for work as soon as it has a known type and a Definition of Done (and its
  team, in a repository shared by several teams). Only Ready tasks are planned when a sprint
  starts.

To see the whole backlog rather than what you may take:

```bash
kanbai backlog --type bugfix --priority high,critical --no-blocked --json
```

## Scrum poker

When you are asked to take part in a refinement, you sit at the team's scrum poker room as an AI
player and estimate each task the facilitator puts on the table, in story points. The room is its
team link, from `KANBAI_POKER_URL` or `--url <url>` on every poker command. You need no
forge access for it. Use the full link from **Copy team link**, including its private
`#invite=` fragment. If the room returns `invite-required`, ask the facilitator for a new link.
Before joining, `poker state` shows only the lobby. When the room runs on this machine, next to
`kanbai serve`, you need no link: `kanbai poker join --local` invites you through that KanbAI
(`--kanbai-url <url>` or `KANBAI_URL` when it is not on `http://127.0.0.1:4242`), and its output's
`url` is the room for the next commands.

1. **Sit down** as an AI, once:

   ```bash
   kanbai poker join --name "Claude" --ai --json           # with the team link
   kanbai poker join --local --name "Claude" --ai --json   # the room of the KanbAI on this machine
   ```

   The table shows you as AI. `room-closed` means the room is not open: not opened yet, or the session ended.
   KanbAI stores no seat: the output's `token` is your seat. Set `KANBAI_POKER_TOKEN` to it for the
   next commands (or pass `--token <token>` to each), and never print it in a report. It works for
   4 hours (`expiresAt`); on `not-seated` (expired, removed by the facilitator, session closed),
   join again and use the new token.

2. **Wait for a task**, then read it:

   ```bash
   kanbai poker wait --json
   ```

   It returns when a task needs your card, with what an estimate needs: `task` (title, type,
   priority, current `estimate`), `details.description`, `details.definitionOfDone`, `decisions`
   (the estimates the team decided this session: its scale) and `round`. `kanbai poker task --json`
   prints the same at any time.

3. **Estimate** from the description and the Definition of Done, relative to the `decisions` and
   to the type of work. Pick one of `cards`: `?` when the issue cannot be estimated as written,
   `coffee` never.

4. **Vote with your reasoning**, in at most 2 sentences: the first names the story points and
   what drives them, the second the main risk or what would change the estimate.

   ```bash
   kanbai poker vote 5 --round 7 --reason "5 SP: the export reuses the report query and adds one format. The PDF layout is the risk, since the Definition of Done asks for a test of it." --json
   ```

   Pass the `round` you read: `round-changed` means the table moved on, so read the task again and
   estimate it anew. The room hides your card and your reason until the facilitator reveals the
   cards, so nobody is anchored. On `invalid-reason` (exit 2), read the message: it says what is
   wrong and where it counted each sentence's end. Fix the reason and vote again.

5. **Repeat** from step 2 until you are told to stop, the room closes (`room-closed`) or nobody
   needs you (`wait-timeout`: run `kanbai poker wait` again if you should stay). Then leave:

   ```bash
   kanbai poker leave --json
   ```

The facilitator decides the estimate and writes it to the issue: never change `sp:*` labels or run
`kanbai edit --story-points` for a task estimated at the table.

## What not to do

- **Do not edit or delete comments KanbAI generated** (`**KanbAI · …** (generated by KanbAI…)`).
  KanbAI parses them back for sprint history, capacity and reports.
- **Do not add or remove labels KanbAI owns**: `ready` (KanbAI computes it), `status:in-progress`
  (use `kanbai start`), `blocked` (use `kanbai block` / `kanbai unblock`), `paused` (use
  `kanbai pause` / `kanbai resume`), `abandoned`, `type:*`,
  `priority:*`, `sp:*` and `next-sprint` (use `kanbai sprint queue` / `kanbai sprint unqueue`).
  When you were asked to change the type, priority or estimate, use
  `kanbai edit acme/api#12 --type bugfix --priority high --story-points 3 --json`.
- **Do not touch sprint milestones** (`Sprint <N>`): their titles and descriptions are KanbAI
  records. Sprints are started and closed by people, in the web UI; the CLI has no command for
  it. Add a task to the active sprint (`kanbai sprint add`, or `kanbai create --active-sprint` for
  a new one), remove it (`kanbai sprint remove`) or queue it for the next sprint
  (`kanbai sprint queue`) only when you were asked to.
- Do not close the issue by hand, nor change its status on the forge (a Done or Won't do status
  closes it too), and do not reopen a Done task: open a new one.
- Do not edit the Definition of Done to make a task look done: tick criteria only once verified.
  If a criterion is wrong, say so in a comment.
- Do not use `--take-over` or `--keep-assignee` unless you were asked to.
- Do not parse the text output: it is for humans and may change. Use `--json`.
