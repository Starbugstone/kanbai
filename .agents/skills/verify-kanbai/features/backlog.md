# Backlog

The backlog lists every open task of the followed repositories in priority order, each row with
its state band (Blocked, Needs attention, In progress, Ready). Filters and the sort live in the
URL. The user creates tasks here and changes priority, type and estimate in place.

## Sub-features

- `backlog-list` shows open tasks in backlog order, with repository, number, title, type, estimate, assignee.
- `backlog-filters` filters by repository, type, priority, status, assignee, Ready, Blocked; kept in the URL across a reload.
- `backlog-sort` sorts by priority, newest, oldest, recently updated.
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
  returns to `/backlog`.

## Gotchas

- Task creation needs a repository choice when more than one repository is followed (the
  `basic` seed follows two). With one followed repository the select is preset.
- A task with required story points and no Definition of Done is created as not Ready: the
  journey fills one criterion on purpose.
- On the `basic` seed GitHub numbering is shared with pull requests (#8 to #12): the first new
  issue of `acme/api` is #13. Find a created row by its title, not by an assumed number.
- Opening the backlog syncs the `ready` label of tasks (a write on the forge). `failedApiCalls`
  stays empty; the extra writes are expected.
