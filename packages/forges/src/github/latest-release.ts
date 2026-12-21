import { z } from 'zod';
import type { FetchLike } from '../forge-http.js';
import { GITHUB_API_VERSION, GITHUB_REST_ACCEPT } from './http.js';

/** The latest release of a public github.com repository, as far as a caller needs it. */
export interface LatestRelease {
  readonly tag: string;
  /** The names of the files attached to it that can be downloaded. */
  readonly files: readonly string[];
}

export interface LatestReleaseOptions {
  readonly fetch: FetchLike;
  readonly timeoutMs: number;
  readonly userAgent: string;
  /** Aborts the request (the caller no longer needs it). */
  readonly signal?: AbortSignal;
}

const latestReleaseSchema = z.object({
  tag_name: z.string(),
  assets: z.array(z.object({ name: z.string(), state: z.string() })),
});

/**
 * `GET /repos/{repo}/releases/latest` on github.com, without a token: drafts and pre-releases
 * are never the latest release. Never throws: no network, a timeout, a redirect (never
 * followed), an HTTP error such as a rate limit or no release, or an unreadable answer all give
 * `null`.
 */
export async function fetchLatestRelease(
  repo: string,
  options: LatestReleaseOptions,
): Promise<LatestRelease | null> {
  try {
    const response = await options.fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
      headers: {
        Accept: GITHUB_REST_ACCEPT,
        'User-Agent': options.userAgent,
        'X-GitHub-Api-Version': GITHUB_API_VERSION,
      },
      redirect: 'error',
      signal: AbortSignal.any([
        AbortSignal.timeout(options.timeoutMs),
        ...(options.signal === undefined ? [] : [options.signal]),
      ]),
    });
    if (!response.ok) return null;
    const release = latestReleaseSchema.safeParse(await response.json());
    if (!release.success) return null;
    // An asset that failed to upload stays listed, in the state `starter`.
    const files = release.data.assets
      .filter(({ state }) => state === 'uploaded')
      .map(({ name }) => name);
    return { tag: release.data.tag_name, files };
  } catch {
    return null;
  }
}
