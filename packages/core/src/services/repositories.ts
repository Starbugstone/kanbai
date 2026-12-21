import { TEAM_KEY_PATTERN, type RepoRules } from '../config/repo-rules.js';
import {
  repoName,
  repoNameKey,
  userTeam,
  type UserConfig,
  type UserConfigStore,
} from '../config/user-config.js';
import { invalidHostMessage, isForgeHost, redactHost } from '../domain/host.js';
import type { ForgeKind, RepoRef } from '../domain/types.js';
import type { ForgeClient, ForgeLabel, ForgeRepository } from '../forge/forge-client.js';
import {
  batchValue,
  describeRepo,
  errorMessage,
  groupByHost,
  ignoreRejection,
  normalizeRepoPath,
  refusal,
  repoKey,
  sameRepo,
  type Refusal,
} from './common.js';
import { updateConfig, withoutName } from './config-updates.js';
import {
  createLabelProvisioning,
  defaultLabelProvisioner,
  type LabelProvisioner,
  type ProvisionedRules,
} from './label-provisioning.js';
import type { ProvisionLabelsResult } from './labels.js';
import {
  forgeName,
  parseRulesFromRead,
  readRepoRules,
  REPO_RULES_FILE,
  rulesStatus,
  type InvalidRulesRefusal,
  type MissingRulesRefusal,
  type ReadRulesResult,
  type RepoNotFoundRefusal,
  type RulesStatus,
} from './repo-rules-read.js';

/** Forge kind of the public hosts. Any other host needs the forge kind given explicitly. */
const PUBLIC_FORGE_HOSTS: Readonly<Record<string, ForgeKind>> = {
  'github.com': 'github',
  'gitlab.com': 'gitlab',
};

/** Returns the client of `host`. Tests return the fake forge. */
export type ForgeProvider = (forge: ForgeKind, host: string) => ForgeClient;

/**
 * The host is not a plain host name with an optional port: it carries user info, a path or other
 * characters. `details.host` has any user info replaced with `***`.
 */
export type InvalidHostRefusal = Refusal<'invalid-host', { readonly host: string }>;

/** The host is not a public one and no forge kind was given. */
export type ForgeRequiredRefusal = Refusal<'forge-required', { readonly host: string }>;

/** The forge kind given does not match the public host. */
export type ForgeMismatchRefusal = Refusal<
  'forge-mismatch',
  { readonly host: string; readonly forge: ForgeKind; readonly expected: ForgeKind }
>;

/** The repository is not in the followed list. */
export type NotFollowedRefusal = Refusal<'not-followed', { readonly repo: RepoRef }>;

/** What `follow` is given: the forge kind is required for hosts other than the public ones. */
export interface FollowRequest {
  readonly forge?: ForgeKind;
  readonly host: string;
  readonly path: string;
}

export type FollowResult =
  | {
      readonly ok: true;
      /** The repository as saved, with the path spelled the way the forge returns it. */
      readonly repo: RepoRef;
      readonly rules: RepoRules;
      /**
       * The repository was already followed. The configuration was left unchanged, except when
       * the repository was renamed on the forge: its entry then takes the new path.
       */
      readonly alreadyFollowed: boolean;
      /** What label provisioning created, and the labels to warn about. */
      readonly labels: ProvisionLabelsResult;
    }
  | InvalidHostRefusal
  | ForgeRequiredRefusal
  | ForgeMismatchRefusal
  | RepoNotFoundRefusal
  | MissingRulesRefusal
  | InvalidRulesRefusal;

export type UnfollowResult = { readonly ok: true; readonly repo: RepoRef } | NotFollowedRefusal;

export type RenameResult =
  { readonly ok: true; readonly repo: RepoRef; readonly name: string | null } | NotFollowedRefusal;

/** The team key is not lowercase kebab-case. */
export type InvalidTeamRefusal = Refusal<'invalid-team', { readonly team: string }>;

