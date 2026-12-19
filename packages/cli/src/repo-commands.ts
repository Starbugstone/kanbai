import { Option, type Command } from 'commander';
import { FORGE_KINDS, successBody, unwrap, type ForgeKind } from '@kanbai/core';
import type { CommandContext, JsonOption } from './command-context.js';
import { UsageError } from './errors.js';
import type {
  RepoAddOutput,
  RepoListOutput,
  RepoRemoveOutput,
  RepoRenameOutput,
  RepoUsersOutput,
  TeamOutput,
} from './output.js';
import { repoLocation, resolveRepo } from './refs.js';
import { formatRepoList, formatUsers, repoHostPath } from './text.js';

/** `kanbai repo …`: follow, list, rename and unfollow repositories, list their users. */
export function registerRepoCommands(program: Command, context: CommandContext): void {
  const { command, emit, getServices, followed, runtime } = context;

  // `kanbai help repo add` replaces `kanbai repo help add`.
  const repo = program
    .command('repo')
    .description('list, follow, rename and unfollow repositories, list their assignable users')
    .helpCommand(false);

  command(repo, 'add <url>', 'follow a repository (it needs a .kanbai.yaml)')
    .addOption(
      new Option('--forge <forge>', 'forge kind, required for self-hosted hosts').choices(
        FORGE_KINDS,
      ),
    )
    .action(async (url: string, options: JsonOption & { forge?: ForgeKind }) => {
      const location = repoLocation(url, 'invalid-repo-url');
      const svc = await getServices();
      const result = unwrap(
        await svc.repositories.follow({
          ...location,
          ...(options.forge === undefined ? {} : { forge: options.forge }),
        }),
      );
      const output: RepoAddOutput = {
        repo: result.repo,
        alreadyFollowed: result.alreadyFollowed,
        rules: result.rules,
        labels: result.labels,
      };
      const lines = [
        `${result.alreadyFollowed ? 'Already following' : 'Following'} ${repoHostPath(result.repo)}.`,
        ...(result.labels.created.length > 0
          ? [`Created labels: ${result.labels.created.map((label) => label.name).join(', ')}.`]
          : []),
      ];
      emit(options, output, lines.join('\n') + '\n');
      if (options.json !== true) {
        for (const conflict of result.labels.caseConflicts) {
          runtime.stderr(
            `warning: ${repoHostPath(result.repo)}: the label "${conflict.expected}" exists as "${conflict.existing}". Rename it to "${conflict.expected}".\n`,
          );
        }
      }
    });

  command(repo, 'list', 'list the followed repositories and the state of their rules').action(
    async (options: JsonOption) => {
      const svc = await getServices();
      const output: RepoListOutput = { repos: await svc.repositories.list() };
      emit(options, output, formatRepoList(output.repos));
    },
  );

  command(repo, 'remove <repo>', 'stop following a repository (path, host/path or URL)').action(
    async (input: string, options: JsonOption) => {
      const svc = await getServices();
      const output: RepoRemoveOutput = successBody(
        await svc.repositories.unfollow(resolveRepo(input, await followed(svc))),
      );
      emit(options, output, `Stopped following ${repoHostPath(output.repo)}.\n`);
    },
  );

  command(repo, 'rename <repo> [name]', 'set the display name of a repository, or remove it')
    .option('--clear', 'remove the display name')
    .action(
      async (
        input: string,
        name: string | undefined,
        options: JsonOption & { clear?: boolean },
      ) => {
        if ((name === undefined) === (options.clear !== true)) {
          throw new UsageError('usage', 'Give exactly one of <name> or --clear.');
        }
        const svc = await getServices();
        const output: RepoRenameOutput = successBody(
          await svc.repositories.rename(resolveRepo(input, await followed(svc)), name ?? null),
        );
        emit(
          options,
          output,
          output.name === null
            ? `${repoHostPath(output.repo)} has no display name.\n`
            : `${repoHostPath(output.repo)} is now shown as "${output.name}".\n`,
        );
      },
    );

  command(
    repo,
    'users <repo>',
    'list the users a task of the repository can be assigned to',
  ).action(async (input: string, options: JsonOption) => {
    const svc = await getServices();
    const target = resolveRepo(input, await followed(svc));
    const result = unwrap(await svc.taskWorkflow.listAssignableUsers(target));
    const output: RepoUsersOutput = { repo: target, users: result.users };
    emit(options, output, formatUsers(result.users));
  });
}

/** `kanbai team`: show or set the team of the user. */
export function registerTeamCommand(program: Command, context: CommandContext): void {
  const { command, emit, getServices } = context;

  command(
    program,
    'team [key]',
    'show your team, or set it: in repositories shared by several teams, you see the tasks and sprints of your team',
  )
    .option('--clear', 'remove your team: every task is shown, sprints have no team')
    .action(async (key: string | undefined, options: JsonOption & { clear?: boolean }) => {
      if (key !== undefined && options.clear === true) {
        throw new UsageError('usage', 'Give <key> or --clear, not both.');
      }
      const svc = await getServices();
      let team: string | null;
      if (key === undefined && options.clear !== true) {
        team = await svc.repositories.getUserTeam();
      } else {
        team = unwrap(await svc.repositories.setUserTeam(key ?? null)).team;
      }
      const output: TeamOutput = { team };
      emit(
        options,
        output,
        team === null ? 'You have no team: every task is shown.\n' : `Your team is ${team}.\n`,
      );
    });
}
