import { describe, expect, it } from 'vitest';
import { compareVersions, parseReleaseVersion, tagRefusal } from './version.js';

describe('parseReleaseVersion', () => {
  it('reads x.y.z, with or without v, and nothing else', () => {
    expect(parseReleaseVersion('v1.2.3')).toEqual([1, 2, 3]);
    expect(parseReleaseVersion('1.2.3')).toEqual([1, 2, 3]);
    for (const text of ['1.2', '1.2.3-rc.1', 'v1.2.3.4', 'vv1.2.3', '0.9007199254740993.0']) {
      expect(parseReleaseVersion(text)).toBeNull();
    }
  });
});

describe('tagRefusal', () => {
  it('accepts v<version> of a stable version only', () => {
    expect(tagRefusal('v1.2.3', '1.2.3')).toBeNull();
    expect(tagRefusal('v1.2.4', '1.2.3')).toBe(
      'The tag v1.2.4 is not v1.2.3, the version of packages/cli/package.json.' +
        ' v* tags cannot be moved or deleted: release a version not tagged yet (set it in packages/cli/package.json, merge, then tag that commit).',
    );
    expect(tagRefusal('1.2.3', '1.2.3')).not.toBeNull();
    for (const version of ['1.2.3-beta.1', 'v1.2.3', '0.9007199254740993.0']) {
      expect(tagRefusal(`v${version}`, version)).toBe(
        `The package version ${version} is not x.y.z: only stable versions are released.`,
      );
    }
  });
});

describe('compareVersions', () => {
  it('compares the major, then the minor, then the patch number', () => {
    expect(compareVersions([1, 0, 1], [1, 0, 0])).toBeGreaterThan(0);
    expect(compareVersions([1, 2, 0], [1, 10, 0])).toBeLessThan(0);
    expect(compareVersions([2, 0, 0], [1, 9, 9])).toBeGreaterThan(0);
    expect(compareVersions([1, 2, 3], [1, 2, 3])).toBe(0);
  });
});
