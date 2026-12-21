import { describe, expect, it, vi } from 'vitest';
import type { ForgeKind } from '@kanbai/core';
import { TokenError } from './errors.js';
import { createTokenProvider, tokenEnvVarName, type ExecFileLike } from './token.js';

// The default provider uses `child_process.execFile`: replace it, so no test runs the real CLIs.
const nodeExecFile = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', () => ({ execFile: nodeExecFile }));

const TOKEN = 'gho_s3cr3tT0k3nValue1234567890';
const GITLAB_TOKEN = 'glpat-s3cr3tT0k3nValue12345';

interface Answer {
  stdout?: string;
  stderr?: string;
  /** `ENOENT` (or another spawn error), or an exit code. */
  code?: string | number;
  killed?: boolean;
}

/** A fake `execFile` answering by command line (`gh auth token --hostname github.com`). */
function fakeExecFile(answers: Record<string, Answer>) {
  const calls: string[] = [];
  const execFile = vi.fn<ExecFileLike>((file, args, _options, callback) => {
    const command = [file, ...args].join(' ');
    calls.push(command);
    const answer = answers[command];
    if (answer === undefined) {
      throw new Error(`Unexpected command: ${command}`);
    }
    const { stdout = '', stderr = '', code, killed } = answer;
    // Like Node's, the error carries the CLI output, which may hold the token.
    const error =
      code === undefined && !killed
        ? null
        : Object.assign(new Error(`Command failed: ${command}\n${stderr}`), {
            code: code ?? null,
            killed: killed ?? false,
            stdout,
            stderr,
          });
    queueMicrotask(() => callback(error, stdout, stderr));
  });
  return { execFile, calls };
}

type ExecFileCallback = Parameters<ExecFileLike>[3];

const enoent: Answer = { code: 'ENOENT' };

