# Reviews

The Reviews screen lists the open pull/merge requests of the followed repositories that wait for
the user's approval, oldest first, each linking to the forge. A filter hides the ones that
already have enough approvals.

## Sub-features

- `reviews-list` lists waiting requests with title, repository, number, author, age and approvals.
- `reviews-hide-approved` hides requests with enough approvals, kept in the URL.

## How to get to it (user POV)

- `Reviews` in the side navigation (`nav-reviews`), or `/reviews`.

## Driving it with verify-kanbai

Preconditions:

- A run on `e2e:REVIEWS_SEED`: `vk launch --run reviews-1 --seed e2e:REVIEWS_SEED`. Read-only:
  it can share a run with other read-only journeys.

- **List.** Run `vk journey --run reviews-1 .agents/skills/verify-kanbai/journeys/reviews.js`.
  Two `review-row`s: `acme/api#11` first with `review-approvals` `Enough approvals`, then
  `acme/api#10` whose `review-link` points to `https://github.com/acme/api/pull/10`.
- **Hide approved.** Checking `reviews-hide-approved` sets `?hideApproved=true` and leaves only
  `acme/api#10`, also after a reload.

## Gotchas

- Links open the forge in a new tab; the runner blocks external requests, so assert the `href`,
  don't follow it.
- GitLab merge requests use `!20`-style numbers: `e2e:GITLAB_REVIEWS_SEED` with a GitLab host.
