# CLI

`kanbai` calls the services directly and prints text or a single JSON document with `--json`.
Exit code 0 means success, 1 a business refusal, 2 a usage error and 3 a forge, authentication
or internal error. See `docs/cli.md` for the contract. Starting and closing sprints require the
web app.

## Sub-features

- `cli-read` reads tasks: `list`, `backlog`, `get`, `reviews`, `sprint list|show|report|time|capacity|check`.
- `cli-write` changes tasks: `create`, `edit`, `start`, `pause`, `resume`, `todo`, `done`, `reopen`, `abandon`, `assign`, `comment`, `attach`, `block`, `unblock`, `sprint add|remove|queue|unqueue`; `create --active-sprint` creates into the active sprint.
- `cli-repos` manages the configuration: `repo add|list|remove|rename|users`, `team`.
- `cli-errors` reports refusals and usage errors with the documented exit code: with `--json` as `{"error":{"code",...}}` on stderr, otherwise as `error: <message>`.
- `cli-help` prints help (`kanbai help <command…>`; with `--json`, `{topic, text}`, also for
  `<command> --help --json`) and the agent guide (`kanbai help agents`). `kanbai -v` (`--version`)
  prints the version.
- `cli-poker` plays in a poker room: `poker join|state|task|wait|vote|leave`, with `--url` and
  `--token` or `KANBAI_POKER_URL` and `KANBAI_POKER_TOKEN`. `join --local` asks the running
  `kanbai serve` for an invitation (`KANBAI_URL` or `--kanbai-url`, default
  `http://127.0.0.1:4242`). Codes and shapes: the poker section of `docs/cli.md`.
- `kanbai serve` starts the web app; verify it through `vk launch`, not `vk cli`. It links Scrum
  poker only with both `KANBAI_POKER_URL` and `POKER_HOST_KEY`. With one of them it prints a
  `warning:` line on stderr, or with `--json` puts it in the output's `warnings`. Its update
  notice runs only on the real forges without `--json`, so `vk` cannot show it.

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
- **Refusal.** Run `vk cli --run cli-1 -- get acme/api#999 --json`. Exit 1. The transcript's stderr is
  `{"error":{"code":"task-not-found",...}}`.
- **Partial edit.** Run `vk cli --run cli-1 -- edit acme/api#2 --title "Export invoices monthly" --type chore --json`.
  The content is written before the type is refused. Expect exit 1, `unknown-type` and
  `Already written: content.` in the transcript. The helper also prints the transcript path.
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
- `vk cli` passes no poker settings: a `poker` command needs `--url <state poker.url>`, and
  `join --local` needs `--kanbai-url <state url>`, since the run's port is not 4242. Run it on a
  `--poker` run whose room a facilitator has opened (`poker.openFacilitator` in a journey).
