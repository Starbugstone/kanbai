import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';
import { parse } from 'yaml';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseReleaseVersion, readVersion, RELEASE_PACKAGE } from './version.js';

const run = promisify(execFile);
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SCRIPT = join(ROOT, 'scripts', 'publish-release.js');

/**
 * The `gh` commands scripts/publish-release.js runs, on a repository kept in FAKE_GH_STATE. Like
 * GitHub, it answers releases in the REST shape (the list 30 a page, one release with its files
 * and their sha256 digests), and refuses an upload over a file of the same name without
 * `--clobber`. Any other request fails.
 */
const FAKE_GH = String.raw`
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
const path = process.env.FAKE_GH_STATE;
const state = JSON.parse(readFileSync(path, 'utf8'));
const args = process.argv.slice(2);
state.calls.push(args.join(' '));
const find = (tag) => state.releases.find((release) => release.tag === tag);
const attach = (release, file) => {
  const digest = 'sha256:' + createHash('sha256').update(readFileSync(file)).digest('hex');
  release.assets = release.assets.filter((asset) => asset.name !== basename(file));
  release.assets.push({
    name: basename(file),
    state: state.upload ?? 'uploaded',
    digest: state.uploadDigest ?? digest,
  });
  if (state.moveTagOnUpload) state.tags[release.tag] = { type: 'commit', sha: 'moved' };
};
const fail = (message) => {
  writeFileSync(path, JSON.stringify(state));
  console.error(message);
  process.exit(1);
};
const listed = (release, id) => ({
  id,
  tag_name: release.tag,
  draft: release.draft,
  prerelease: release.prerelease ?? false,
});
const full = (release, id) => ({
  ...listed(release, id),
  immutable: state.immutable ?? false,
  assets: release.assets.map(({ name, state, digest }) => ({ name, state, digest: digest ?? null })),
});
const [group, action, target, file] = args;
const endpoint = args[args.length - 1];
let out;
if (group === 'api' && endpoint === 'repos/{owner}/{repo}/releases') {
  const pages = [];
  for (let start = 0; start < state.releases.length; start += 30) {
    pages.push(state.releases.slice(start, start + 30).map((release, i) => listed(release, start + i)));
  }
  // --paginate --slurp: every page, in one array; otherwise the first page only.
  const all = args.includes('--paginate') && args.includes('--slurp');
  out = JSON.stringify(all ? pages : (pages[0] ?? []));
} else if (group === 'api' && /^repos\/\{owner\}\/\{repo\}\/releases\/\d+$/.test(endpoint)) {
  const id = Number(endpoint.split('/').pop());
  const release = state.releases[id];
  if (release === undefined) fail('HTTP 404: Not Found');
  out = JSON.stringify(full(release, id));
} else if (group === 'api') {
  const ref = /^repos\/\{owner\}\/\{repo\}\/git\/ref\/tags\/(.+)$/.exec(endpoint);
  const tag = /^repos\/\{owner\}\/\{repo\}\/git\/tags\/(.+)$/.exec(endpoint);
  if (ref && state.tags[ref[1]]) out = JSON.stringify({ object: state.tags[ref[1]] });
  else if (tag && state.objects[tag[1]]) out = JSON.stringify({ object: state.objects[tag[1]] });
  else fail('HTTP 404: Not Found');
} else if (action === 'create') {
  const release = { tag: target, draft: args.includes('--draft'), assets: [] };
  state.releases.push(release);
  attach(release, file);
} else if (action === 'upload') {
  const release = find(target);
  if (!args.includes('--clobber') && release.assets.some((asset) => asset.name === basename(file))) {
    fail('asset under the same name already exists');
  }
  attach(release, file);
} else if (action === 'edit') {
  const release = find(target);
  if (args.includes('--draft=false')) release.draft = false;
  if (args.includes('--prerelease=false')) release.prerelease = false;
  release.latest = args.includes('--latest');
} else {
  fail('fake gh: unexpected ' + args.join(' '));
}
writeFileSync(path, JSON.stringify(state));
if (out !== undefined) console.log(out);
`;

interface Release {
  readonly tag: string;
  readonly draft: boolean | string;
  readonly prerelease?: boolean;
  readonly assets: readonly { readonly name: string; readonly state: string; digest?: string }[];
  readonly latest?: boolean;
}

