/** First line of every body KanbAI writes. */
export const ISSUE_BODY_MARKER = '<!-- kanbai:task v1 -->';

export const DESCRIPTION_HEADING = '## Description';
export const DEFINITION_OF_DONE_HEADING = '## Definition of Done';

/** What `formatIssueBody` writes. */
export interface IssueBodyInput {
  /** Free Markdown, may be empty. */
  readonly description: string;
  /** One entry per criterion: plain text, or a line already written `- [ ] text` / `- [x] text`. */
  readonly definitionOfDone: readonly string[];
}

export interface Criterion {
  readonly text: string;
  readonly checked: boolean;
}

/** What `parseIssueBody` reads back from a body, whoever wrote it. */
export interface ParsedIssueBody {
  /**
   * Content of the `## Description` section, without surrounding blank lines. When the body has
   * no such section: the whole body but its Definition of Done section and the marker, other
   * `## ` sections included with their headings (an issue written on the forge with its own
   * `## Context`, `## Proposal`... keeps them all in its description).
   */
  readonly description: string;
  /** Content of the `## Definition of Done` section, without surrounding blank lines. Null when the section is absent. */
  readonly definitionOfDone: string | null;
  /** Checkbox items of the Definition of Done section, in order. */
  readonly criteria: readonly Criterion[];
  /** Whether the body contains the KanbAI marker comment. */
  readonly hasMarker: boolean;
}

export type IssueBodyErrorCode = 'dod-required';

export interface IssueBodyError {
  readonly code: IssueBodyErrorCode;
  /** English explanation, shown in the UI and the CLI. */
  readonly message: string;
}

/** Whitespace (category Z and the ASCII controls such as tab and newline) and zero-width characters. */
const BLANK = /^[\p{Z}\s\u200B-\u200D\u2060\uFEFF]*$/u;

/** True when `text` holds only Unicode whitespace or zero-width characters (U+200B, U+200C, U+200D, U+2060, U+FEFF). */
export function isBlank(text: string): boolean {
  return BLANK.test(text);
}

/** A list item with a task checkbox: `- [ ] text`, `* [x] text`, `1. [X] text`. */
const CHECKBOX_LINE = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+\[([ xX])\](?:[ \t]+(.*))?$/;
/** A level 2 ATX heading: up to 3 spaces of indentation, an optional closing sequence of `#`s. */
const HEADING_LINE = /^ {0,3}##[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;
/** CommonMark fences: a backtick fence's info string has no backtick, a closing fence has nothing after it. */
const OPENING_FENCE = /^( {0,3})(?:(`{3,})[^`]*|(~{3,}).*)$/;
const CLOSING_FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
const MARKER_PATTERN = /<!--[ \t]*kanbai:task[ \t]+v1[ \t]*-->/;

function parseCheckbox(line: string): Criterion | null {
  const match = CHECKBOX_LINE.exec(line);
  if (match === null) {
    return null;
  }
  return { checked: match[1] !== ' ', text: (match[2] ?? '').trim() };
}

/** Text of a criterion entry given to `formatIssueBody` or `validateNewTaskBody`, without its checkbox. */
function criterionText(entry: string): string {
  return parseCheckbox(entry)?.text ?? entry;
}

/** What a line of the body is: Markdown text, part of a fenced code block, or part of an HTML comment block. */
type LineKind = 'text' | 'code' | 'comment';

interface BlockScan {
  /** Kind of each line. Fence lines are `code`, the lines that open and close a comment are `comment`. */
  readonly kinds: readonly LineKind[];
  /**
   * Line that closes the block left open at the end, so that it does not hide what follows: the
   * fence with its indentation (a block inside a list item closes in that item), or `-->`. Null
   * when every block is closed.
   */
  readonly closingLine: string | null;
}

const LIST_ITEM_LINE = /^[ \t]*(?:[-*+]|\d+[.)])(?:[ \t]|$)/;
/** A CommonMark HTML block of type 2: starts with `<!--`, ends at the first line containing `-->`. */
const OPENING_COMMENT = /^( {0,3})<!--/;
const COMMENT_END = '-->';
const indentation = (line: string): number => /^ */.exec(line)?.[0].length ?? 0;

/** A code block or comment block being read. */
interface OpenBlock {
  readonly kind: 'code' | 'comment';
  /** The opening fence of a code block; `-->` for a comment. */
  readonly fence: string;
  readonly indent: string;
  /** Opened indented inside a list item: the block ends when a line leaves the item. */
  readonly inListItem: boolean;
}

