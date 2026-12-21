# KanbAI

KanbAI is a Kanban and sprint tool for teams whose tasks are **GitHub or GitLab issues**. It runs
on your machine, as a web UI and as a `kanbai` command line tool that people and AI agents use
the same way.

KanbAI has no database. Every task is an issue in a repository you follow, and KanbAI reads and
writes it through the forge API with your own `gh` or `glab` login. The only thing it saves is the
list of repositories you follow. Edit an issue on GitHub or GitLab and KanbAI shows the change
after a refresh.

It works on GitHub and GitLab Free, including self-hosted servers, and needs only features both
offer. On GitLab Premium and Ultimate, it also uses the issue status field for In progress.

## What it adds to issues

- **One backlog for several repositories**, sorted by priority then age, with filters by
  repository, type, priority, status and assignee.
- **A Kanban board** of the active sprint, in three columns (To do, In progress, Done). Moving a
  card updates the issue.
- **Task types** declared per repository in a `.kanbai.yaml` file, each with its own rules.
- **Ready for work.** A task is ready when it is open, not blocked, has one known type and a
  Definition of Done. A sprint starts with ready tasks; any task can join the sprint under way.
- **Sprints** stored as `Sprint <N>` milestones across your repositories. You start a sprint with
  ready tasks and close it with the story points done and remaining.
- **Repositories shared by several teams.** Each team sees its own tasks and runs its own
  sprints in the same repository.
- **Pull requests waiting for your review.** One list of the open pull and merge requests of
  your repositories that you have not approved (drafts and your own left out), with a switch to
  hide those that already have the approvals they need.
- **Sprint history, team capacity and a report** for the sprint review, read back from the
  comments KanbAI posts on the issues.
- **A CLI for AI agents.** An agent lists the tasks it may take, starts one, comments, blocks it,
  and finishes it with a pull or merge request that says `Closes #12`. Every command has a
  `--json` output.

## How it works

- **A task is an issue** (not a pull or merge request). Its body has a `## Description` and a
  `## Definition of Done` checklist. KanbAI writes that template, and you can edit it on the forge.
- **Labels hold the rest**: `type:<key>`, `priority:critical|high|normal|low`, `sp:<points>`,
  `status:in-progress`, `blocked`, `abandoned`, and `ready`, which KanbAI sets itself.
