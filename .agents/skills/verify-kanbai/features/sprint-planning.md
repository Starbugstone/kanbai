# Sprint planning

Sprints are GitHub/GitLab milestones. From the backlog the user enters planning mode, selects
Ready tasks, sees the planned story points against the team's capacity average, and starts the
sprint after confirming any warning. A row's sprint menu can add a task to the active or next
sprint or remove it. The menu remains available during planning.

## Sub-features

- `plan-mode` enters and leaves planning mode (`?plan=1`), keeping the selection across Refresh and reload.
- `plan-select` selects only tasks that are Ready, have story points when their type requires
  them and are not in another team's open sprint; other rows have a disabled checkbox and a
  `row-select-reason` (`Not ready`, `Cannot be planned`).
- `plan-capacity` shows planned SP, the capacity average and a warning beyond 10% apart.
- `plan-start` starts the sprint, asking for confirmation on preview warnings or if new warnings appear,
  and opens its Kanban (it stays on the backlog when the start itself returns warnings).
- `sprint-menu` adds a task to the active sprint or the next one, or removes it, each after confirmation.
- `next-sprint` is the queue for the next sprint: the `next-sprint` label (`next-sprint:<team>`
  for a team), put by the sprint menu, `kanbai sprint queue`, a sprint closing or the poker room
  (`POST /api/sprints/next/tasks`). A queued row shows `row-next-sprint` (`Next sprint`).
  Entering planning preselects the queued tasks that can be selected; starting the sprint removes
  the label.

## How to get to it (user POV)

- `Start a sprint` in the backlog toolbar (`plan-sprint`), or `/backlog?plan=1`. `Cancel planning`
  (`plan-sprint-cancel`) leaves it.
- On the Kanban without an active sprint, the start link (`kanban-start-sprint`).
- Right click a backlog row, or its menu button (`row-menu`), for the sprint menu.

## Driving it with verify-kanbai

Preconditions:

- A fresh run on `e2e:BACKLOG_SEED`: `vk launch --run plan-1 --seed e2e:BACKLOG_SEED`. No sprint
  is active; `acme/api#2` is Ready at 3 SP, `acme/api#4` is not Ready; the capacity average is 5.

- **Start a sprint.** Run `vk journey --run plan-1 .agents/skills/verify-kanbai/journeys/sprint-start.js`.
  The Kanban links to `/backlog?plan=1`. In planning, `acme/api#4`'s `row-select` is disabled;
  checking `acme/api#2` shows one `selected-task`, `planned-input` 3 and `capacity-warning`.
  `start-sprint` opens one `confirm-warning`; `confirm-start` lands on `/kanban` with
  `kanban-sprint` reading Sprint 2 and one card, `acme/api#2`.
- **Read it back.** `/reports` shows `sprint-row-2` with state `Active`.
- **Sprint menu.** On `e2e:ACTIVE_SPRINT_SEED`, open `/backlog?sprintTasks=shown` (the active
  sprint's tasks are hidden by default), then right click `acme/api#2`'s row: `sprint-menu`
  offers `Remove from Sprint 2`; confirm in the dialog `Remove acme/api#2 from Sprint 2?` and
  `row-sprint` disappears. Steps in `e2e/tests/journeys.spec.ts` ("sprints from the backlog").
- **Next-sprint queue.** On a fresh `e2e:BACKLOG_SEED` run, `/backlog`: `acme/api#3`'s `row-menu`,
  `sprint-menu-item[data-action="add-next"]`, then `confirm-confirm`. The row shows
  `row-next-sprint`. `plan-sprint` then opens planning with that row's `row-select` checked and
  one `selected-task`, `planned-input` 2.

## Gotchas

- Starting and closing a sprint exist only in the web UI, on purpose: no CLI command does it.
  The sprint menu's actions do have CLI commands: `kanbai sprint add|remove|queue|unqueue`.
- Leaving planning with a selection that differs from the preselection asks, in a native
  `window.confirm`, `Drop the selected tasks? The sprint has not been started.` Playwright
  dismisses native dialogs by default, which cancels leaving: register `page.on('dialog')`.
- The new sprint is numbered after the highest sprint milestone in the current team scope (Sprint 1 exists, so Sprint 2).
