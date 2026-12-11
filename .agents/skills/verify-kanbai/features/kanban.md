# Kanban

The Kanban shows the tasks of the active sprint in three columns, To do, In progress and Done,
with the sprint's progress. Dragging a card changes the task's status on the forge. Without an
active sprint it offers to start one.

## Sub-features

- `kanban-board` shows the active sprint's cards by status, filtered by repository, type and assignee.
- `kanban-drag` moves a card between columns (start, back to To do, Done).
- `kanban-take-over` asks before starting a card assigned to someone else.
- `kanban-create` creates a task straight into the sprint, marked Not planned.
- `kanban-close` opens the sprint closing (see [Sprint closing and reports](./sprint-close-reports.md)).

## How to get to it (user POV)

- `Kanban` in the side navigation, or `/kanban`.
- After starting a sprint without warnings, the app lands on the Kanban (with warnings it stays
  on the backlog).

## Driving it with verify-kanbai

Preconditions:

- A fresh run on the `basic` seed (Sprint 2 active: `acme/api#3` In progress, `acme/api#5`
  blocked, `acme/web#3` To do).

- **Create a task in the sprint.** Run `vk journey --run <id> .agents/skills/verify-kanbai/journeys/kanban-move.js`.
  It clicks `kanban-new-task`; `new-task-sprint-note` names Sprint 2. It creates a bugfix of
  2 SP on `github.com/acme/api`. `kanban-notice` reads `Task created in Sprint 2: <ref>.` (gone
  after 4 s), and the card appears in the To do column (`kanban-column[data-status="todo"]`)
  with `card-not-planned`.
- **Drag to In progress.** The journey drags the card onto
  `kanban-column[data-status="in-progress"]`; the card lands there and its `aria-busy` returns
  to `false`.
- **Read it back.** After a reload the card is still In progress, and its task screen's
  `task-status` reads `In progress`.
- **Take over.** On `e2e:ASSIGNED_SPRINT_SEED`, dragging `acme/api#3` (assigned to bob) to In
  progress opens the dialog `Start acme/api#3`; `take-over-cancel` leaves it, `take-over-keep`
  starts it and keeps bob, `take-over-confirm` (`Take over and start`) assigns alice. See
  `e2e/tests/screens.spec.ts`.

## Gotchas

- Wait for `aria-busy="false"` on the moved card before the next drag or a reload: the write is
  still running before that.
- A Done card is closed and has `draggable="false"`. Reopen it from its task screen.
- Playwright `dragTo` works on the columns; coordinates are not needed.
- The progress bar's `title` (`kanban-progress`) reads `<done> / <total> points done`, such as
  `0 / 12 points done` on `basic`. It counts only the cards the current filters show.
