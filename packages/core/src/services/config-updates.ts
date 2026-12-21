import { repoNameKey, type UserConfig, type UserConfigStore } from '../config/user-config.js';
import type { RepoRef } from '../domain/types.js';

/** What an `updateConfig` step returns: the configuration to write, if any, and its result. */
export interface ConfigUpdate<T> {
  readonly write?: UserConfig;
  readonly result: T;
}

// Configuration updates running, by store: every read-modify-write of a store waits for the
// previous one, so that concurrent updates of one process (two requests to the server) do not
// overwrite each other. Shared by every service built on the same store. Across processes (CLI
// commands, the local server), the store's `exclusive` serializes them.
const configUpdates = new WeakMap<UserConfigStore, Promise<unknown>>();

/**
 * Reads the configuration, applies `update` and writes what it returns, after every update of the
 * same store started before it has settled, inside the store's `exclusive` when it has one.
 */
export function updateConfig<T>(
  store: UserConfigStore,
  update: (current: UserConfig) => ConfigUpdate<T>,
): Promise<T> {
  const previous = configUpdates.get(store) ?? Promise.resolve();
  const next = previous
    .catch(() => undefined)
    .then(() => {
      const run = async (): Promise<T> => {
        const { write, result } = update(await store.read());
        if (write !== undefined) {
          await store.write(write);
        }
        return result;
      };
      return store.exclusive === undefined ? run() : store.exclusive(run);
    });
  configUpdates.set(store, next);
  void next
    .catch(() => undefined)
    .then(() => {
      if (configUpdates.get(store) === next) configUpdates.delete(store);
    });
  return next;
}

/** `names` without the display name of `repo`. */
export function withoutName(
  names: Readonly<Record<string, string>> | undefined,
  repo: RepoRef,
): Record<string, string> {
  const key = repoNameKey(repo);
  return Object.fromEntries(Object.entries(names ?? {}).filter(([candidate]) => candidate !== key));
}
