/*
 * node scripts/publish-release.js <tag> <kanbai.tgz> <commit>: the publish job of the release
 * workflow, with GH_TOKEN and GH_REPO set. It installs nothing and imports only Node and
 * packages/cli/src/version.ts, so the write token reaches no dependency.
 *
 * KANBAI_GH: a JavaScript file run instead of `gh` (the tests pass a fake one).
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { promisify } from 'node:util';
import {
  compareVersions,
  parseReleaseVersion,
  RELEASE_PACKAGE,
  tagRefusal,
  tarballVersion,
} from '../packages/cli/src/version.ts';

const run = promisify(execFile);

async function gh(args) {
  const [file, prefix] =
    process.env.KANBAI_GH === undefined ? ['gh', []] : [process.execPath, [process.env.KANBAI_GH]];
  const { stdout } = await run(file, [...prefix, ...args], { maxBuffer: 64 * 1024 * 1024 });
  return stdout.trim();
}

async function ghJson(args, valid) {
  const text = await gh(args);
  const value = JSON.parse(text);
  if (!valid(value)) throw new Error(`Unexpected answer to gh ${args.join(' ')}: ${text}`);
  return value;
}

const isObject = (value) => typeof value === 'object' && value !== null;
const isRef = (value) =>
  isObject(value) &&
  isObject(value.object) &&
  typeof value.object.type === 'string' &&
  typeof value.object.sha === 'string';
const isListed = (value) =>
  isObject(value) &&
  typeof value.id === 'number' &&
  typeof value.tag_name === 'string' &&
  typeof value.draft === 'boolean' &&
  typeof value.prerelease === 'boolean';
const isRelease = (value) =>
  isListed(value) &&
  typeof value.immutable === 'boolean' &&
  Array.isArray(value.assets) &&
  value.assets.every(
    (asset) =>
      isObject(asset) &&
      typeof asset.name === 'string' &&
      typeof asset.state === 'string' &&
      (asset.digest === null || typeof asset.digest === 'string'),
  );

/** The commit a tag points to, through annotated tags (which may point to other tags). */
async function tagCommit(tag) {
  let { object } = await ghJson(['api', `repos/{owner}/{repo}/git/ref/tags/${tag}`], isRef);
  const seen = new Set();
  while (object.type === 'tag') {
    if (seen.has(object.sha)) throw new Error(`The tag ${tag} leads to a loop of tags.`);
    seen.add(object.sha);
    ({ object } = await ghJson(['api', `repos/{owner}/{repo}/git/tags/${object.sha}`], isRef));
  }
  if (object.type !== 'commit') throw new Error(`The tag ${tag} does not lead to a commit.`);
  return object.sha;
}

async function checkTag(tag, commit) {
  const pointed = await tagCommit(tag);
  if (pointed !== commit) {
    throw new Error(`The tag ${tag} now points to ${pointed}, not to the tested ${commit}.`);
  }
}

/** The release of `tag`, drafts included, looked up through every page of the list. */
async function findRelease(tag) {
  const pages = await ghJson(
    ['api', '--paginate', '--slurp', 'repos/{owner}/{repo}/releases'],
    (value) => Array.isArray(value) && value.every((page) => Array.isArray(page)),
  );
  const releases = pages.flat();
  for (const release of releases) {
    if (!isListed(release)) {
      throw new Error(`Unexpected release in the list: ${JSON.stringify(release)}`);
    }
  }
  return { releases, release: releases.find((release) => release.tag_name === tag) };
}

/** One release, with its files and their digests (`sha256:…`). */
function getRelease(id) {
  return ghJson(['api', `repos/{owner}/{repo}/releases/${String(id)}`], isRelease);
}

/** The release `id` and whether its file `name` is fully uploaded with `digest`. */
async function readPackageState(id, name, digest) {
  const release = await getRelease(id);
  const asset = release.assets.find((entry) => entry.name === name);
  return { release, asset, held: asset?.state === 'uploaded' && asset.digest === digest };
}

