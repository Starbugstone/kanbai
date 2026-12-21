import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TokenProvider } from '@kanbai/forges';
import { dockerUp, type DockerUpRuntime } from './docker-up.js';

const GITHUB_TOKEN = 'gho_githubT0k3nValue1234567890';
const GITLAB_TOKEN = 'glpat-gitlabT0k3nValue12345';
const OTHER_TOKEN = 'glpat-otherT0k3nValue123456';

let home: string;
beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), 'kanbai-docker-up-'));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

// The harness runs on the host's platform, since `home` is a real folder of this machine. The
// rules of each platform, on paths of the other, are in `config-dir.test.ts`.
const WINDOWS = process.platform === 'win32';

/** The environment that puts the user's configuration folders under `folder`. */
function configHomeEnv(folder: string): Record<string, string> {
  return WINDOWS ? { APPDATA: folder } : { XDG_CONFIG_HOME: folder };
}

/** Where KanbAI keeps its configuration with neither `XDG_CONFIG_HOME` nor `APPDATA` set. */
function defaultConfigDir(): string {
  return WINDOWS
    ? path.join(home, 'AppData', 'Roaming', 'kanbai')
    : path.join(home, '.config', 'kanbai');
}

function harness(env: Record<string, string>, tokens: Record<string, string> = {}) {
  const output: string[] = [];
  const runs: { args: readonly string[]; env: Record<string, string | undefined> }[] = [];
  const getToken = vi.fn<TokenProvider['getToken']>((_forge, host) => {
    const token = tokens[host];
    return token === undefined
      ? Promise.reject(new Error('unexpected host'))
      : Promise.resolve(token);
  });
  const runtime: DockerUpRuntime = {
    env: { HOME: home, ...env },
    platform: process.platform,
    homeDir: home,
    networkInterfaces: () => ({
      eth0: [
        {
          address: '192.168.1.20',
          netmask: '255.255.255.0',
          family: 'IPv4',
          mac: '00:00:00:00:00:00',
          internal: false,
          cidr: '192.168.1.20/24',
        },
      ],
    }),
    // Windows gives one address, read through PowerShell; elsewhere the interfaces above.
    windowsLanAddress: () => Promise.resolve(WINDOWS ? '192.168.1.20' : null),
    tokenProvider: { getToken, clearCache: () => undefined },
    docker: (args, dockerEnv) => {
      runs.push({ args, env: dockerEnv });
      return Promise.resolve(0);
    },
    log: (line) => output.push(line),
    warn: (line) => output.push(line),
  };
  const options = {
    composeFile: '/repo/compose.yaml',
    stateDir: path.join(home, 'state'),
  };
  return { runtime, options, runs, output, getToken };
}

async function followRepos(configDir: string): Promise<void> {
  await mkdir(configDir, { recursive: true });
  await writeFile(
    path.join(configDir, 'config.json'),
    JSON.stringify({
      version: 1,
      repos: [
        { forge: 'github', host: 'github.com', path: 'acme/api' },
        { forge: 'gitlab', host: 'gitlab.example.com', path: 'group/web' },
      ],
    }),
  );
}

