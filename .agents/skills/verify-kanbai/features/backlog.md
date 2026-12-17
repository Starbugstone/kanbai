# Backlog

The backlog lists open tasks from followed repositories with valid rules, in priority order.
A team selection keeps shared tasks and the team's own work. Each row has a state band
(Blocked, Needs attention, In progress, Ready). Filters and sorting live in the URL. The user
creates tasks here and changes priority, type and estimate in place.

## Sub-features

- `backlog-list` shows open tasks in backlog order, with repository, number, title, type, estimate, assignee.
  With an active sprint, its tasks are hidden until `?sprintTasks=shown` (the `Tasks of <sprint>`
  choice); `backlog-count` then reads `N tasks · M in <sprint> hidden`. On `basic`, 6 of 9 rows show.
- `backlog-filters` filters by repository, type, priority, status, assignee, Ready, Blocked, Needs attention; kept in the URL across a reload.
- `backlog-sort` sorts by priority, newest, oldest, recently updated, least recently updated.
- `backlog-create` creates a task from the New task dialog.
- `backlog-inline` changes priority, type and estimate in the row.
- `backlog-open` opens the task screen from a row.

## How to get to it (user POV)

- `Backlog` in the side navigation, or `/` (redirects to `/backlog`).
- A URL with filters, such as `/backlog?ready=true` or `/backlog?type=feature-development&sort=newest`.
- `New task` in the backlog toolbar.

## Driving it with verify-kanbai

Preconditions:

- A fresh run on the `basic` seed: `vk launch --run backlog-1`, `vk doctor --run backlog-1`.

- **Create a Ready task.** Run `vk journey --run backlog-1 .agents/skills/verify-kanbai/journeys/backlog-create-task.js`.
  It opens `New task` (`new-task-open`), picks `github.com/acme/api` in `new-task-repo`, type
  `feature-development`, 3 story points and one Definition of Done criterion (`dod-text`), and
  submits. The new row (`backlog-row`, `data-ref="acme/api#13"`) shows `data-state="ready"`.
- **Change the priority in place.** The same journey picks `critical` in `row-priority`;
  `row-priority-status` reaches `data-state="saved"`.
- **Read it back.** After a reload the row keeps `critical` and 3 SP; clicking `row-title` opens
  the task screen with that title and the `badge-ready` badge.
- **Filters in the URL.** Choose `newest` in `backlog-sort`, open `filter-toggle-type` and check
  `filter-option-type[data-value="feature-development"]`: the URL gains `sort=newest` and
  `type=feature-development`, `backlog-count` updates, and a reload keeps both. `filters-clear`
  empties the filters and keeps the sort: the URL becomes `/backlog?sort=newest`.

## Gotchas

- Task creation needs a repository choice when more than one followed repository has valid
  rules (the `basic` seed follows two). With exactly one the select is preset; with none,
  `New task` is disabled.
- A task without a Definition of Done is created, but not Ready (`missing-dod` anomaly, row
  `data-state="attention"`): the journey fills one criterion on purpose.
- On the `basic` seed GitHub numbering is shared with pull requests (#8 to #12): the first new
  issue of `acme/api` is #13. Find a created row by its title, not by an assumed number.
- The creation notice (`backlog-notice`, `Task created: acme/api#13.`) disappears after 2 s:
  assert it right after submitting, or not at all.
- Opening the backlog syncs the `ready` label of tasks (a write on the forge). `failedApiCalls`
  stays empty; the extra writes are expected.
