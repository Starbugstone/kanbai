---
name: verify-kanbai
description: Prove a KanbAI change works the way a user sees it. Launches a disposable built `kanbai serve` on the in-memory fake forge, drives the web UI with scripted Playwright journeys (backlog, task screen, Kanban, sprint start and close, reports, repositories, reviews, the scrum poker room with several players) or runs `kanbai` CLI commands against the same seed, and keeps screenshots, ARIA snapshots, API logs and CLI transcripts as evidence. Use after a change to screens, routes, services or CLI commands, when asked to verify, check in the real app, or prove a journey.
---

# Verify KanbAI

KanbAI is a web UI (`kanbai serve`, Vue app on a Hono API) and a CLI (`kanbai`, for humans and
agents). Both read and write GitHub or GitLab issues. The scrum poker room
(`packages/poker-server`, `packages/poker-web`) runs beside it and writes estimates through
KanbAI's API. Verification runs the **built** app on the
**fake forge**: an in-memory world seeded from JSON, where the current user is `alice`. Nothing
reaches the network and nothing touches the user's configuration or real repositories.

Everything goes through one helper, run from the repository root:

```bash
.agents/skills/verify-kanbai/scripts/verify-kanbai.js <launch|doctor|journey|cli|cleanup|list> [options]
```

Set `KANBAI_VERIFY_ROOT` to your scratch directory first (default: `<os tmpdir>/kanbai-verify`).
Instances live in `$KANBAI_VERIFY_ROOT/runs/<run>/`, evidence in
`$KANBAI_VERIFY_ROOT/evidence/<run>/`. Cleanup deletes the first and keeps the second.

The feature map in [`features/README.md`](features/README.md) is the list of journeys to prove.
Read it, pick the feature your change touches, and follow its recipe.

## Launch

1. Build this checkout. `kanbai serve` serves `packages/cli/dist`, so an unbuilt change is not
   what you see. If `pnpm` is not on `PATH`, run `corepack enable` (or
   `corepack enable --install-directory <dir>` and put `<dir>` first on `PATH`).

   ```bash
   pnpm install --frozen-lockfile
   pnpm build
   ```

2. Start an instance. It picks a free port, writes the seed and a throwaway configuration file
   into its run directory, and prints its state as JSON once `kanbai serve` listens:

   ```bash
   export KANBAI_VERIFY_ROOT=<scratch dir>
   .agents/skills/verify-kanbai/scripts/verify-kanbai.js launch --run backlog-1
   ```

   - `--run <id>`: names the run (letters, digits, `.`, `_`, `-`). Default: a timestamp. Every
     later command needs the same `--run` (or `KANBAI_VERIFY_RUN=<id>`).
   - `--seed basic` (default): `packages/core/test/fixtures/basic-seed.json`, `acme/api` and
     `acme/web` on github.com, Sprint 2 active.
   - `--seed e2e:<NAME>`: any `*_SEED` export of `e2e/tests/seeds.ts`, the full list, each
     described next to its export. For example `e2e:BACKLOG_SEED` (no active sprint) or
     `e2e:GITLAB_STATUSES_SPRINT_SEED` (GitLab native statuses). An unknown name fails and lists
     the exports. Node loads the TypeScript file directly.
   - `--seed <file.json>`: any `FakeForgeSeed` of `@kanbai/core`.
   - `--follow a/b,c/d`: the followed repositories, on the seed's host. Default: every repository
     of the seed. `--follow none` starts with nothing followed.
   - `--poker`: also starts the built poker room (`packages/poker-server/dist/main.js`) on a free
     loopback port, talking to this instance. `kanbai serve` gets `KANBAI_POKER_URL` and
     `POKER_HOST_KEY`, a fresh key the room gets too, so its side navigation can launch a
     facilitator. KanbAI needs both variables to show the link.
     The state gains `poker` with the room's `url`, `pid`, `identity` and `log`.
   - `--docker`: runs KanbAI and the poker room in the Docker stack of `compose.yaml` instead of
     the local build, on the fake forge with the run's seed and configuration. It builds the image
     from the checkout (minutes the first time) under names of the run's own: compose project,
     containers `kanbai-verify-<run>-{kanbai,poker}` and image `kanbai-verify-<run>:latest`, so the
     user's `kanbai` containers and `kanbai:local` image are left alone. The run id may then only
     hold lowercase letters, digits, `_` and `-`. `docker-up.sh` is not
     used: its launcher mounts the user's KanbAI configuration folder and reads real forge tokens.
     The run mounts a configuration folder of its own (`KANBAI_CONFIG_DIR`) instead. As in
     compose, KanbAI is published on the loopback and the room on every interface. The state
     gains `docker` (project, containers, image, ports, `lanIp`) and `poker` without pids. Not with `--poker`, which it includes.

   Ready means the command printed `"forge": "fake"` and a `url`. Launch fails, removes its run
   directory and prints the server log when `kanbai serve` (or the poker room) does not start
   within 20 s.

