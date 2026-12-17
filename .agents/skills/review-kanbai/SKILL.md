---
name: review-kanbai
description: Review a KanbAI change before a PR is opened or updated. A checklist built from the maintainer's review categories (tests that can fail, reuse over copies, one option per concept, cross-platform, UX states, accessibility, docs, security boundary, performance, evidence on the head commit), each with the evidence to produce. Use before pushing to a PR, rewriting its description, or answering review comments, and when asked to review a KanbAI branch.
---

# Review KanbAI

Run this before any PR update: a push, a new description, an answer to review comments. Review
the whole diff from the merge base with `main`, not the last commit. A finding without evidence is
a guess, so each item below says what to produce. Put the evidence in the review notes or the PR
description, item by item, with `n/a` and a reason when an item does not apply.

CI already enforces part of this: unsafe type assertions and `as unknown as` (ESLint), a source
file copied across packages (`pnpm lint`), undocumented environment variables and API routes
(`packages/cli/src/docs-sources.test.ts`), the verify-kanbai scripts (`node --test`). Do not
repeat those by hand. Check what they cannot see.

## 1. Tests that can fail

For each behaviour the change adds or fixes, name the test that protects it. Then:

- Disable the protected code: return early, drop the guard or invert the condition. Run the test,
  see it fail, then restore the code. Evidence: the test name and the failing assertion it printed.
- A refusal test starts from a request that passes and changes one condition. It asserts the error
  code and that nothing was written. It reads the forge, the configuration or the room back.
  Evidence: the passing request the test starts from, and the read-back assertion.
- No test reads a private field, casts to reach one, or sends a header or field the code no longer
  reads, such as an old auth header or a renamed option. Evidence: `grep` of the test for casts and for each
  header or field it sends, matched with the code that reads it.
- A configuration mode the change touches is tested with neither option, each alone, both, and an
  invalid value, through the real caller: `kanbai serve`, `createApp` or the CLI. Evidence: the
  table of cases and the test of each.
- A new response field or option has a test with it absent, false and true, comparing the exact
  keys of the response. Evidence: the test names.

## 2. Reuse over copies

For every new client, rule, constant, list, renderer, token or configuration lookup, path or host
normalization, name the existing implementation. Search the repository for the concept, not only
for the name. Either reuse it or write why a second one is needed. Typical owners:

- Configuration path, XDG and APPDATA: `resolveUserConfigPath` (`@kanbai/core`).
- Tokens and hosts: `createTokenProvider`, `tokenEnvVarName`, `normalizeHost` (`@kanbai/forges`).
- Priorities, statuses, labels: `@kanbai/core` domain constants (`PRIORITIES`, `STATUSES`).
- Typed HTTP calls: an `hc` client on the server's `AppType`, zod for anything parsed.
- Markdown rendering: `@kanbai/markdown`.

A shell script that reimplements one of these is a copy too, like a token lookup or a host name
rule in `docker-up.sh`. Evidence: for each new concept, the existing implementation found, or the search that
found none.

## 3. One option per concept

Two options or variables that only make sense together are one concept, such as a URL and its key
or a host and its token. Check that every reader uses the same condition: health, launch, invite,
the sidebar and the CLI help. Check also that a half-configured setup is refused or warned about
the same way everywhere. Evidence: the list of readers of each option and the condition each one applies.

## 4. Cross-platform

KanbAI runs on Linux, macOS and Windows. For each new command, path or script:

- Commands that differ by platform: `hostname -I` (GNU only), `sed -i`, `readlink -f`, `xargs -r`,
  `stat` flags, `pipefail` with a command that fails on another OS.
- Paths: XDG_CONFIG_HOME, APPDATA, `~`, a custom `KANBAI_CONFIG`; `path.join`, never `/`
  concatenation; no POSIX-only signals or process groups without a Windows branch.
- Shell recipes in docs have a PowerShell version when the user runs them (see `run-app`).

Evidence: each platform-specific call and its behaviour on the three systems, or the test that
injects the platform.

## 5. UX states, walked through

For every screen or flow the change touches, walk each state in the running app (`verify-kanbai`)
or in a mounted component test, not only the happy path:

- an error: the message stays until dismissed and says what to do;
- empty versus filtered to nothing, and loading;
- a reload of the page at each step, with a pending invitation, a draft or a selection;
- connection lost, reconnect, reconnect to something that ended;
- stale save: the server refuses, the draft is kept, the user can retry and succeed;
- for each role, leave, end, and how to come back;
- missing or partial configuration: what the user sees and what they must do.

Evidence: for each state, the journey step or test that reaches it and what it asserts.

## 6. Accessibility

- Live updates and errors have `role="alert"` or `aria-live`. A toast that disappears is never the
  only report of an error.
- Every control has an accessible name, icon-only buttons and rename fields included.
- Focus: a dialog or inline editor takes focus on open, Escape cancels, focus returns to the
  opener; keyboard reaches every action.
- Toggles and tabs expose their state with `aria-pressed`, `aria-selected` or `aria-current`.
- On custom backgrounds, in both themes, focus rings keep a 3:1 contrast and text keeps 4.5:1.
- A link or form that opens a new tab says so in its accessible name.

Evidence: the test or ARIA snapshot that shows each name, role, state and focus move, and the
measured contrast ratios for new colours.

## 7. Docs

Every new or changed environment variable, route, option, command, default and startup step is in
`docs/cli.md`, `docs/architecture.md`, `docs/api.md` or the skill that uses it, with its default.
`--help` of each changed command says the same. A dev command prints the step that applies to the
mode it runs in. Evidence: the docs lines for each item; a manual recipe followed once on the fake
forge, with its output.

## 8. Security boundary

For each port or route the change opens, say who can reach it: loopback only, the Docker network,
the LAN. Check the bind address, the published ports, `localOnly` and origin checks, and what a
peer on the same network gets. Secrets (tokens, host keys, tickets) never reach logs, URLs that
leave the machine, or error messages. Evidence: the reachability table and the test or command
that checks each line.

## 9. Performance

No read the screen already has. No forced refresh after a successful write, no reload of every
repository for one, no new forge call per item where a batch exists. Evidence: the count of forge
or HTTP reads in a test before and after the change, since the fake forge counts calls, or the
reason for each new read.

## 10. Evidence on the head commit

Before updating a PR description:

1. `git log --oneline <last verified commit>..HEAD` and `git diff --stat` over the same range. Every
   commit after the last verified one is unverified.
2. Rerun on `HEAD`: `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`, and `pnpm e2e` or the
   `verify-kanbai` journeys when screens, routes or services changed.
3. In the description, give the commit each result was obtained on, the scope it covers, and a
   separate line for known risks and deferred work.

Evidence: the commit hash next to each check result.
