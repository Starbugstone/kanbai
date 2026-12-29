# AGENTS.md

KanbAI v2 is a TypeScript (strict, ESM only) pnpm monorepo. Tasks are issues on GitHub or GitLab.
KanbAI stores nothing of its own except the list of followed repositories.

Read first:

- [`docs/architecture.md`](docs/architecture.md): stack, packages, dependency direction, user
  configuration, forge access, CLI contract, local server, testing rules.
- [`docs/forge-conventions.md`](docs/forge-conventions.md): `.kanbai.yaml`, labels, task model,
  issue template, sprints, generated comment formats, capacity. **Read it before
  touching anything that reads or writes forge data.** Generated formats are a contract: KanbAI
  parses them back.
- [`docs/cli.md`](docs/cli.md): `kanbai` commands, exit codes and JSON output shapes (a contract for
  agents).

## Package layout

| Path                       | Name                      | Content                                                                                                                                                         |
| -------------------------- | ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/core`            | `@kanbai/core`            | Domain types, conventions, rules, services, `ForgeClient` interface, fake forge. No HTTP server, no Vue.                                                        |
| `packages/forges`          | `@kanbai/forges`          | GitHub and GitLab `ForgeClient` implementations, token discovery, `createServices` (CLI and server).                                                            |
| `packages/server`          | `@kanbai/server`          | Hono JSON API, serves the built web app, exports `AppType` for `hc`.                                                                                            |
| `packages/web`             | `@kanbai/web`             | Vue 3 + Vite app.                                                                                                                                               |
| `packages/cli`             | `kanbai`                  | The only published package. Bin `kanbai`: every command calls the services directly, no server needed.                                                          |
| `packages/poker-server`    | `@kanbai/poker-server`    | Scrum poker room (Hono, SSE). Talks to KanbAI over HTTP only, holds no forge token. Private.                                                                    |
| `packages/poker-web`       | `@kanbai/poker-web`       | Vue app of the poker room. Imports only `@kanbai/poker-server/protocol`, `@kanbai/markdown` and `@kanbai/sprint-planning`. Private.                             |
| `packages/markdown`        | `@kanbai/markdown`        | Markdown to sanitized HTML (markdown-it, DOMPurify) and its styles (`markdown.css`), for `web` and `poker-web`. Browser only. Private.                          |
| `packages/sprint-planning` | `@kanbai/sprint-planning` | Sprint helpers shared by `web`, `poker-web` and `poker-server` (names, capacity average, story points as typed, selection blockers). No dependency. Private.    |
| `packages/docker-up`       | `@kanbai/docker-up`       | Host side of `docker-up.sh`: configuration folder, forge tokens, poker settings. One bundled `.mjs`, exported by the `Dockerfile`'s `docker-up` stage. Private. |
| `e2e`                      | `@kanbai/e2e`             | Playwright journeys against the built `kanbai serve` on the fake forge. Private.                                                                                |

Dependency direction: `core` ← `forges` ← `server` ← `cli`. `web` depends only on `server` types
(for `hc`), on `markdown`, `sprint-planning` and on its own code. `poker-web` also takes the
`PokerAppType` type of `@kanbai/poker-server` (for `hc`), never its code. `sprint-planning`
depends on nothing. `docker-up` bundles `core` and `forges`; no
package imports it. Never import against that direction.

Packages import each other by name (`import { … } from '@kanbai/core'`), declared as
`"workspace:*"` dependencies (devDependencies of `kanbai`, which inlines them). Each package exports a `@kanbai/source` condition that points at
`src/index.ts`, so typecheck, tests and the Vite dev server read sources directly, without a
build. `pnpm build` compiles every package to `dist/`, in dependency order; `kanbai` is bundled with
the web app (see Packaging in `docs/architecture.md`).

## Commands

Node 24 or later. `corepack enable` provides the pinned pnpm.

```bash
pnpm install
pnpm lint        # ESLint + Prettier check, whole repo; no source file copied across packages
pnpm format      # Prettier write
pnpm typecheck   # tsc / vue-tsc in every package
pnpm test        # Vitest in every package, node:test for scripts/
pnpm build       # every package, in dependency order
pnpm smoke       # after build: pack kanbai, install the tarball, run --version and serve
pnpm e2e         # after build: Playwright journeys (e2e/) against kanbai serve on the fake forge

pnpm dev                                  # API (fake forge, basic seed) + Vite, http://localhost:5173
                                          # KANBAI_DEV_API_PORT=<port> when 4242 is taken
