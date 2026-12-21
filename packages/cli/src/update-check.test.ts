import { readFile } from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { updateNotice } from './update-check.js';

const RELEASES = 'https://github.com/Rezouce/kanbai/releases';

interface Asset {
  readonly name: string;
  readonly state?: string;
}

/** What `GET /repos/Rezouce/kanbai/releases/latest` answers with, trimmed. */
function release(tag: string, assets: readonly Asset[] = [{ name: 'kanbai.tgz' }]) {
  return {
    url: 'https://api.github.com/repos/Rezouce/kanbai/releases/1',
    html_url: `https://example.com/elsewhere/${tag}`,
    tag_name: tag,
    draft: false,
    prerelease: false,
    assets: assets.map(({ name, state = 'uploaded' }) => ({
      name,
      state,
      size: state === 'uploaded' ? 123_456 : 0,
      browser_download_url: `https://example.com/elsewhere/${name}`,
    })),
  };
}

function answering(status: number, body: unknown) {
  return vi.fn<typeof fetch>(() => Promise.resolve(Response.json(body, { status })));
}

function notice(latest: string, current: string, how: string): string {
  return `A new version of KanbAI is available: ${latest} (you have ${current}).\n${how}\nThen stop kanbai serve (Ctrl+C) and start it again.\n`;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('updateNotice', () => {
  it('gives the npm command that installs the package of a newer release, from this repository', async () => {
    const fetchMock = answering(200, release('v0.2.0'));
    expect(await updateNotice('0.1.0', fetchMock)).toBe(
      notice(
        '0.2.0',
        '0.1.0',
        `Install it with: npm install --global ${RELEASES}/download/v0.2.0/kanbai.tgz`,
      ),
    );
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      'https://api.github.com/repos/Rezouce/kanbai/releases/latest',
    );
  });

  it('compares each of the three numbers, as numbers', async () => {
    const newer = async (current: string, tag: string) =>
      (await updateNotice(current, answering(200, release(tag)))) !== null;
    expect(await newer('0.1.0', 'v0.1.1')).toBe(true);
    expect(await newer('0.1.9', 'v0.2.0')).toBe(true);
    expect(await newer('0.9.0', 'v0.10.0')).toBe(true);
    expect(await newer('0.10.0', 'v1.0.0')).toBe(true);
    expect(await newer('0.2.0', 'v0.2.0')).toBe(false);
    expect(await newer('0.1.2', 'v0.1.1')).toBe(false);
    expect(await newer('1.0.0', 'v0.10.0')).toBe(false);
  });

  it('links to the tag of the release as GitHub gives it', async () => {
    expect(await updateNotice('0.1.0', answering(200, release('0.2.0')))).toContain(
      `${RELEASES}/download/0.2.0/kanbai.tgz`,
    );
  });

  it('gives the release page and how to build that tag when the package is not uploaded', async () => {
    const missing = notice(
      '0.2.0',
      '0.1.0',
      [
        `Its package is not attached yet: see ${RELEASES}/tag/v0.2.0. To build that version from the sources, run:`,
        '  git clone https://github.com/Rezouce/kanbai.git && cd kanbai',
        '  git checkout refs/tags/v0.2.0',
        'then, as its README says, enable Corepack and run the build commands that follow the clone.',
      ].join('\n'),
    );
    for (const assets of [
      [],
      [{ name: 'sources.tgz' }, { name: 'kanbai-0.2.0.tgz' }],
      [{ name: 'kanbai.tgz', state: 'starter' }],
    ]) {
      expect(await updateNotice('0.1.0', answering(200, release('v0.2.0', assets)))).toBe(missing);
    }
  });

  it('clones as the README does, so the README commands after its clone line run as written', async () => {
    const readme = await readFile(new URL('../../../README.md', import.meta.url), 'utf8');
    const text = await updateNotice('0.1.0', answering(200, release('v0.2.0', [])));
    const clone = text?.split('\n').find((line) => line.includes('git clone'));
    expect(clone).toBeDefined();
    expect(readme.split('\n')).toContain(clone?.trim());
  });

  it('returns null without asking when the running version is not a release one', async () => {
    const fetchMock = answering(200, release('v0.2.0'));
    expect(await updateNotice('0.2.0-dev', fetchMock)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('ignores a tag that is not x.y.z or has a number too large to be exact', async () => {
    for (const tag of ['nightly', 'v0.3.0-beta.1', 'v0.9007199254740993.0']) {
      expect(await updateNotice('0.2.0', answering(200, release(tag)))).toBeNull();
    }
  });

  it('gives up after 3 seconds', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
      const controller = new AbortController();
      controller.abort(new DOMException('The operation timed out.', 'TimeoutError'));
      return controller.signal;
    });
    const hanging = vi.fn<typeof fetch>(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          if (init?.signal?.aborted === true) reject(init.signal.reason as Error);
        }),
    );
    expect(await updateNotice('0.1.0', hanging)).toBeNull();
    expect(timeout).toHaveBeenCalledExactlyOnceWith(3000);
  });
});
