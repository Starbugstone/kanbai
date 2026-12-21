/** A Definition of Done criterion, as the content edit takes it. */
export interface DodCriterion {
  readonly text: string;
  readonly checked: boolean;
}

/** Whether two criteria lists have the exact same text and checked state in order. */
export function sameCriteria(a: readonly DodCriterion[], b: readonly DodCriterion[]): boolean {
  return (
    a.length === b.length &&
    a.every((item, index) => item.text === b[index]?.text && item.checked === b[index]?.checked)
  );
}

/** Whitespace and zero-width characters, the same rule as the core's `isBlank`. */
const BLANK = /^[\p{Z}\s\u200B-\u200D\u2060\uFEFF]*$/u;

/** True when `text` holds only Unicode whitespace or zero-width characters. */
export function isBlank(text: string): boolean {
  return BLANK.test(text);
}

/** A list item, with an optional task checkbox: `- [ ] text`, `* [x] text`, `1. text`. */
const LIST_LINE = /^[ \t]*(?:[-*+]|\d+[.)])(?:[ \t]+\[([ xX])\])?(?:[ \t]+(.*))?$/;

/** A top-level list item with a checkbox and some text: `- [ ] a`, `* [X] b`, `1. [x] c`. */
const CHECKBOX_LINE = /^(?:[-*+]|\d+[.)])[ \t]+\[[ xX]\][ \t]+\S/;

/**
 * True when every non-blank line of `markdown` is a top-level checkbox item, in any list syntax
 * the forges render. Such a section reads back into criteria with nothing left out.
 */
export function isChecklist(markdown: string): boolean {
  return markdown
    .split(/\r\n?|\n/)
    .filter((line) => !isBlank(line))
    .every((line) => CHECKBOX_LINE.test(line));
}

/**
 * The criteria as a Markdown task list, one `- [ ] text` or `- [x] text` line each; without
 * `checkboxes` (a new task: nothing to tick yet), a plain list of `- text` lines.
 */
export function formatDod(criteria: readonly DodCriterion[], checkboxes = true): string {
  return criteria
    .map((criterion) => (checkboxes ? toEntry(criterion) : `- ${criterion.text.trim()}`))
    .join('\n');
}

/**
 * Reads criteria back from Markdown: one criterion per line. A list marker and a checkbox are
 * taken off the text; a line without a checkbox is an unchecked criterion. Blank lines and items
 * are left out.
 */
export function parseDod(markdown: string): DodCriterion[] {
  return markdown
    .split(/\r\n?|\n/)
    .map((line) => {
      const match = LIST_LINE.exec(line);
      if (match === null) {
        return { text: line.trim(), checked: false };
      }
      return { text: (match[2] ?? '').trim(), checked: match[1] !== undefined && match[1] !== ' ' };
    })
    .filter((criterion) => !isBlank(criterion.text));
}

/**
 * Definition of Done of a new task, as `POST /api/tasks` takes it: blank criteria left out. Each
 * one is written as an unchecked checkbox, so a text that looks like a checkbox is kept as text.
 */
export function dodForCreation(criteria: readonly DodCriterion[]): string[] {
  return nonBlank(criteria).map((criterion) => toEntry({ text: criterion.text, checked: false }));
}

/**
 * Definition of Done of an edit, as `PATCH /api/tasks/…` takes it: blank criteria left out,
 * `- [x] text` for a checked criterion, so that its checked state is kept.
 */
export function dodForEdit(criteria: readonly DodCriterion[]): string[] {
  return nonBlank(criteria).map((criterion) => toEntry(criterion));
}

function nonBlank(criteria: readonly DodCriterion[]): DodCriterion[] {
  return criteria.filter((criterion) => !isBlank(criterion.text));
}

function toEntry(criterion: DodCriterion): string {
  const text = criterion.text.replace(/\s*[\r\n]+\s*/g, ' ').trim();
  return `- [${criterion.checked ? 'x' : ' '}] ${text}`;
}
