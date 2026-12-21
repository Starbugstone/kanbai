/*
 * Text edits of the Markdown editor around a file upload: a placeholder goes in where the file
 * was dropped, and the Markdown of the stored file replaces it once the forge answers.
 */

/** The text, and where the cursor goes after the edit. */
export interface TextEdit {
  readonly text: string;
  readonly cursor: number;
}

/**
 * `[Uploading name…]()`, the brackets of the name escaped so that the link stays one link. When
 * `taken` says that placeholder is already used (another upload of a file with the same name, such
 * as two pasted `image.png`), a number is added, `[Uploading name (2)…]()`, until it is not: each
 * upload replaces its own placeholder, so files land where they were added.
 */
export function uploadPlaceholder(
  name: string,
  taken: (placeholder: string) => boolean = () => false,
): string {
  const escaped = name.replace(/[[\]\\]/g, '\\$&');
  let placeholder = `[Uploading ${escaped}…]()`;
  for (let number = 2; taken(placeholder); number += 1) {
    placeholder = `[Uploading ${escaped} (${number})…]()`;
  }
  return placeholder;
}

/**
 * `insert` written over the selection `start`–`end`, on a line of its own: a line break is added
 * before when the selection does not start a line, and after when it does not end one.
 */
export function insertOnOwnLine(
  text: string,
  start: number,
  end: number,
  insert: string,
): TextEdit {
  const before = text.slice(0, start);
  const after = text.slice(end);
  const lead = before === '' || before.endsWith('\n') ? '' : '\n';
  const trail = after.startsWith('\n') ? '' : '\n';
  const written = `${lead}${insert}${trail}`;
  return { text: `${before}${written}${after}`, cursor: before.length + written.length };
}

/**
 * `text` with the first `placeholder` replaced by `replacement` (removed with its line break when
 * `replacement` is empty). Unchanged when the user deleted the placeholder meanwhile.
 */
export function replacePlaceholder(text: string, placeholder: string, replacement: string): string {
  const index = text.indexOf(placeholder);
  if (index < 0) return text;
  let end = index + placeholder.length;
  if (replacement === '' && text[end] === '\n') end += 1;
  return `${text.slice(0, index)}${replacement}${text.slice(end)}`;
}

interface FileTransfer {
  readonly types: readonly string[];
  readonly files: Iterable<File>;
}

/** The files of a drop or a paste; none when it carries only text. */
export function transferredFiles(transfer: Pick<FileTransfer, 'files'> | null): File[] {
  return transfer === null ? [] : [...transfer.files];
}

/**
 * The files of a paste, none when it is text. Office apps and Numbers put the copied text on the
 * clipboard with a picture of it: plain text next to HTML or RTF means the user copied text, and
 * the textarea pastes it. A screenshot, "Copy image" in a browser or a file copied in the file
 * explorer has no such text, and its files are uploaded.
 */
export function pastedFiles(clipboard: FileTransfer | null): File[] {
  if (clipboard === null) return [];
  const types = [...clipboard.types];
  const copiedText =
    types.includes('text/plain') && (types.includes('text/html') || types.includes('text/rtf'));
  return copiedText ? [] : transferredFiles(clipboard);
}