/** Whether `line` closes `block`: a bare fence of the same character, at least as long, or `-->`. */
function closes(block: OpenBlock, line: string): boolean {
  if (block.kind === 'comment') {
    return line.includes(COMMENT_END);
  }
  const closing = CLOSING_FENCE.exec(line)?.[1];
  return (
    closing !== undefined && closing[0] === block.fence[0] && closing.length >= block.fence.length
  );
}

/**
 * Finds the fenced code blocks and the HTML comment blocks, line by line. An approximation of
 * CommonMark that covers what matters here: fence characters and lengths, comments that run until
 * `-->`, and blocks opened indented inside a list item, which end at the first non-blank line
 * indented less than their opening line (that line leaves the item).
 */
function scanBlocks(lines: readonly string[]): BlockScan {
  const kinds: LineKind[] = [];
  let open: OpenBlock | null = null;
  let inListItem = false;
  for (const line of lines) {
    const leavesListItem =
      open !== null && open.inListItem && !isBlank(line) && indentation(line) < open.indent.length;
    if (open !== null && !leavesListItem) {
      kinds.push(open.kind);
      if (closes(open, line)) {
        open = null;
      }
      continue;
    }
    open = null;
    const fence = OPENING_FENCE.exec(line);
    const comment = fence === null ? OPENING_COMMENT.exec(line) : null;
    const indent = fence?.[1] ?? comment?.[1] ?? '';
    const nested = inListItem && indent.length > 0;
    if (fence !== null) {
      kinds.push('code');
      open = { kind: 'code', fence: fence[2] ?? fence[3] ?? '', indent, inListItem: nested };
    } else if (comment !== null) {
      kinds.push('comment');
      const block: OpenBlock = { kind: 'comment', fence: COMMENT_END, indent, inListItem: nested };
      open = closes(block, line.slice(line.indexOf('<!--') + 4)) ? null : block;
    } else {
      kinds.push('text');
    }
    if (LIST_ITEM_LINE.test(line)) {
      inListItem = true;
    } else if (!isBlank(line) && indentation(line) === 0) {
      inListItem = false;
    }
  }
  return { kinds, closingLine: open === null ? null : open.indent + open.fence };
}

const toLines = (text: string): string[] => text.replace(/\r\n?/g, '\n').split('\n');

/**
 * `text` with the code block or HTML comment it leaves open at the end closed, so that text added
 * after it is not swallowed by the block.
 */
export function closeOpenBlock(text: string): string {
  const { closingLine } = scanBlocks(toLines(text));
  return closingLine === null ? text : `${text}\n${closingLine}`;
}

/** Joins lines and removes the blank lines around them. */
function sectionText(lines: readonly string[]): string {
  return lines
    .join('\n')
    .replace(/^(?:[ \t]*\n)+/, '')
    .trimEnd();
}

/**
 * Demotes `## ` headings matching `shouldDemote` outside code blocks and HTML comments into
 * `### `, closes any block left open at the end, and strips surrounding blank lines.
 */
