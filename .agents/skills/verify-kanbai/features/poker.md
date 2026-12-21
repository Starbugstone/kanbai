# Scrum poker

The facilitator opens Scrum poker from the KanbAI sidebar and copies the team invitation.
Players choose a name and a portrait, then estimate the current issue together. Only the
facilitator can view the queue, edit issues or write story points back through KanbAI.

## Sub-features

- `poker-lobby` keeps a player's seat before the room opens; they sit down when it opens.
- `poker-open` opens and names the room (facilitator); `End session` sends everyone back to the lobby.
- `poker-tasks` lists KanbAI's backlog, queues tasks and puts one on the table (facilitator).
- `poker-priorities` shows each task's priority pill in the Backlog and Queue tabs. The Backlog
  tab keeps KanbAI's backlog order, already critical first. **Sort by priority** (`POST /api/host/queue/sort`) sorts the queue,
  critical first, and keeps the order within a priority. The button shows from two queued tasks.
- `poker-issue` shows seated players the title, labels, description and Definition of Done.
  The facilitator can use `Edit` and `Save to the issue`. KanbAI refuses a stale edit.
- `poker-vote` plays a card; the last vote reveals after a 3-2-1 (auto-reveal), or the facilitator reveals or starts a 30 or 60 s timer.
- `poker-decide` writes the chosen points to the issue through KanbAI, then the next queued task arrives (facilitator).
- `poker-sprint` is the facilitator's **Plan the sprint** button: a dialog (`role="dialog"`, named
  `Plan Sprint N` or `Sprint N`) with a `Backlog` region (open tasks with an estimate) and a
  `Sprint` region, the total (`[data-sprint-total]`) and the average capacity
  (`[data-capacity]`). Rows are `[data-plan-row="<ref>"]`; their arrows are `Add <ref> to the
sprint` / `Take <ref> out of the sprint`, and a row also drags onto the other region. With no
  active sprint, it preselects the Ready tasks queued for the next sprint, previews every change
  and starts with `Start Sprint N` once KanbAI's warnings are accepted (`Start anyway`). While a
  sprint is active, it stages changes (`[data-plan-changes]`) and `Apply N changes` adds (Not
  planned) and takes out tasks; a closed task cannot move. A refused change stays staged under
  KanbAI's message. After a start that stopped half way, it opens as `Finish starting Sprint N`
  with the tasks of that start and finishes it with the same button.
- `poker-fun` throws an item at a seat (the alarm clock nudges someone who has not voted) and floats an emote.
- `poker-interactions` is the facilitator's **Emotes and throws** select: `On`, `Off for 5
minutes`, `Off for 15 minutes` or `Off`. While they are off, players read `The facilitator
turned emotes and throws off.` or `Emotes and throws are paused until HH:MM.` in place of the
  emotes. Clicking a seat opens no menu for players; the facilitator's menu keeps only `Remove`.
  The room refuses `/api/react` and `/api/emote` with 409 `interactions-off`. Ending the session
  turns them back on.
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
- **Priorities, emotes and throws, changing the active sprint.** On another fresh `--poker` run
  on `basic` (Sprint 2 active):
  `vk journey --run poker-3 .agents/skills/verify-kanbai/journeys/poker-sprint-active.js`. The
  Backlog tab lists `acme/api#5 critical 8 SP …` first. Ada queues `acme/web#4` (to the table),
  then `acme/api#4` (low), then `acme/api#7` (high), one at a time: the queue reads `acme/api#4`,
  `acme/api#7`, and `Sort by priority` turns it into `acme/api#7`, `acme/api#4`. `Off for 5
minutes` shows Ada `Off until HH:MM` and Bob `Emotes and throws are paused until HH:MM.`; Bob's
  click on Ada's seat opens no menu, and Ada's menu on Bob has `Remove` and nothing to throw. The journey
  then posts an emote from Bob's page to prove the room's 409 `interactions-off`. `Off` shows Bob
  `The facilitator turned emotes and throws off.`, and `On` brings back his emotes and his tomato.
  After a 3 SP decision on `acme/web#4`, `Plan the sprint` opens `Sprint 2` with `acme/api#5`,
  `acme/api#3`, `acme/web#3` (`12` SP) and `acme/web#4` marked `Estimated now` in the Backlog.
  Ada adds `acme/web#4` with its arrow, drags `acme/api#6` onto the Sprint region and takes
  `acme/web#3` out: `2 to add · 1 to take out`, `17` SP (`planner-staged`, `planner-narrow` at
  390 px). `Apply 3 changes` toasts `Sprint 2: 2 added, 1 taken out.` and closes; reopened, the
  sprint holds `acme/web#4` and `acme/api#6` as `Not planned`.
