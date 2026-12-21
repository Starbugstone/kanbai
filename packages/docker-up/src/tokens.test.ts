import { describe, expect, it, vi } from 'vitest';
import type { RepoRef, UserConfig } from '@kanbai/core';
import { createTokenProvider, type ExecFileLike } from '@kanbai/forges';
import { collectForgeTokens } from './tokens.js';

const GITHUB_TOKEN = 'gho_githubT0k3nValue1234567890';
const GITLAB_TOKEN = 'glpat-gitlabT0k3nValue12345';

function cli(answers: Record<string, { stdout?: string; stderr?: string; exitCode?: number }>) {
  const calls: string[] = [];
  const execFile = vi.fn<ExecFileLike>((file, args, _options, callback) => {
    const command = [file, ...args].join(' ');
    calls.push(command);
    const answer = answers[command];
    const error =
      answer === undefined
        ? Object.assign(new Error(`spawn ${file} ENOENT`), { code: 'ENOENT' })
        : answer.exitCode === undefined
          ? null
          : Object.assign(new Error(`Command failed: ${command}`), { code: answer.exitCode });
    queueMicrotask(() => callback(error, answer?.stdout ?? '', answer?.stderr ?? ''));
  });
  return { execFile, calls };
}

function config(...repos: RepoRef[]): UserConfig {
  return { version: 1, repos };
}

describe('collectForgeTokens', () => {
  it('names each variable as KanbAI reads it, a host with a port included', async () => {
    const { execFile } = cli({
      'gh auth token --hostname github.com': { stdout: `${GITHUB_TOKEN}\n` },
      'glab config get token --host gitlab.example.com:8443': { stdout: `${GITLAB_TOKEN}\n` },
    });
    const tokens = await collectForgeTokens(
      config(
        { forge: 'github', host: 'github.com', path: 'acme/api' },
        { forge: 'gitlab', host: 'GitLab.example.com:8443', path: 'group/web' },
        { forge: 'gitlab', host: 'gitlab.example.com:8443', path: 'group/mobile' },
      ),
      createTokenProvider({ execFile, env: {} }),
      {},
    );
    expect([...tokens.variables]).toEqual([
      ['KANBAI_TOKEN_GITHUB_COM', GITHUB_TOKEN],
      ['KANBAI_TOKEN_GITLAB_EXAMPLE_COM_8443', GITLAB_TOKEN],
    ]);
    expect(tokens.warnings).toEqual([]);
  });

  it('takes a KANBAI_TOKEN_<HOST> of the environment before the CLI', async () => {
    const { execFile, calls } = cli({});
    const env = { KANBAI_TOKEN_GITHUB_COM: GITHUB_TOKEN, KANBAI_TOKEN_GITLAB_COM: GITLAB_TOKEN };
    const tokens = await collectForgeTokens(
      config({ forge: 'gitlab', host: 'gitlab.com', path: 'acme/web' }),
      createTokenProvider({ execFile, env }),
      env,
    );
    expect(Object.fromEntries(tokens.variables)).toEqual({
      KANBAI_TOKEN_GITHUB_COM: GITHUB_TOKEN,
      KANBAI_TOKEN_GITLAB_COM: GITLAB_TOKEN,
    });
    expect(calls).toEqual([]);
  });

  it('falls back to glab auth status --show-token for an older glab', async () => {
    const { execFile, calls } = cli({
      'glab config get token --host gitlab.com': { stdout: '' },
      'glab auth status --hostname gitlab.com --show-token': {
        stderr: `gitlab.com\n  ✓ Logged in to gitlab.com as ada\n  ✓ Token: ${GITLAB_TOKEN}\n`,
      },
    });
    const tokens = await collectForgeTokens(
      config({ forge: 'gitlab', host: 'gitlab.com', path: 'acme/web' }),
      createTokenProvider({ execFile, env: {} }),
      {},
    );
    expect(tokens.variables.get('KANBAI_TOKEN_GITLAB_COM')).toBe(GITLAB_TOKEN);
    expect(calls).toContain('glab auth status --hostname gitlab.com --show-token');
  });

  it('warns about a followed host without a token, and leaves it out', async () => {
    const { execFile } = cli({
      'gh auth token --hostname github.com': { exitCode: 1, stderr: 'not logged in' },
    });
    const tokens = await collectForgeTokens(
      config({ forge: 'github', host: 'github.com', path: 'acme/api' }),
      createTokenProvider({ execFile, env: {} }),
      {},
    );
    expect(tokens.variables.size).toBe(0);
    expect(tokens.warnings).toEqual([
      'The GitHub CLI (gh) has no token for github.com. Run: gh auth login --hostname github.com',
    ]);
  });

  it('gives github.com its token before any repository is followed, silently without one', async () => {
    const found = await collectForgeTokens(
      config(),
      createTokenProvider({
        execFile: cli({ 'gh auth token --hostname github.com': { stdout: GITHUB_TOKEN } }).execFile,
        env: {},
      }),
      {},
    );
    expect(Object.fromEntries(found.variables)).toEqual({ KANBAI_TOKEN_GITHUB_COM: GITHUB_TOKEN });

    const missing = await collectForgeTokens(
      config(),
      createTokenProvider({ execFile: cli({}).execFile, env: {} }),
      {},
    );
    expect(missing).toEqual({ variables: new Map(), warnings: [] });
  });

  it('passes every other KANBAI_TOKEN_<HOST> of the environment, for a host not followed yet', async () => {
    const env = {
      KANBAI_TOKEN_GITLAB_EXAMPLE_COM: ` ${GITLAB_TOKEN} `,
      KANBAI_TOKEN_EMPTY_EXAMPLE_COM: ' ',
      KANBAI_TOKEN_: 'no host',
      KANBAI_TOKENS: 'not a token variable',
      HOME: '/home/ada',
    };
    const { execFile } = cli({ 'gh auth token --hostname github.com': { stdout: GITHUB_TOKEN } });
    const tokens = await collectForgeTokens(
      config({ forge: 'github', host: 'github.com', path: 'acme/api' }),
      createTokenProvider({ execFile, env }),
      env,
    );
    expect(Object.fromEntries(tokens.variables)).toEqual({
      KANBAI_TOKEN_GITHUB_COM: GITHUB_TOKEN,
      KANBAI_TOKEN_GITLAB_EXAMPLE_COM: GITLAB_TOKEN,
    });
    expect(tokens.warnings).toEqual([]);
  });
});