async function authError(promise: Promise<unknown>): Promise<TokenError> {
  const error = await promise.then(
    () => expect.unreachable('expected an error'),
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(TokenError);
  return error as TokenError;
}

describe('createTokenProvider', () => {
  it('asks the CLI through child_process.execFile by default', async () => {
    nodeExecFile.mockImplementation(
      (_file: string, _args: string[], _options: unknown, callback: ExecFileCallback) => {
        callback(
          null,
          `${TOKEN}
`,
          '',
        );
      },
    );

    await expect(createTokenProvider().getToken('github', 'github.example.org')).resolves.toBe(
      TOKEN,
    );
    expect(nodeExecFile).toHaveBeenCalledWith(
      'gh',
      ['auth', 'token', '--hostname', 'github.example.org'],
      expect.objectContaining({ timeout: 10_000 }),
      expect.any(Function),
    );
  });
});

describe('getToken with gh', () => {
  const command = 'gh auth token --hostname github.com';

  it('returns the token printed by gh auth token, trimmed', async () => {
    const { execFile } = fakeExecFile({ [command]: { stdout: `${TOKEN}\n` } });
    const provider = createTokenProvider({ execFile, env: {} });

    await expect(provider.getToken('github', 'github.com')).resolves.toBe(TOKEN);
  });

  it('runs gh without a shell, with a 10 s timeout', async () => {
    const { execFile } = fakeExecFile({ [command]: { stdout: TOKEN } });
    await createTokenProvider({ execFile, env: {} }).getToken('github', 'github.com');

    expect(execFile).toHaveBeenCalledWith(
      'gh',
      ['auth', 'token', '--hostname', 'github.com'],
      expect.objectContaining({ timeout: 10_000 }),
      expect.any(Function),
    );
    expect(execFile.mock.calls[0]?.[2]).not.toHaveProperty('shell');
  });

  it('asks gh for the host given, normalized', async () => {
    const { execFile, calls } = fakeExecFile({
      'gh auth token --hostname github.example.com': { stdout: TOKEN },
    });
    await createTokenProvider({ execFile, env: {} }).getToken('github', ' GitHub.Example.com ');

    expect(calls).toEqual(['gh auth token --hostname github.example.com']);
  });

  it('tells how to install gh when it is missing', async () => {
    const { execFile } = fakeExecFile({ [command]: enoent });
    const error = await authError(
      createTokenProvider({ execFile, env: {} }).getToken('github', 'github.com'),
    );

    expect(error.code).toBe('cli-missing');
    expect(error.message).toContain('Install the GitHub CLI: https://cli.github.com');
  });

  it('tells how to log in when gh has no token for the host', async () => {
    const { execFile } = fakeExecFile({
      'gh auth token --hostname github.example.com': {
        code: 1,
        stderr: 'no oauth token found for github.example.com',
      },
    });
    const error = await authError(
      createTokenProvider({ execFile, env: {} }).getToken('github', 'github.example.com'),
    );

    expect(error.code).toBe('not-logged-in');
    expect(error.message).toContain('Run: gh auth login --hostname github.example.com');
    expect({ forge: error.forge, host: error.host }).toEqual({
      forge: 'github',
      host: 'github.example.com',
    });
  });

  it('tells to upgrade a gh too old to have gh auth token', async () => {
    const { execFile } = fakeExecFile({
      [command]: { code: 1, stderr: 'unknown command "token" for "gh auth"\n' },
    });
    const error = await authError(
      createTokenProvider({ execFile, env: {} }).getToken('github', 'github.com'),
    );

    expect(error.code).toBe('cli-failed');
    expect(error.message).toContain('KanbAI needs gh 2.17 or later');
    expect(error.message).not.toContain('gh auth login');
  });

  it('treats an empty output as not logged in', async () => {
    const { execFile } = fakeExecFile({ [command]: { stdout: '  \n' } });
    const error = await authError(
      createTokenProvider({ execFile, env: {} }).getToken('github', 'github.com'),
    );

    expect(error.code).toBe('not-logged-in');
  });

  it('reports a CLI that does not answer in time', async () => {
    const { execFile } = fakeExecFile({ [command]: { killed: true } });
    const error = await authError(
      createTokenProvider({ execFile, env: {} }).getToken('github', 'github.com'),
    );

    expect(error.code).toBe('timeout');
    expect(error.message).toBe('The GitHub CLI (gh) did not answer within 10 s.');
  });
});

describe('getToken with glab', () => {
  const configGet = 'glab config get token --host gitlab.example.com';
  const authStatus = 'glab auth status --hostname gitlab.example.com --show-token';

  it('returns the token printed by glab config get token', async () => {
    const { execFile, calls } = fakeExecFile({ [configGet]: { stdout: `${GITLAB_TOKEN}\n` } });
    const provider = createTokenProvider({ execFile, env: {} });

    await expect(provider.getToken('gitlab', 'gitlab.example.com')).resolves.toBe(GITLAB_TOKEN);
    expect(calls).toEqual([configGet]);
  });

  it.each([
    [
      'current glab',
      `gitlab.example.com\n  ✓ Logged in to gitlab.example.com as jane (keyring)\n  ✓ Token found in operating system keyring: ${GITLAB_TOKEN}\n`,
    ],
    [
      'older glab',
      `gitlab.example.com\n  ✓ Logged in to gitlab.example.com as jane (/home/jane/.config/glab-cli/config.yml)\n  ✓ Token: ${GITLAB_TOKEN}\n`,
    ],
  ])(
    'falls back to glab auth status --show-token when config get prints nothing (%s)',
    async (_version, stderr) => {
      const { execFile, calls } = fakeExecFile({
        [configGet]: { stdout: '' },
        [authStatus]: { stderr },
      });
      const provider = createTokenProvider({ execFile, env: {} });

      await expect(provider.getToken('gitlab', 'gitlab.example.com')).resolves.toBe(GITLAB_TOKEN);
      expect(calls).toEqual([configGet, authStatus]);
    },
  );

  it('tells how to install glab when it is missing', async () => {
    const { execFile } = fakeExecFile({ [configGet]: enoent });
    const error = await authError(
      createTokenProvider({ execFile, env: {} }).getToken('gitlab', 'gitlab.example.com'),
    );

    expect(error.code).toBe('cli-missing');
    expect(error.message).toContain('Install the GitLab CLI: https://gitlab.com/gitlab-org/cli');
  });

  it('tells how to log in when the host is not authenticated', async () => {
    const { execFile } = fakeExecFile({
      [configGet]: { stdout: '' },
      [authStatus]: {
        code: 1,
        stderr:
          'x gitlab.example.com has not been authenticated with glab; run `glab auth login --hostname gitlab.example.com` to authenticate',
      },
    });
    const error = await authError(
      createTokenProvider({ execFile, env: {} }).getToken('gitlab', 'gitlab.example.com'),
    );

    expect(error.code).toBe('not-logged-in');
    expect(error.message).toContain('Run: glab auth login --hostname gitlab.example.com');
  });

  it('treats a status without token as not logged in', async () => {
    const { execFile } = fakeExecFile({
      [configGet]: { stdout: '\n' },
      [authStatus]: {
        stderr:
          'gitlab.example.com\n  ! No token found (checked config file, keyring, and environment variables).\n',
      },
    });
    const error = await authError(
      createTokenProvider({ execFile, env: {} }).getToken('gitlab', 'gitlab.example.com'),
    );

    expect(error.code).toBe('not-logged-in');
  });

  it('does not take a masked token for a token', async () => {
    const { execFile } = fakeExecFile({
      [configGet]: { stdout: '' },
      [authStatus]: { stderr: '  ✓ Token found in config file: **************************\n' },
    });
    const error = await authError(
      createTokenProvider({ execFile, env: {} }).getToken('gitlab', 'gitlab.example.com'),
    );

    expect(error.code).toBe('not-logged-in');
  });
});

describe('in Docker (KANBAI_DOCKER=1)', () => {
  it('takes the KANBAI_TOKEN_<HOST> of the host', async () => {
    const { execFile } = fakeExecFile({});
    const provider = createTokenProvider({
      execFile,
      env: { KANBAI_DOCKER: '1', KANBAI_TOKEN_GITLAB_EXAMPLE_COM: GITLAB_TOKEN },
    });

    await expect(provider.getToken('gitlab', 'gitlab.example.com')).resolves.toBe(GITLAB_TOKEN);
  });

  it('runs no CLI without one, and says how to give the container a token', async () => {
    const { execFile } = fakeExecFile({
      'glab config get token --host gitlab.example.com': { stdout: GITLAB_TOKEN },
    });
    const provider = createTokenProvider({ execFile, env: { KANBAI_DOCKER: '1' } });

    const error = await provider.getToken('gitlab', 'gitlab.example.com').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TokenError);
    expect(error).toMatchObject({
      code: 'no-token-variable',
      forge: 'gitlab',
      host: 'gitlab.example.com',
      message:
        'KanbAI runs in Docker and has no token for gitlab.example.com. On the host machine, run `glab auth login --hostname gitlab.example.com` then `kanbai repo add <url>` for a repository of gitlab.example.com, or set KANBAI_TOKEN_GITLAB_EXAMPLE_COM. Then run ./docker-up.sh again.',
    });
    expect(execFile).not.toHaveBeenCalled();
  });

  it('is off for another value', async () => {
    const { execFile } = fakeExecFile({
      'glab config get token --host gitlab.example.com': { stdout: GITLAB_TOKEN },
    });
    const provider = createTokenProvider({ execFile, env: { KANBAI_DOCKER: 'true' } });

    await expect(provider.getToken('gitlab', 'gitlab.example.com')).resolves.toBe(GITLAB_TOKEN);
  });
});

