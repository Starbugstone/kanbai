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
- `repo-team` chooses the user's team when `.kanbai.yaml` declares teams.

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

## Gotchas

- The missing-rules refusal is a 422 on `POST /api/repos`: expect it in `failedApiCalls` and as
  one console error in `result.json`.
- Proof of a Repositories change includes the configuration file (`readConfig()` in a journey):
  it is where the followed list and display names live.
- `repo-team` has no recipe: it appears only when a followed repository declares `teams` in its
  `.kanbai.yaml`, and no seed here does.
- The run's configuration file is the one `launch` wrote, never the user's own.
