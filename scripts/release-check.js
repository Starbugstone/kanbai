/*
 * node scripts/release-check.js check <tag>: run by CI on a release tag, before `pnpm smoke`
 * makes the package the release attaches. Exits 1 when the tag cannot be released. It imports
 * packages/cli/src/version.ts, so it needs no build.
 */
import { readVersion, tagRefusal } from '../packages/cli/src/version.ts';

const [action, tag] = process.argv.slice(2);
if (action !== 'check' || tag === undefined) {
  console.error('Usage: node scripts/release-check.js check <tag>');
  process.exitCode = 2;
} else {
  const refusal = tagRefusal(tag, readVersion());
  if (refusal === null) {
    console.log(`${tag} can be released.`);
  } else {
    console.error(refusal);
    process.exitCode = 1;
  }
}
