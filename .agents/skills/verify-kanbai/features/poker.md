# Scrum poker

The facilitator opens Scrum poker from the KanbAI sidebar and copies the team invitation.
Players choose a name and a portrait, then estimate the current issue together. Only the
facilitator can view the queue, edit issues or write story points back through KanbAI.

## Sub-features

- `poker-lobby` keeps a player's seat before the room opens; they sit down when it opens.
- `poker-open` opens and names the room (facilitator); `End session` sends everyone back to the lobby.
- `poker-tasks` lists KanbAI's backlog, queues tasks and puts one on the table (facilitator).
- `poker-issue` shows seated players the title, labels, description and Definition of Done.
  The facilitator can use `Edit` and `Save to the issue`. KanbAI refuses a stale edit.
- `poker-vote` plays a card; the last vote reveals after a 3-2-1 (auto-reveal), or the facilitator reveals or starts a 30 or 60 s timer.
- `poker-decide` writes the chosen points to the issue through KanbAI, then the next queued task arrives (facilitator).
- `poker-fun` throws an item at a seat (the alarm clock nudges someone who has not voted) and floats an emote.
- `poker-panels` Done (decisions of the session) and Scores tabs.
- `poker-remove` lets the facilitator remove a player from the seat menu. The old invitation
  expires and other seats stay connected.
- `poker-docker` the Docker stack of `compose.yaml`: KanbAI on the loopback only, the room on the LAN.
- `kanbai-poker-link` the `Scrum poker` entry in KanbAI's side navigation (opens a new tab).

## How to get to it (user POV)

- Open **Scrum poker** under Ceremonies in the KanbAI sidebar. The button appears only when
  `kanbai serve` has both `KANBAI_POKER_URL` and `POKER_HOST_KEY`, the same key as the room.
  With one of them alone, `kanbai serve` prints a `warning:` line and shows no button.
- Click **Copy team link** and send it to the players. A bare room URL shows only the lobby.
  **Replace link** invalidates the previous invitation and keeps current seats.

## Driving it with verify-kanbai

Preconditions:

- A fresh run on the `basic` seed with the room: `vk launch --run poker-1 --poker`, then
  `vk doctor --run poker-1` (it checks the room too). One session per run: the room keeps its
  state in memory and the fake forge keeps the written estimates.
- On `basic`, KanbAI's backlog offers `acme/web#1` `Dark mode toggle` and `acme/web#2` without an
  estimate.

- **A whole session.** Run `vk journey --run poker-1 .agents/skills/verify-kanbai/journeys/poker-session.js`.
  `poker.openFacilitator('ada')` uses the sidebar button. `poker.invite(ada, bob)` opens the
  invitation for Bob. He clicks `Save my seat` in the lobby. Ada clicks `Open the table` and
  Bob joins automatically. Chloé joins (`Sit down`). Ada ticks `Select acme/web#1` in `Backlog`
  then filters to `acme/api` and clicks `Queue 1 selected`. Only the selected issue reaches the
  empty table. An uninvited visitor sees the session name, open flag and player count. Bob throws
  a tomato at Ada (click her seat, `[data-throw="tomato"]`): a `[data-effect^="throwables/"]`
  sprite crosses Ada's screen and is gone within seconds. Votes 5, 8, 5 reveal the cards; Bob
  sees `The facilitator decides…` and no decision buttons. Ada clicks
  `button[title="Write 5 SP to acme/web#1"]`; the toast reads `5 SP written to acme/web#1`.
- **Read it back.** In KanbAI, `/tasks/acme/web%231` has `field-story-points` 5, and the backlog
  row's `row-estimate` is 5. `End session` returns both Ada and Bob to `The table is not open yet`.
- **Expected API calls.** KanbAI redirects `POST /api/poker/launch` (303). The room receives
  `POST /api/launch` (204), `POST /api/join` (200) per player, `POST /api/host/open`,
  `/api/host/queue`, `/api/react`, `/api/vote` (204), `POST /api/host/decide` (200),
  `POST /api/host/close` (204). `failedApiCalls` and `consoleErrors` are empty.
