import { readFile, stat } from 'node:fs/promises';
import type { Stats } from 'node:fs';
import { basename, resolve } from 'node:path';
import { checkUpload, isBlank, refuse } from '@kanbai/core';
import { UsageError } from './errors.js';

/** The usage error of a file named by `option` that cannot be read. */
function unreadable(option: string, path: string, error: unknown): UsageError {
  const reason = error instanceof Error && 'code' in error ? String(error.code) : 'unreadable';
  return new UsageError('file-unreadable', `Cannot read ${option} ${path} (${reason}).`, {
    option,
    path,
  });
}

/** Reads a UTF-8 file named on the command line, relative to `cwd`. Unreadable: usage error. */
export async function readTextFile(path: string, cwd: string, option: string): Promise<string> {
  try {
    return await readFile(resolve(cwd, path), 'utf8');
  } catch (error) {
    throw unreadable(option, path, error);
  }
}

/**
 * A file named on the command line, read as bytes, relative to `cwd`. Unreadable (a folder
 * included): usage error. A regular file `checkUpload` refuses (empty, too large) is refused
 * before it is read, so a file larger than Node can read gets `file-too-large` too.
 */
export async function readUploadFile(
  path: string,
  cwd: string,
  option: string,
): Promise<{ name: string; content: Uint8Array }> {
  const absolute = resolve(cwd, path);
  const name = basename(path);
  let stats: Stats;
  try {
    stats = await stat(absolute);
  } catch (error) {
    throw unreadable(option, path, error);
  }
  // Only a regular file has a size before it is read: a pipe (`/dev/stdin`, `<(…)`) reports 0,
  // and the service checks what was read.
  const refused = stats.isFile() ? checkUpload(name, stats.size) : null;
  if (refused !== null) refuse(refused);
  try {
    return { name, content: new Uint8Array(await readFile(absolute)) };
  } catch (error) {
    throw unreadable(option, path, error);
  }
}

/** A Markdown checkbox item: `- [ ] text`, `* [x] text`, `1. [ ] text`. */
const CHECKBOX_LINE = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+\[[ xX]\](?:[ \t]|$)/;

/** A list marker in front of a plain line: `- `, `* `, `+ `, `1. `, `1) `. */
const LIST_MARKER = /^(?:[-*+]|\d+[.)])[ \t]+/;

/**
 * Criteria of a `--dod-file`. A file with Markdown checkbox items gives those items, as written
 * (a ticked `- [x]` stays ticked), and ignores its other lines (headings, notes). Any other file
 * gives one criterion per non-blank line, without its list marker (`- `, `1. `)
 * when it has one.
 */
export function parseDodFile(text: string): string[] {
  const lines = text.split(/\r?\n/);
  const checkboxes = lines.filter((line) => CHECKBOX_LINE.test(line));
  if (checkboxes.length > 0) {
    return checkboxes.map((line) => line.trim());
  }
  return lines
    .filter((line) => !isBlank(line))
    .map((line) => line.trim().replace(LIST_MARKER, ''))
    .filter((line) => !isBlank(line));
}
