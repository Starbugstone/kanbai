import { rulesTeams } from '../config/repo-rules.js';
import { parseSprintName } from '../domain/sprint-records.js';
import type { RepoRef } from '../domain/types.js';
import { describeRepo, errorMessage, repoKey, sameRepo, type RepoWarning } from './common.js';
import type { RepositoryService } from './repositories.js';
import type { ClosingSprintsRead } from './sprint-model.js';

/** A team found in the sprint milestones of repositories that declare no `teams`. */
export interface SprintTeam {
  readonly team: string;
  /** The repositories with a `Sprint <N> · <team>` milestone, in configuration order. */
  readonly repos: readonly RepoRef[];
}

export interface SprintTeamsResult {
  /** Sorted by team key. */
  readonly teams: readonly SprintTeam[];
  /** Repositories whose rules or milestones could not be read (`unreachable`). */
  readonly warnings: readonly RepoWarning[];
}

export interface SprintTeams {
  /**
   * The teams of the sprints of the followed repositories that declare no `teams` in
   * `.kanbai.yaml`: a team runs its sprints there under its name (`Sprint 4 · api`), open or
   * closed, so the user can pick it although no rules file lists it. Repositories whose rules
   * are refused are left out; those whose rules or milestones cannot be read (a forge error)
   * are warnings.
   */
  sprintTeams(): Promise<SprintTeamsResult>;
}

export interface SprintTeamsOptions {
  readonly repositories: Pick<RepositoryService, 'getRules'>;
  /** The milestone read of the sprints (`readSprints({ cached: true })` of the sprint service). */
  readonly readSprints: () => Promise<
    Pick<ClosingSprintsRead, 'repos' | 'milestones' | 'repoWarnings'>
  >;
}

export function createSprintTeams(options: SprintTeamsOptions): SprintTeams {
  const { repositories, readSprints } = options;

  type RulesRead =
    | { readonly repo: RepoRef; readonly readsSprintTeams: boolean }
    | { readonly repo: RepoRef; readonly warning: RepoWarning };

  /**
   * Whether the milestones of the repository are read for teams: its rules are valid and declare
   * no `teams`. A forge error is a warning.
   */
  const readRules = async (repo: RepoRef): Promise<RulesRead> => {
    try {
      const rules = await repositories.getRules(repo);
      return { repo, readsSprintTeams: rules.ok && rulesTeams(rules.rules) === null };
    } catch (error) {
      return {
        repo,
        warning: {
          repo,
          code: 'unreachable',
          message: `The rules of ${describeRepo(repo)} could not be read: ${errorMessage(error)}`,
        },
      };
    }
  };

  return {
    async sprintTeams() {
      const read = await readSprints();
      const rulesReads = await Promise.all(read.repos.map(readRules));
      const byTeam = new Map<string, RepoRef[]>();
      const warnings: RepoWarning[] = [];
      for (const rulesRead of rulesReads) {
        if ('warning' in rulesRead) {
          warnings.push(rulesRead.warning);
          continue;
        }
        if (!rulesRead.readsSprintTeams) continue;
        const { repo } = rulesRead;
        const milestones = read.milestones.get(repoKey(repo));
        if (milestones === undefined) {
          warnings.push(...read.repoWarnings.filter((warning) => sameRepo(warning.repo, repo)));
          continue;
        }
        const teams = new Set<string>();
        for (const milestone of milestones) {
          const team = parseSprintName(milestone.title)?.team ?? null;
          if (team !== null) teams.add(team);
        }
        for (const team of teams) byTeam.set(team, [...(byTeam.get(team) ?? []), repo]);
      }
      return {
        teams: [...byTeam]
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([team, list]) => ({ team, repos: list })),
        warnings,
      };
    },
  };
}
