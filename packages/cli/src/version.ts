// Only Node imports and erasable types: the release scripts (scripts/release-check.js,
// scripts/publish-release.js, scripts/smoke.js) load this file with Node's type stripping, without
// a build.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

export type ReleaseVersion = readonly [number, number, number];

/** The one file each release attaches: the README's link and `kanbai serve` download it. */
export const RELEASE_PACKAGE = 'kanbai.tgz';

/** The version of the `kanbai` package, from its package.json (one level above src/ and dist/). */
export function readVersion(): string {
  const manifest: unknown = JSON.parse(
    readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
  );
  const version =
    typeof manifest === 'object' && manifest !== null && 'version' in manifest
      ? manifest.version
      : undefined;
  if (typeof version !== 'string') {
    throw new Error('The package.json of kanbai has no "version" string.');
  }
  return version;
}

/**
 * `1.2.3` or `v1.2.3`, each number exact in JavaScript. Anything else, a pre-release
 * (`0.2.0-beta.1`) included, is not compared by `kanbai serve`, and not released.
 */
export function parseReleaseVersion(text: string): ReleaseVersion | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(text.trim());
  if (match === null) return null;
  const version = [Number(match[1]), Number(match[2]), Number(match[3])] as const;
  return version.every((part) => Number.isSafeInteger(part)) ? version : null;
}

/**
 * The version in `package/package.json` of a package tarball (`npm pack`, `pnpm pack`), or null
 * when the file is not a gzipped tarball of the `kanbai` package.
 */
export function tarballVersion(tarball: Uint8Array): string | null {
  let tar: Buffer;
  try {
    tar = gunzipSync(tarball);
  } catch {
    return null;
  }
  // ustar: a 512-byte header (name 0-100, size in octal 124-136, name prefix 345-500), then the
  // content padded to 512 bytes.
  for (let offset = 0; offset + 512 <= tar.length;) {
    const header = tar.subarray(offset, offset + 512);
    const text = (start: number, end: number) =>
      header.subarray(start, end).toString('utf8').replace(/\0.*$/s, '');
    const name = text(0, 100);
    if (name === '') return null;
    const size = Number.parseInt(text(124, 136).trim() || '0', 8);
    if (!Number.isSafeInteger(size)) return null;
    if ([text(345, 500), name].filter(Boolean).join('/') === 'package/package.json') {
      try {
        const manifest: unknown = JSON.parse(
          tar.subarray(offset + 512, offset + 512 + size).toString('utf8'),
        );
        return typeof manifest === 'object' &&
          manifest !== null &&
          'name' in manifest &&
          manifest.name === 'kanbai' &&
          'version' in manifest &&
          typeof manifest.version === 'string'
          ? manifest.version
          : null;
      } catch {
        return null;
      }
    }
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return null;
}

/** Negative when `a` is older than `b`, 0 when equal, positive when newer. */
export function compareVersions(a: ReleaseVersion, b: ReleaseVersion): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

/** Why `tag` cannot publish the package `version`, or null when it can. */
export function tagRefusal(tag: string, version: string): string | null {
  const parsed = parseReleaseVersion(version);
  if (parsed === null || parsed.join('.') !== version) {
    return `The package version ${version} is not x.y.z: only stable versions are released.`;
  }
  if (tag !== `v${version}`) {
    return (
      `The tag ${tag} is not v${version}, the version of packages/cli/package.json.` +
      ' v* tags cannot be moved or deleted: release a version not tagged yet (set it in packages/cli/package.json, merge, then tag that commit).'
    );
  }
  return null;
}