function demoteSectionHeadings(
  description: string,
  shouldDemote: (headingText: string) => boolean,
): string {
  const lines = toLines(description);
  const { kinds, closingLine } = scanBlocks(lines);
  const demoted = lines.map((line, index) => {
    const heading = kinds[index] === 'text' ? HEADING_LINE.exec(line) : null;
    return heading !== null && shouldDemote((heading[1] ?? '').trim().toLowerCase())
      ? line.replace(/^( {0,3})##/, '$1###')
      : line;
  });
  return sectionText(closingLine === null ? demoted : [...demoted, closingLine]);
}

/** Description written under `## Description`: every `## ` heading becomes `### `. */
function formatDescription(description: string): string {
  return demoteSectionHeadings(description, () => true);
}

/** Checkbox lines of the Definition of Done: blank entries left out, `- [ ] ` added when missing. */
function formatCriteria(entries: readonly string[]): string[] {
  return entries
    .map((entry) => entry.replace(/\s*[\r\n]+\s*/g, ' ').trim())
    .filter((entry) => !isBlank(criterionText(entry)))
    .map((entry) => (parseCheckbox(entry) === null ? `- [ ] ${entry}` : entry));
}

/** `## Description` and its content, followed by a blank line. */
function descriptionPart(description: string): string {
  const text = formatDescription(description);
  return [DESCRIPTION_HEADING, '', ...(text === '' ? [] : [text, '']), ''].join('\n');
}

/** `## Definition of Done` and its criteria. */
function definitionOfDonePart(entries: readonly string[]): string {
  return [DEFINITION_OF_DONE_HEADING, '', ...formatCriteria(entries), ''].join('\n');
}

/**
 * Writes the body of a new issue: the marker, `## Description`, `## Definition of Done`. Each
 * criterion becomes `- [ ] <text>`; a line already written as a checkbox is kept as is. Blank
 * criteria are left out. A code block or HTML comment left open in the description is closed, so
 * that it does not hide the Definition of Done, and a `## ` heading in the description becomes
 * `### `, so that it does not end the section. Check the input with `validateNewTaskBody` first.
 */
export function formatIssueBody(input: IssueBodyInput): string {
  const description = descriptionPart(input.description);
  // Without any criterion, no section: the task needs attention (`missing-dod`), not Ready.
  if (formatCriteria(input.definitionOfDone).length === 0) {
    return `${ISSUE_BODY_MARKER}\n${description}`.replace(/\n+$/, '\n');
  }
  return `${ISSUE_BODY_MARKER}\n${description}${definitionOfDonePart(input.definitionOfDone)}`;
}

interface Section {
  /** The heading line, as written. */
  readonly line: string;
  /** Heading text, lowercased. */
  readonly heading: string;
  readonly lines: string[];
  /** Lines of the section outside code blocks and HTML comments. */
  readonly textLines: string[];
}

interface SplitBody {
  /** Lines before the first `## ` heading, standalone marker lines left out. */
  readonly preamble: readonly string[];
  readonly sections: readonly Section[];
  readonly hasMarker: boolean;
}

/** Cuts a body into the text before the first `## ` heading and its `## ` sections. */
function splitIssueBody(body: string): SplitBody {
  const lines = toLines(body);
  const preamble: string[] = [];
  const sections: Section[] = [];
  const { kinds } = scanBlocks(lines);
  let hasMarker = false;

  for (const [index, line] of lines.entries()) {
    const kind = kinds[index] ?? 'text';
    const heading = kind === 'text' ? HEADING_LINE.exec(line) : null;
    if (heading !== null) {
      sections.push({
        line,
        heading: (heading[1] ?? '').toLowerCase(),
        lines: [],
        textLines: [],
      });
      continue;
    }
    if (kind !== 'code' && MARKER_PATTERN.test(line)) {
      hasMarker = true;
      const rest = line.replace(MARKER_PATTERN, '');
      if (isBlank(rest)) {
        continue;
      }
    }
    const current = sections.at(-1);
    (current?.lines ?? preamble).push(line);
    if (kind === 'text') {
      current?.textLines.push(line);
    }
  }
  return { preamble, sections, hasMarker };
}

/**
 * Lines of a body that has no `## Description` section, without its Definition of Done section:
 * the description. Other `## ` sections are part of it, with their headings.
 */
function bodyWithoutDod(preamble: readonly string[], sections: readonly Section[]): string[] {
  const dod = sections.find(isHeading(DEFINITION_OF_DONE_HEADING));
  return [
    ...preamble,
    ...sections
      .filter((section) => section !== dod)
      .flatMap((section) => [section.line, ...section.lines]),
  ];
}

/** Whether `text` has a `## ` heading outside code blocks and HTML comments. */
function hasLevel2Heading(text: string): boolean {
  const lines = toLines(text);
  const { kinds } = scanBlocks(lines);
  return lines.some((line, index) => kinds[index] === 'text' && HEADING_LINE.test(line));
}

const RESERVED_HEADINGS = [DESCRIPTION_HEADING, DEFINITION_OF_DONE_HEADING].map((heading) =>
  heading.slice(3).toLowerCase(),
);

/** Description written without `## Description`: only reserved section headings become `### `. */
function formatHeadlessDescription(description: string): string {
  return demoteSectionHeadings(description, (heading) => RESERVED_HEADINGS.includes(heading));
}

const isHeading =
  (heading: string) =>
  (section: Section): boolean =>
    section.heading === heading.slice(3).toLowerCase();

/**
 * Reads a body back, as KanbAI wrote it or as edited on the forge: CRLF line endings, extra
 * sections, missing marker or sections. Sections are found by their `## ` heading (indented up to
 * 3 spaces, optional closing `#`s), compared case-insensitively once trimmed, and run until the
 * next `## ` heading. Headings and checkboxes inside fenced code blocks and HTML comments are
 * ignored, since the forge does not show them. When a section appears twice, the first one is used.
 */
export function parseIssueBody(body: string): ParsedIssueBody {
  const { preamble, sections, hasMarker } = splitIssueBody(body);
  const description = sections.find(isHeading(DESCRIPTION_HEADING));
  const definitionOfDone = sections.find(isHeading(DEFINITION_OF_DONE_HEADING));

  return {
    description: sectionText(description?.lines ?? bodyWithoutDod(preamble, sections)),
    definitionOfDone: definitionOfDone === undefined ? null : sectionText(definitionOfDone.lines),
    criteria: definitionOfDone?.textLines.flatMap((line) => parseCheckbox(line) ?? []) ?? [],
    hasMarker,
  };
}

/** What `rewriteIssueBody` changes. A field left out keeps what the body has. */
export interface IssueBodyChanges {
  readonly description?: string;
  /** Entries as `formatIssueBody` takes them. */
  readonly definitionOfDone?: readonly string[];
}

/**
 * Text of `lines` without surrounding blank lines and without the KanbAI marker, with a code
 * block or HTML comment left open at the end closed, so that it does not hide what follows.
 */
function keptText(lines: readonly string[]): string {
  const cleaned = lines.map((line) => line.replace(MARKER_PATTERN, ''));
  while (cleaned.length > 0 && isBlank(cleaned.at(-1) ?? '')) cleaned.pop();
  const { closingLine } = scanBlocks(cleaned);
  return sectionText(closingLine === null ? cleaned : [...cleaned, closingLine]);
}

/**
 * Writes `body` again with the template of `formatIssueBody`, after changing its description
 * and/or its Definition of Done. What the template does not know is kept:
 * - a part left out of `changes` keeps its current content, checked criteria included;
 * - the text before `## Description`, when the body has that section, stays before it;
 * - every other `## ` section (and a second `## Description` or `## Definition of Done`) is kept,
 *   in its order, after the Definition of Done;
 * - a body without `## Description` whose description (everything but the Definition of Done, see
 *   `parseIssueBody`) has `## ` headings of its own gets no `## Description` heading: the
 *   description is written first, its headings kept (a `## Description` or `## Definition of Done`
 *   inside it becomes `### `), then the Definition of Done. Without such
 *   headings, the body gets the template.
 * A body without a Definition of Done section gets none, unless `changes` gives one.
 */
export function rewriteIssueBody(body: string, changes: IssueBodyChanges): string {
  const { preamble, sections } = splitIssueBody(body);
  const descriptionSection = sections.find(isHeading(DESCRIPTION_HEADING));
  const dodSection = sections.find(isHeading(DEFINITION_OF_DONE_HEADING));
  const section = (heading: string, content: string): string =>
    content === '' ? `${heading}\n` : `${heading}\n\n${content}\n`;
  const dodPart =
    changes.definitionOfDone !== undefined
      ? definitionOfDonePart(changes.definitionOfDone)
      : dodSection === undefined
        ? null
        : section(DEFINITION_OF_DONE_HEADING, keptText(dodSection.lines));

  const description =
    changes.description ??
    (descriptionSection === undefined
      ? keptText(bodyWithoutDod(preamble, sections))
      : sectionText(descriptionSection.lines));
  if (descriptionSection === undefined && hasLevel2Heading(description)) {
    const text = formatHeadlessDescription(description);
    return `${ISSUE_BODY_MARKER}\n${text}\n\n${dodPart ?? ''}`.replace(/\n+$/, '\n');
  }

  // Without a Description section, the preamble and the other sections are the description.
  const extras =
    descriptionSection === undefined
      ? []
      : sections.filter((section) => section !== descriptionSection && section !== dodSection);
  const kept = descriptionSection === undefined ? '' : keptText(preamble);
  const parts = [
    `${ISSUE_BODY_MARKER}\n${kept === '' ? '' : `${kept}\n\n`}${descriptionPart(description)}`,
  ];
  if (dodPart !== null) parts.push(dodPart);
  for (const extra of extras) {
    parts.push(section(extra.line.trim(), keptText(extra.lines)));
  }
  return parts
    .reduce((result, part) => (result.endsWith('\n\n') ? result + part : `${result}\n${part}`))
    .replace(/\n+$/, '\n');
}

/** Checks the body of a new task: the Definition of Done needs at least one criterion with non-blank text. */
export function validateNewTaskBody(input: IssueBodyInput): readonly IssueBodyError[] {
  const errors: IssueBodyError[] = [];
  if (input.definitionOfDone.every((entry) => isBlank(criterionText(entry)))) {
    errors.push({
      code: 'dod-required',
      message: 'The Definition of Done needs at least one criterion with text.',
    });
  }
  return errors;
}