interface Repository {
  readonly releases: readonly Release[];
  readonly tags?: Record<string, { readonly type: string; readonly sha: string }>;
  readonly objects?: Record<string, { readonly type: string; readonly sha: string }>;
  readonly upload?: string;
  /** The digest GitHub reports for an uploaded file, when it is not the file's own. */
  readonly uploadDigest?: string;
  readonly moveTagOnUpload?: boolean;
  readonly immutable?: boolean;
}

/** One ustar entry: its 512-byte header, then its content padded to 512 bytes. */
function tarEntry(path: string, body: Buffer): Buffer {
  const header = Buffer.alloc(512);
  header.write(path, 0);
  header.write('0000644\0', 100);
  header.write(`${body.length.toString(8).padStart(11, '0')}\0`, 124);
  header.write('0', 156);
  header.write('ustar\0' + '00', 257);
  const padded = Buffer.alloc(Math.ceil(body.length / 512) * 512);
  body.copy(padded);
  return Buffer.concat([header, padded]);
}

/**
 * A gzipped tarball as `npm pack` makes it: other files (one over 512 bytes) come before
 * `package/package.json`, as in the real package, where it is the tenth entry.
 */
function tarball(manifest: object): Buffer {
  return gzipSync(
    Buffer.concat([
      tarEntry('package/LICENSE', Buffer.alloc(1300, 'MIT License. ')),
      tarEntry('package/dist/bin.js', Buffer.from('#!/usr/bin/env node\n')),
      tarEntry('package/package.json', Buffer.from(JSON.stringify(manifest))),
      Buffer.alloc(1024),
    ]),
  );
}

const UPLOADED = [{ name: 'kanbai.tgz', state: 'uploaded' }];
const published = (tag: string): Release => ({ tag, draft: false, assets: UPLOADED });
/** `git tag v1.0.0` on the tested commit. */
const LIGHTWEIGHT = { 'v1.0.0': { type: 'commit', sha: 'tested' } };

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'kanbai-publish-'));
  await writeFile(join(dir, 'fake-gh.mjs'), FAKE_GH);
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/**
 * Runs scripts/publish-release.js on `repository`, for `tag` and the commit `tested`, with the
 * kanbai package of that version (or `content`) as `file`.
 */
async function publish(
  repository: Repository,
  {
    tag = 'v1.0.0',
    file = 'kanbai.tgz',
    content,
  }: { tag?: string; file?: string; content?: Buffer } = {},
) {
  await writeFile(join(dir, file), content ?? tarball({ name: 'kanbai', version: tag.slice(1) }));
  const statePath = join(dir, 'state.json');
  await writeFile(
    statePath,
    JSON.stringify({ calls: [], tags: LIGHTWEIGHT, objects: {}, ...repository }),
  );
  const result = await run(process.execPath, [SCRIPT, tag, join(dir, file), 'tested'], {
    env: { ...process.env, KANBAI_GH: join(dir, 'fake-gh.mjs'), FAKE_GH_STATE: statePath },
  }).then(
    ({ stdout }) => ({ code: 0, output: stdout }),
    (error: { code: number; stderr: string }) => ({ code: error.code, output: error.stderr }),
  );
  const state = JSON.parse(await readFile(statePath, 'utf8')) as {
    calls: string[];
    releases: Release[];
  };
  const release = state.releases.find((entry) => entry.tag === tag);
  const writes = state.calls.filter((call) => /^release (create|upload|edit)/.test(call));
  return { ...result, release, writes };
}

