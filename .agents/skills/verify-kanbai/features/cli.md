# CLI

`kanbai` does everything the web UI does except starting and closing a sprint, calling the
services directly with no server. It prints text for humans and, with `--json`, one JSON
document for agents. Exit codes: 0 success, 1 business refusal, 2 usage error, 3 forge error.
The contract is `docs/cli.md`.

## Sub-features

- `cli-read` reads tasks: `list`, `backlog`, `get`, `reviews`, `sprint list|show|report|capacity`.
- `cli-write` changes tasks: `create`, `edit`, `start`, `pause`, `resume`, `todo`, `done`, `reopen`, `abandon`, `assign`, `comment`, `block`, `unblock`, `sprint add|remove|queue|unqueue`.
- `cli-repos` manages the configuration: `repo add|list|remove|rename|users`, `team`.
- `cli-errors` reports refusals and usage errors as `{"error":{"code",...}}` on stderr with the documented exit code.
- `cli-help` prints help and the agent guide (`kanbai help agents`).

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

- Every command reloads the seed and forgets its writes: `start` twice in a row succeeds twice,
  and a `get` after `create` answers `task-not-found`. Prove a write from its own JSON output.
- CLI writes never reach the server started by `launch`, and the web UI never shows them.
- `repo add|remove|rename` and `team` write the run's configuration file, which persists.
- With two followed repositories sharing a path on different hosts, a reference needs its host
  prefix, otherwise exit 2 `ambiguous-repo`.