describe('env override', () => {
  it('names the variable after the host', () => {
    expect(tokenEnvVarName('github.com')).toBe('KANBAI_TOKEN_GITHUB_COM');
    expect(tokenEnvVarName('gitlab.example.com:8443')).toBe('KANBAI_TOKEN_GITLAB_EXAMPLE_COM_8443');
    expect(tokenEnvVarName('My-Git.example.com')).toBe('KANBAI_TOKEN_MY_GIT_EXAMPLE_COM');
  });

  it('takes precedence over the CLI, which is not run', async () => {
    const { execFile } = fakeExecFile({});
    const provider = createTokenProvider({
      execFile,
      env: { KANBAI_TOKEN_GITLAB_EXAMPLE_COM: ` ${GITLAB_TOKEN} ` },
    });

    await expect(provider.getToken('gitlab', 'gitlab.example.com')).resolves.toBe(GITLAB_TOKEN);
    expect(execFile).not.toHaveBeenCalled();
  });

  it('applies to its host only', async () => {
    const { execFile } = fakeExecFile({ 'gh auth token --hostname github.com': { stdout: TOKEN } });
    const provider = createTokenProvider({
      execFile,
      env: { KANBAI_TOKEN_GITHUB_EXAMPLE_COM: 'other' },
    });

    await expect(provider.getToken('github', 'github.com')).resolves.toBe(TOKEN);
  });

  it('is ignored when empty', async () => {
    const { execFile } = fakeExecFile({ 'gh auth token --hostname github.com': { stdout: TOKEN } });
    const provider = createTokenProvider({ execFile, env: { KANBAI_TOKEN_GITHUB_COM: ' ' } });

    await expect(provider.getToken('github', 'github.com')).resolves.toBe(TOKEN);
  });
});

