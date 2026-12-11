# CLI

`kanbai` does everything the web UI does except starting and closing a sprint, calling the
services directly with no server. It prints text for humans and, with `--json`, one JSON
document for agents. Exit codes: 0 success, 1 business refusal, 2 usage error, 3 forge, auth or
internal error (including partial writes). The contract is `docs/cli.md`.

## Sub-features

- `cli-read` reads tasks: `list`, `backlog`, `get`, `reviews`, `sprint list|show|report|time|capacity|check`.
- `cli-write` changes tasks: `create`, `edit`, `start`, `pause`, `resume`, `todo`, `done`, `reopen`, `abandon`, `assign`, `comment`, `attach`, `block`, `unblock`, `sprint add|remove|queue|unqueue`; `create --active-sprint` creates into the active sprint.
- `cli-repos` manages the configuration: `repo add|list|remove|rename|users`, `team`.
- `cli-errors` reports refusals and usage errors with the documented exit code: with `--json` as `{"error":{"code",...}}` on stderr, otherwise as `error: <message>`.
- `cli-help` prints help and the agent guide (`kanbai help agents`).
- `kanbai serve` starts the web app; verify it through `vk launch`, not `vk cli`.

## How to get to it (user POV)

- `kanbai <command> [--json]` in a terminal, after `pnpm build` (`node packages/cli/dist/bin.js`).

## Driving it with verify-kanbai

Preconditions:

- A run on `e2e:ACTIVE_SPRINT_SEED`: `vk launch --run cli-1 --seed e2e:ACTIVE_SPRINT_SEED`.
  The server it starts is not used by the CLI; `launch` provides the seed and configuration file.

- **Available tasks.** Run `vk cli --run cli-1 -- list --json`. Exit 0; `sprint` is 2 and `items`
  holds `acme/api#2`.
- **Start a task.** Run `vk cli --run cli-1 -- start acme/api#2 --json`. Exit 0;
  `task.status` is `in-progress` and `task.assignee.login` is `alice`.
- **Create a task.** Run `vk cli --run cli-1 -- create --repo acme/api --title "Rotate the API keys" --type bugfix --story-points 2 --dod "Old keys are refused" --json`.
  Exit 0; `task.ready` is `true`, `task.estimate` 2.
- **Refusal.** Run `vk cli --run cli-1 -- get acme/api#999 --json`. Exit 1; stderr is
  `{"error":{"code":"task-not-found",...}}`.
- **Proof.** The `cli-NN.json` transcripts in the evidence directory.

## Gotchas

- Every command reloads the seed and forgets its writes: `block` twice in a row succeeds twice
  (a kept block would refuse `already-blocked`), and a `get` after `create` answers
  `task-not-found`. Prove a write from its own JSON output.
- Task writes never reach the server started by `launch`, and the web UI never shows them.
- `repo add|remove|rename` and `team` write the run's configuration file, which persists. The
  server reads that same file on every call, so the web UI does show these: after
  `repo rename github.com/acme/api "Billing API"`, `/api/repos/names` returns the new name.
- With two followed repositories sharing a path on different hosts, a reference needs its host
  prefix, otherwise exit 2 `ambiguous-repo`.