export type SetUserTeamResult =
  { readonly ok: true; readonly team: string | null } | InvalidTeamRefusal;

export type GetRulesResult =
  ProvisionedRules | RepoNotFoundRefusal | MissingRulesRefusal | InvalidRulesRefusal;

export interface FollowedRepository {
  readonly repo: RepoRef;
  /** Display name from the configuration, null when it has none: show `host/path` then. */
  readonly name: string | null;
  readonly rules: RulesStatus;
}

export interface RepositoryServiceOptions {
  readonly config: UserConfigStore;
  readonly forgeProvider: ForgeProvider;
  /** Default: `provisionLabels`, the label provisioning of `@kanbai/core`. */
  readonly provisionLabels?: LabelProvisioner;
}

/** A repository and its rules file (and labels) read elsewhere, handed to `registerRead`. */
export interface RepoRulesSource {
  readonly repository: ForgeRepository;
  readonly file: string | null;
  readonly labels?: readonly ForgeLabel[];
}

/**
 * Followed repositories and their rules. Forge errors other than "not found" (authentication,
 * rate limit, network) are thrown as `ForgeError`; business refusals are returned.
 */
export interface RepositoryService {
  /**
   * Follows a repository. Refuses when the host is not a plain host name, the forge kind is unknown, the repository is not found,
   * or its `.kanbai.yaml` is missing or invalid. On success, saves the configuration (unless the
   * repository was already followed), then runs label provisioning.
   */
  follow(request: FollowRequest): Promise<FollowResult>;
  /** Removes a repository from the followed list. */
  unfollow(repo: RepoRef): Promise<UnfollowResult>;
  /** Saves the display name of a followed repository; a blank name or null removes it. */
  rename(repo: RepoRef, name: string | null): Promise<RenameResult>;
  /** Team of the user from the configuration, null when they have none. */
  getUserTeam(): Promise<string | null>;
  /**
   * Saves the team of the user (a team key of the `teams` of a `.kanbai.yaml`, or one found in
   * the sprint milestones of repositories without `teams`); null removes it.
   * The key is not checked against the followed repositories: the backlog warns when a
   * repository with teams does not declare it.
   */
  setUserTeam(team: string | null): Promise<SetUserTeamResult>;
  /** Every followed repository, in configuration order, with its rules read again from the forge. */
  list(): Promise<FollowedRepository[]>;
  /**
   * Every followed repository, in configuration order, reusing the valid rules cached until
   * `refresh()` and reading the others from the forge.
   */
  listCached(): Promise<FollowedRepository[]>;
  /**
   * Rules of a repository, cached in memory until `refresh()`. Refusals are not cached. When the
   * rules' types differ from the ones labels were last provisioned for (or labels were never
   * provisioned by this service), label provisioning runs again, so that a type added to
   * `.kanbai.yaml` gets its label. It also runs, once until `refresh()`, on rules that `list` or
   * `listCached` put in the cache.
   */
  getRules(repo: RepoRef): Promise<GetRulesResult>;
  /**
   * Whether the last `getRules` of `repo` was refused or failed, until a `getRules` succeeds or
   * `refresh()`: reads made ahead of its rules would be lost.
   */
  rulesRefused(repo: RepoRef): boolean;
  /**
   * Whether `repo` still needs label provisioning checked on its next `getRules` read (not yet
   * provisioned in this process, no provisioning running, and rules not refused).
   */
  needsLabelProvisioning?(repo: RepoRef): boolean;
  /**
   * Hands over a read of `repo` and its rules file made elsewhere (a bundle), and of its labels
   * when `includeLabels`: the next `getRules` and `list` calls share it instead of reading them
   * again. When it fails or gives null, they read as without it.
   */
  registerRead?(
    repo: RepoRef,
    read: Promise<RepoRulesSource | null>,
    includeLabels?: boolean,
  ): void;
  /** Clears the rules cache: the next `getRules` reads the rules again. */
  refresh(): void;
}