- **Read it back.** KanbAI's `/kanban` shows the cards `acme/web#4` and `acme/api#6`, not
  `acme/web#3`. Ada turns emotes `Off` and clicks `End session`. A second sidebar launch
  (`poker.openFacilitator('ada-again')`) then opens a table where the select reads `On` and the
  hand shows its emotes. Expect `POST /api/host/queue/sort`, `/api/host/interactions` (204),
  `GET /api/host/sprint` and `POST /api/host/sprint/apply` (200). The one failed call and console
  error is Bob's `POST /api/emote` 409.
- **Start a sprint from the room.** On a fresh `--poker` run on `e2e:BACKLOG_SEED` (no active
  sprint): `vk journey --run poker-4 .agents/skills/verify-kanbai/journeys/poker-sprint-start.js`.
  Ada decides 3 SP on `acme/api#3`. `Plan the sprint` opens `Plan Sprint 2` with an empty Sprint
  region; `acme/api#4` shows `The issue has no Definition of Done section.` and its arrow is
  disabled. Ada adds `acme/api#3` with its arrow and drags `acme/api#2` over: `6` SP, KanbAI's
  `6 SP planned, 20 % away from the average capacity of 5 SP.` and `Start Sprint 2` disabled until
  `Start anyway` is ticked. The toast reads `Sprint 2 started: 6 SP.` and the dialog closes;
  reopened, it is `Sprint 2` with both tasks `To do`. KanbAI's `/kanban` shows Sprint 2 with the
  cards `acme/api#2` and `acme/api#3`, without `acme/api#4`. Expect
  `POST /api/host/sprint/preview` (200) and `POST /api/host/sprint/start` (201), with
  `failedApiCalls` and `consoleErrors` empty.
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
- `Queue N selected` switches the panel to the Queue tab. Click `Backlog` again before the next
  selection, with `exact: true`: the refresh button `Read the backlog again` matches `Backlog` too.
- KanbAI's backlog already arrives critical first, so one batch of tasks is queued in priority
  order. To see `Sort by priority` reorder,
  queue a lower priority before a higher one, in separate batches.
- A priority pill has no data attribute. It is part of the row button's accessible name,
  `<ref> <priority> [N SP] <title>`: `getByRole('button', { name: 'acme/api#7 high Something is
slow' })`.
- The planner's rows keep KanbAI's order: the active sprint's tasks first, then the backlog's.
  A task moved into the sprint lands among the others in that order, not at the end.
- `locator.dragTo(sprint.getByRole('list'))` drives the native drag and drop in Chromium. Card
  shortcuts are off while the dialog has the focus, so typing in its fields plays no card.
- A pause shows a clock time in the browser's locale and time zone (UTC in journeys). Players'
  pages hide emotes and seat menus, so the 409 `interactions-off` is reachable only through the
  API. Ending the session drops the facilitator's grant: a new sidebar launch, under another
  `openFacilitator` name, opens the next table.
- The edit form's selects are named by their wrapping label: `getByLabel('Priority', { exact:
true })` misses them (the options join the label text); use `getByRole('combobox', { name:
'Priority' })`.
- `--docker` builds an image per run: launch it once and drive several read-only checks, or
  launch fresh runs for mutating journeys and expect a short build from the cache.