- **The facilitator's tools.** On another fresh `--poker` run:
  `vk journey --run poker-2 .agents/skills/verify-kanbai/journeys/poker-facilitator.js` (about a
  minute: it waits for a 30 s timer). Ada queues `acme/web#4` `Write the contributing guide`;
  Bob has no `Edit` button. Ada clicks `Edit`, changes the title, the priority to `high` and the
  description, then `Save to the issue`: the toast reads `acme/web#4 updated`, Bob's Issue panel
  shows the new title and description, and KanbAI's task screen has them with `field-priority`
  `high`. Ada clicks `Edit` again; meanwhile the main page renames the issue in KanbAI
  (`title-edit`). Her save is refused: the panel keeps her draft, reads the issue again and says
  `You and the forge both changed the title. Choose which to keep, then save again.` The
  `[data-conflict="title"]` block shows the forge's title with `Use the forge's` and `Keep mine`,
  and `Save to the issue` stays disabled until she chooses. She takes the forge's title; the
  rename stays in KanbAI and, after `Cancel`, in the room. Bob votes 3, Ada
  clicks `Reveal in 30 seconds`: Bob sees a `timer` (`Cards turn over in N seconds`), the cards
  stay hidden after 20 s, then turn over by themselves (`Write 3 SP to acme/web#4` appears).
  Ada opens Bob's seat and clicks `Remove`: one seat is left, Bob reads `The facilitator removed
you from the table.` and is back at `Sit down`.
  Bob tries to sit down again and is asked for the current invitation, in an error alert that
  stays until he clicks `Dismiss`. Expect two refused
  calls and their console errors. The stale edit returns 422 on `POST /api/host/details`
  with code `content-changed`. The old invitation returns 403 on `POST /api/join`.
- **The Docker stack.** `vk launch --run poker-docker --docker`, then `vk doctor --run
poker-docker`: both containers up, the room on `lanIp` and KanbAI not. `poker-session.js`
  drives it like a local run. On WSL with Docker Desktop, `lanIp` is the WSL address; the
  Windows LAN address answers only from Windows (PowerShell `Invoke-WebRequest
http://<wifi-ip>:<poker port>/api/health`), since WSL cannot reach it.

## Gotchas

- Launch tickets work once for 60 seconds. A new sidebar launch replaces the previous
  facilitator session. That session expires after two hours or when the facilitator leaves
  or ends the session. Opening the room via the sidebar again restores the controls.
- `Remove` changes the shared invitation. Copy a fresh link for anyone who needs to join.
- The join screen shows eight portraits, including the selected one. Use **Show all portraits**
  to see all 32 before choosing a specific one. At narrow widths the revealed hand collapses
  and seats use a grid.
- Players are pages from `newPage(name)`: each has its own storage, so its own player. Two tabs of
  one page would be the same player.
- `Remove` and `End session` both ask in a native `window.confirm`. Register
  `ada.on('dialog', (d) => d.accept())` on the facilitator's page first, or Playwright dismisses it.
- The decision buttons' `title` is `Write <points> SP to <ref>`. The hand's cards (`[data-card]`)
  also read `5`: never locate a decision by its text alone.
- Votes, decisions, reveal, revote, next and timer carry a round number. Decisions also name the
  task. The room refuses stale requests with `round-changed`.
- Errors are `role="alert"` toasts that stay until `Dismiss`; other messages fade after 3.5 s.
  `Leave` asks a facilitator to confirm, and a tab that facilitated is told to reopen Scrum poker
  from KanbAI's sidebar.
- `acme/web#1` starts with two type labels and two `sp:` labels on purpose, so KanbAI flags it
  `Needs attention`. The decision replaces both `sp:` labels with one.
- Avatars and items are ids (`fox`, `tomato`), as in `packages/poker-server/src/protocol.ts`.
  An emoji saved by an older page falls back to a random avatar.
- `blockedExternal` lists the seed's `avatars.example` URLs from KanbAI's screens: expected.
- The backlog panel shows only tasks without an estimate by default (`Without an estimate only`):
  `acme/web#3` has 1 SP and is not listed.
- The edit form's selects are named by their wrapping label: `getByLabel('Priority', { exact:
true })` misses them (the options join the label text); use `getByRole('combobox', { name:
'Priority' })`.
- `--docker` builds an image per run: launch it once and drive several read-only checks, or
  launch fresh runs for mutating journeys and expect a short build from the cache.