pnpm --filter @kanbai/web dev             # Vite dev server only
pnpm --filter kanbai exec kanbai --help   # CLI, after pnpm build
pnpm --filter @kanbai/core test           # one package only
```

To give the user a link to the running app, follow the `run-app` skill
([`.agents/skills/run-app/SKILL.md`](.agents/skills/run-app/SKILL.md)).
To prove a change in the running app (web journeys or CLI commands on the fake forge, with
evidence), follow the `verify-kanbai` skill
([`.agents/skills/verify-kanbai/SKILL.md`](.agents/skills/verify-kanbai/SKILL.md)).
Before any PR update (push, description, answer to a review), follow the `review-kanbai` skill
([`.agents/skills/review-kanbai/SKILL.md`](.agents/skills/review-kanbai/SKILL.md)).

A task is done when `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm build` pass at the root.
CI (`.github/workflows/ci.yml`) runs the same steps on Node 24, then `pnpm smoke`, and `pnpm e2e` in
a job of its own. Run `pnpm e2e` when a change touches a journey (screens, routes, services).
The first time: `pnpm --filter @kanbai/e2e exec playwright install chromium`.

## Conventions

- TypeScript strict, with `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`
  (`tsconfig.base.json`). Relative imports carry the `.js` extension (`NodeNext`). `web` uses
  bundler resolution.
- Pin exact dependency versions in `package.json` (no `^` or `~`). Prefer the libraries the stack
  already lists in `docs/architecture.md` over a new dependency.
- Validate external input (config files, `.kanbai.yaml`, API payloads, forge responses) with `zod`.
- All UI text, generated forge content, code, comments and docs are in English.
- Only features available on both GitHub and GitLab Free are required. A paid feature is used only
  on top, with a fallback to the common one (GitLab native statuses, the label elsewhere). The
  forge is the authority: read state from it, warn about surprises, never refuse to show something
  changed outside KanbAI.

## Tests

- Vitest everywhere, colocated as `*.test.ts`. Vue components with `@vue/test-utils`. Journeys
  with Playwright against `kanbai serve` started with `KANBAI_FORGE=fake`.
- **Tests never hit the network.** Services are tested against the fake forge
  (`createFakeForge()` from `@kanbai/core`). Forge adapters are tested with recorded HTTP fixtures
  (mocked `fetch`).
- Test behaviour the way a caller uses it (a service call, an HTTP request, a CLI invocation).
  "It did not throw" is not a test.
- A test must fail when the behaviour it protects is removed. Check it once: disable that code,
  watch the test fail, restore it.
- A refusal test starts from a request that passes and changes one condition. It asserts the error
  code and that nothing was written to the forge, the configuration or the room.
- A test never reads private fields, casts to reach them, or sends inputs the code does not read.
- A configuration mode a change touches is tested in every combination: neither option, each alone,
  both, and an invalid value.

## Rules and what enforces them

`pnpm lint` and `pnpm test` fail when one of these rules is broken. Fix the code, not the check.

| Rule                                                                                                                       | Enforced by                                                                   |
| -------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| No `x as unknown as T`, no unsafe type assertion outside tests                                                             | ESLint (`no-restricted-syntax`, `no-unsafe-type-assertion`)                   |
| No source file copied across packages                                                                                      | `scripts/check-duplicate-sources.js` in `pnpm lint`                           |
| One import statement per module (type-only imports may stay separate)                                                      | `no-duplicate-imports` in `eslint.config.js`                                  |
| The public exports of `@kanbai/forges` change only on purpose                                                              | `packages/forges/src/index.test.ts`                                           |
| `web` and `poker-web` import only what the dependency direction allows                                                     | ESLint `no-restricted-imports` in `eslint.config.js`                          |
| The room's messages are read with the zod schemas of `@kanbai/poker-server/protocol` (`roomSnapshotSchema`, …), not copies | `satisfies z.ZodType<…>` on each schema; the web and the CLI import them      |
| Tests build a `RoomSnapshot` or `PlayerView` with `testSnapshot()` / `testPlayer()` (`packages/poker-web/src/testRoom.ts`) | ESLint `no-restricted-syntax` on `*.test.ts`: no whole literal of these types |
| A test `KanbaiClient` spreads `createKanbaiClient({ baseUrl, fetch })` and overrides what it needs                         | ESLint `no-restricted-syntax` on `*.test.ts`: no whole `KanbaiClient` literal |

## Reusing the legacy app

The v1 Symfony application lives on the branch `legacy/symfony`. Do not delete it. Reuse its
design, not its logic (teams, approval rules and rich text are gone):

```bash
git fetch origin legacy/symfony
git show legacy/symfony:frontend/src/styles/theme.css   # design tokens
git show legacy/symfony:frontend/src/components/ui/AppIcon.vue
git ls-tree -r --name-only legacy/symfony frontend/src/views
git show legacy/symfony:Kanbai.md                       # v1 specification
```

## End-of-task housekeeping (required for every agent)

- Before marking a task complete, preserve intended changes through the repository's normal commit, push and review workflow. Verify the remote contains the work; retain open PR branches, unique commits, uncommitted changes, and any checkout still needed for review or another agent. Never force-delete or discard uncertain work.
- Stop only task-owned test servers and processes. Remove task-owned temporary containers, networks and disposable volumes using their project-specific teardown; never prune shared Docker resources or touch real data, shared services, deployment resources or another agent’s workspace.
- Remove one-off helper scripts, scratch files, temporary fixtures, generated build/test artifacts, temporary downloads and task-local dependencies that are no longer needed. Keep intentionally maintained, tracked, referenced or reusable scripts and evidence required for review. Do not remove unrelated ignored or untracked files.
- Remove your own disposable Git worktree only after verifying it is clean, inactive and all meaningful commits are safely retained remotely; delete a task branch only when its work is merged or otherwise safely retained and no review depends on it. Use normal non-forced Git housekeeping. Never remove the primary checkout, long-lived branches, or another agent's worktree.
- If a task cannot be safely cleaned, leave the affected resources in place and explain why. Include a short cleanup summary in your final handoff, listing resources removed and anything intentionally retained. The coordinating agent checks this for each subagent, including failed or cancelled tasks.
