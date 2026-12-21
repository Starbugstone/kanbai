# KanbAI verification map

The maintained list of user-facing KanbAI features and how to prove each one. Read this index,
then follow the feature file that matches the change. Commands below shorten the helper to `vk`:
`vk` means `.agents/skills/verify-kanbai/scripts/verify-kanbai.js`, run from the repository root.

## Baseline preconditions

- `pnpm build` ran after the last source change (`vk doctor` checks it).
- `KANBAI_VERIFY_ROOT` points at a scratch directory.
- A fresh run per mutating journey: `vk launch --run <id> [--seed …] [--follow …]`, then
  `vk doctor --run <id>` exits 0.
- The current user is `alice`. Other users of the seeds: `bob`, `carol`, `dave`.
- Never drive an instance that this verification run did not launch.

## Seeds

| Seed (`--seed`)          | World                                                                                                                                                                                                 |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `basic` (default)        | `acme/api` (#1 to #7) and `acme/web` (#1 to #4) on github.com. Sprint 1 closed, Sprint 2 active. New issues get #13 on `acme/api`.                                                                    |
| `e2e:BACKLOG_SEED`       | `acme/api`: #1 Done in closed Sprint 1 (5 SP), #2 `Export invoices as CSV` Ready (3 SP), #3 Ready (2 SP), #4 not Ready (no DoD, 5 SP). No active sprint. Also `acme/no-rules` without `.kanbai.yaml`. |
| `e2e:ACTIVE_SPRINT_SEED` | The same, with Sprint 2 active and #2 planned in it at 3 SP.                                                                                                                                          |
| `e2e:REVIEWS_SEED`       | Pull requests #10 and #11 on `acme/api` waiting for alice's review, #11 with enough approvals.                                                                                                        |

The other `e2e:` seeds are described next to their export in `e2e/tests/seeds.ts`.

## Driving conventions

- Web journeys run with `vk journey --run <id> <file.js>`; the shipped ones are in `../journeys/`.
- The poker room runs only in a run launched with `vk launch --run <id> --poker`, or in Docker
  with `--docker`.
- CLI commands run with `vk cli --run <id> -- <kanbai args> --json`.
- Locate elements by `data-testid` and the attributes the e2e specs use (`data-ref`,
  `data-status`, `data-state`), or by role and accessible name. Never by position or CSS class.
- Task screen URLs encode the `#`: `/tasks/acme/api%232`.
- Treat quoted names, titles and flags as literal.

## Proof and skip reporting

- A journey's `result.json` says `"passed": true`, with a step for the action and one for the
  state read back (after a reload or on a second screen).
- `consoleErrors` and `failedApiCalls` are empty unless the feature file names the expected one.
- A CLI proof is the `cli-NN.json` transcript: command, exit code, stdout, stderr.
- Record the feature, entry point and run id with every artifact.
- A path that could not be driven is reported as not run, with the command tried and the unmet
  precondition. Never report it as verified through another entry point.

## Feature entry contract

Each feature file starts with an H1 and one paragraph on what the user sees, then four H2s in
this order: `Sub-features`, `How to get to it (user POV)`, `Driving it with verify-kanbai`,
`Gotchas`.

## Features

- [Backlog](./backlog.md): list, filters and sort in the URL, Needs attention, task creation, inline priority and estimate.
- [Task screen](./task-detail.md): edit fields and description, comments, GitLab attachments, Start, Block, Abandon, Reopen.
- [Kanban](./kanban.md): the active sprint's board, drag between columns, task creation into the sprint.
- [Sprint planning](./sprint-planning.md): start a sprint from the backlog, next-sprint queue, add or remove a task from a sprint.
- [Sprint closing and reports](./sprint-close-reports.md): closing form, tracked hours, closed sprint, meeting report.
- [Repositories](./repositories.md): follow, missing `.kanbai.yaml`, display name, team setting, unfollow.
- [Reviews](./reviews.md): pull/merge requests waiting for the user's approval.
- [CLI](./cli.md): `kanbai` commands for humans and agents, with JSON output and exit codes.
- [Scrum poker](./poker.md): the poker room beside KanbAI, several players, estimates written to the issue, priorities, sprint start or next-sprint queue, emotes switch.
