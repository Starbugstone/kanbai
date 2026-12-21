# Repositories

The Repositories screen lists the followed repositories with the state of their `.kanbai.yaml`.
The user follows a repository by URL, sees the default file to commit when it has none, sets a
display name, picks a team and unfollows. Following also creates KanbAI's labels on the forge;
renaming and unfollowing only change the configuration file.

## Sub-features

- `repo-follow` follows a repository by URL.
- `repo-missing-rules` refuses a repository without `.kanbai.yaml` and shows the default file to commit.
- `repo-name` sets or clears a display name, shown instead of the path across screens.
- `repo-unfollow` stops following a repository after confirmation.
- `repo-team` chooses a declared team or clears a saved preference. The choices also include the
  teams found in the `Sprint N · <team>` milestones of repositories that declare no teams
  (`GET /api/team/sprint-teams`), named in `team-from-sprints`.

## How to get to it (user POV)

- `Repositories` in the side navigation, or `/repositories`.

## Driving it with verify-kanbai

Preconditions:

- A fresh run on `e2e:BACKLOG_SEED` with nothing followed:
  `vk launch --run repos-1 --seed e2e:BACKLOG_SEED --follow none`.

- **Missing rules.** Run `vk journey --run repos-1 .agents/skills/verify-kanbai/journeys/repositories-follow.js`.
  Following `https://github.com/acme/no-rules` (`follow-url`, `follow-submit`) opens the dialog
  `github.com/acme/no-rules has no .kanbai.yaml` with `default-rules` containing `version: 1`.
- **Follow.** Following `https://github.com/acme/api` shows `repos-notice` starting with
  `Following github.com/acme/api.` (then `6 labels created.` on this seed) and a `repo-row`
  with `data-status="ok"`; the run's `config.json` lists it.
- **Rename.** Typing `Billing API` in `repo-name` and pressing Enter saves
  (`repo-name-status` reads `data-state="saved"` for 2 s, then `idle`); after a reload the
  field keeps it and `config.json` has `"name": "Billing API"`.
- **Unfollow.** The row's `Unfollow` button and the dialog's `confirm-confirm` bring back
  `repos-empty`; `config.json` has no repository.
- **Clear a saved team.** On a fresh `basic` run, use `vk cli --run <id> -- team api --json`
  then `vk journey --run <id> .agents/skills/verify-kanbai/journeys/team-setting.js`.
  Open Repositories and select **No team: show every task** (value `''`). The saved preference disappears from the run's
  configuration. The selector disappears too: neither repository declares teams, and no sprint
  milestone of `basic` names one.
- **Teams found in sprint names.** No shipped seed has one. Copy
  `packages/core/test/fixtures/basic-seed.json` to your scratch directory, append
  `{"title": "Sprint 4 · mobile", "state": "closed"}` to `acme/web`'s `milestones`, and launch with
  `--seed <that file>`. `/repositories` shows `team-from-sprints` reading `Found in the sprints of
repositories that declare no teams: mobile (github.com/acme/web).`, and `team-select` offers
  `No team: show every task` and `mobile`. Choosing it shows `team-saved`.

## Gotchas

- The missing-rules refusal is a 422 on `POST /api/repos`: expect it in `failedApiCalls` and as
  one console error in `result.json`.
- Proof of a Repositories change includes the configuration file (`readConfig()` in a journey):
  it is where the followed list and display names live.
- The run's configuration file is the one `launch` wrote, never the user's own.
