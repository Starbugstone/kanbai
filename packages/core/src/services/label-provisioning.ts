import type { RepoRules } from '../config/repo-rules.js';
import type { RepoRef } from '../domain/types.js';
import type { ForgeClient, ForgeLabel } from '../forge/forge-client.js';
import { errorMessage, ignoreRejection, repoKey } from './common.js';
import { provisionLabels as provisionRepoLabels, type ProvisionLabelsResult } from './labels.js';

/**
 * Creates the KanbAI labels in a repository that was just followed, or whose rules changed
 * (label provisioning). Must be idempotent: following a repository again runs it again.
 */
export type LabelProvisioner = (
  client: ForgeClient,
  repo: RepoRef,
  rules: RepoRules,
  /** The labels of the repository, when they are already being read. */
  labels?: Promise<readonly ForgeLabel[]>,
) => Promise<ProvisionLabelsResult>;

/** The label provisioning of `@kanbai/core`, `provisionLabels`. */
export const defaultLabelProvisioner: LabelProvisioner = (client, repo, rules, labels) =>
  provisionRepoLabels(client, repo.path, rules, labels);

/** Labels read ahead of provisioning, and how many provisionings had started when they were. */
export interface LabelsRead {
  readonly labels: Promise<readonly ForgeLabel[]>;
  readonly afterRuns: number;
}

/** Valid rules, with what reading them did about labels. */
export interface ProvisionedRules {
  readonly ok: true;
  readonly rules: RepoRules;
  /**
   * Present when reading the rules ran label provisioning: the first read of a repository
   * by this service, or a read after `refresh()` that found other types.
   */
  readonly labels?: ProvisionLabelsResult;
  /** Present when that label provisioning failed: the error message, to show as a warning. */
  readonly labelProvisioningError?: string;
}

/**
 * When the repository service runs label provisioning: once per rule types, shared by concurrent
 * reads, with the labels read ahead when they are worth it.
 */
export interface LabelProvisioning {
  /**
   * Whether the labels of `repo` are worth reading ahead of its provisioning: they were never
   * provisioned, are not being provisioned, and its last rules read did not find its rules
   * invalid or missing.
   */
  needsProvisioning(repo: RepoRef): boolean;
  /**
   * The labels of `repo` when they need provisioning (`needsProvisioning`), read at the same time
   * as its rules so that provisioning does not wait for them after the rules. Undefined otherwise.
   */
  prefetch(client: ForgeClient, repo: RepoRef): LabelsRead | undefined;
  /**
   * Takes the labels of a read made elsewhere (a bundle) as read ahead, when they need
   * provisioning and none are: from the forge when that read fails or has none.
   */
  prefetchFrom(
    client: ForgeClient,
    repo: RepoRef,
    source: Promise<{ readonly labels?: readonly ForgeLabel[] } | null>,
  ): void;
  /** The labels read ahead for `repo`, which no later call gets. */
  takePrefetched(repo: RepoRef): LabelsRead | undefined;
  dropPrefetched(repo: RepoRef): void;
  /** Runs label provisioning, or joins the one running for the same types. */
  provision(
    client: ForgeClient,
    repo: RepoRef,
    rules: RepoRules,
    prefetched?: LabelsRead,
  ): Promise<ProvisionLabelsResult>;
  /** Provisions the labels of cached rules once since the last `refresh()`. */
  provisionOnce(
    client: ForgeClient,
    repo: RepoRef,
    rules: RepoRules,
    prefetched?: LabelsRead,
  ): Promise<ProvisionedRules>;
  /** Whether the labels of `repo` were last provisioned for these rules' types. */
  provisioned(repo: RepoRef, rules: RepoRules): boolean;
  /**
   * Provisions the labels of rules read again from the forge, even when an earlier read of these
   * types already tried. `requested` is the repository as it was asked for.
   */
  provisionAgain(
    client: ForgeClient,
    requested: RepoRef,
    repo: RepoRef,
    rules: RepoRules,
    prefetched?: LabelsRead,
  ): Promise<ProvisionedRules>;
  /** Forgets that `repo` was provisioned (it is no longer followed). */
  forget(repo: RepoRef): void;
  /** Forgets the tries and the labels read ahead; what was provisioned is kept. */
  refresh(): void;
}

/**
 * `withoutRules` holds the keys of the repositories whose last rules read was refused or failed:
 * their labels are not read ahead.
 */
