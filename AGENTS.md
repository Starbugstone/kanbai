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

| Path                    | Name                   | Content                                                                                                  |
| ----------------------- | ---------------------- | -------------------------------------------------------------------------------------------------------- |
| `packages/core`         | `@kanbai/core`         | Domain types, conventions, rules, services, `ForgeClient` interface, fake forge. No HTTP server, no Vue. |
| `packages/forges`       | `@kanbai/forges`       | GitHub and GitLab `ForgeClient` implementations, token discovery, `createServices` (CLI and server).     |
| `packages/server`       | `@kanbai/server`       | Hono JSON API, serves the built web app, exports `AppType` for `hc`.                                     |
| `packages/web`          | `@kanbai/web`          | Vue 3 + Vite app.                                                                                        |
| `packages/cli`          | `kanbai`               | The only published package. Bin `kanbai`: every command calls the services directly, no server needed.   |
| `packages/poker-server` | `@kanbai/poker-server` | Scrum poker room (Hono, SSE). Talks to KanbAI over HTTP only, holds no forge token. Private.             |
| `packages/poker-web`    | `@kanbai/poker-web`    | Vue app of the poker room. Imports only `@kanbai/poker-server/protocol`. Private.                        |
| `e2e`                   | `@kanbai/e2e`          | Playwright journeys against the built `kanbai serve` on the fake forge. Private.                         |

Dependency direction: `core` ← `forges` ← `server` ← `cli`. `web` depends only on `server` types
(for `hc`) and on its own code. Never import against that direction.

Packages import each other by name (`import { … } from '@kanbai/core'`), declared as
`"workspace:*"` dependencies (devDependencies of `kanbai`, which inlines them). Each package exports a `@kanbai/source` condition that points at
`src/index.ts`, so typecheck, tests and the Vite dev server read sources directly, without a
build. `pnpm build` compiles every package to `dist/`, in dependency order; `kanbai` is bundled with
the web app (see Packaging in `docs/architecture.md`).

## Commands

Node 24 or later. `corepack enable` provides the pinned pnpm.

```bash
pnpm install
pnpm lint        # ESLint + Prettier check, whole repo
pnpm format      # Prettier write
pnpm typecheck   # tsc / vue-tsc in every package
pnpm test        # Vitest in every package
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
- Only features available on both GitHub and GitLab Free. The forge is the authority: read state
  from it, warn about surprises, never refuse to show something changed outside KanbAI.

## Tests

- Vitest everywhere, colocated as `*.test.ts`. Vue components with `@vue/test-utils`. Journeys
  with Playwright against `kanbai serve` started with `KANBAI_FORGE=fake`.
- **Tests never hit the network.** Services are tested against the fake forge
  (`createFakeForge()` from `@kanbai/core`). Forge adapters are tested with recorded HTTP fixtures
  (mocked `fetch`).
- Test behaviour the way a caller uses it (a service call, an HTTP request, a CLI invocation).
  "It did not throw" is not a test.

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