describe('scripts/publish-release.js', () => {
  it('publishes a new version as a draft first, then as the latest release', async () => {
    const result = await publish({ releases: [published('v0.9.9'), published('v0.10.0')] });
    expect(result).toMatchObject({
      code: 0,
      output: 'v1.0.0 is published, as the latest release.\n',
    });
    expect(result.release).toMatchObject({ draft: false, prerelease: false, latest: true });
    expect(result.writes[0]).toMatch(/^release create v1\.0\.0 .*kanbai\.tgz --draft /);
  });

  it('compares the patch number when the major and minor ones are equal', async () => {
    const tags = { 'v1.0.1': { type: 'commit', sha: 'tested' } };
    const patch = await publish({ tags, releases: [published('v1.0.0')] }, { tag: 'v1.0.1' });
    expect(patch.release?.latest).toBe(true);
    const late = await publish({ releases: [published('v1.0.1')] });
    expect(late.release?.latest).toBe(false);
  });

  it('leaves "Latest" to a newer release, also past the first page of the list', async () => {
    const older = Array.from({ length: 40 }, (_, patch) => published(`v0.9.${String(patch)}`));
    const result = await publish({ releases: [...older, published('v2.0.0')] });
    expect(result).toMatchObject({ code: 0, output: 'v1.0.0 is published.\n' });
    expect(result.release?.latest).toBe(false);
  });

  it('ignores drafts and pre-releases of a higher version when choosing "Latest"', async () => {
    for (const higher of [
      { tag: 'v2.0.0', draft: true, assets: UPLOADED },
      { tag: 'v2.0.0', draft: false, prerelease: true, assets: UPLOADED },
    ]) {
      const result = await publish({ releases: [higher, published('v0.9.0')] });
      expect(result.release?.latest).toBe(true);
    }
  });

  it('follows annotated tags, also one that points to another tag, to the commit', async () => {
    const result = await publish({
      tags: { 'v1.0.0': { type: 'tag', sha: 'outer' } },
      objects: { outer: { type: 'tag', sha: 'inner' }, inner: { type: 'commit', sha: 'tested' } },
      releases: [],
    });
    expect(result.code).toBe(0);
    expect(result.release?.draft).toBe(false);
  });

  it('refuses a loop of annotated tags, and changes nothing', async () => {
    const result = await publish({
      tags: { 'v1.0.0': { type: 'tag', sha: 'outer' } },
      objects: { outer: { type: 'tag', sha: 'inner' }, inner: { type: 'tag', sha: 'outer' } },
      releases: [],
    });
    expect(result.code).toBe(1);
    expect(result.output).toContain('The tag v1.0.0 leads to a loop of tags.');
    expect(result.writes).toEqual([]);
  });

  it('puts the tested package in a draft left by an earlier run, then publishes it', async () => {
    for (const assets of [
      [{ name: 'kanbai.tgz', state: 'starter' }],
      [{ name: 'kanbai.tgz', state: 'uploaded', digest: 'sha256:of-another-commit' }],
    ]) {
      const draft = { tag: 'v1.0.0', draft: true, prerelease: true, assets };
      const result = await publish({ releases: [draft] });
      expect(result.code).toBe(0);
      expect(result.writes).toEqual([
        expect.stringMatching(/^release upload v1\.0\.0 .*kanbai\.tgz --clobber$/),
        'release edit v1.0.0 --draft=false --prerelease=false --latest',
      ]);
      expect(result.release).toMatchObject({ draft: false, prerelease: false });
      expect(result.release?.assets[0]?.digest).not.toBe('sha256:of-another-commit');
    }
  });

  it('refuses a file that is not the kanbai package of the tag, and changes nothing', async () => {
    for (const [content, refusal] of [
      [Buffer.from('{"name":"kanbai"}'), 'is not a kanbai package.'],
      [tarball({ name: 'other', version: '1.0.0' }), 'is not a kanbai package.'],
      [tarball({ name: 'kanbai', version: '0.9.0' }), 'The tag v1.0.0 is not v0.9.0'],
      [tarball({ name: 'kanbai', version: '1.0.0-beta.1' }), 'only stable versions are released'],
    ] as const) {
      const result = await publish({ releases: [] }, { content });
      expect(result.code).toBe(1);
      expect(result.output).toContain(refusal);
      expect(result.writes).toEqual([]);
    }
  });

  it('refuses a package under another name, and changes nothing', async () => {
    const result = await publish({ releases: [] }, { file: 'kanbai-1.0.0.tgz' });
    expect(result.code).toBe(1);
    expect(result.output).toContain('must be named kanbai.tgz, not kanbai-1.0.0.tgz');
    expect(result.writes).toEqual([]);
  });

  it('changes nothing in a release already public with this very package', async () => {
    const content = tarball({ name: 'kanbai', version: '1.0.0' });
    const { createHash } = await import('node:crypto');
    const digest = `sha256:${createHash('sha256').update(content).digest('hex')}`;
    const release = { tag: 'v1.0.0', draft: false, assets: [{ ...UPLOADED[0], digest }] };
    const result = await publish({ releases: [release as Release] }, { content });
    expect(result).toMatchObject({
      code: 0,
      output: 'v1.0.0 was already published with this package.\n',
      writes: [],
    });
  });

  it('refuses a public pre-release with this package, and says how to fix it', async () => {
    const content = tarball({ name: 'kanbai', version: '1.0.0' });
    const { createHash } = await import('node:crypto');
    const digest = `sha256:${createHash('sha256').update(content).digest('hex')}`;
    const assets = [{ ...UPLOADED[0], digest }];
    const release = { tag: 'v1.0.0', draft: false, prerelease: true, assets };
    const result = await publish({ releases: [release as Release] }, { content });
    expect(result.code).toBe(1);
    expect(result.output).toContain('but as a pre-release. Clear "Set as a pre-release"');
    expect(result.writes).toEqual([]);
  });

  it('refuses a public release without this package, and says how to fix it', async () => {
    const release = { tag: 'v1.0.0', draft: false, assets: [] };
    const editable = await publish({ releases: [release] });
    expect(editable.code).toBe(1);
    expect(editable.output).toContain('Attach the kanbai.tgz of this run');
    expect(editable.writes).toEqual([]);

    // Another kanbai.tgz (of another commit) is not this package either.
    const other = [{ name: 'kanbai.tgz', state: 'uploaded', digest: 'sha256:of-another-commit' }];
    const replaced = await publish({ releases: [{ tag: 'v1.0.0', draft: false, assets: other }] });
    expect(replaced.code).toBe(1);
    expect(replaced.output).toContain('already published, without this kanbai.tgz');
    expect(replaced.writes).toEqual([]);

    const immutable = await publish({ releases: [release], immutable: true });
    expect(immutable.code).toBe(1);
    expect(immutable.output).toContain(
      'its release is immutable: publish the fix as a new version',
    );
    expect(immutable.writes).toEqual([]);
  });

  it('refuses a tag moved since the tests, and changes nothing', async () => {
    const result = await publish({
      tags: { 'v1.0.0': { type: 'commit', sha: 'other' } },
      releases: [],
    });
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      'The tag v1.0.0 now points to other, not to the tested tested.',
    );
    expect(result.writes).toEqual([]);
  });

  it('keeps the draft when the tag moves during the upload', async () => {
    const result = await publish({ releases: [], moveTagOnUpload: true });
    expect(result.code).toBe(1);
    expect(result.output).toContain('The tag v1.0.0 now points to moved');
    expect(result.release?.draft).toBe(true);
    expect(result.writes.some((call) => call.startsWith('release edit'))).toBe(false);
  });

  it('keeps the draft when the package fails to upload', async () => {
    const result = await publish({ releases: [], upload: 'starter' });
    expect(result.code).toBe(1);
    expect(result.output).toContain('is not the tested file (state: starter');
    expect(result.release?.draft).toBe(true);
  });

  it('keeps the draft when the uploaded file is not the tested one', async () => {
    const result = await publish({ releases: [], uploadDigest: 'sha256:replaced' });
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      'is not the tested file (state: uploaded, digest: sha256:replaced): v1.0.0 stays a draft.',
    );
    expect(result.release?.draft).toBe(true);
    expect(result.writes.some((call) => call.startsWith('release edit'))).toBe(false);
  });

  it('refuses an answer of GitHub it cannot read, and changes nothing', async () => {
    const result = await publish({ releases: [{ tag: 'v1.0.0', draft: 'false', assets: [] }] });
    expect(result.code).toBe(1);
    expect(result.output).toContain('Unexpected release in the list');
    expect(result.writes).toEqual([]);
  });
});

