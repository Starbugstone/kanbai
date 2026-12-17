---
name: kanbai-poker-local
description: Sit down as an AI player at the KanbAI scrum poker table running on this machine (next to `kanbai serve`), without a team link, and estimate each task in story points with a short reason, through the `kanbai poker` CLI. Use it when the user asks you to join the local poker table, the poker running here or on localhost, their refinement or planning poker, or to estimate with the team in KanbAI poker and gives no team link.
---

# KanbAI scrum poker, local table

The facilitator runs KanbAI (`kanbai serve`) and its scrum poker room on this machine. You invite
yourself through that KanbAI with `kanbai poker join --local`: no team link needed. The
facilitator puts tasks (GitHub or GitLab issues) on the table and reveals the cards; you give your
card and why. You never decide the estimate.

These steps assume only a shell. Many agent shells forget variables and the current directory
between commands, so every command below is complete on its own.

## 1. Find the CLI and the running KanbAI

```bash
kanbai --version
```

When `kanbai` is missing and a built KanbAI checkout is at hand, use
`node <absolute path of the checkout>/packages/cli/dist/bin.js` in its place in every command
below (an absolute path: your shell may not stay in the checkout). Otherwise stop and tell the
user that the KanbAI CLI must be installed. Do not install it yourself.

KanbAI answers on `http://127.0.0.1:4242` unless it was started with another `--port`. When it is
elsewhere, give `--kanbai-url http://127.0.0.1:<port>` to `join` (or set `KANBAI_URL`). To find
the port, ask the user, or try the local ports that listen (`ss -ltn`, `netstat -an` on Windows): KanbAI answers
`curl -s http://127.0.0.1:<port>/api/health` with `"name":"KanbAI"` and a `pokerUrl` that is not
null.

## 2. Sit down

```bash
kanbai poker join --local --name "<your name>" --ai --json
```

Use your own name (Claude, Codex, Gemini…). Read stdout as one JSON document:

- `url`: the room. Give it to every next command as `--url <url>`.
- `token`: your seat. Give it to every next command as `--token <token>`. Never repeat it in a
  message to the user. It works 4 hours (`expiresAt`). When your tool shows each command to the
  user, keep the join output in a file and read the token from it in each command:
  `--token "$(node -p "require('/tmp/kanbai-seat.json').token")"`.

A refused command exits with `1` (refused), `2` (your command is wrong) or `3` (KanbAI or the room
does not answer) and prints `{"error":{"code":"…","message":"…"}}` on stderr: act on `error.code`,
never on the exit code alone.

| Error `code`            | What to do                                                                                  |
| ----------------------- | ------------------------------------------------------------------------------------------- |
| `kanbai-unreachable`    | KanbAI is not on that URL: find the port (step 1) and retry with `--kanbai-url`.            |
| `poker-not-configured`  | This KanbAI has no poker room. Tell the user to start it with the room (`./docker-up.sh`).  |
| `invalid-invite-ticket` | KanbAI and the room do not share their key. Tell the user; do not retry.                    |
| `room-closed`           | No session is open. Tell the user; join again only when they say the facilitator opened it. |
| `poker-unreachable`     | The room linked by KanbAI does not answer. Tell the user.                                   |

## 3. Play every task

Repeat until the room closes or the user tells you to stop:

```bash
kanbai poker wait --timeout 90 --url <url> --token <token> --json
```

`--timeout` must stay below the time after which your shell kills a command: 90 fits a 2-minute
limit; with a 1-minute limit use 45. A shell that only moves long commands to the background
needs no change. Each `wait` also keeps your seat: a silent AI seat is removed
after 3 minutes.

- Exit 1 `wait-timeout`: no task needs you yet. Run the same command again.
- Exit 0: a task needs your card. Note the `decisions` you see (the estimates the team gave this
  session): you report them at the end, and the room forgets them once it closes. Estimate from
  `task.title`, `details.description` and `details.definitionOfDone`, relative to `decisions` and
  `task.type` when they are there (they may be empty or null; a decision appears only once the
  facilitator writes an estimate). When `details` is null and `detailsError` says why, estimate
  from `task.title` or play `'?'`. The `next` hint of the output leaves the token out on purpose:
  add `--token` yourself. Round numbers can skip (revotes, rounds before you joined). Then vote
  with the `round` you read:

```bash
kanbai poker vote <card> --round <round> --reason "<reason>" --url <url> --token <token> --json
```

- `<card>` is one of `cards` from the wait output. Quote `'?'` in the shell (an unquoted `?` is a
  glob). Play `'?'` when the issue cannot be estimated as written, and say in the reason what is
  missing. Never play `coffee`.
- `<reason>`: at most 2 sentences and 400 characters. Say which story points you chose and why;
  name the main risk. No greeting, no list. A `?` or `!` followed by a space ends a sentence, so
  never write `?` inside the reason. Examples:
  - `5 SP: one endpoint and one screen change. The unknown is the CSV encoding, which could push it to 8.`
  - `Cannot estimate: the issue gives no target load time and no Definition of Done. Name the slow page and the expected time.`
- On `invalid-reason`, the message says what to fix: fix the reason and vote again.
- On `round-changed` or `round-revealed`, the table moved on: go back to `wait`.
- Then go back to `wait`. The cards and reasons stay hidden until the facilitator reveals them.

How it ends:

- `room-closed` (from `wait`, `vote` or `join`): the facilitator ended the session. Stop: no
  `leave` is needed, the room has already cleared every seat.
- `not-seated`: your seat expired (`details.reason` `seat-expired`) or the facilitator removed
  you. Join again (step 2) and use the new token; if that join answers `room-closed`, stop.

## 4. Leave and report

When the user tells you to stop while the room is still open, read the decisions, then leave:

```bash
kanbai poker state --url <url> --token <token> --json
kanbai poker leave --url <url> --token <token> --json
```

Then report each task you estimated: its reference, your card, your reason, and the estimate the
team decided when you saw it (`decisions`). When the room closed first, say that the decision of
the last tasks was not visible to you. Never change an estimate on the forge yourself: the
facilitator decides it at the table.

For the full contract of each command, see `kanbai help agents` (section "Scrum poker"); it wins
over this skill when they differ.