/** Whether `version` is newer than every other public stable release of `releases`. */
function isNewest(version, tag, releases) {
  return releases.every((release) => {
    const other = parseReleaseVersion(release.tag_name);
    if (release.draft || release.prerelease || other === null || release.tag_name === tag) {
      return true;
    }
    return compareVersions(version, other) > 0;
  });
}

/** Publishes `file` as the release of `tag`. Returns 'latest', 'published' or 'already'. */
async function publish(tag, file, commit) {
  const name = basename(file);
  if (name !== RELEASE_PACKAGE) {
    throw new Error(`The package to publish must be named ${RELEASE_PACKAGE}, not ${name}.`);
  }
  const bytes = await readFile(file);
  const packaged = tarballVersion(bytes);
  if (packaged === null) throw new Error(`${file} is not a kanbai package.`);
  const refusal = tagRefusal(tag, packaged);
  if (refusal !== null) throw new Error(`${file}: ${refusal}`);
  const version = parseReleaseVersion(packaged);
  if (version === null) throw new Error(`${file}: ${packaged} is not x.y.z.`);
  const digest = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
  await checkTag(tag, commit);

  const { release: listed } = await findRelease(tag);
  if (listed !== undefined && !listed.draft) {
    // A re-run after GitHub published it but failed to answer: done if it holds this package.
    const { release: published, held } = await readPackageState(listed.id, name, digest);
    if (held && !published.prerelease) return 'already';
    if (held) {
      throw new Error(
        `${tag} is published with this ${name}, but as a pre-release. Clear "Set as a pre-release" on that release on GitHub, then re-run this job: it checks the file and stops.`,
      );
    }
    throw new Error(
      published.immutable
        ? `${tag} is already published, without this ${name}, and its release is immutable: publish the fix as a new version.`
        : `${tag} is already published, without this ${name}. Attach the ${name} of this run (its "release" artifact) to that release on GitHub, then re-run this job: it checks the file and stops.`,
    );
  }

  // A draft is never the latest release: it goes public only once its package is checked.
  if (listed === undefined) {
    await gh([
      'release',
      'create',
      tag,
      file,
      '--draft',
      '--verify-tag',
      '--title',
      tag,
      '--generate-notes',
    ]);
  } else {
    // A re-run on the draft of an earlier run: it gets the file this run tested, whatever the
    // draft holds (a failed upload, the package of a commit the tag pointed to before).
    await gh(['release', 'upload', tag, file, '--clobber']);
  }

  // Checked again just before going public, after the upload: the tag may have moved, the file
  // may have been replaced, another version may have been published meanwhile.
  await checkTag(tag, commit);
  const { releases, release: draft } = await findRelease(tag);
  if (draft === undefined) throw new Error(`The draft of ${tag} is missing.`);
  const { asset, held } = await readPackageState(draft.id, name, digest);
  if (!held) {
    throw new Error(
      `${name} in the draft of ${tag} is not the tested file (state: ${asset?.state ?? 'missing'}, digest: ${asset?.digest ?? 'none'}): ${tag} stays a draft.`,
    );
  }
  // An older version published late does not take "Latest" from a newer one.
  const newest = isNewest(version, tag, releases);
  await gh([
    'release',
    'edit',
    tag,
    '--draft=false',
    '--prerelease=false',
    newest ? '--latest' : '--latest=false',
  ]);
  return newest ? 'latest' : 'published';
}

const DONE = {
  latest: 'is published, as the latest release.',
  published: 'is published.',
  already: 'was already published with this package.',
};

const [tag, file, commit] = process.argv.slice(2);
if (tag === undefined || file === undefined || commit === undefined) {
  console.error('Usage: node scripts/publish-release.js <tag> <kanbai.tgz> <commit>');
  process.exitCode = 2;
} else {
  try {
    console.log(`${tag} ${DONE[await publish(tag, file, commit)]}`);
  } catch (error) {
    console.error(error.stderr?.trim() || error.message);
    process.exitCode = 1;
  }
}
