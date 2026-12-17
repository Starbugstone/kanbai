---
name: kanbai-poker
description: Sit at a KanbAI scrum poker room as an AI player and estimate each task in story points, with a 2-sentence reason per card, through the kanbai poker commands of the CLI. Use it when the user asks you to join a refinement, a planning poker or scrum poker session, to estimate tasks with the team, or gives you a KanbAI poker room link.
---

# KanbAI scrum poker

A KanbAI poker room is where a team estimates tasks (GitHub or GitLab issues) in story points.
You sit there as an AI player through the `kanbai` CLI. The facilitator picks the tasks, reveals
the cards and decides the estimate; you give your card and why.

## 1. Check the CLI and the room

```bash
kanbai --version
kanbai poker state --json
```

When `kanbai` is missing, stop and tell the user: KanbAI must be installed (see its README). The
room is the team link the user gave you: set `KANBAI_POKER_URL` to it, or add `--url <link>` to
every poker command. Use the full link from **Copy team link**, including its private
`#invite=` fragment. If the room returns `invite-required`, ask the facilitator for a new link.
Before joining, `poker state` shows only the lobby. When the room runs on this machine and you
have no link, `kanbai poker join --local` invites you through the running KanbAI (see the
`kanbai-poker-local` skill).

## 2. Read the agent guide of this version

```bash
kanbai help agents
```

Its "Scrum poker" section is the recipe for the installed CLI; it wins over this skill when they
differ. In short:

```bash
kanbai poker join --name "Claude" --ai --json   # prints your seat's token
export KANBAI_POKER_TOKEN=<token from join>
kanbai poker wait --json
kanbai poker vote 5 --round 7 --reason "5 SP: one endpoint and one screen change. The unknown is the CSV encoding, which could push it to 8." --json
kanbai poker leave --json
```

## 3. Rules you must not miss

- Run every command with `--json` and read stdout as one JSON document.
- Join once with `--ai`: the table then shows you as AI, and every card needs `--reason`.
- KanbAI stores no seat: keep the `token` of `join` in `KANBAI_POKER_TOKEN` (or `--token`), and
  never show it to anyone. It works 4 hours; on `not-seated`, join again and use the new token.
- On `invalid-reason`, read the message: it says what to fix. Fix the reason and vote again.
- Estimate from `details.description` and `details.definitionOfDone` of `kanbai poker wait` (or
  `kanbai poker task`), relative to `decisions`, the estimates the team already gave this session.
- `--reason`: at most 2 sentences and 400 characters. Say which story points you chose and why;
  name the main risk. Nothing else: no greeting, no list.
- Always pass `--round` with the `round` you read. On `round-changed`, read the task again.
- Play `?` when the issue cannot be estimated as written, and say what is missing in the reason.
- Never change the estimate on the forge: the facilitator decides it at the table.
- Stop and leave (`kanbai poker leave`) when the user tells you to or the room closes.

## 4. Report to the user

When you leave, list each task you estimated: reference, your card, your reason, and the estimate
the team decided (`decisions` of `kanbai poker state`).
