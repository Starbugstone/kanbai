import { describe, expect, it } from 'vitest';
import type { RepoRef } from '../domain/types.js';
import { formatReportForConfluence } from './report-export.js';
import type { MeetingReportRow } from './reports.js';

const api: RepoRef = { forge: 'github', host: 'github.com', path: 'acme/api' };
const web: RepoRef = { forge: 'gitlab', host: 'gitlab.com', path: 'acme/web' };

function row(
  overrides: Partial<MeetingReportRow> & Pick<MeetingReportRow, 'ref'>,
): MeetingReportRow {
  return {
    title: 'A task',
    webUrl: null,
    type: null,
    assignee: null,
    planned: true,
    statusAtStart: 'todo',
    statusAtEnd: null,
    expectedStatus: 'done',
    estimatedSpAtStart: null,
    plannedSp: null,
    doneSp: null,
    remainingSp: null,
    revisedTotal: null,
    comments: [],
    ...overrides,
  };
}

/** The cells of the table, one array per row, header first. */
function cells(html: string): string[][] {
  return [...html.matchAll(/<tr>(.*?)<\/tr>/g)].map(([, tr]) =>
    [...(tr ?? '').matchAll(/<t[hd]>(.*?)<\/t[hd]>/g)].map(([, cell]) => cell ?? ''),
  );
}

describe('formatReportForConfluence', () => {
  it('writes one table: a header row, then one row per task', () => {
    const html = formatReportForConfluence([
      row({
        ref: { repo: api, number: 12 },
        title: 'Login page',
        webUrl: 'https://github.com/acme/api/issues/12',
        type: 'feature',
        assignee: 'alice',
        statusAtEnd: 'done',
        expectedStatus: 'done',
        comments: [{ kind: 'closing', text: 'Shipped', createdAt: null }],
      }),
      row({
        ref: { repo: web, number: 3 },
        title: '',
        webUrl: 'https://gitlab.com/acme/web/-/issues/3',
        planned: false,
        expectedStatus: 'not-planned',
      }),
    ]);

    expect(html).toMatch(/^<table><tbody>.*<\/tbody><\/table>\n$/);
    expect(cells(html)).toEqual([
      [
        'Project',
        'Issue',
        'Title',
        'Type',
        'Assignee',
        'Status at end',
        'Expected status',
        'Comments',
      ],
      [
        'acme/api',
        '<a href="https://github.com/acme/api/issues/12">#12</a>',
        'Login page',
        'feature',
        'alice',
        'Done',
        'Done',
        '<p><strong>Closing:</strong> Shipped</p>',
      ],
      [
        'acme/web',
        '<a href="https://gitlab.com/acme/web/-/issues/3">#3</a>',
        '(untitled)',
        '-',
        'Unassigned',
        '-',
        '-',
        '-',
      ],
    ]);
  });

  it('escapes the text, keeps the line breaks of the comments, one paragraph per comment', () => {
    const html = formatReportForConfluence([
      row({
        ref: { repo: api, number: 1 },
        title: 'Fix <script> & "quotes"',
        webUrl: 'https://github.com/acme/api/issues/1?a=1&b=2',
        comments: [
          { kind: 'blocked', text: 'Waiting for\nthe <API>', createdAt: null },
          { kind: 'abandoned', text: '  Duplicate  ', createdAt: null },
        ],
      }),
    ]);

    const [, first] = cells(html);
    expect(first?.[1]).toBe('<a href="https://github.com/acme/api/issues/1?a=1&amp;b=2">#1</a>');
    expect(first?.[2]).toBe('Fix &lt;script&gt; &amp; &quot;quotes&quot;');
    expect(first?.[7]).toBe(
      '<p><strong>Blocked:</strong> Waiting for<br />the &lt;API&gt;</p>' +
        '<p><strong>Abandoned:</strong> Duplicate</p>',
    );
  });

  it('names a project with its display name, else its path, else host/path when two share it', () => {
    const otherApi: RepoRef = { forge: 'gitlab', host: 'gitlab.com', path: 'acme/api' };
    const rows = [
      row({ ref: { repo: api, number: 1 } }),
      row({ ref: { repo: otherApi, number: 2 } }),
      row({ ref: { repo: web, number: 3 } }),
    ];

    const names = (html: string) =>
      cells(html)
        .slice(1)
        .map((cols) => cols[0]);
    expect(names(formatReportForConfluence(rows))).toEqual([
      'github.com/acme/api',
      'gitlab.com/acme/api',
      'acme/web',
    ]);
    expect(
      names(
        formatReportForConfluence(rows, {
          nameOf: (repo) => (repo.host === 'gitlab.com' && repo.path === 'acme/web' ? 'Web' : null),
        }),
      ),
    ).toEqual(['github.com/acme/api', 'gitlab.com/acme/api', 'Web']);
  });

  it('sorts on a column when asked, ties in report order, numbers as numbers', () => {
    const rows = [
      row({ ref: { repo: api, number: 10 }, statusAtEnd: 'done', comments: [] }),
      row({ ref: { repo: api, number: 9 }, statusAtEnd: 'todo' }),
      row({ ref: { repo: api, number: 100 }, statusAtEnd: 'done' }),
    ];
    const order = (html: string) =>
      cells(html)
        .slice(1)
        .map((cols) => cols[1]);

    expect(order(formatReportForConfluence(rows))).toEqual(['#10', '#9', '#100']);
    expect(
      order(formatReportForConfluence(rows, { sort: { column: 'issue', descending: false } })),
    ).toEqual(['#9', '#10', '#100']);
    expect(
      order(formatReportForConfluence(rows, { sort: { column: 'statusAtEnd', descending: true } })),
    ).toEqual(['#9', '#10', '#100']);
    expect(
      order(
        formatReportForConfluence(rows, { sort: { column: 'statusAtEnd', descending: false } }),
      ),
    ).toEqual(['#10', '#100', '#9']);
  });

  it('sorts on the assignee: an unreadable issue, then unassigned tasks, then logins', () => {
    const rows = [
      row({ ref: { repo: api, number: 1 }, webUrl: 'https://x/1', assignee: 'carol' }),
      row({ ref: { repo: api, number: 2 }, webUrl: 'https://x/2' }),
      row({ ref: { repo: api, number: 3 }, webUrl: 'https://x/3', assignee: 'alice' }),
      row({ ref: { repo: api, number: 4 } }),
      row({ ref: { repo: api, number: 5 }, webUrl: 'https://x/5', assignee: '42bot' }),
    ];
    const assignees = (descending: boolean) =>
      cells(formatReportForConfluence(rows, { sort: { column: 'assignee', descending } }))
        .slice(1)
        .map((cols) => cols[4]);

    expect(assignees(false)).toEqual(['-', 'Unassigned', '42bot', 'alice', 'carol']);
    expect(assignees(true)).toEqual(['carol', 'alice', '42bot', 'Unassigned', '-']);
  });

  it('writes `-` as the assignee of an issue that could not be read', () => {
    const [, gone] = cells(
      formatReportForConfluence([row({ ref: { repo: api, number: 4 }, assignee: null })]),
    );
    expect(gone?.[4]).toBe('-');
  });

  it('writes the header row alone when no task matches', () => {
    expect(cells(formatReportForConfluence([]))).toHaveLength(1);
  });
});
