import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const SOURCE_DIRS = ['src', 'dev'];
const SOURCE_FILE = /\.(?:[cm]?[jt]sx?|vue|css)$/;
const NOT_SOURCE = /\.d\.[cm]?ts$|\.test\.[cm]?[jt]sx?$/;
const SKIPPED_DIRS = new Set(['node_modules', 'dist', 'coverage', 'test', 'testing']);

async function* walk(dir) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRS.has(entry.name)) yield* walk(path);
    } else if (SOURCE_FILE.test(entry.name) && !NOT_SOURCE.test(entry.name)) {
      yield path;
    }
  }
}

export async function findDuplicateSources(root) {
  const packagesDir = join(root, 'packages');
  const byContent = new Map();
  for (const entry of await readdir(packagesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    for (const dir of SOURCE_DIRS) {
      for await (const path of walk(join(packagesDir, entry.name, dir))) {
        const text = (await readFile(path, 'utf8')).replace(/\r\n/g, '\n');
        const hash = createHash('sha256').update(text).digest('hex');
        const files = byContent.get(hash) ?? [];
        files.push({ pkg: entry.name, path: relative(root, path).split(sep).join('/') });
        byContent.set(hash, files);
      }
    }
  }
  return [...byContent.values()]
    .filter((files) => new Set(files.map((file) => file.pkg)).size > 1)
    .map((files) => files.map((file) => file.path).sort())
    .sort((a, b) => a[0].localeCompare(b[0]));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const duplicates = await findDuplicateSources(root);
  for (const files of duplicates) {
    console.error(`Identical source files in several packages: ${files.join(', ')}`);
  }
  if (duplicates.length > 0) {
    console.error('Keep one copy in the package that owns it and import it from the others.');
    process.exitCode = 1;
  }
}
