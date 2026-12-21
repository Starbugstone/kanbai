import type { InferResponseType } from 'hono/client';
import type { ApiClient } from '../api.js';
import { createClientCache } from './useApi.js';

type TeamBody = InferResponseType<ApiClient['api']['team']['$get'], 200>;

/** Undefined until `GET /api/team` answered. */
const useTeamValue = createClientCache<string | null | undefined, TeamBody>(
  () => undefined,
  (client) => client.api.team.$get(),
  (body) => body.team,
);

/**
 * The team of the user (set on the Repositories screen), read once from `GET /api/team` and
 * shared by every screen. In a repository shared by several teams, the backlog and the sprints
 * show the tasks of that team, and new tasks get its label.
 */
export function useTeam() {
  const team = useTeamValue();
  return {
    /** The team key, null without team, undefined while unknown. */
    team,
    /** Saves a team changed on the Repositories screen, so that every screen uses it. */
    setTeam: (next: string | null): void => {
      team.value = next;
    },
  };
}
