import { readFileSync } from 'node:fs';
import { createGitLabClient } from '../src/gitlab/client.js';
import { fixtureFetch, instantSleep, interactionsOf, type Interaction } from './fixture-fetch.js';

/** API base of the self-managed host the GitLab fixtures were recorded on. */
export const GITLAB_BASE_URL = 'https://gitlab.example.com/api/v4';

/** The recorded GitLab responses for the forge contract world. */
export const gitlabWorld: readonly Interaction[] = interactionsOf(
  JSON.parse(
    readFileSync(new URL('./fixtures/gitlab/contract-world.json', import.meta.url), 'utf8'),
  ),
);

export const GITLAB_TEST_TOKEN = 'glpat-test-token-never-in-messages';

/**
 * A gitlab.example.com client served by `interactions`, followed by the contract world unless
 * `world` is false. The host has no native status unless `nativeStatuses`: the recorded
 * interactions do not answer the question of their support. Returns the requests it sent too,
 * and the waits between retries, which take no time.
 */
export function gitlabClientWith(
  interactions: readonly Interaction[] = [],
  { world = true, nativeStatuses = false }: { world?: boolean; nativeStatuses?: boolean } = {},
) {
  const mock = fixtureFetch([...interactions, ...(world ? gitlabWorld : [])], GITLAB_BASE_URL);
  const waits: number[] = [];
  const client = createGitLabClient({
    host: 'gitlab.example.com',
    token: () => Promise.resolve(GITLAB_TEST_TOKEN),
    fetch: mock.fetch,
    retry: { sleep: instantSleep(waits) },
    nativeStatuses,
  });
  return { client, requests: mock.requests, waits };
}

/** The recorded response body of a contract world GET, to reuse in other interactions. */
export function gitlabWorldBody(path: string): Record<string, unknown> {
  const interaction = gitlabWorld.find(
    (candidate) => candidate.request.method === 'GET' && candidate.request.path === path,
  );
  if (!interaction) throw new Error(`No recorded GET ${path} in the GitLab contract world.`);
  return { ...(interaction.response.body as Record<string, unknown>) };
}
