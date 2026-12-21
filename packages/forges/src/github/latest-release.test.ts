import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FetchLike } from '../forge-http.js';
import { fetchLatestRelease } from './latest-release.js';

/** `GET /repos/Rezouce/kanbai/releases/latest`, trimmed. */
const RELEASE = {
  url: 'https://api.github.com/repos/Rezouce/kanbai/releases/1',
  html_url: 'https://github.com/Rezouce/kanbai/releases/tag/v0.2.0',
  tag_name: 'v0.2.0',
  name: 'v0.2.0',
  draft: false,
  prerelease: false,
  assets: [
    {
      name: 'kanbai-notes.txt',
      state: 'starter',
      size: 0,
      content_type: 'text/plain',
      browser_download_url:
        'https://github.com/Rezouce/kanbai/releases/download/v0.2.0/kanbai-notes.txt',
    },
    {
      name: 'kanbai.tgz',
      state: 'uploaded',
      size: 123_456,
      content_type: 'application/gzip',
      browser_download_url: 'https://github.com/Rezouce/kanbai/releases/download/v0.2.0/kanbai.tgz',
    },
  ],
};

function answering(status: number, body: unknown) {
  return vi.fn<FetchLike>(() => Promise.resolve(Response.json(body, { status })));
}

const options = (fetch: FetchLike, timeoutMs = 3000) => ({
  fetch,
  timeoutMs,
  userAgent: 'kanbai/0.1.0',
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('fetchLatestRelease', () => {
  it('reads the tag and the uploaded files, without a token or redirects', async () => {
    const fetchMock = answering(200, RELEASE);
    expect(await fetchLatestRelease('Rezouce/kanbai', options(fetchMock))).toEqual({
      tag: 'v0.2.0',
      files: ['kanbai.tgz'],
    });
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('https://api.github.com/repos/Rezouce/kanbai/releases/latest');
    const headers = new Headers(init?.headers);
    expect(headers.get('accept')).toBe('application/vnd.github+json');
    expect(headers.get('user-agent')).toBe('kanbai/0.1.0');
    expect(headers.get('x-github-api-version')).toBe('2022-11-28');
    expect(headers.has('authorization')).toBe(false);
    expect(init?.redirect).toBe('error');
  });

  it('returns null on an HTTP error, even with a release in the body', async () => {
    for (const status of [403, 404, 500]) {
      expect(await fetchLatestRelease('Rezouce/kanbai', options(answering(status, RELEASE)))).toBe(
        null,
      );
    }
  });

  it('returns null on an answer of another shape, or cut short', async () => {
    const other = answering(200, { tag: 'v0.2.0' });
    expect(await fetchLatestRelease('Rezouce/kanbai', options(other))).toBeNull();
    const cut = vi.fn<FetchLike>(() =>
      Promise.resolve(new Response('{"tag_name":"v0.2.0","ass', { status: 200 })),
    );
    expect(await fetchLatestRelease('Rezouce/kanbai', options(cut))).toBeNull();
  });

  it('returns null when the network fails or GitHub redirects', async () => {
    // fetch rejects a redirect with a TypeError when `redirect` is 'error'.
    const failing = vi.fn<FetchLike>(() => Promise.reject(new TypeError('fetch failed')));
    expect(await fetchLatestRelease('Rezouce/kanbai', options(failing))).toBeNull();
  });

  it('gives up after the given timeout', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
      const controller = new AbortController();
      controller.abort(new DOMException('The operation timed out.', 'TimeoutError'));
      return controller.signal;
    });
    const hanging = vi.fn<FetchLike>(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          if (init.signal?.aborted === true) reject(init.signal.reason as Error);
        }),
    );
    expect(await fetchLatestRelease('Rezouce/kanbai', options(hanging, 3000))).toBeNull();
    expect(timeout).toHaveBeenCalledExactlyOnceWith(3000);
  });

  it('gives up when the body is still coming at the timeout', async () => {
    const deadline = new AbortController();
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal);
    const slowBody = vi.fn<FetchLike>((_url, init) => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"tag_name":"v0.2.0",'));
          init.signal?.addEventListener('abort', () => controller.error(init.signal?.reason));
        },
      });
      return Promise.resolve(new Response(body, { status: 200 }));
    });
    const pending = fetchLatestRelease('Rezouce/kanbai', options(slowBody));
    await vi.waitFor(() => expect(slowBody).toHaveBeenCalledOnce());
    deadline.abort(new DOMException('The operation timed out.', 'TimeoutError'));
    expect(await pending).toBeNull();
  });

  it('stops when the caller aborts', async () => {
    const caller = new AbortController();
    let seen: AbortSignal | undefined;
    const hanging = vi.fn<FetchLike>(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          seen = init.signal ?? undefined;
          init.signal?.addEventListener('abort', () => reject(init.signal?.reason as Error));
        }),
    );
    const pending = fetchLatestRelease('Rezouce/kanbai', {
      ...options(hanging),
      signal: caller.signal,
    });
    caller.abort();
    expect(await pending).toBeNull();
    expect(seen?.aborted).toBe(true);
  });
});
