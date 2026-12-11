# Scrum poker

The poker room runs beside KanbAI on its own port. Players join from the team link with a name
and an animal avatar, and wait in the lobby until the facilitator opens the room. The facilitator,
the only one holding the host key (`#host=<key>` in their link), puts KanbAI backlog tasks on the
table. Everyone votes, the cards turn over, and the facilitator writes the chosen story points to
the issue through KanbAI. Players can throw items at each other and send emotes. KanbAI links the
room from its side navigation when `KANBAI_POKER_URL` is set.

## Sub-features

- `poker-lobby` keeps a player's seat before the room opens; they sit down when it opens.
- `poker-open` opens and names the room (facilitator); `End session` sends everyone back to the lobby.
- `poker-tasks` lists KanbAI's backlog, queues tasks and puts one on the table (facilitator).
- `poker-issue` shows the task's issue to everyone: title, labels, description, Definition of Done.
- `poker-vote` plays a card; the last vote reveals after a 3-2-1 (auto-reveal), or the facilitator reveals or starts a 30 or 60 s timer.
- `poker-decide` writes the chosen points to the issue through KanbAI, then the next queued task arrives (facilitator).
- `poker-fun` throws an item at a seat (the alarm clock nudges someone who has not voted) and floats an emote.
- `poker-panels` Done (decisions of the session) and Scores tabs.
- `kanbai-poker-link` the `Scrum poker` entry in KanbAI's side navigation (opens a `kanbai-poker` tab).

## How to get to it (user POV)

- Players: the team link, the room's `/`.
- Facilitator: the facilitator link, `/#host=<key>`.
- From KanbAI: `Scrum poker` in the side navigation (only with `KANBAI_POKER_URL`).

## Driving it with verify-kanbai

Preconditions:

- A fresh run on the `basic` seed with the room: `vk launch --run poker-1 --poker`, then
  `vk doctor --run poker-1` (it checks the room too). One session per run: the room keeps its
  state in memory and the fake forge keeps the written estimates.
- On `basic`, KanbAI's backlog offers `acme/web#1` `Dark mode toggle` and `acme/web#2` without an
  estimate.

- **A whole session.** Run `vk journey --run poker-1 .agents/skills/verify-kanbai/journeys/poker-session.js`.
  KanbAI's `Scrum poker` link points at the room. Bob saves his seat in the lobby (`The table is
not open yet`, `Save my seat`). Ada opens the room from `poker.hostUrl` (`Open the table`) and
  Bob sits down by himself. Chloé joins (`Sit down`). Ada ticks `Select acme/web#1` in `Backlog`
  and clicks `Queue 1 selected`: the table is empty, so the task goes straight on it. Bob throws
  a tomato at Ada (click her seat, `[data-throw="tomato"]`): a `[data-effect^="throwables/"]`
  sprite crosses Ada's screen and is gone within seconds. Votes 5, 8, 5 reveal the cards; Bob
  sees `The facilitator decides…` and no decision buttons. Ada clicks
  `button[title="Write 5 SP to acme/web#1"]`; the toast reads `5 SP written to acme/web#1`.
- **Read it back.** In KanbAI, `/tasks/acme/web%231` has `field-story-points` 5, and the backlog
  row's `row-estimate` is 5. `End session` sends Bob back to `The table is not open yet`.
- **Expected API calls.** On the room: `POST /api/join` (200) per player, `POST /api/host/open`,
  `/api/host/queue`, `/api/react`, `/api/vote` (204), `POST /api/host/decide` (200),
  `POST /api/host/close` (204). `failedApiCalls` and `consoleErrors` are empty.

## Gotchas

- Players are pages from `newPage(name)`: each has its own storage, so its own player. Two tabs of
  one page would be the same player.
- `End session` asks in a native `window.confirm`: register `page.on('dialog', (d) => d.accept())`
  on the facilitator's page first, or Playwright dismisses it.
- The decision buttons' `title` is `Write <points> SP to <ref>`. The hand's cards (`[data-card]`)
  also read `5`: never locate a decision by its text alone.
- A decision names its task (`ref`): the room refuses one for a task no longer on the table.
- `acme/web#1` starts with two type labels and two `sp:` labels on purpose, so KanbAI flags it
  `Needs attention`. The decision replaces both `sp:` labels with one.
- Avatars and items are ids (`fox`, `tomato`), as in `packages/poker-server/src/protocol.ts`.
  An emoji saved by an older page falls back to a random avatar.
- `blockedExternal` lists the seed's `avatars.example` URLs from KanbAI's screens: expected.
- Not driven yet: editing the issue from the room (`POST /api/host/details`, refused when the
  issue changed since editing started), the timer, kicking a player, the Docker stack.