export function createLabelProvisioning(
  provisionLabels: LabelProvisioner,
  withoutRules: ReadonlySet<string>,
): LabelProvisioning {
  // Type keys labels were last provisioned for, by repository. Kept across `refresh()`.
  const provisionedTypes = new Map<string, string>();
  // Provisioning running for a repository. Concurrent calls share it instead of racing to create
  // the same labels; a call for other types waits for it, then runs.
  const running = new Map<string, { types: string; result: Promise<ProvisionLabelsResult> }>();
  // Labels read at the same time as the rules of a repository not provisioned yet, by repository:
  // concurrent `getRules` calls share one read.
  const labelReads = new Map<string, LabelsRead>();
  // Provisionings started, by repository: labels read before the last one may miss what it created.
  const provisionRuns = new Map<string, number>();
  // Rule types whose label provisioning `getRules` already ran since the last `refresh()`, failed
  // or not, by repository as it was asked for: cached rules read by `list` are provisioned once.
  const provisionTried = new Map<string, string>();

  const needsProvisioning = (key: string): boolean =>
    !provisionedTypes.has(key) && !running.has(key) && !withoutRules.has(key);

  const provision = (
    client: ForgeClient,
    repo: RepoRef,
    rules: RepoRules,
    prefetched?: LabelsRead,
  ): Promise<ProvisionLabelsResult> => {
    const key = repoKey(repo);
    const types = typesKey(rules);
    const current = running.get(key);
    if (current?.types === types) {
      return current.result;
    }
    const previous = current?.result.catch(() => undefined) ?? Promise.resolve(undefined);
    const result = previous
      .then(() => {
        const runs = provisionRuns.get(key) ?? 0;
        provisionRuns.set(key, runs + 1);
        // Labels read before another provisioning started may miss what it created.
        return prefetched?.afterRuns === runs
          ? provisionLabels(client, repo, rules, prefetched.labels)
          : provisionLabels(client, repo, rules);
      })
      .then((provisioned) => {
        provisionedTypes.set(key, types);
        return provisioned;
      })
      .finally(() => {
        if (running.get(key)?.result === result) {
          running.delete(key);
        }
      });
    running.set(key, { types, result });
    return result;
  };

  const withProvisionedLabels = async (
    client: ForgeClient,
    repo: RepoRef,
    rules: RepoRules,
    prefetched?: LabelsRead,
  ): Promise<ProvisionedRules> => {
    try {
      const provisioned = await provision(client, repo, rules, prefetched);
      return { ok: true, rules, labels: provisioned };
    } catch (error) {
      // The rules are valid: a failed label write must not keep every command from reading
      // them. Provisioning runs again on the first read after the next `refresh()`.
      return { ok: true, rules, labelProvisioningError: errorMessage(error) };
    }
  };

  return {
    needsProvisioning: (repo) => needsProvisioning(repoKey(repo)),

    prefetch(client, repo) {
      const key = repoKey(repo);
      if (!needsProvisioning(key)) return undefined;
      let read = labelReads.get(key);
      if (read === undefined) {
        read = { labels: client.listLabels(repo.path), afterRuns: provisionRuns.get(key) ?? 0 };
        // Unused when the rules cannot be read: its failure is then nobody's.
        ignoreRejection(read.labels);
        labelReads.set(key, read);
      }
      return read;
    },

    prefetchFrom(client, repo, source) {
      const key = repoKey(repo);
      if (!needsProvisioning(key) || labelReads.has(key)) return;
      const labels = source
        .catch(() => null)
        .then((found) => found?.labels ?? client.listLabels(repo.path));
      ignoreRejection(labels);
      labelReads.set(key, { labels, afterRuns: provisionRuns.get(key) ?? 0 });
    },

    takePrefetched(repo) {
      const key = repoKey(repo);
      const read = labelReads.get(key);
      labelReads.delete(key);
      return read;
    },

    dropPrefetched(repo) {
      labelReads.delete(repoKey(repo));
    },

    provision,

    // A read of the same rule types while that provisioning runs joins it (`provision` shares it)
    // and gets its result.
    provisionOnce(client, repo, rules, prefetched) {
      const key = repoKey(repo);
      const types = typesKey(rules);
      const joining = running.get(key)?.types === types;
      if (!joining && (provisionedTypes.get(key) === types || provisionTried.get(key) === types)) {
        return Promise.resolve({ ok: true, rules });
      }
      provisionTried.set(key, types);
      return withProvisionedLabels(client, repo, rules, prefetched);
    },

    provisioned: (repo, rules) => provisionedTypes.get(repoKey(repo)) === typesKey(rules),

    provisionAgain(client, requested, repo, rules, prefetched) {
      provisionTried.set(repoKey(requested), typesKey(rules));
      return withProvisionedLabels(client, repo, rules, prefetched);
    },

    forget(repo) {
      provisionedTypes.delete(repoKey(repo));
    },

    refresh() {
      provisionTried.clear();
      labelReads.clear();
    },
  };
}

/** What label provisioning depends on: the type keys and the team keys. */
function typesKey(rules: RepoRules): string {
  return `${Object.keys(rules.types).sort().join(',')}|${[...(rules.teams ?? [])].sort().join(',')}`;
}
