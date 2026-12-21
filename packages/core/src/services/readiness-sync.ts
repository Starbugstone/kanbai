import type { RepoRules } from '../config/repo-rules.js';
import type { IssueSnapshot, RepoRef } from '../domain/types.js';
import type { ForgeClient } from '../forge/forge-client.js';
import { errorMessage, repoKey, type Limiter, type Read, type RepoWarning } from './common.js';
import { migrateInProgressLabel } from './native-status.js';
import { readReadiness, writeReadiness, type Readiness } from './readiness.js';

/**
 * Moves the issue from `status:in-progress` to its native status when the repository has them
 * (`migrateInProgressLabel`), then syncs its readiness (`readReadiness`, then `writeReadiness`).
 * When bringing the forge in line fails (read-only access, a forge error), the computed readiness
 * is kept and each failure becomes a warning of its own (`status-migration-failed`,
 * `readiness-sync-failed`), so that one issue does not hide its repository.
 *
 * A sync of the same snapshot already running is shared. A sync of another snapshot (the issue
 * changed in between, a write by KanbAI for one) is waited for, then the issue is read again and
 * synced from there (from the caller's snapshot when that read fails): readiness never comes from
 * an older snapshot than the caller's, and the `ready` label is written from the labels the
 * previous sync left.
 */
export type ReadinessSync = (
  client: ForgeClient,
  repo: RepoRef,
  ref: string,
  issue: IssueSnapshot,
  rules: RepoRules,
) => Promise<Read<Readiness>>;

/** The readiness sync of a task read service, whose forge reads and writes wait for `limit`. */
export function createReadinessSync(limit: Limiter): ReadinessSync {
  // Readiness syncs running, by issue: concurrent reads of the same snapshot of an issue share one
  // sync, so that they do not both write the `ready` label.
  const syncing = new Map<
    string,
    { readonly snapshot: string; readonly promise: Promise<Read<Readiness>> }
  >();

  return (client, repo, ref, issue, rules) => {
    const key = `${repoKey(repo)}#${String(issue.number)}`;
    const snapshot = snapshotKey(issue);
    const running = syncing.get(key);
    if (running?.snapshot === snapshot) return running.promise;
    const current = async (): Promise<IssueSnapshot> => {
      if (running === undefined) return issue;
      await running.promise.catch(() => undefined);
      // When the read fails, the caller's snapshot is still newer than the one the sync used.
      return limit(() => client.getIssue(repo.path, issue.number)).catch(() => issue);
    };
    const promise = current().then((latest) =>
      limit(() => syncSnapshot(client, repo, ref, latest, rules)),
    );
    const entry = {
      snapshot,
      promise: promise.finally(() => {
        if (syncing.get(key) === entry) syncing.delete(key);
      }),
    };
    syncing.set(key, entry);
    return entry.promise;
  };
}

async function syncSnapshot(
  client: ForgeClient,
  repo: RepoRef,
  ref: string,
  issue: IssueSnapshot,
  rules: RepoRules,
): Promise<Read<Readiness>> {
  const warnings: RepoWarning[] = [];
  try {
    await migrateInProgressLabel(client, repo.path, issue);
  } catch (error) {
    warnings.push({
      repo,
      code: 'status-migration-failed',
      message: `KanbAI could not move ${ref} from the status:in-progress label to an In progress status: ${errorMessage(error)}`,
    });
  }
  const readiness = readReadiness(issue, rules);
  try {
    await writeReadiness(client, repo.path, issue, readiness);
  } catch (error) {
    warnings.push({
      repo,
      code: 'readiness-sync-failed',
      message: `KanbAI could not bring the ready label of ${ref} in line: ${errorMessage(error)}`,
    });
  }
  return { value: readiness, warnings };
}

/** What readiness reads from a snapshot of an issue: two snapshots alike here sync alike. */
function snapshotKey(issue: IssueSnapshot): string {
  return JSON.stringify([
    issue.updatedAt,
    issue.state,
    [...issue.labels].sort(),
    issue.title,
    issue.body,
    issue.milestone,
    issue.status?.id ?? null,
  ]);
}