export function createRepositoryService(options: RepositoryServiceOptions): RepositoryService {
  const { config, forgeProvider } = options;
  const provisionLabels = options.provisionLabels ?? defaultLabelProvisioner;
  const rulesCache = new Map<string, RepoRules>();
  // Rules reads running, by repository: concurrent `list` and `getRules` calls share one read.
  const reading = new Map<string, Promise<ReadRulesResult>>();
  // Repositories whose last rules read was refused (no repository, no valid rules) or failed, until
  // a rules read succeeds or `refresh()`: their labels are not read ahead (`rulesRefused`).
  const withoutRules = new Set<string>();
  const labeling = createLabelProvisioning(provisionLabels, withoutRules);
  // Incremented by `refresh()`: a read started before it must not fill the cache when it ends.
  let generation = 0;

  const readRules = (client: ForgeClient, repo: RepoRef): Promise<ReadRulesResult> => {
    const key = repoKey(repo);
    const current = reading.get(key);
    if (current !== undefined) return current;
    const read = readRepoRules(client, repo).finally(() => {
      if (reading.get(key) === read) reading.delete(key);
    });
    reading.set(key, read);
    return read;
  };

  /**
   * Starts the rules reads of `repos` not read yet with one batched read per host, when the forge
   * has one and a host has several of them. A repository the batched read could not read is read
   * as without it, with `readRepoRules`.
   */
  const readRulesBatched = (repos: readonly RepoRef[], skipCached: boolean): void => {
    const unread = repos.filter((repo) => {
      const key = repoKey(repo);
      return !reading.has(key) && !(skipCached && rulesCache.has(key));
    });
    for (const hostRepos of groupByHost(unread)) {
      if (hostRepos.length <= 1) continue;
      const [first] = hostRepos;
      const client = forgeProvider(first.forge, first.host);
      if (client.readMultiRepoRules === undefined) continue;
      const batch = client.readMultiRepoRules(
        hostRepos.map((repo) => repo.path),
        REPO_RULES_FILE,
      );
      for (const repo of hostRepos) {
        startRulesRead(client, repo, batchValue(batch, repo), skipCached);
      }
    }
  };

  /**
   * Starts the rules read of `repo` from a read of its repository and rules file made elsewhere
   * (a bundle), unless one is running or cached. When that read fails or gives null, the rules are
   * read as without it, with `readRepoRules`: a bundle never makes a repository look missing.
   */
  const startRulesRead = (
    client: ForgeClient,
    repo: RepoRef,
    source: Promise<RepoRulesSource | null>,
    // False for a read that must replace the cached rules (the repository list).
    skipCached = true,
  ): void => {
    const key = repoKey(repo);
    if ((skipCached && rulesCache.has(key)) || reading.has(key)) return;
    const read: Promise<ReadRulesResult> = source
      .catch(() => null)
      .then((found) =>
        found === null
          ? readRepoRules(client, repo)
          : parseRulesFromRead(
              { ...repo, path: found.repository.path },
              found.repository.defaultBranch,
              found.file,
            ),
      )
      .finally(() => {
        if (reading.get(key) === read) reading.delete(key);
      });
    ignoreRejection(read);
    reading.set(key, read);
  };

  /**
   * Records what `list` or `listCached` read for `repo`: valid rules are cached, a refusal or a
   * failure drops them. A read started before the last `refresh()` changes nothing.
   */
  const noteListed = (repo: RepoRef, started: number, rules: RepoRules | null): void => {
    if (started !== generation) return;
    const key = repoKey(repo);
    if (rules === null) {
      withoutRules.add(key);
      rulesCache.delete(key);
    } else {
      withoutRules.delete(key);
      rulesCache.set(key, rules);
    }
  };

  /** A followed repository with its rules read from the forge, for `list` and `listCached`. */
  const readListed = async (
    current: UserConfig,
    repo: RepoRef,
    started: number,
  ): Promise<FollowedRepository> => {
    const name = repoName(current, repo);
    try {
      const read = await readRules(forgeProvider(repo.forge, repo.host), repo);
      noteListed(repo, started, read.ok ? read.rules : null);
      return { repo, name, rules: rulesStatus(read) };
    } catch (error) {
      noteListed(repo, started, null);
      return { repo, name, rules: { status: 'unreachable', message: errorMessage(error) } };
    }
  };

  return {
    async follow(request) {
      const host = normalizeHost(request.host);
      const path = normalizeRepoPath(request.path);
      if (!isForgeHost(host)) {
        return refusal('invalid-host', invalidHostMessage(host), { host: redactHost(host) });
      }
      const expected = PUBLIC_FORGE_HOSTS[host];
      if (request.forge !== undefined && expected !== undefined && request.forge !== expected) {
        return refusal(
          'forge-mismatch',
          `${host} is a ${forgeName(expected)} host, not a ${forgeName(request.forge)} one.`,
          { host, forge: request.forge, expected },
        );
      }
      const forge = request.forge ?? expected;
      if (forge === undefined) {
        return refusal(
          'forge-required',
          `${host} is not a public forge host: say whether it is a GitHub or a GitLab host.`,
          { host },
        );
      }

      const client = forgeProvider(forge, host);
      const read = await readRules(client, { forge, host, path });
      if (!read.ok) {
        return read;
      }
      const { repo, rules } = read;

      const requested: RepoRef = { forge, host, path };
      const { followedAsIs, followedRenamed } = await updateConfig(config, (current) => {
        const asIs = current.repos.some((followed) => sameRepo(followed, repo));
        // The forge redirects a renamed repository: replace the entry saved under the former path.
        const renamed = !asIs && current.repos.some((followed) => sameRepo(followed, requested));
        const flags = { followedAsIs: asIs, followedRenamed: renamed };
        if (renamed) {
          // The display name follows the repository to its new path.
          const name = repoName(current, requested);
          const names = withoutName(current.names, requested);
          return {
            write: {
              ...current,
              repos: current.repos.map((followed) =>
                sameRepo(followed, requested) ? repo : followed,
              ),
              names: name === null ? names : { ...names, [repoNameKey(repo)]: name },
            },
            result: flags,
          };
        }
        if (!asIs) {
          return { write: { ...current, repos: [...current.repos, repo] }, result: flags };
        }
        return { result: flags };
      });
      if (followedRenamed) {
        rulesCache.delete(repoKey(requested));
      }
      const alreadyFollowed = followedAsIs || followedRenamed;
      rulesCache.set(repoKey(repo), rules);
      const labels = await labeling.provision(client, repo, rules);
      return { ok: true, repo, rules, alreadyFollowed, labels };
    },

    async unfollow(repo) {
      const followed = await updateConfig(config, (current) => {
        const found = current.repos.find((candidate) => sameRepo(candidate, repo));
        if (found === undefined) return { result: undefined };
        return {
          write: {
            ...current,
            repos: current.repos.filter((candidate) => !sameRepo(candidate, repo)),
            names: withoutName(current.names, found),
          },
          result: found,
        };
      });
      if (followed === undefined) {
        return refusal('not-followed', `${describeRepo(repo)} is not followed.`, { repo });
      }
      rulesCache.delete(repoKey(followed));
      labeling.forget(followed);
      return { ok: true, repo: followed };
    },

    async rename(repo, name) {
      const trimmed = name === null ? '' : name.trim();
      const followed = await updateConfig(config, (current) => {
        const found = current.repos.find((candidate) => sameRepo(candidate, repo));
        if (found === undefined) return { result: undefined };
        const names = withoutName(current.names, found);
        return {
          write: {
            ...current,
            names: trimmed === '' ? names : { ...names, [repoNameKey(found)]: trimmed },
          },
          result: found,
        };
      });
      if (followed === undefined) {
        return refusal('not-followed', `${describeRepo(repo)} is not followed.`, { repo });
      }
      return { ok: true, repo: followed, name: trimmed === '' ? null : trimmed };
    },

    async getUserTeam() {
      return userTeam(await config.read());
    },

    async setUserTeam(team) {
      const key = team?.trim() ?? '';
      if (key !== '' && !TEAM_KEY_PATTERN.test(key)) {
        return refusal(
          'invalid-team',
          `Invalid team key "${key}": expected lowercase kebab-case (a-z, 0-9 and single hyphens).`,
          { team: key },
        );
      }
      await updateConfig(config, (current) => {
        // Every other field is kept, including those a later version of `UserConfig` adds.
        const next: { -readonly [Field in keyof UserConfig]: UserConfig[Field] } = { ...current };
        if (key === '') {
          delete next.team;
        } else {
          next.team = key;
        }
        return { write: next, result: undefined };
      });
      return { ok: true, team: key === '' ? null : key };
    },

    async list() {
      const current = await config.read();
      const started = generation;
      readRulesBatched(current.repos, false);
      return Promise.all(current.repos.map((repo) => readListed(current, repo, started)));
    },

    async listCached() {
      const current = await config.read();
      const started = generation;
      readRulesBatched(current.repos, true);
      return Promise.all(
        current.repos.map((repo): Promise<FollowedRepository> => {
          const cached = rulesCache.get(repoKey(repo));
          return cached === undefined
            ? readListed(current, repo, started)
            : Promise.resolve({
                repo,
                name: repoName(current, repo),
                rules: { status: 'ok', rules: cached },
              });
        }),
      );
    },

    async getRules(repo) {
      const cached = rulesCache.get(repoKey(repo));
      if (cached !== undefined) {
        // `list` and `listCached` fill the cache without provisioning: the first `getRules` after
        // them still creates the missing labels.
        // Labels read with the rules (a bundle) serve the provisioning of rules cached since.
        const prefetched = labeling.takePrefetched(repo);
        return labeling.provisionOnce(
          forgeProvider(repo.forge, repo.host),
          repo,
          cached,
          prefetched,
        );
      }
      const client = forgeProvider(repo.forge, repo.host);
      const started = generation;
      const labels = labeling.prefetch(client, repo);
      const read = await readRules(client, repo)
        .catch((error: unknown) => {
          withoutRules.add(repoKey(repo));
          throw error;
        })
        .finally(() => labeling.dropPrefetched(repo));
      if (!read.ok) {
        withoutRules.add(repoKey(repo));
        return read;
      }
      withoutRules.delete(repoKey(repo));
      // A read that predates the last refresh may hold rules older than the cached ones.
      if (started === generation) {
        rulesCache.set(repoKey(repo), read.rules);
      }
      if (labeling.provisioned(read.repo, read.rules)) {
        return { ok: true, rules: read.rules };
      }
      // A fresh read provisions again, even when an earlier read of these types already tried.
      return labeling.provisionAgain(client, repo, read.repo, read.rules, labels);
    },

    rulesRefused(repo) {
      return withoutRules.has(repoKey(repo));
    },

    needsLabelProvisioning(repo) {
      return labeling.needsProvisioning(repo);
    },

    registerRead(repo, source, includeLabels = false) {
      const client = forgeProvider(repo.forge, repo.host);
      startRulesRead(client, repo, source);
      if (includeLabels) labeling.prefetchFrom(client, repo, source);
    },

    refresh() {
      generation += 1;
      rulesCache.clear();
      withoutRules.clear();
      // A read started before the refresh may predate a change on the forge: later reads start anew.
      reading.clear();
      labeling.refresh();
    },
  };
}

function normalizeHost(host: string): string {
  return host.trim().toLowerCase();
}
