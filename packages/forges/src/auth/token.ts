import { execFile as nodeExecFile } from 'node:child_process';
import type { ForgeKind } from '@kanbai/core';
import { loginCommand } from '../errors.js';
import { TokenError } from './errors.js';
import { createTimedReads } from '../timed-reads.js';
import { normalizeHost } from './host.js';

/** Time given to `gh` / `glab` to answer. */
const CLI_TIMEOUT_MS = 10_000;

/** The subset of `child_process.execFile` used here, so tests can replace it. */
export type ExecFileLike = (
  file: string,
  args: readonly string[],
  options: { timeout: number; windowsHide: boolean; encoding: 'utf8' },
  callback: (error: ExecFileError | null, stdout: string, stderr: string) => void,
) => unknown;

/** Fields of the error `execFile` passes to its callback. */
interface ExecFileError extends Error {
  /** `ENOENT` when the program is not found; the exit code (a number) when it failed. */
  code?: string | number | null | undefined;
  killed?: boolean | undefined;
  signal?: string | null | undefined;
}

export interface TokenProviderOptions {
  /** Defaults to `child_process.execFile`. */
  execFile?: ExecFileLike;
  /** Defaults to `process.env`. */
  env?: Readonly<Record<string, string | undefined>>;
}

export interface TokenProvider {
  /**
   * Returns the token for a forge host. Order: env `KANBAI_TOKEN_<HOST>`, then the official CLI
   * (`gh` / `glab`), except in Docker (`KANBAI_DOCKER=1`), whose image has neither. CLI tokens are
   * cached in memory for the life of the provider.
   */
  getToken(forge: ForgeKind, host: string): Promise<string>;
  /** Forgets cached tokens, e.g. after the user logged in again. */
  clearCache(): void;
}

/**
 * Name of the env variable that overrides the token of a host: `KANBAI_TOKEN_` followed by the
 * host upper-cased, with every non-alphanumeric character replaced by `_`
 * (`github.com` → `KANBAI_TOKEN_GITHUB_COM`).
 */
export function tokenEnvVarName(host: string): string {
  return `KANBAI_TOKEN_${normalizeHost(host)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '_')}`;
}

