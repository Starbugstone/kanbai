import { describe, expect, it } from 'vitest';
import { renderMarkdown } from './render.js';

function render(source: string, baseUrl?: string, uploadsUrl?: string): HTMLElement {
  const root = document.createElement('div');
  root.innerHTML = renderMarkdown(source, { baseUrl, uploadsUrl });
  return root;
}

/** Attributes that run script, on any element of the rendered tree. */
function eventHandlers(root: HTMLElement): string[] {
  return [root, ...root.querySelectorAll('*')].flatMap((element) =>
    [...element.attributes].filter((attr) => attr.name.startsWith('on')).map((attr) => attr.name),
  );
}

describe('renderMarkdown', () => {
  describe('neutralizes XSS', () => {
    it('drops event handlers of raw HTML, and keeps the image', () => {
      const root = render(
        'Look: <img src=x onerror=alert(1)>',
        'https://github.com/acme/api/issues/1',
      );

      const img = root.querySelector('img');
      expect(img?.getAttribute('src')).toBe('https://github.com/acme/api/issues/x');
      expect(eventHandlers(root)).toEqual([]);
      expect(root.innerHTML).not.toContain('alert(1)');
    });

    it('drops `javascript:` URLs, in Markdown links, raw HTML and autolinks', () => {
      const root = render(
        [
          '[click](javascript:alert(1))',
          '<a href="javascript:alert(2)">raw</a>',
          '<a href="JaVaScRiPt&colon;alert(3)">encoded</a>',
          '<javascript:alert(4)>',
          '![img](javascript:alert(5))',
        ].join('\n\n'),
      );

      // markdown-it leaves an invalid Markdown link as text; DOMPurify strips the raw HTML `href`.
      expect(root.querySelectorAll('[href], [src]')).toHaveLength(0);
      expect([...root.querySelectorAll('a')].map((link) => link.textContent)).toEqual([
        'raw',
        'encoded',
      ]);
      expect(root.querySelector('img')).toBeNull();
    });

    it('removes scripts, iframes, styles and forms', () => {
      const root = render(
        [
          '<script>alert(1)</script>',
          '<iframe src="https://evil.example"></iframe>',
          '<style>body { display: none }</style>',
          '<form action="https://evil.example"><input name="q"><button>Go</button></form>',
          '<p style="position:fixed">styled</p>',
          '<svg><script>alert(2)</script></svg>',
        ].join('\n\n'),
      );

      expect(root.querySelector('script, iframe, style, form, button, input')).toBeNull();
      expect(root.querySelector('[style]')).toBeNull();
      expect(root.textContent).toContain('styled');
    });

    it('opens links in a new tab, without access to the page', () => {
      const root = render('[docs](https://example.com/docs) and https://example.com/bare');

      const links = [...root.querySelectorAll('a')];
      expect(links.map((link) => link.getAttribute('href'))).toEqual([
        'https://example.com/docs',
        'https://example.com/bare',
      ]);
      for (const link of links) {
        expect(link.getAttribute('target')).toBe('_blank');
        expect(link.getAttribute('rel')).toBe('noopener noreferrer');
      }
    });

    it('overrides the target and rel of raw HTML links', () => {
      const root = render('<a href="https://example.com" target="_self" rel="opener">x</a>');

      const link = root.querySelector('a');
      expect(link?.getAttribute('target')).toBe('_blank');
      expect(link?.getAttribute('rel')).toBe('noopener noreferrer');
    });

    it('removes SVG and image map links, which would open in this tab', () => {
      const root = render(
        [
          '<svg><a xlink:href="https://evil.example"><text>svg</text></a></svg>',
          '<map name="m"><area href="https://evil.example" shape="rect" coords="0,0,9,9"></map>',
        ].join('\n\n'),
      );

      expect(root.querySelector('svg, map, area')).toBeNull();
      for (const link of root.querySelectorAll('[href], [xlink\\:href]')) {
        expect(link.getAttribute('target')).toBe('_blank');
      }
      expect(root.innerHTML).not.toContain('evil.example');
    });

    it('drops the classes of the content, so it cannot use the utility classes of the app', () => {
      const root = render(
        '<div class="fixed inset-0 bg-backdrop">cover</div>\n\n- [ ] task\n\n```js\nx\n```',
      );

      expect(root.querySelector('.fixed, .inset-0, .bg-backdrop')).toBeNull();
      expect(root.querySelector('div:not([class])')?.textContent).toBe('cover');
      expect(root.querySelector('.task-list-item .task-list-item-checkbox')).not.toBeNull();
      expect(root.querySelector('code.language-js')).not.toBeNull();
    });
  });

  describe('relative URLs', () => {
    const source = [
      '![shot](/uploads/abc123/shot.png)',
      '[other repo](/acme/other)',
      '[file](docs/guide.md)',
      '[heading](#install)',
      '<img src="/uploads/def/raw.png">',
    ].join('\n\n');

    const hrefs = (root: HTMLElement) =>
      [...root.querySelectorAll('a')].map((link) => link.getAttribute('href'));
    const srcs = (root: HTMLElement) =>
      [...root.querySelectorAll('img')].map((img) => img.getAttribute('src'));

    it('resolves them as GitLab does: uploads in the project, paths to repository files', () => {
      const root = render(
        `${source}\n\n![diagram](./docs/flow.png) [up](../../outside.md)`,
        'https://gitlab.example.com/group/web/-/issues/7',
      );

      expect(srcs(root)).toEqual([
        'https://gitlab.example.com/group/web/uploads/abc123/shot.png',
        'https://gitlab.example.com/group/web/uploads/def/raw.png',
        'https://gitlab.example.com/group/web/-/raw/HEAD/docs/flow.png',
      ]);
      expect(hrefs(root)).toEqual([
        'https://gitlab.example.com/acme/other',
        'https://gitlab.example.com/group/web/-/blob/HEAD/docs/guide.md',
        'https://gitlab.example.com/group/web/-/issues/7#install',
        'https://gitlab.example.com/group/web/-/blob/HEAD/',
      ]);
    });

    it('opens GitLab uploads where GitLab serves them, under the project id', () => {
      const root = render(
        source,
        'https://gitlab.example.com/group/web/-/issues/7',
        'https://gitlab.example.com/-/project/31',
      );

      expect(srcs(root)).toEqual([
        'https://gitlab.example.com/-/project/31/uploads/abc123/shot.png',
        'https://gitlab.example.com/-/project/31/uploads/def/raw.png',
      ]);
      // Only uploads move: other relative URLs still resolve against the issue.
      expect(hrefs(root)).toEqual([
        'https://gitlab.example.com/acme/other',
        'https://gitlab.example.com/group/web/-/blob/HEAD/docs/guide.md',
        'https://gitlab.example.com/group/web/-/issues/7#install',
      ]);
    });

    it('resolves them against the GitHub issue, as the browser does there', () => {
      const root = render(
        `${source}\n\n[spec](../blob/main/docs/spec.md)`,
        'https://github.com/acme/api/issues/12',
      );

      expect(srcs(root)).toEqual([
        'https://github.com/uploads/abc123/shot.png',
        'https://github.com/uploads/def/raw.png',
      ]);
      expect(hrefs(root)).toEqual([
        'https://github.com/acme/other',
        'https://github.com/acme/api/issues/docs/guide.md',
        'https://github.com/acme/api/issues/12#install',
        'https://github.com/acme/api/blob/main/docs/spec.md',
      ]);
    });

    it('drops them without a base URL, rather than point at KanbAI', () => {
      const root = render(source);

      expect(root.querySelectorAll('[href], [src]')).toHaveLength(0);
      expect(root.textContent).toContain('other repo');
    });

    it('keeps absolute URLs as they are', () => {
      const root = render(
        '[a](https://example.com/x) <mailto:me@example.com>',
        'https://github.com/acme/api',
      );

      expect([...root.querySelectorAll('a')].map((link) => link.getAttribute('href'))).toEqual([
        'https://example.com/x',
        'mailto:me@example.com',
      ]);
    });
  });

  it('renders a task list with disabled checkboxes, keeping the checked state', () => {
    const root = render('- [ ] Write the tests\n- [x] Read the issue\n- A plain item');

    const items = [...root.querySelectorAll('li')];
    expect(items.map((item) => item.textContent.trim())).toEqual([
      'Write the tests',
      'Read the issue',
      'A plain item',
    ]);
    const boxes = [...root.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    expect(boxes.map((box) => box.checked)).toEqual([false, true]);
    expect(boxes.every((box) => box.disabled)).toBe(true);
  });

  it('disables checkboxes written as raw HTML too', () => {
    const root = render('<input type="checkbox" checked> <input type="text" value="x">');

    const inputs = [...root.querySelectorAll<HTMLInputElement>('input')];
    expect(inputs.map((input) => [input.type, input.checked, input.disabled])).toEqual([
      ['checkbox', true, true],
    ]);
  });

  it('renders a table', () => {
    const root = render('| Status | SP |\n|---|---:|\n| To do | 5 |\n| Done | 3 |');

    const rows = [...root.querySelectorAll('tr')].map((row) =>
      [...row.querySelectorAll('th, td')].map((cell) => cell.textContent),
    );
    expect(rows).toEqual([
      ['Status', 'SP'],
      ['To do', '5'],
      ['Done', '3'],
    ]);
    expect(root.querySelectorAll('thead th')).toHaveLength(2);
  });

  it('renders a fenced code block as text, without interpreting it', () => {
    const root = render('```ts\nconst html = "<b>not bold</b>";\n```');

    const code = root.querySelector('pre > code');
    expect(code?.className).toBe('language-ts');
    expect(code?.textContent).toBe('const html = "<b>not bold</b>";\n');
    expect(root.querySelector('b')).toBeNull();
  });

  it('renders inline Markdown, and keeps line breaks as the forges do', () => {
    const root = render('**bold** and `code` and ~~gone~~\nnext line');

    expect(root.querySelector('strong')?.textContent).toBe('bold');
    expect(root.querySelector('code')?.textContent).toBe('code');
    expect(root.querySelector('s')?.textContent).toBe('gone');
    expect(root.querySelector('br')).not.toBeNull();
  });
});