describe('scripts/release-check.js', () => {
  const check = (tag: string) =>
    run(process.execPath, [join(ROOT, 'scripts', 'release-check.js'), 'check', tag]).then(
      ({ stdout }) => ({ code: 0, output: stdout }),
      (error: { code: number; stderr: string }) => ({ code: error.code, output: error.stderr }),
    );

  it('accepts the tag of a stable package version and refuses any other', async () => {
    const version = readVersion();
    if (parseReleaseVersion(version) !== null) {
      expect(await check(`v${version}`)).toEqual({
        code: 0,
        output: `v${version} can be released.\n`,
      });
      expect((await check(`v${version}.1`)).output).toContain(`is not v${version}`);
    } else {
      expect((await check(`v${version}`)).output).toContain('is not x.y.z');
    }
    expect((await check(`v${version}.1`)).code).toBe(1);
  });
});

describe('the release workflow', () => {
  interface Step {
    readonly uses?: string;
    readonly run?: string;
    readonly if?: string;
    readonly env?: Record<string, string>;
    readonly with?: Record<string, string>;
    readonly 'continue-on-error'?: unknown;
  }
  interface Workflow {
    readonly on: { readonly push?: { readonly tags?: string[]; readonly branches?: string[] } };
    readonly jobs: Record<
      string,
      { readonly steps: Step[]; readonly 'continue-on-error'?: unknown }
    >;
  }
  const workflow = async (file: string) =>
    parse(await readFile(join(ROOT, '.github', 'workflows', file), 'utf8')) as Workflow;
  const steps = async (file: string, job: string) => (await workflow(file)).jobs[job]?.steps ?? [];

  it('runs on the push of a v* tag only', async () => {
    const release = await workflow('release.yml');
    expect(release.on).toEqual({ push: { tags: ['v*'] } });
  });

  it('publishes the very kanbai.tgz pnpm smoke tested', async () => {
    const ci = await steps('ci.yml', 'ci');
    const smoke = ci.find((step) => step.run === 'pnpm smoke');
    // On every push, not only on tags: a pull request already runs the copy and its check.
    expect(smoke?.env).toEqual({ KANBAI_RELEASE_DIR: '${{ runner.temp }}/release' });
    expect(smoke?.if).toBeUndefined();
    const upload = ci.find((step) => step.uses?.startsWith('actions/upload-artifact@'));
    expect(upload?.with).toMatchObject({
      name: 'release',
      path: `\${{ runner.temp }}/release/${RELEASE_PACKAGE}`,
      'if-no-files-found': 'error',
    });

    const publishJob = await steps('release.yml', 'publish');
    const download = publishJob.find((step) => step.uses?.startsWith('actions/download-artifact@'));
    expect(download?.with).toMatchObject({ name: 'release', path: '${{ runner.temp }}/release' });
    const last = publishJob.at(-1);
    expect(last?.run).toBe(
      `node scripts/publish-release.js "$GITHUB_REF_NAME" "$RUNNER_TEMP/release/${RELEASE_PACKAGE}" "$GITHUB_SHA"`,
    );
    expect(Object.keys(last?.env ?? {})).toEqual(['GH_TOKEN', 'GH_REPO']);
  });

  it('stops a tag push on a refused tag, in every job, before installing anything', async () => {
    const ci = await workflow('ci.yml');
    expect(Object.keys(ci.jobs)).toEqual(['ci', 'e2e']);
    for (const job of Object.values(ci.jobs)) {
      const check = job.steps.findIndex((step) =>
        step.run?.startsWith('node scripts/release-check.js'),
      );
      const install = job.steps.findIndex((step) => step.run?.startsWith('pnpm install'));
      expect(check).toBeGreaterThan(-1);
      expect(check).toBeLessThan(install);
      // Its if and run, not its display name.
      expect(job.steps[check]).toMatchObject({
        if: "startsWith(github.ref, 'refs/tags/')",
        run: 'node scripts/release-check.js check "$GITHUB_REF_NAME"',
      });
      expect(job.steps[check]?.['continue-on-error']).toBeUndefined();
      // A failed check fails the job: nothing lets the next steps run anyway, but the upload of
      // the Playwright report, which only reads.
      expect(job['continue-on-error']).toBeUndefined();
      for (const step of job.steps.slice(check + 1)) {
        if (step.with?.name === 'playwright-report') continue;
        expect(step.if ?? '').not.toMatch(/always\(\)|failure\(\)/);
      }
    }
    const release = await workflow('release.yml');
    expect(release.jobs).toMatchObject({ publish: { needs: 'checks' } });
  });

  it('pins every action of the jobs that make and publish the package to a commit', async () => {
    for (const [file, job] of [
      ['ci.yml', 'ci'],
      ['release.yml', 'publish'],
    ] as const) {
      for (const { uses } of await steps(file, job)) {
        if (uses !== undefined) expect(uses).toMatch(/^[\w-]+\/[\w-]+@[0-9a-f]{40}$/);
      }
    }
  });
});
