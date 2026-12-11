import { tasklist } from '@mdit/plugin-tasklist';
import DOMPurify from 'dompurify';
import MarkdownIt from 'markdown-it';

/**
 * Markdown as the forges show it in issues and comments: raw HTML allowed (issues often hold
 * `<details>` or `<img>` written on the forge), tables, strikethrough, task lists, bare URLs turned
 * into links, and a line break wherever the text has one.
 */
const markdown = new MarkdownIt({ html: true, linkify: true, breaks: true }).use(tasklist, {
  disabled: true,
});

const purify = DOMPurify(window);

/**
 * Tags that would let issue content act on the page or restyle it. Image maps are left out too:
 * their `<area href>` links would need the same new-tab treatment as `<a>`, for little use.
 */
const FORBIDDEN_TAGS = ['style', 'form', 'button', 'select', 'option', 'textarea', 'map', 'area'];

/**
 * Classes the renderer writes itself. Any other class comes from the issue content, and would
 * apply the app's own utility classes to it (`fixed inset-0` covering the whole app).
 */
const OWN_CLASS = /^(language-[\w+#.-]+|task-list-(container|item|item-checkbox|item-label))$/;

export interface RenderOptions {
  /**
   * Web URL of the issue the content comes from (`https://gitlab.com/group/web/-/issues/7`).
   * Relative URLs are resolved as the forge does. GitHub leaves them to the browser, so they are
   * resolved against the issue. GitLab, recognized by the `/-/` in its URLs, resolves
   * `/uploads/…` (a file dragged into the issue) inside the project, and a relative path to the
   * file on the default branch (`-/blob/HEAD/…`, `-/raw/HEAD/…` for an image). Without a base URL,
   * relative URLs are dropped, since they would point at KanbAI's own server.
   */
  readonly baseUrl?: string | undefined;
  /**
   * Where the browser opens the files the content links as `/uploads/<secret>/<file>`, files
   * dragged into a GitLab issue: `https://<host>/-/project/<id>`, as GitLab renders them. The
   * project-path URL `baseUrl` gives answers 404 for new uploads, so this one wins when given.
   */
  readonly uploadsUrl?: string | undefined;
}

/**
 * Renders Markdown written on a forge to HTML that is safe to insert with `v-html`. DOMPurify
 * removes scripts, event handlers and `javascript:` URLs; classes and styles of the content are
 * removed too. Links open in a new tab, without access to this page (`rel="noopener noreferrer"`).
 * The only inputs kept are task list checkboxes, and they are disabled: ticking happens on the
 * forge or in the content editor.
 */
export function renderMarkdown(source: string, options: RenderOptions = {}): string {
  const body = purify.sanitize(markdown.render(source), {
    RETURN_DOM: true,
    // HTML only: an SVG `<a xlink:href>` would open in this tab.
    USE_PROFILES: { html: true },
    FORBID_TAGS: FORBIDDEN_TAGS,
    FORBID_ATTR: ['style'],
    ALLOW_DATA_ATTR: false,
  });
  for (const element of body.querySelectorAll('[class]')) {
    const own = [...element.classList].filter((name) => OWN_CLASS.test(name));
    if (own.length === 0) element.removeAttribute('class');
    else element.setAttribute('class', own.join(' '));
  }
  for (const element of body.querySelectorAll('[href], [src]')) {
    for (const attribute of ['href', 'src']) {
      const url = element.getAttribute(attribute);
      if (url === null) continue;
      const resolved = resolveUrl(url, options, attribute === 'src' ? 'raw' : 'blob');
      if (resolved === null) element.removeAttribute(attribute);
      else if (resolved !== url) element.setAttribute(attribute, resolved);
    }
  }
  for (const link of body.querySelectorAll('a[href]')) {
    link.setAttribute('target', '_blank');
    link.setAttribute('rel', 'noopener noreferrer');
  }
  for (const input of body.querySelectorAll('input')) {
    if (input.type === 'checkbox') {
      input.disabled = true;
    } else {
      input.remove();
    }
  }
  return body.innerHTML;
}

/**
 * `url` made absolute against the forge issue (an upload against `uploadsUrl`), as is when already
 * absolute; `null` when it cannot be. `file` is how GitLab shows a repository file the URL points at: `raw` for an image.
 */
function resolveUrl(url: string, options: RenderOptions, file: 'blob' | 'raw'): string | null {
  const { baseUrl, uploadsUrl } = options;
  const trimmed = url.trim();
  // An absolute URL (`https:`, `mailto:`), already checked by DOMPurify.
  if (/^[a-z][a-z\d+.-]*:/i.test(trimmed)) return url;
  try {
    if (uploadsUrl !== undefined && trimmed.startsWith('/uploads/')) {
      return new URL(uploadsUrl + trimmed).href;
    }
    if (baseUrl === undefined) return null;
    const separator = baseUrl.indexOf('/-/');
    // GitHub, or a GitLab URL rooted at the host, a query or a fragment.
    if (separator < 0 || /^[/?#]/.test(trimmed)) {
      if (separator >= 0 && trimmed.startsWith('/uploads/')) {
        return new URL(baseUrl.slice(0, separator) + trimmed).href;
      }
      return new URL(trimmed, baseUrl).href;
    }
    // GitLab: a path relative to the repository root, on the default branch (`HEAD`).
    const root = `${baseUrl.slice(0, separator)}/-/${file}/HEAD/`;
    const resolved = new URL(trimmed, root);
    // `../` cannot climb out of the repository, as on GitLab.
    return resolved.href.startsWith(root) ? resolved.href : new URL(root).href;
  } catch {
    return null;
  }
}
