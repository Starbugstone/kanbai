import { shallowRef, type ShallowRef } from 'vue';
import type { ApiClient } from '../api.js';
import { repoHostPath, repoKey } from '../components/repositories/repositories.js';
import { useApi } from './useApi.js';

/** A repository as the screens name it: its host and path. */
export interface NamedRepo {
  readonly host: string;
  readonly path: string;
}

interface NamesState {
  readonly names: ShallowRef<ReadonlyMap<string, string>>;
  loaded: boolean;
}

/** One state per API client: the app has one; each test has its own, so tests stay apart. */
const states = new WeakMap<ApiClient, NamesState>();

function stateOf(api: ApiClient): NamesState {
  let state = states.get(api);
  if (state === undefined) {
    state = { names: shallowRef(new Map()), loaded: false };
    states.set(api, state);
  }
  return state;
}

/**
 * The display names of the repositories (set on the Repositories screen), read once from
 * `GET /api/repos/names` and shared by every screen. `repoLabel` gives the name, else
 * `host/path`; `refLabel` names a task (`Billing #12`, else `acme/api#12`).
 */
export function useRepoNames() {
  const { api, call } = useApi();
  const state = stateOf(api);
  if (!state.loaded) {
    state.loaded = true;
    void call((client) => client.api.repos.names.$get()).then((body) => {
      if (body === undefined) {
        state.loaded = false;
        return;
      }
      state.names.value = new Map(body.names.map((entry) => [repoKey(entry), entry.name]));
    });
  }

  /** The display name of a repository, null when it has none. */
  const nameOf = (repo: NamedRepo): string | null => state.names.value.get(repoKey(repo)) ?? null;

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
      const next = new Map(state.names.value);
      if (name === null) next.delete(repoKey(repo));
      else next.set(repoKey(repo), name);
      state.names.value = next;
    },
  };
}