describe('dockerUp', () => {
  it('starts compose with the tokens in its environment and only their names on disk', async () => {
    const configDir = path.join(home, '.cfg', 'kanbai');
    await followRepos(configDir);
    const { runtime, options, runs, output } = harness(configHomeEnv(path.join(home, '.cfg')), {
      'github.com': GITHUB_TOKEN,
      'gitlab.example.com': GITLAB_TOKEN,
    });

    await expect(dockerUp(options, runtime)).resolves.toBe(0);

    const tokenFile = path.join(options.stateDir, 'compose.tokens.yaml');
    expect(runs).toHaveLength(1);
    const [run] = runs;
    expect(run?.args).toEqual([
      'compose',
      '-f',
      '/repo/compose.yaml',
      '-f',
      tokenFile,
      'up',
      '-d',
      '--build',
    ]);
    expect(run?.env).toMatchObject({
      KANBAI_TOKEN_GITHUB_COM: GITHUB_TOKEN,
      KANBAI_TOKEN_GITLAB_EXAMPLE_COM: GITLAB_TOKEN,
      KANBAI_CONFIG_DIR: configDir,
      KANBAI_POKER_URL: 'http://localhost:4343',
      POKER_PUBLIC_URL: 'http://192.168.1.20:4343',
      POKER_HOST_KEY: expect.stringMatching(/^[\w-]{43}$/) as unknown,
    });
    const override = await readFile(tokenFile, 'utf8');
    expect(JSON.parse(override)).toEqual({
      services: {
        kanbai: { environment: ['KANBAI_TOKEN_GITHUB_COM', 'KANBAI_TOKEN_GITLAB_EXAMPLE_COM'] },
      },
    });
    const printed = output.join('\n');
    for (const secret of [GITHUB_TOKEN, GITLAB_TOKEN, String(run?.env.POKER_HOST_KEY)]) {
      expect(override).not.toContain(secret);
      expect(printed).not.toContain(secret);
    }
    expect(output).toContain('Scrum poker (LAN): http://192.168.1.20:4343');
  });

  it('lists a KANBAI_TOKEN_<HOST> of the host for the container, before its host is followed', async () => {
    const configDir = path.join(home, '.cfg', 'kanbai');
    await followRepos(configDir);
    const { runtime, options, runs } = harness(
      { ...configHomeEnv(path.join(home, '.cfg')), KANBAI_TOKEN_GIT_OTHER_COM: OTHER_TOKEN },
      { 'github.com': GITHUB_TOKEN, 'gitlab.example.com': GITLAB_TOKEN },
    );

    await expect(dockerUp(options, runtime)).resolves.toBe(0);

    expect(runs[0]?.env.KANBAI_TOKEN_GIT_OTHER_COM).toBe(OTHER_TOKEN);
    const override = await readFile(path.join(options.stateDir, 'compose.tokens.yaml'), 'utf8');
    expect(JSON.parse(override)).toEqual({
      services: {
        kanbai: {
          environment: [
            'KANBAI_TOKEN_GITHUB_COM',
            'KANBAI_TOKEN_GITLAB_EXAMPLE_COM',
            'KANBAI_TOKEN_GIT_OTHER_COM',
          ],
        },
      },
    });
  });

  it('reads the hosts of the folder KANBAI_CONFIG_DIR names, the one it mounts', async () => {
    const demoDir = path.join(home, 'demo');
    await followRepos(demoDir);
    const { runtime, options, runs, getToken } = harness(
      { KANBAI_CONFIG_DIR: demoDir },
      { 'github.com': GITHUB_TOKEN, 'gitlab.example.com': GITLAB_TOKEN },
    );

    await dockerUp(options, runtime);

    expect(getToken.mock.calls).toEqual([
      ['github', 'github.com'],
      ['gitlab', 'gitlab.example.com'],
    ]);
    expect(runs[0]?.env.KANBAI_CONFIG_DIR).toBe(demoDir);
  });

  it('refuses two forge hosts sharing one token variable before reading tokens or starting compose', async () => {
    const { runtime, options, runs, getToken } = harness(
      { KANBAI_CONFIG_DIR: home },
      { 'github.com': GITHUB_TOKEN, 'git-lab.example.com': GITLAB_TOKEN },
    );
    const repos = ['git-lab.example.com', 'git.lab.example.com'].map((host) => ({
      forge: 'gitlab',
      host,
      path: 'group/web',
    }));
    await writeFile(path.join(home, 'config.json'), JSON.stringify({ version: 1, repos }));

    await expect(dockerUp(options, runtime)).rejects.toThrow(
      'git-lab.example.com and git.lab.example.com both use KANBAI_TOKEN_GIT_LAB_EXAMPLE_COM',
    );
    expect(getToken).not.toHaveBeenCalled();
    expect(runs).toEqual([]);
  });

  it('asks no forge for a token on the fake forge, and creates the configuration folder', async () => {
    const { runtime, options, runs, getToken } = harness({ KANBAI_FORGE: 'fake' });

    await dockerUp(options, runtime);

    expect(getToken).not.toHaveBeenCalled();
    expect(runs[0]?.env.KANBAI_CONFIG_DIR).toBe(defaultConfigDir());
    await expect(
      readFile(path.join(options.stateDir, 'compose.tokens.yaml'), 'utf8'),
    ).resolves.toBe(`${JSON.stringify({ services: { kanbai: { environment: [] } } }, null, 2)}\n`);
  });

  it('starts nothing when the room address is ambiguous', async () => {
    const { runtime, options, runs, getToken } = harness({ KANBAI_FORGE: 'real' });
    const ambiguous: DockerUpRuntime = {
      ...runtime,
      // Only the interfaces of Linux and macOS can give several addresses. The address is
      // resolved before any file is read, so the posix paths of `home` do not matter here.
      platform: 'linux',
      networkInterfaces: () => ({
        ...runtime.networkInterfaces(),
        wlan0: [
          {
            address: '10.0.0.7',
            netmask: '255.0.0.0',
            family: 'IPv4',
            mac: '00:00:00:00:00:00',
            internal: false,
            cidr: '10.0.0.7/8',
          },
        ],
      }),
    };

    await expect(dockerUp(options, ambiguous)).rejects.toThrow(
      'This machine has several LAN addresses (192.168.1.20, 10.0.0.7).',
    );
    expect(runs).toEqual([]);
    expect(getToken).not.toHaveBeenCalled();
  });

  it('returns the exit code of compose and prints no links when it fails', async () => {
    const { runtime, options, output } = harness({ KANBAI_FORGE: 'fake' });

    await expect(
      dockerUp(options, { ...runtime, docker: () => Promise.resolve(17) }),
    ).resolves.toBe(17);
    expect(output).toEqual([]);
  });
});
