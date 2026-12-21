/**
 * Export of a meeting report as a Confluence table, for the web UI ("Copy for Confluence") and
 * `kanbai sprint report --format confluence`. See `docs/cli.md`.
 */
import { statusDisplayName } from '../domain/status.js';
import type { RepoRef } from '../domain/types.js';
import type { MeetingReportRow, RelevantComment } from './reports.js';

/** Columns of the exported table, in order. */
export const REPORT_EXPORT_COLUMNS = [
  'project',
  'issue',
  'title',
  'type',
  'assignee',
  'statusAtEnd',
  'expectedStatus',
  'comments',
] as const;

export type ReportExportColumn = (typeof REPORT_EXPORT_COLUMNS)[number];

const HEADERS: Readonly<Record<ReportExportColumn, string>> = {
  project: 'Project',
  issue: 'Issue',
  title: 'Title',
  type: 'Type',
  assignee: 'Assignee',
  statusAtEnd: 'Status at end',
  expectedStatus: 'Expected status',
  comments: 'Comments',
};

const COMMENT_KINDS: Readonly<Record<RelevantComment['kind'], string>> = {
  blocked: 'Blocked',
  closing: 'Closing',
  abandoned: 'Abandoned',
};

export interface ReportExportSort {
  readonly column: ReportExportColumn;
  readonly descending: boolean;
}

export interface ReportExportOptions {
  /** Display name of a repository, null when it has none. */
  readonly nameOf?: (repo: Pick<RepoRef, 'host' | 'path'>) => string | null;
  /** Order of the rows, the order of the report when absent. */
  readonly sort?: ReportExportSort;
}

/**
 * The rows of a meeting report as a Confluence table: XHTML that Confluence keeps as a native
 * table when pasted in its editor (Cloud and Data Center), and valid storage format for its REST
 * API. One row per task: project (display name, else path, else `host/path` when two followed
 * repositories share the path), issue number linked to the forge, title, type, assignee login
 * (`Unassigned` when there is none, `-` when the issue could not be read), status at end, expected
 * status (`-` for a Not planned task) and the relevant comments.
 */
export function formatReportForConfluence(
  rows: readonly MeetingReportRow[],
  options: ReportExportOptions = {},
): string {
  const project = projectNamer(rows, options.nameOf ?? (() => null));
  const sorted = options.sort === undefined ? rows : sortRows(rows, options.sort, project);
  const header = REPORT_EXPORT_COLUMNS.map((column) => `<th>${escapeXml(HEADERS[column])}</th>`);
  const body = sorted.map((row) => {
    const cells = [
      escapeXml(project(row)),
      issueCell(row),
      escapeXml(row.title || '(untitled)'),
      escapeXml(row.type ?? '-'),
      escapeXml(assignee(row)),
      escapeXml(statusAtEnd(row)),
      escapeXml(expected(row)),
      commentsCell(row.comments),
    ];
    return `<tr>${cells.map((cell) => `<td>${cell}</td>`).join('')}</tr>`;
  });
  return `<table><tbody><tr>${header.join('')}</tr>${body.join('')}</tbody></table>\n`;
}

/** `-` when the issue could not be read: nobody knows who has it. */
function assignee(row: MeetingReportRow): string {
  return row.webUrl === null ? '-' : (row.assignee ?? 'Unassigned');
}

/** The unreadable issues first, then the unassigned tasks, then the logins. */
function assigneeSortKey(row: MeetingReportRow): string {
  if (row.webUrl === null) return '0';
  // The space keeps the rank apart from a login that starts with a digit (numeric compare).
  return row.assignee === null ? '1' : `2 ${row.assignee}`;
}

function statusAtEnd(row: MeetingReportRow): string {
  return row.statusAtEnd === null ? '-' : statusDisplayName(row.statusAtEnd);
}

function expected(row: MeetingReportRow): string {
  return row.expectedStatus === 'not-planned' ? '-' : statusDisplayName(row.expectedStatus);
}

function issueCell(row: MeetingReportRow): string {
  const text = `#${String(row.ref.number)}`;
  return row.webUrl === null ? text : `<a href="${escapeXml(row.webUrl)}">${text}</a>`;
}

function commentsCell(comments: readonly RelevantComment[]): string {
  if (comments.length === 0) return '-';
  return comments
    .map((comment) => {
      const lines = comment.text.trim().split(/\r?\n/).map(escapeXml).join('<br />');
      return `<p><strong>${COMMENT_KINDS[comment.kind]}:</strong> ${lines}</p>`;
    })
    .join('');
}

function projectNamer(
  rows: readonly MeetingReportRow[],
  nameOf: (repo: Pick<RepoRef, 'host' | 'path'>) => string | null,
): (row: MeetingReportRow) => string {
  const hosts = new Map<string, Set<string>>();
  for (const { ref } of rows) {
    const set = hosts.get(ref.repo.path) ?? new Set<string>();
    set.add(ref.repo.host);
    hosts.set(ref.repo.path, set);
  }
  return ({ ref }) =>
    nameOf(ref.repo) ??
    ((hosts.get(ref.repo.path)?.size ?? 0) > 1
      ? `${ref.repo.host}/${ref.repo.path}`
      : ref.repo.path);
}

/** Sorted on one column, ties in the order of the report. */
function sortRows(
  rows: readonly MeetingReportRow[],
  sort: ReportExportSort,
  project: (row: MeetingReportRow) => string,
): readonly MeetingReportRow[] {
  const value: (row: MeetingReportRow) => string | number = {
    project,
    issue: (row: MeetingReportRow) => row.ref.number,
    title: (row: MeetingReportRow) => row.title,
    type: (row: MeetingReportRow) => row.type ?? '',
    assignee: assigneeSortKey,
    statusAtEnd,
    expectedStatus: expected,
    comments: (row: MeetingReportRow) => row.comments.length,
  }[sort.column];
  return [...rows].sort((a, b) => {
    const x = value(a);
    const y = value(b);
    const order =
      typeof x === 'number' && typeof y === 'number'
        ? x - y
        : String(x).localeCompare(String(y), undefined, { numeric: true });
    return sort.descending ? -order : order;
  });
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