3. Teardown is `cleanup` (below).

## Doctor

Run it after launch and after a failed drive. It leaves the room and forge state intact.

```bash
.agents/skills/verify-kanbai/scripts/verify-kanbai.js doctor --run backlog-1
```

It checks that the process started by this run is alive, `/api/health` answers `mode: fake`,
`/api/me` answers `alice` for every followed host, `/backlog` serves the web app, no file under
`packages/*/src` changed after the build, and `HEAD` is the commit
the run launched on. With `--poker` it also checks that the room's process is alive, its
`/api/health` answers, it serves its web app, an anonymous visitor has no host session, and KanbAI
issues a launch redirect to the room. Doctor discards that ticket. The poker journeys
exercise redemption through the sidebar. Doctor also checks that KanbAI's
`/api/health` returns its URL as `pokerUrl`, and no file under `packages/*/src`
changed after the poker build. With `--docker` it checks both containers are running (KanbAI
healthy) and no source changed after the image was built, in place of the pids and build
dates, then the LAN: from this machine's first non-loopback IPv4 address (`lanIp`) the room's
`/api/health` answers and KanbAI's port does not. Each run of it writes `doctor-NN.json` to the evidence directory. Exit 1
means do not drive this instance: rebuild or launch a new run.

## Drive

### Web UI: journeys

A journey is an ES module whose default export receives a Playwright page already pointed at
the instance (`baseURL` set, Chromium, 1280×860, light theme, UTC):

```bash
.agents/skills/verify-kanbai/scripts/verify-kanbai.js journey --run backlog-1 \
  .agents/skills/verify-kanbai/journeys/backlog-create-task.js        # --headed to watch
```

```js
export default async function ({ page, expect, step, note, unique, readConfig, url, state }) {
  await page.goto('/backlog');
  await expect(page.getByTestId('backlog-row').first()).toBeVisible();
  await step('backlog'); // screenshot + ARIA snapshot, numbered
}
```

- `expect`: Playwright's `expect`, with auto-retrying locator assertions. A failed assertion
  fails the journey (exit 1) and captures a `failure` step.