export function createTokenProvider(options: TokenProviderOptions = {}): TokenProvider {
  const execFile: ExecFileLike = options.execFile ?? nodeExecFile;
  const env = options.env ?? process.env;
  const inDocker = env.KANBAI_DOCKER === '1';
  // A failure is not kept: the user may log in and retry in the same process.
  let tokens = createTimedReads<string>(Infinity);

  function run(file: string, args: readonly string[]): Promise<CliResult> {
    return new Promise((resolve) => {
      execFile(
        file,
        args,
        { timeout: CLI_TIMEOUT_MS, windowsHide: true, encoding: 'utf8' },
        (error, stdout, stderr) => {
          resolve({ error, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
        },
      );
    });
  }

  function fromCli(forge: ForgeKind, host: string): Promise<string> {
    return forge === 'github' ? githubToken(run, host) : gitlabToken(run, host);
  }

  return {
    getToken(forge, rawHost) {
      const host = normalizeHost(rawHost);
      const override = env[tokenEnvVarName(host)]?.trim();
      if (override) {
        return Promise.resolve(override);
      }
      if (inDocker) {
        return Promise.reject(noTokenInDocker(forge, host));
      }
      return tokens.read(`${forge} ${host}`, () => fromCli(forge, host));
    },
    clearCache() {
      tokens = createTimedReads<string>(Infinity);
    },
  };
}

interface CliResult {
  error: ExecFileError | null;
  stdout: string;
  stderr: string;
}

type Run = (file: string, args: readonly string[]) => Promise<CliResult>;

const CLIS = {
  github: {
    program: 'gh',
    name: 'GitHub CLI',
    installUrl: 'https://cli.github.com',
  },
  gitlab: {
    program: 'glab',
    name: 'GitLab CLI',
    installUrl: 'https://gitlab.com/gitlab-org/cli',
  },
} as const;

function loginHint(forge: ForgeKind, host: string): string {
  return `Run: ${loginCommand(forge, host)}`;
}

/**
 * `gh auth token --hostname <host>` prints the token on stdout, or exits 1 when logged out. It
 * exists since gh 2.17; older versions answer `unknown command "token"`.
 */
async function githubToken(run: Run, host: string): Promise<string> {
  const result = await run('gh', ['auth', 'token', '--hostname', host]);
  failOnSpawnError('github', host, result);
  const token = result.stdout.trim();
  // stderr only picks the error; it never goes into the message.
  if (result.error && /unknown command/i.test(result.stderr)) {
    throw new TokenError(
      'cli-failed',
      `The installed GitHub CLI (gh) is too old: KanbAI needs gh 2.17 or later. Install the GitHub CLI: ${CLIS.github.installUrl}`,
      { forge: 'github', host },
    );
  }
  if (result.error || token === '') {
    throw notLoggedIn('github', host);
  }
  return token;
}

/**
 * GitLab, checked against the glab sources (v1.133):
 *
 * 1. `glab config get token --host <host>` prints the token on stdout. It reads the
 *    `GITLAB_TOKEN` env variable, the config file and, in recent versions, the OS keyring
 *    (where `glab auth login` now stores tokens by default). When nothing is set it prints
 *    nothing and exits 0.
 * 2. Fallback when it printed nothing (older glab versions do not read the keyring there):
 *    `glab auth status --hostname <host> --show-token`, which writes its report on stderr with a
 *    line `✓ Token found in <storage>: <token>` (older versions: `✓ Token: <token>`), and exits
 *    non-zero when the host is not authenticated.
 */
async function gitlabToken(run: Run, host: string): Promise<string> {
  const configResult = await run('glab', ['config', 'get', 'token', '--host', host]);
  failOnSpawnError('gitlab', host, configResult);
  const configToken = configResult.error ? '' : configResult.stdout.trim();
  if (configToken !== '') {
    return configToken;
  }

  const statusResult = await run('glab', ['auth', 'status', '--hostname', host, '--show-token']);
  failOnSpawnError('gitlab', host, statusResult);
  const statusToken = parseGlabStatusToken(`${statusResult.stdout}\n${statusResult.stderr}`);
  if (statusResult.error || statusToken === null) {
    throw notLoggedIn('gitlab', host);
  }
  return statusToken;
}

const GLAB_TOKEN_LINE = /\bToken(?: found in [^:\n]*)?:\s*(\S+)/;

function parseGlabStatusToken(output: string): string | null {
  const token = GLAB_TOKEN_LINE.exec(output)?.[1];
  // Without --show-token (or on a version that ignores it) glab masks the token with `*`.
  if (token === undefined || /^\*+$/.test(token)) {
    return null;
  }
  return token;
}

/** Throws when the CLI could not run at all: not installed, or too slow. */
function failOnSpawnError(forge: ForgeKind, host: string, result: CliResult): void {
  const { error } = result;
  if (!error) return;
  const cli = CLIS[forge];
  if (error.code === 'ENOENT') {
    throw new TokenError(
      'cli-missing',
      `The ${cli.name} (${cli.program}) is not installed or not on the PATH. Install the ${cli.name}: ${cli.installUrl}`,
      { forge, host },
    );
  }
  if (error.killed || error.code === 'ETIMEDOUT') {
    throw new TokenError(
      'timeout',
      `The ${cli.name} (${cli.program}) did not answer within ${CLI_TIMEOUT_MS / 1000} s.`,
      { forge, host },
    );
  }
  if (typeof error.code === 'string') {
    // Spawn failures other than ENOENT (EACCES…). The message names the program, never its output.
    throw new TokenError(
      'cli-failed',
      `The ${cli.name} (${cli.program}) could not be started (${error.code}).`,
      { forge, host },
    );
  }
}

function noTokenInDocker(forge: ForgeKind, host: string): TokenError {
  return new TokenError(
    'no-token-variable',
    `KanbAI runs in Docker and has no token for ${host}. On the host machine, run \`${loginCommand(forge, host)}\` then \`kanbai repo add <url>\` for a repository of ${host}, or set ${tokenEnvVarName(host)}. Then run ./docker-up.sh again.`,
    { forge, host },
  );
}

function notLoggedIn(forge: ForgeKind, host: string): TokenError {
  const cli = CLIS[forge];
  return new TokenError(
    'not-logged-in',
    `The ${cli.name} (${cli.program}) has no token for ${host}. ${loginHint(forge, host)}`,
    { forge, host },
  );
}