- **Status comes from the issue.** An open issue is To do, or In progress with
  `status:in-progress` (on GitLab Premium, with an In progress status of the issue instead). A closed issue is Done, or Abandoned with `abandoned` (on GitLab Premium, also with a status of the Canceled category, such as Won't do). A merged pull or
  merge request that says `Closes #12` closes the issue, so the task becomes Done. To start a task
  without opening KanbAI (unlike Start, it does not assign you): on GitLab Premium, set its status
  to In progress, from the issue or a status list of the issue board; on GitLab Free, add a
  `status:in-progress` list to the project's issue board and drag the issue there from the Open
  list. On Premium, KanbAI replaces that label with the In progress status when it reads the
  issue, so a `status:in-progress` list empties there.
- **A sprint is a `Sprint <N>` milestone** in every followed repository
  (`Sprint <N> · <team>` when you have a team). Only one sprint per team is active at a time. KanbAI records the start and the closing of a sprint in comments on
  each issue, and reads its history back from them. Do not edit those comments.
- **The forge is the authority.** When an issue has conflicting labels or no Definition of Done,
  KanbAI flags it as needing attention instead of hiding it. After editing on the forge, press
  **Refresh** in the web UI: KanbAI caches what it reads and does not poll.

[`docs/forge-conventions.md`](docs/forge-conventions.md) gives the exact rules.

## Install

You need:

- Node.js 24 or later.
- The forge CLI of your repositories, logged in once per host:
  [`gh`](https://cli.github.com/) for GitHub (`gh auth login --hostname <host>`),
  [`glab`](https://gitlab.com/gitlab-org/cli) for GitLab (`glab auth login --hostname <host>`).
  KanbAI asks them for a token each time it needs one and never stores it.

KanbAI is not on npm. Install the tarball of the
[latest release](https://github.com/Rezouce/kanbai/releases/latest):

```bash
npm install --global https://github.com/Rezouce/kanbai/releases/latest/download/kanbai.tgz
kanbai --version
```

If the download fails (no release published yet), build it from the sources as shown below.

On GitHub and GitLab (not with `KANBAI_FORGE=fake`, nor with `--json`), `kanbai serve` tells you
when a newer release is out, with the command that installs its package, or the release page and
how to build that version when the package is not attached.

To run the code of the default branch instead, build it from this repository. This also needs
Corepack (`corepack enable`; on Node 25 and later, run `npm install --global corepack` first):

```bash
git clone https://github.com/Rezouce/kanbai.git && cd kanbai
pnpm install && pnpm build
cd packages/cli && pnpm pack          # creates kanbai-<version>.tgz
npm install --global ./kanbai-<version>.tgz
kanbai --version
```

## First steps

1. **Add a `.kanbai.yaml`** at the root of the repository's default branch. It lists the task
   types and whether each needs story points to enter a sprint:

   ```yaml
   version: 1
   types:
     feature: { storyPoints: required }
     bugfix: { storyPoints: optional }
   ```

   In a repository shared by several teams, also list them: `teams: [api, web]`. Each task then
   carries a `team:<key>` label.

   If the file is missing, `kanbai repo add` refuses the repository and prints a default file to
   commit.

2. **Follow the repository.** KanbAI creates the labels it needs, and saves the list of followed
   repositories in `~/.config/kanbai/config.json` (`%APPDATA%\kanbai\config.json` on Windows).

   ```bash
   kanbai repo add https://github.com/acme/api
   kanbai repo add https://gitlab.example.com/group/web --forge gitlab   # self-hosted host
   ```

   If your team names its sprints (`Sprint 4 · api`), pick your team (also on the Repositories
   screen of the web UI), even when no repository is shared. Everyone who works on these sprints
   needs the same team: without one, KanbAI shows only sprints without a team, and warns when it
   finds only team sprints. In a shared repository, the backlog and the Kanban then also show only
   the tasks of your team; a task without team stays visible to everyone, flagged as needing
   attention.

   ```bash
   kanbai team api
   ```

3. **Open the web UI**, at http://127.0.0.1:4242:

   ```bash
   kanbai serve                         # --port <port> for another port, --no-open to keep the browser closed
   ```

   Or stay in the terminal:

   ```bash
   kanbai backlog
   kanbai create --repo acme/api --type bugfix --title "Fix the login redirect" --dod "Redirects to the page asked for"
   kanbai help
   ```

## Use it with an AI agent

`kanbai help agents` prints the workflow an agent follows: pick a task, start it, work in a
branch, open a pull or merge request that closes the issue. The
[`kanbai` skill](skills/kanbai/SKILL.md) tells agents to read it. Install the skill with
`npx skills add Rezouce/kanbai --skill kanbai`, or copy `skills/kanbai/` into your agent's skills
folder (`~/.claude/skills/` for Claude Code, `~/.agents/skills/` or a repository's
`.agents/skills/` for agents that read that folder).

An agent can also take part in a refinement: the [`kanbai-poker` skill](skills/kanbai-poker/SKILL.md)
(`npx skills add Rezouce/kanbai --skill kanbai-poker`) seats it at the team's scrum poker room as an
AI player, with `kanbai poker join --ai`. It reads each task the facilitator puts on the table and
votes with `kanbai poker vote <card> --reason "…"`: which story points and why, in at most 2
sentences, hidden until the cards are revealed.

On the facilitator's own machine, the [`kanbai-poker-local` skill](skills/kanbai-poker-local/SKILL.md)
(`npx skills add Rezouce/kanbai --skill kanbai-poker-local`) needs no team link: the agent invites
itself with `kanbai poker join --local`, through the running `kanbai serve`. Both skills use only
the CLI, so any agent that runs shell commands can use them (Claude Code, Codex, Gemini, …).

## Documentation

- [Agent guide](docs/agent-guide.md): the task workflow for AI agents.
- [CLI reference](docs/cli.md): every command, its exit codes and its JSON output.
- [Forge conventions](docs/forge-conventions.md): the exact `.kanbai.yaml` schema, labels, issue
  template, sprints, generated comments and capacity.

## Contributing

KanbAI is a TypeScript pnpm monorepo: a core library, the GitHub and GitLab clients, a local HTTP
server, a Vue web app and the CLI. [`docs/architecture.md`](docs/architecture.md) describes it,
and [`AGENTS.md`](AGENTS.md) lists the commands and the coding rules.

```bash
corepack enable
pnpm install
pnpm dev         # web UI with hot reload on a fake forge with demo data, http://localhost:5173
pnpm lint && pnpm typecheck && pnpm test && pnpm build
```

## License

KanbAI is released under the [MIT License](LICENSE).
