import { readFileSync } from 'node:fs';
import { createGitHubClient } from '../src/github/client.js';
import { fixtureFetch, instantSleep, interactionsOf, type Interaction } from './fixture-fetch.js';

/** The recorded GitHub responses for the forge contract world. */
export const githubWorld: readonly Interaction[] = interactionsOf(
  JSON.parse(
    readFileSync(new URL('./fixtures/github/contract-world.json', import.meta.url), 'utf8'),
  ),
);

export const TEST_TOKEN = 'ghp_test-token-never-in-messages';

/**
 * A github.com client served by the contract world, with `extra` interactions tried first. Returns
 * the requests it sent too, and the waits between retries, which take no time.
 */
export function githubForgeWith(extra: readonly Interaction[] = []) {
  const mock = fixtureFetch([...extra, ...githubWorld]);
  const waits: number[] = [];
  const client = createGitHubClient({
    host: 'github.com',
    token: () => Promise.resolve(TEST_TOKEN),
    fetch: mock.fetch,
    retry: { sleep: instantSleep(waits) },
  });
  return { client, requests: mock.requests, waits };
}
