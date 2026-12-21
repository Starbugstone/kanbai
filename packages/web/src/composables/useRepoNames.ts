import type { InferResponseType } from 'hono/client';
import type { ApiClient } from '../api.js';
import { repoHostPath, repoKey } from '../components/repositories/repositories.js';
import { createClientCache } from './useApi.js';

type RepoNamesBody = InferResponseType<ApiClient['api']['repos']['names']['$get'], 200>;

/** A repository as the screens name it: its host and path. */
export interface NamedRepo {
  readonly host: string;
  readonly path: string;
}

const useNamesMap = createClientCache<ReadonlyMap<string, string>, RepoNamesBody>(
  () => new Map(),
  (client) => client.api.repos.names.$get(),
  (body) => new Map(body.names.map((entry) => [repoKey(entry), entry.name])),
);

/**
 * The display names of the repositories (set on the Repositories screen), read once from
 * `GET /api/repos/names` and shared by every screen. `repoLabel` gives the name, else
 * `host/path`; `refLabel` names a task (`Billing #12`, else `acme/api#12`).
 */
export function useRepoNames() {
  const names = useNamesMap();

  /** The display name of a repository, null when it has none. */
  const nameOf = (repo: NamedRepo): string | null => names.value.get(repoKey(repo)) ?? null;

  return {
    nameOf,
    /** Display name, else `host/path`. */
    repoLabel: (repo: NamedRepo): string => nameOf(repo) ?? repoHostPath(repo),
    /** A task: `Billing #12` with a display name, else `acme/api#12`. */
    refLabel: (ref: { repo: NamedRepo; number: number }): string => {
      const name = nameOf(ref.repo);
      return name === null
        ? `${ref.repo.path}#${String(ref.number)}`
        : `${name} #${String(ref.number)}`;
    },
    /** Saves a name changed on the Repositories screen, so that every screen shows it. */
    setName: (repo: NamedRepo, name: string | null): void => {
      const next = new Map(names.value);
      if (name === null) next.delete(repoKey(repo));
      else next.set(repoKey(repo), name);
      names.value = next;
    },
  };
}