- `step(label)`: full-page screenshot and ARIA snapshot of the current state.
- `note(key, value)`: a value for `result.json` (a created task's reference, for example).
- `unique(text)`: appends a run-unique suffix, so a title cannot collide with an earlier run.
- `readConfig()`: the run's configuration file, to prove a Repositories change was saved.
- With `--poker` or `--docker`, `poker.url` is the public lobby. Otherwise `poker` is null.
  On a fresh run, `const ada = await poker.openFacilitator('ada')` opens the room through
  the sidebar on the main page. For each player, use `const bob = await newPage('bob')`
  then `await poker.invite(ada, bob)`. This clicks **Copy team link** and opens the invitation
  on the run's loopback origin. Keep ticket and invitation values out of notes and screenshots.
- `newPage(name)`: another page in a browser context of its own (own cookies and storage, so its
  own poker player), pointed at the poker room when there is one (`{ baseURL }` to change it).
  Its console errors, API calls and steps carry its name.
- `step(label, { page })`: captures that page instead of `page`.

The shipped journeys are in `journeys/` and listed in the feature map. To prove something new,
copy the closest one into your scratch directory as a `.mjs` file and change it. Use the
`data-testid` attributes of `packages/web/src` and the selectors of `e2e/tests/*.spec.ts`: they
are the stable handles. Rows and cards carry `data-ref="acme/api#2"`, Kanban columns `data-status`, saved
fields a `*-status` element with `data-state="saved"`. Task screen URLs encode the `#`:
`/tasks/acme/api%232`.

The runner aborts every request that does not go to the instance or its poker room (the seeds'
avatar URLs, the forge links) and lists them in `blockedExternal`. You can also open the instance URL in the
host's browser to look around; the journey runner's evidence remains the proof.

### CLI

Run `kanbai` against the run's seed and configuration file:

```bash
.agents/skills/verify-kanbai/scripts/verify-kanbai.js cli --run backlog-1 -- list --json
```

It prints the command's stdout and stderr, exits with its exit code, and writes the argv, exit
code, stdout and stderr to `cli-NN.json`. Commands, JSON shapes and exit codes: `docs/cli.md`.

**Each CLI command loads the seed again and forgets its writes when it exits.** The server
started by `launch` has its own in-memory forge and never sees CLI writes. So prove a CLI write
from that command's own `--json` output, and never chain a write and a read across two
commands. Only the configuration file (`repo add`, `repo remove`, `repo rename`, `team`)
persists between commands, and since the server reads that same file on every call, the web UI
shows those changes too.

## Evidence

Each journey writes `journey-<name>-NN/` in the evidence directory: `NN-<label>.png`,
`NN-<label>.aria.yml` and `result.json` (`passed`, `error`, the steps, notes, console errors,
every `/api` call with its status, `failedApiCalls`, `blockedExternal`, the seed and the
commit). Steps and calls of a `newPage` page carry its name (`NN-<name>-<label>.png`, `page`),
and a call to the poker room its `origin`. `launch.json`, `doctor-NN.json` and `cli-NN.json` sit beside them.

Proof standards:

- Drive the path a user takes: click the control, use the URL a user opens. The test-only
  `/api/fake/...` routes simulate what _other_ users do on the forge; they never prove a KanbAI
  feature.
- Capture the action and the resulting state, not only the last screen.
- Read a write back: reload the page or open a second screen (the backlog after a task edit,
  the report after closing). For Repositories, also read the configuration file.
- Check `result.json`: `consoleErrors` and `failedApiCalls` must be empty or expected (the
  feature file says which).
- A journey that cannot run because the seed lacks a precondition is a failure to report, with
  the reason. Never weaken an assertion to make it pass.
- Report each journey as passed, failed or not run, with the evidence path.

## Cleanup

```bash
.agents/skills/verify-kanbai/scripts/verify-kanbai.js cleanup --run backlog-1
```

It stops the process groups of the pids this run started, the poker room first (never by name),
checks each port stopped answering (with `--docker`: `docker compose down --rmi all` on the run's
project, then checks no container of it and not its image are left), deletes `runs/<run>/` and prints the evidence directory it kept. Run it after every
run, failed ones included. `list` shows the runs still on disk and whether their process is
alive.

A pid can belong to another process once the run's own has exited, after a reboot for example.
`launch` records each process's `identity` (start time and command line, from `/proc` on Linux,
`ps` on macOS, PowerShell on Windows). Before each signal, SIGKILL included, cleanup reads it
again and signals only on a match. Otherwise it prints the pid as `replaced` or `unverifiable`
(a state from an older helper has no identity) and signals nothing. If the port still answers,
cleanup fails and keeps the run: stop that server yourself.

After changing the helper, run its tests. They stub process queries and signals, and stop only
the processes they start:

```bash
node --test '.agents/skills/verify-kanbai/scripts/*.test.js'
```

## Isolation

Runs are independent: own port, own seed, own configuration file. Several can run side by side.

- The fake forge keeps every write until the server stops. A mutating journey expects the
  seed's state: launch a fresh run for each one. Read-only journeys can share a run.
- Never drive a server you did not launch (port 4242, `pnpm dev`, another session's run): it may
  be on the real forges with the user's tokens.
- The build directory is shared. Do not run `pnpm build` while a run is driving: the live
  server would serve the new assets in place of the ones its pages loaded. Rebuild, then launch
  a new run.

## Not covered

- The real forges. Writes would land on real repositories; use the `run-app` skill to show the
  user the real app instead.
- `docker-up.sh` and its launcher (`packages/docker-up`, covered by its own Vitest tests): it mounts
  the user's configuration and reads real tokens; `--docker` runs the same `compose.yaml`.
- A LAN player on another device: the doctor reaches the room on this machine's own LAN address,
  not from a second machine, whose firewall may still refuse.
