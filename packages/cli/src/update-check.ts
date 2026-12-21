import { fetchLatestRelease } from '@kanbai/forges';
import { compareVersions, parseReleaseVersion, RELEASE_PACKAGE } from './version.js';

const RELEASES_REPO = 'Rezouce/kanbai';
const UPDATE_CHECK_TIMEOUT_MS = 3000;
const RESTART = 'Then stop kanbai serve (Ctrl+C) and start it again.';

/**
 * The notice `kanbai serve` prints when the latest release of `kanbai` is newer than `current`,
 * or null (also when GitHub cannot tell, see `fetchLatestRelease`). The URLs are built from
 * `RELEASES_REPO` and the tag, never taken from the answer, so the install command always points
 * at this repository's own package.
 */
export async function updateNotice(
  current: string,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<string | null> {
  const running = parseReleaseVersion(current);
  if (running === null) return null;
  const release = await fetchLatestRelease(RELEASES_REPO, {
    fetch: fetchImpl,
    timeoutMs: UPDATE_CHECK_TIMEOUT_MS,
    userAgent: `kanbai/${current}`,
    ...(signal === undefined ? {} : { signal }),
  });
  if (release === null) return null;
  const latest = parseReleaseVersion(release.tag);
  if (latest === null || compareVersions(latest, running) <= 0) return null;

  const base = `https://github.com/${RELEASES_REPO}/releases`;
  const tag = release.tag.trim();
  const how = release.files.includes(RELEASE_PACKAGE)
    ? `Install it with: npm install --global ${base}/download/${encodeURIComponent(tag)}/${RELEASE_PACKAGE}`
    : [
        `Its package is not attached yet: see ${base}/tag/${encodeURIComponent(tag)}. To build that version from the sources, run:`,
        `  git clone https://github.com/${RELEASES_REPO}.git && cd kanbai`,
        // refs/tags/: the tag itself, even if a branch has the same name.
        `  git checkout refs/tags/${tag}`,
        'then, as its README says, enable Corepack and run the build commands that follow the clone.',
      ].join('\n');
  return `A new version of KanbAI is available: ${latest.join('.')} (you have ${current}).\n${how}\n${RESTART}\n`;
}