describe('token cache', () => {
  it('runs the CLI once per host and forge', async () => {
    const { execFile, calls } = fakeExecFile({
      'gh auth token --hostname github.com': { stdout: TOKEN },
      'gh auth token --hostname github.example.com': { stdout: 'ghp_other' },
    });
    const provider = createTokenProvider({ execFile, env: {} });

    const tokens = await Promise.all([
      provider.getToken('github', 'github.com'),
      provider.getToken('github', 'github.com'),
      provider.getToken('github', 'GitHub.com'),
      provider.getToken('github', 'github.example.com'),
    ]);

    expect(tokens).toEqual([TOKEN, TOKEN, TOKEN, 'ghp_other']);
    expect(calls).toEqual([
      'gh auth token --hostname github.com',
      'gh auth token --hostname github.example.com',
    ]);
  });

  it('does not cache a failure, so logging in and retrying works', async () => {
    const answers: Record<string, Answer> = {
      'gh auth token --hostname github.com': { code: 1 },
    };
    const { execFile } = fakeExecFile(answers);
    const provider = createTokenProvider({ execFile, env: {} });

    await authError(provider.getToken('github', 'github.com'));
    answers['gh auth token --hostname github.com'] = { stdout: TOKEN };

    await expect(provider.getToken('github', 'github.com')).resolves.toBe(TOKEN);
  });

  it('runs the CLI again after clearCache', async () => {
    const { execFile, calls } = fakeExecFile({
      'gh auth token --hostname github.com': { stdout: TOKEN },
    });
    const provider = createTokenProvider({ execFile, env: {} });

    await provider.getToken('github', 'github.com');
    provider.clearCache();
    await provider.getToken('github', 'github.com');

    expect(calls).toHaveLength(2);
  });
});

describe('token secrecy', () => {
  it.each<[string, ForgeKind, Record<string, Answer>]>([
    [
      'gh fails after printing a token',
      'github',
      {
        'gh auth token --hostname github.com': {
          code: 1,
          stdout: TOKEN,
          stderr: `error: ${TOKEN}`,
        },
      },
    ],
    [
      'glab status fails after printing a token',
      'gitlab',
      {
        'glab config get token --host github.com': { stdout: '' },
        'glab auth status --hostname github.com --show-token': {
          code: 1,
          stderr: `  ✓ Token found in config file: ${GITLAB_TOKEN}\n  x API call failed: 401 ${GITLAB_TOKEN}`,
        },
      },
    ],
    [
      'glab cannot be started',
      'gitlab',
      { 'glab config get token --host github.com': { code: 'EACCES', stdout: GITLAB_TOKEN } },
    ],
    [
      'glab times out after printing a token',
      'gitlab',
      { 'glab config get token --host github.com': { killed: true, stdout: GITLAB_TOKEN } },
    ],
  ])('keeps the token out of the error when %s', async (_case, forge, answers) => {
    const { execFile } = fakeExecFile(answers);
    const error = await authError(
      createTokenProvider({ execFile, env: {} }).getToken(forge, 'github.com'),
    );

    const exposed = [error.message, String(error), error.stack ?? '', JSON.stringify(error)].join(
      '\n',
    );
    expect(exposed).not.toContain(TOKEN);
    expect(exposed).not.toContain(GITLAB_TOKEN);
    expect(error.cause).toBeUndefined();
  });
});
