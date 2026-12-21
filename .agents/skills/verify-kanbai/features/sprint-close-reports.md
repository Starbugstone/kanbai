# Sprint closing and reports

Closing the active sprint asks, per task, the story points done and remaining, the final status,
and a comment when the revised total differs from the estimate at sprint start. KanbAI writes generated
comments on the issues and a summary on the milestone. The Reports screens list the sprints and
show each one's tasks and its meeting report.

## Sub-features

- `close-form` lists the sprint's tasks with Done SP, Remaining SP, status and revised total. A To do
  task starts at Done 0 and Remaining equal to its estimate. A Done task has Remaining fixed at 0;
  an Abandoned one has both fixed at 0. `closing-totals` reads `Done SP: X planned · Y not planned`.
- `close-status` and `close-type` change a task's status (`closing-status-select`) and type
  (`closing-type-select`, `data-type`), each written to the forge at once. Choosing `abandoned`
  opens a dialog that asks for a one-line `closing-abandon-reason`; its `confirm-confirm` stays
  disabled until it is filled.
- `close-comment` requires a comment when the revised total differs from the estimate at sprint start
  (never for a task without an estimate at start or an Abandoned task).
- `close-hours` lets the user correct tracked hours. The meeting report uses the saved value.
- `close-confirm` closes the sprint after confirmation (`confirm-trigger`, `Close sprint`) and lands on the backlog with a notice.
- `reports-list` lists sprints with state, dates, planned and done SP.
- `report-sprint` shows a closed sprint's tasks and comments (`/reports/<n>`).
- `report-meeting` shows the meeting report, sortable, with Copy for Confluence (`/reports/<n>/report`).

## How to get to it (user POV)

- `Close the sprint` on the Kanban (`kanban-close-sprint`) or the backlog toolbar
  (`close-sprint-link`), or `/sprints/close`.
- `Reports` in the side navigation, then a sprint, then its report link (`sprint-report-link`).
- `Open its report` in the backlog notice after closing, which opens the meeting report
  (`/reports/<n>/report`).

## Driving it with verify-kanbai

Preconditions:

- A fresh run on `e2e:ACTIVE_SPRINT_SEED`: `vk launch --run close-1 --seed e2e:ACTIVE_SPRINT_SEED`.
  Sprint 2 holds `acme/api#2` `Export invoices as CSV`, estimated 3.

- **Close with a revised estimate.** Run `vk journey --run close-1 .agents/skills/verify-kanbai/journeys/sprint-close.js`.
  From the Kanban, `kanban-close-sprint` opens `/sprints/close?from=kanban`. Done 2 and
  Remaining 2 make `closing-revised` 4; `closing-comment` is `aria-invalid` and
  `confirm-trigger` disabled until the comment is filled. Confirm with `confirm-confirm`.
- **Read it back.** `/backlog` shows `backlog-notice` naming Sprint 2. `/reports/2` shows
  `sprint-state` Closed and one `sprint-task` with the comment. The meeting report has one
  `report-row` with the comment.
- **Done from the closing form.** Needs its own fresh run (`close-2`): after `close-1` there is
  no active sprint. Choose `done` in `closing-status-select`: it writes the status to the forge
  at once, before the close is confirmed. `closing-remaining` becomes 0 and read-only, and
  `closing-done` starts empty: fill it before `confirm-trigger` enables. Steps in
  `e2e/tests/journeys.spec.ts` ("closing the active sprint").
- **Starting values, totals and Abandon.** On another fresh `e2e:ACTIVE_SPRINT_SEED` run, the form
  opens with `closing-done` 0 and `closing-remaining` 3, so `confirm-trigger` is already enabled.
  Done 2 makes `closing-totals` read `Done SP: 2 planned · 0 not planned`. `closing-type-select`
  has `data-type="feature-development"`. Choosing `abandoned` opens the dialog. Once the reason
  is filled, its `confirm-confirm` sets Done and Remaining to read-only 0, with no `closing-comment`.
- **Tracked hours.** On a fresh `--seed e2e:TRACKED_SPRINT_SEED` run, use
  `vk journey --run <id> .agents/skills/verify-kanbai/journeys/sprint-time.js`.
  Enter 2 done and 1 remaining. The initial 6 hours can be corrected to 4. A negative value
  disables closing. After closing, `/reports/2/report` shows Alice's 4 hours. Entering 3
  worked hours shows 3 effective hours. Reload clears that input and retains the 4-hour snapshot.

## Gotchas

- A task with no estimate at sprint start, or Abandoned, needs no revision comment.
- The backlog notice disappears after a reload; capture it before.
- On `/reports` every row has a `sprint-report-link`: scope it to `sprint-row-<n>`.
- Copy for Confluence needs clipboard permissions in the browser context; the shipped runner
  does not grant them.
- Closing is irreversible on a real forge. On the fake forge it lasts until cleanup.
