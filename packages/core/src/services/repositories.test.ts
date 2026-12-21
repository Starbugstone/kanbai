import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_REPO_RULES_YAML, type RepoRules } from '../config/repo-rules.js';
import {
  createFileUserConfigStore,
  emptyUserConfig,
  readUserConfig,
  writeUserConfig,
  type UserConfig,
  type UserConfigStore,
} from '../config/user-config.js';
import type { ForgeKind, RepoRef } from '../domain/types.js';
import { ForgeAuthError } from '../forge/errors.js';
import { createFakeForge, type FakeForge } from '../forge/fake-forge.js';
import type { FakeForgeSeed } from '../forge/fake-forge-seed.js';
import type { ForgeClient } from '../forge/forge-client.js';
import type { ProvisionLabelsResult } from './labels.js';
import type { LabelProvisioner } from './label-provisioning.js';
import { createRepositoryService } from './repositories.js';

const RULES_YAML = `version: 1
types:
  bugfix: { storyPoints: optional }
`;
const RULES: RepoRules = {
  version: 1,
  types: { bugfix: { storyPoints: 'optional' } },
};

const NO_LABELS: ProvisionLabelsResult = { created: [], caseConflicts: [] };

const API: RepoRef = { forge: 'github', host: 'github.com', path: 'acme/api' };
const WEB: RepoRef = { forge: 'gitlab', host: 'gitlab.example.com', path: 'group/sub/web' };

const githubSeed: FakeForgeSeed = {
  repos: [
    { path: 'acme/api', files: { '.kanbai.yaml': RULES_YAML } },
    { path: 'acme/bare', defaultBranch: 'trunk' },
    {
      path: 'acme/broken',
      files: { '.kanbai.yaml': 'version: 2\ntypes:\n  Bug: {}\n' },
    },
  ],
};
const gitlabSeed: FakeForgeSeed = {
  forge: 'gitlab',
  host: 'gitlab.example.com',
  repos: [{ path: 'group/sub/web', files: { '.kanbai.yaml': RULES_YAML } }],
};

function memoryStore(initial: UserConfig = emptyUserConfig()) {
  let current = initial;
  const store: UserConfigStore & { writes: number; current(): UserConfig } = {
    writes: 0,
    current: () => current,
    read: () => Promise.resolve(current),
    write: (config) => {
      store.writes += 1;
      current = config;
      return Promise.resolve();
    },
  };
  return store;
}

/** A service over two fake forges. `forges` can be replaced to simulate changes on the forge. */
function setup(initial?: UserConfig) {
  const forges = new Map<string, ForgeClient>([
    ['github:github.com', createFakeForge(githubSeed)],
    ['gitlab:gitlab.example.com', createFakeForge(gitlabSeed)],
  ]);
  const forgeProvider = vi.fn((forge: ForgeKind, host: string): ForgeClient => {
    const client = forges.get(`${forge}:${host}`);
    if (client === undefined) {
      throw new Error(`no fake forge for ${forge}:${host}`);
    }
    return client;
  });
  const provisionLabels = vi.fn<LabelProvisioner>(() => Promise.resolve(NO_LABELS));
  const config = memoryStore(initial);
  const service = createRepositoryService({ config, forgeProvider, provisionLabels });
  return { service, config, forges, forgeProvider, provisionLabels };
}

describe('RepositoryService.follow', () => {
  it('follows a repository with valid rules, saves it and provisions its labels', async () => {
    const { service, config, provisionLabels, forges } = setup();

    const result = await service.follow({ host: 'github.com', path: 'acme/api' });

    expect(result).toEqual({
      ok: true,
      repo: API,
      rules: RULES,
      alreadyFollowed: false,
      labels: NO_LABELS,
    });
    expect(config.current().repos).toEqual([API]);
    expect(provisionLabels).toHaveBeenCalledWith(forges.get('github:github.com'), API, RULES);
  });

  it('follows a repository whose rules still give approvals, and keeps reading them', async () => {
    const { service, config, forges } = setup();
    forges.set(
      'github:github.com',
      createFakeForge({
        repos: [
          {
            path: 'acme/api',
            files: {
              '.kanbai.yaml':
                'version: 1\ntypes:\n  bugfix: { approvals: 2, storyPoints: optional }\n',
            },
          },
        ],
      }),
    );

    expect(await service.follow({ host: 'github.com', path: 'acme/api' })).toMatchObject({
      ok: true,
      repo: API,
      rules: RULES,
    });
    expect(config.current().repos).toEqual([API]);
    service.refresh();
    expect(await service.getRules(API)).toEqual({ ok: true, rules: RULES });
  });

  it('detects the forge of gitlab.com', async () => {
    const { service, forges } = setup();
    forges.set(
      'gitlab:gitlab.com',
      createFakeForge({
        forge: 'gitlab',
        host: 'gitlab.com',
        repos: [{ path: 'g/p', files: { '.kanbai.yaml': RULES_YAML } }],
      }),
    );
    const result = await service.follow({ host: 'GitLab.com', path: '/g/p/' });
    expect(result).toMatchObject({
      ok: true,
      repo: { forge: 'gitlab', host: 'gitlab.com', path: 'g/p' },
    });
  });

  it('follows a self-hosted repository when the forge kind is given', async () => {
    const { service, config } = setup();
    const result = await service.follow({
      forge: 'gitlab',
      host: 'gitlab.example.com',
      path: 'group/sub/web',
    });
    expect(result).toMatchObject({ ok: true, repo: WEB });
    expect(config.current().repos).toEqual([WEB]);
  });

  it.each([
    'gitlab.com@evil.example',
    'oauth2:glpat-s3cr3t@gitlab.com',
    'gitlab.com/evil',
    'gitlab.com?x=1',
    'gitlab.com#x',
    'gitlab .com',
    'gitlab.com:99999',
  ])('refuses the host %j, which is not a host name with an optional port', async (host) => {
    const { service, config, forgeProvider } = setup();
    const result = await service.follow({ forge: 'gitlab', host, path: 'acme/api' });
    expect(result).toMatchObject({ ok: false, code: 'invalid-host' });
    if (!result.ok) {
      expect(result.message).toContain('is not a forge host');
      expect(result.message).not.toContain('s3cr3t');
      expect(JSON.stringify(result.details)).not.toContain('s3cr3t');
    }
    expect(forgeProvider).not.toHaveBeenCalled();
    expect(config.writes).toBe(0);
  });

  it('accepts a host with a port, an IPv4 or a bracketed IPv6 address', async () => {
    const { service, forgeProvider } = setup();
    const hosts = ['gitlab.example.com:8443', '10.0.0.5', '[::1]:8443', 'localhost'];
    for (const host of hosts) {
      // The test setup has no forge for these hosts: reaching it is what matters here.
      await service.follow({ forge: 'gitlab', host, path: 'acme/api' }).catch(() => undefined);
    }
    expect(forgeProvider.mock.calls.map(([, host]) => host)).toEqual(hosts);
  });

  it('refuses a self-hosted host without forge kind', async () => {
    const { service, config, forgeProvider } = setup();
    const result = await service.follow({ host: 'gitlab.example.com', path: 'group/sub/web' });
    expect(result).toMatchObject({
      ok: false,
      code: 'forge-required',
      details: { host: 'gitlab.example.com' },
    });
    expect(forgeProvider).not.toHaveBeenCalled();
    expect(config.writes).toBe(0);
  });

  it('refuses a forge kind that does not match a public host', async () => {
    const { service } = setup();
    const result = await service.follow({ forge: 'gitlab', host: 'github.com', path: 'acme/api' });
    expect(result).toMatchObject({
      ok: false,
      code: 'forge-mismatch',
      details: { expected: 'github' },
    });
  });

  it('refuses an unknown repository', async () => {
    const { service, config, provisionLabels } = setup();
    const result = await service.follow({ host: 'github.com', path: 'acme/nope' });
    expect(result).toMatchObject({
      ok: false,
      code: 'repo-not-found',
      details: { repo: { forge: 'github', host: 'github.com', path: 'acme/nope' } },
    });
    expect(config.writes).toBe(0);
    expect(provisionLabels).not.toHaveBeenCalled();
  });

  it('refuses a repository without .kanbai.yaml and returns the default file', async () => {
    const { service, config, provisionLabels } = setup();
    const result = await service.follow({ host: 'github.com', path: 'acme/bare' });
    expect(result).toEqual({
      ok: false,
      code: 'missing-rules',
      message: expect.stringMatching(/commit .*root of its default branch \(trunk\)/i) as unknown,
      details: {
        repo: { forge: 'github', host: 'github.com', path: 'acme/bare' },
        file: '.kanbai.yaml',
        defaultBranch: 'trunk',
        defaultRules: DEFAULT_REPO_RULES_YAML,
      },
    });
    expect(config.writes).toBe(0);
    expect(provisionLabels).not.toHaveBeenCalled();
  });

  it('refuses a repository with an invalid .kanbai.yaml and returns the errors', async () => {
    const { service, config } = setup();
    const result = await service.follow({ host: 'github.com', path: 'acme/broken' });
    expect(result.ok).toBe(false);
    if (result.ok || result.code !== 'invalid-rules') {
      throw new Error(`expected invalid-rules, got ${JSON.stringify(result)}`);
    }
    expect(result.details.errors).toEqual(
      expect.arrayContaining(['version: expected 1', 'types.Bug.storyPoints: is required']),
    );
    expect(config.writes).toBe(0);
  });

  it('is idempotent for a repository already followed', async () => {
    const { service, config, provisionLabels } = setup();
    await service.follow({ host: 'github.com', path: 'acme/api' });

    const again = await service.follow({ host: 'github.com', path: 'acme/api' });

    expect(again).toEqual({
      ok: true,
      repo: API,
      rules: RULES,
      alreadyFollowed: true,
      labels: NO_LABELS,
    });
    expect(config.current().repos).toEqual([API]);
    expect(config.writes).toBe(1);
    expect(provisionLabels).toHaveBeenCalledTimes(2);
  });

  it('matches a followed repository case-insensitively', async () => {
    const { service, config } = setup({ version: 1, repos: [{ ...API, path: 'Acme/Api' }] });
    const result = await service.follow({ host: 'github.com', path: 'acme/api' });
    expect(result).toMatchObject({ ok: true, alreadyFollowed: true, labels: NO_LABELS });
    expect(config.writes).toBe(0);
  });

  it('replaces the entry of a repository renamed on the forge', async () => {
    const { service, config, forges } = setup({
      version: 1,
      repos: [{ ...API, path: 'acme/old' }, WEB],
      names: { 'github.com/acme/old': 'Billing' },
    });
    const renamed = createFakeForge(githubSeed);
    const getRepository = renamed.getRepository.bind(renamed);
    renamed.getRepository = (path) => getRepository(path === 'acme/old' ? 'acme/api' : path);
    forges.set('github:github.com', renamed);

    const result = await service.follow({ host: 'github.com', path: 'acme/old' });

    expect(result).toMatchObject({ ok: true, repo: API, alreadyFollowed: true, labels: NO_LABELS });
    expect(config.current().repos).toEqual([API, WEB]);
    // The display name follows the repository to its new path.
    expect(config.current().names).toEqual({ 'github.com/acme/api': 'Billing' });
  });

  it('keeps the repository followed when label provisioning fails', async () => {
    const { service, config, provisionLabels } = setup();
    provisionLabels.mockRejectedValueOnce(new Error('label creation refused'));

    await expect(service.follow({ host: 'github.com', path: 'acme/api' })).rejects.toThrow(
      'label creation refused',
    );
    expect(config.current().repos).toEqual([API]);
  });

  it('throws forge errors other than not found', async () => {
    const { service, forges } = setup();
    const failing = createFakeForge(githubSeed);
    failing.getRepository = () =>
      Promise.reject(
        new ForgeAuthError('Token refused.', { forge: 'github', host: 'github.com', status: 401 }),
      );
    forges.set('github:github.com', failing);
    await expect(service.follow({ host: 'github.com', path: 'acme/api' })).rejects.toBeInstanceOf(
      ForgeAuthError,
    );
  });
});

describe('RepositoryService.unfollow', () => {
  it('removes a followed repository', async () => {
    const { service, config } = setup({ version: 1, repos: [API, WEB] });
    await expect(service.unfollow({ ...API, path: 'Acme/Api' })).resolves.toEqual({
      ok: true,
      repo: API,
    });
    expect(config.current().repos).toEqual([WEB]);
  });

  it('refuses a repository that is not followed', async () => {
    const { service, config } = setup();
    await expect(service.unfollow(API)).resolves.toMatchObject({ ok: false, code: 'not-followed' });
    expect(config.writes).toBe(0);
  });
});

describe('RepositoryService.list', () => {
  it('returns each followed repository with the status of its rules', async () => {
    const bare = { forge: 'github', host: 'github.com', path: 'acme/bare' } as const;
    const broken = { forge: 'github', host: 'github.com', path: 'acme/broken' } as const;
    const gone = { forge: 'github', host: 'github.com', path: 'acme/gone' } as const;
    const { service } = setup({ version: 1, repos: [API, bare, broken, gone, WEB] });

    const list = await service.list();

    expect(list.map(({ repo, rules }) => [repo.path, rules.status])).toEqual([
      ['acme/api', 'ok'],
      ['acme/bare', 'missing-rules'],
      ['acme/broken', 'invalid-rules'],
      ['acme/gone', 'unreachable'],
      ['group/sub/web', 'ok'],
    ]);
    expect(list[0]?.rules).toEqual({ status: 'ok', rules: RULES });
    expect(list[2]?.rules).toMatchObject({
      errors: expect.arrayContaining(['version: expected 1']) as unknown,
    });
  });

  it('reports a forge that fails as unreachable', async () => {
    const { service, forges } = setup({ version: 1, repos: [API] });
    const failing = createFakeForge(githubSeed);
    failing.readFile = () => Promise.reject(new Error('socket hang up'));
    forges.set('github:github.com', failing);
    await expect(service.list()).resolves.toEqual([
      { repo: API, name: null, rules: { status: 'unreachable', message: 'socket hang up' } },
    ]);
  });

  it('shows missing-rules when .kanbai.yaml was deleted after following', async () => {
    const { service, forges } = setup();
    await service.follow({ host: 'github.com', path: 'acme/api' });

    forges.set('github:github.com', withoutRules(githubSeed, 'acme/api'));

    await expect(service.list()).resolves.toEqual([
      {
        repo: API,
        name: null,
        rules: {
          status: 'missing-rules',
          file: '.kanbai.yaml',
          defaultBranch: 'main',
          defaultRules: DEFAULT_REPO_RULES_YAML,
        },
      },
    ]);
  });
});

describe('RepositoryService.rename', () => {
  it('saves a display name in the configuration, lists it, and removes it', async () => {
    const { service, config } = setup({ version: 1, repos: [API] });
    expect(await service.rename(API, '  Billing API ')).toEqual({
      ok: true,
      repo: API,
      name: 'Billing API',
    });
    expect((await service.list())[0]?.name).toBe('Billing API');
    expect((await config.read()).names).toEqual({ 'github.com/acme/api': 'Billing API' });

    await service.rename(API, ' ');
    expect((await service.list())[0]?.name).toBeNull();
    expect(await service.rename(WEB, 'Web')).toMatchObject({ ok: false, code: 'not-followed' });
  });
});

describe('RepositoryService user team', () => {
  it('saves the team of the user, reads it back and removes it', async () => {
    const { service, config } = setup({ version: 1, repos: [API] });
    expect(await service.getUserTeam()).toBeNull();
    expect(await service.setUserTeam(' api ')).toEqual({ ok: true, team: 'api' });
    expect(await service.getUserTeam()).toBe('api');
    expect(await config.read()).toEqual({ version: 1, repos: [API], team: 'api' });

    expect(await service.setUserTeam('API')).toMatchObject({ ok: false, code: 'invalid-team' });
    expect(await service.getUserTeam()).toBe('api');

    expect(await service.setUserTeam(null)).toEqual({ ok: true, team: null });
    expect(await config.read()).toEqual({ version: 1, repos: [API] });
  });

  it('keeps the configuration fields it does not change', async () => {
    // A field a later version of `UserConfig` may add: setting the team must not drop it.
    const initial = { version: 1, repos: [API], future: { kept: true } } as UserConfig;
    const { service, config } = setup(initial);

    await service.setUserTeam('api');
    expect(await config.read()).toEqual({ ...initial, team: 'api' });
    await service.setUserTeam(null);
    expect(await config.read()).toEqual(initial);
  });
});

describe('RepositoryService configuration writes', () => {
  const BROKEN: RepoRef = { forge: 'github', host: 'github.com', path: 'acme/broken' };

  /** A store whose reads and writes take time, as the file store does. */
  function slowStore(initial: UserConfig): UserConfigStore & { current(): UserConfig } {
    let current = initial;
    const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
    return {
      current: () => current,
      read: async () => {
        await tick();
        return current;
      },
      write: async (config) => {
        await tick();
        current = config;
      },
    };
  }

  function forgeProviderFor(...seeds: FakeForgeSeed[]) {
    const clients = new Map(
      seeds.map((seed) => [seed.host ?? 'github.com', createFakeForge(seed)]),
    );
    return (forge: ForgeKind, host: string): ForgeClient => {
      const client = clients.get(host);
      if (client === undefined) throw new Error(`no fake forge for ${forge}:${host}`);
      return client;
    };
  }

  it('does not lose an update when follow, rename, setUserTeam and unfollow run at once', async () => {
    const config = slowStore({ version: 1, repos: [API, BROKEN] });
    const service = createRepositoryService({
      config,
      forgeProvider: forgeProviderFor(githubSeed, gitlabSeed),
      provisionLabels: () => Promise.resolve(NO_LABELS),
    });

    const results = await Promise.all([
      service.follow({ forge: 'gitlab', host: 'gitlab.example.com', path: 'group/sub/web' }),
      service.rename(API, 'Billing API'),
      service.setUserTeam('api'),
      service.unfollow(BROKEN),
    ]);

    expect(results.map((result) => result.ok)).toEqual([true, true, true, true]);
    expect(config.current()).toEqual({
      version: 1,
      repos: [API, WEB],
      names: { 'github.com/acme/api': 'Billing API' },
      team: 'api',
    });
  });

  it('serializes the updates of two services built on the same store', async () => {
    const config = slowStore({ version: 1, repos: [API] });
    const forgeProvider = forgeProviderFor(githubSeed);
    const first = createRepositoryService({ config, forgeProvider });
    const second = createRepositoryService({ config, forgeProvider });

    await Promise.all([first.rename(API, 'Billing API'), second.setUserTeam('api')]);

    expect(config.current()).toEqual({
      version: 1,
      repos: [API],
      names: { 'github.com/acme/api': 'Billing API' },
      team: 'api',
    });
  });

  it('reads the rules of the list from the batched read, even when they are cached', async () => {
    const BROKEN_REF: RepoRef = { forge: 'github', host: 'github.com', path: 'acme/broken' };
    const { service, forges } = setup({ version: 1, repos: [API, BROKEN_REF] });
    const github = forges.get('github:github.com')!;
    github.readMultiRepoRules = async (paths, rulesFile) =>
      new Map(
        await Promise.all(
          paths.map(async (path) => {
            const repository = await github.getRepository(path);
            const file = await github.readFile(path, rulesFile);
            return [path, { ok: true as const, value: { repository, file } }] as const;
          }),
        ),
      );
    const batched = vi.spyOn(github, 'readMultiRepoRules');
    await service.list();
    const readFile = vi.spyOn(github, 'readFile');

    await service.list();

    expect(batched).toHaveBeenCalledTimes(2);
    // Only the batched read itself reads the files: no rules read over REST beside it.
    expect(readFile).toHaveBeenCalledTimes(2);
  });

  it('keeps the updates of services built on separate stores of one file', async () => {
    // What two processes do: each builds its own store, so only the file lock serializes them.
    const directory = await mkdtemp(path.join(tmpdir(), 'kanbai-config-'));
    try {
      const filePath = path.join(directory, 'config.json');
      const forgeProvider = forgeProviderFor(githubSeed);
      for (let round = 0; round < 10; round += 1) {
        await writeUserConfig(filePath, { version: 1, repos: [API] });
        const first = createRepositoryService({
          config: createFileUserConfigStore(filePath),
          forgeProvider,
        });
        const second = createRepositoryService({
          config: createFileUserConfigStore(filePath),
          forgeProvider,
        });

        await Promise.all([first.rename(API, `API ${round}`), second.setUserTeam('api')]);

        await expect(readUserConfig(filePath)).resolves.toEqual({
          version: 1,
          repos: [API],
          names: { 'github.com/acme/api': `API ${round}` },
          team: 'api',
        });
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
    // Ten rounds of file locks: under a loaded test run, slower than the default 5 s on Windows.
  }, 30_000);

  it('runs the next update after a failed write', async () => {
    const config = slowStore({ version: 1, repos: [API] });
    let fail = true;
    const store: UserConfigStore = {
      read: () => config.read(),
      write: async (next) => {
        if (fail) {
          fail = false;
          throw new Error('disk full');
        }
        await config.write(next);
      },
    };
    const service = createRepositoryService({
      config: store,
      forgeProvider: forgeProviderFor(githubSeed),
    });

    const [failed, saved] = await Promise.allSettled([
      service.rename(API, 'Billing API'),
      service.setUserTeam('api'),
    ]);

    expect(failed.status).toBe('rejected');
    expect(saved).toEqual({ status: 'fulfilled', value: { ok: true, team: 'api' } });
    expect(config.current()).toEqual({ version: 1, repos: [API], team: 'api' });
  });
});

describe('RepositoryService.getRules', () => {
  it('caches the rules until refresh', async () => {
    const { service, forges } = setup({ version: 1, repos: [API] });
    await expect(service.getRules(API)).resolves.toEqual({
      ok: true,
      rules: RULES,
      labels: NO_LABELS,
    });

    forges.set('github:github.com', withoutRules(githubSeed, 'acme/api'));
    await expect(service.getRules(API)).resolves.toEqual({ ok: true, rules: RULES });

    service.refresh();
    await expect(service.getRules(API)).resolves.toMatchObject({
      ok: false,
      code: 'missing-rules',
    });
  });

  it('does not cache refusals', async () => {
    const { service, forges } = setup();
    const bare = { forge: 'github', host: 'github.com', path: 'acme/bare' } as const;
    await expect(service.getRules(bare)).resolves.toMatchObject({
      ok: false,
      code: 'missing-rules',
    });

    forges.set(
      'github:github.com',
      createFakeForge({ repos: [{ path: 'acme/bare', files: { '.kanbai.yaml': RULES_YAML } }] }),
    );
    await expect(service.getRules(bare)).resolves.toEqual({
      ok: true,
      rules: RULES,
      labels: NO_LABELS,
    });
  });

  it('shares one read of the forge between concurrent rules reads and the list', async () => {
    const { service, forges } = setup({ version: 1, repos: [API] });
    const forge = forges.get('github:github.com')!;
    const repository = vi.spyOn(forge, 'getRepository');
    const file = vi.spyOn(forge, 'readFile');

    const [first, second, list] = await Promise.all([
      service.getRules(API),
      service.getRules(API),
      service.list(),
    ]);
    expect(first).toMatchObject({ ok: true, rules: RULES });
    expect(second).toMatchObject({ ok: true, rules: RULES });
    expect(list).toMatchObject([{ repo: API, rules: { status: 'ok', rules: RULES } }]);
    expect(repository).toHaveBeenCalledTimes(1);
    expect(file).toHaveBeenCalledTimes(1);

    // A read that started after the shared one ended goes to the forge again.
    await service.list();
    expect(repository).toHaveBeenCalledTimes(2);
  });

  it('reads the labels while it reads the rules, once for concurrent reads', async () => {
    const { service, forges, provisionLabels } = setup({ version: 1, repos: [API] });
    const forge = forges.get('github:github.com')!;
    const labels = vi.spyOn(forge, 'listLabels');
    const gate = Promise.withResolvers<void>();
    const readFile = forge.readFile.bind(forge);
    vi.spyOn(forge, 'readFile').mockImplementation(async (path, filePath) => {
      const text = await readFile(path, filePath);
      await gate.promise;
      return text;
    });

    const reads = Promise.all([service.getRules(API), service.getRules(API)]);
    // The rules are not read yet: the labels already are.
    await vi.waitFor(() => expect(labels).toHaveBeenCalledTimes(1));
    gate.resolve();
    await expect(reads).resolves.toMatchObject([{ ok: true }, { ok: true }]);
    expect(labels).toHaveBeenCalledTimes(1);
    expect(provisionLabels).toHaveBeenCalledTimes(1);
    await expect(provisionLabels.mock.calls[0]?.[3]).resolves.toEqual(
      await labels.mock.results[0]?.value,
    );

    // Provisioned once, the labels are not read with the rules again.
    service.refresh();
    await service.getRules(API);
    expect(labels).toHaveBeenCalledTimes(1);
  });

  it('does not read ahead the labels of a repository whose rules were refused', async () => {
    const bare = { forge: 'github', host: 'github.com', path: 'acme/bare' } as const;
    const { service, forges } = setup({ version: 1, repos: [bare] });
    const labels = vi.spyOn(forges.get('github:github.com')!, 'listLabels');

    for (let read = 0; read < 3; read += 1) {
      await expect(service.getRules(bare)).resolves.toMatchObject({ code: 'missing-rules' });
    }
    // The first read could not know: the next ones do.
    expect(labels).toHaveBeenCalledTimes(1);
  });

  it('reads the labels again after a refresh when reading them failed', async () => {
    const forge = createFakeForge(githubSeed);
    const service = createRepositoryService({
      config: memoryStore({ version: 1, repos: [API] }),
      forgeProvider: () => forge,
    });
    vi.spyOn(forge, 'listLabels').mockRejectedValueOnce(new Error('labels unavailable'));

    await expect(service.getRules(API)).resolves.toMatchObject({
      ok: true,
      labelProvisioningError: expect.stringContaining('labels unavailable') as string,
    });
    service.refresh();
    const read = await service.getRules(API);
    expect(read).not.toHaveProperty('labelProvisioningError');
    expect((await forge.listLabels('acme/api')).map((label) => label.name)).toContain(
      'type:bugfix',
    );
  });

  it('reads the labels again when another provisioning started after they were read', async () => {
    const forge = createFakeForge(githubSeed);
    const service = createRepositoryService({
      config: memoryStore({ version: 1, repos: [API] }),
      forgeProvider: () => forge,
    });
    const first = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();
    const readFile = forge.readFile.bind(forge);
    let reads = 0;
    vi.spyOn(forge, 'readFile').mockImplementation(async (path, filePath) => {
      reads += 1;
      if (reads === 1) {
        const text = await readFile(path, filePath);
        await first.promise;
        return text;
      }
      await second.promise;
      return `${RULES_YAML}  feature: { storyPoints: required }\n`;
    });

    // Both reads share the labels read before either provisioning ran; the rules gain a type.
    const before = service.getRules(API);
    await vi.waitFor(() => expect(reads).toBe(1));
    service.refresh();
    const after = service.getRules(API);
    await vi.waitFor(() => expect(reads).toBe(2));
    first.resolve();
    await expect(before).resolves.toMatchObject({ ok: true, labels: expect.anything() as object });
    second.resolve();

    const read = await after;
    expect(read).not.toHaveProperty('labelProvisioningError');
    expect((await forge.listLabels('acme/api')).map((label) => label.name)).toContain(
      'type:feature',
    );
  });

  it('remembers a refused or failed rules read until a read succeeds or a refresh', async () => {
    const { service, forges } = setup({ version: 1, repos: [API] });
    const forge = forges.get('github:github.com')!;
    const readFile = forge.readFile.bind(forge);
    const rulesFile = vi.spyOn(forge, 'readFile').mockResolvedValue(null);

    expect(service.rulesRefused(API)).toBe(false);
    await expect(service.getRules(API)).resolves.toMatchObject({ code: 'missing-rules' });
    expect(service.rulesRefused(API)).toBe(true);
    service.refresh();
    expect(service.rulesRefused(API)).toBe(false);

    rulesFile.mockRejectedValueOnce(new Error('forge unavailable'));
    await service.getRules(API).catch(() => undefined);
    expect(service.rulesRefused(API)).toBe(true);
    rulesFile.mockImplementation(readFile);
    await expect(service.getRules(API)).resolves.toMatchObject({ ok: true });
    expect(service.rulesRefused(API)).toBe(false);
  });

  it('does not read ahead the labels while a provisioning creates them', async () => {
    const forge = createFakeForge(githubSeed);
    const service = createRepositoryService({
      config: memoryStore({ version: 1, repos: [API] }),
      forgeProvider: () => forge,
    });
    const creating = Promise.withResolvers<void>();
    const createLabel = forge.createLabel.bind(forge);
    let creates = 0;
    vi.spyOn(forge, 'createLabel').mockImplementation(async (path, label) => {
      creates += 1;
      await creating.promise;
      return createLabel(path, label);
    });

    const before = service.getRules(API);
    await vi.waitFor(() => expect(creates).toBeGreaterThan(0));
    // The rules gain a type while the first provisioning has created none of its labels yet.
    service.refresh();
    vi.spyOn(forge, 'readFile').mockResolvedValue(
      `${RULES_YAML}  feature: { storyPoints: required }\n`,
    );
    const after = service.getRules(API);
    creating.resolve();

    await expect(before).resolves.toMatchObject({ ok: true });
    const read = await after;
    expect(read).not.toHaveProperty('labelProvisioningError');
    expect((await forge.listLabels('acme/api')).map((label) => label.name)).toContain(
      'type:feature',
    );
  });

  it('does not read the labels of a repository whose labels are provisioned', async () => {
    const { service, forges } = setup({ version: 1, repos: [API] });
    const forge = forges.get('github:github.com')!;
    await service.getRules(API);
    const labels = vi.spyOn(forge, 'listLabels');
    service.refresh();
    await expect(service.getRules(API)).resolves.toEqual({ ok: true, rules: RULES });
    expect(labels).not.toHaveBeenCalled();
  });

  it('does not share a read started before refresh', async () => {
    const { service, forges } = setup({ version: 1, repos: [API] });
    const forge = forges.get('github:github.com')!;
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const readFile = forge.readFile.bind(forge);
    const file = vi.spyOn(forge, 'readFile').mockImplementationOnce(async (path, filePath) => {
      const text = await readFile(path, filePath);
      await gate;
      return text;
    });

    const before = service.list();
    await vi.waitFor(() => expect(file).toHaveBeenCalledTimes(1));
    forges.set('github:github.com', withoutRules(githubSeed, 'acme/api'));
    service.refresh();
    const after = service.getRules(API);
    release();

    await expect(after).resolves.toMatchObject({ ok: false, code: 'missing-rules' });
    expect(await before).toMatchObject([{ rules: { status: 'ok' } }]);
  });

  it('keeps a rules read started before refresh from replacing the newer cached rules', async () => {
    const { service, forges } = setup({ version: 1, repos: [API] });
    const forge = forges.get('github:github.com')!;
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const readFile = forge.readFile.bind(forge);
    const file = vi.spyOn(forge, 'readFile').mockImplementationOnce(async (path, filePath) => {
      const text = await readFile(path, filePath);
      await gate;
      return text;
    });

    const before = service.getRules(API);
    await vi.waitFor(() => expect(file).toHaveBeenCalledTimes(1));
    const changedYaml = RULES_YAML.replace('storyPoints: optional', 'storyPoints: required');
    forges.set(
      'github:github.com',
      createFakeForge({ repos: [{ path: 'acme/api', files: { '.kanbai.yaml': changedYaml } }] }),
    );
    service.refresh();
    const changed: RepoRules = {
      ...RULES,
      types: { bugfix: { storyPoints: 'required' } },
    };
    await expect(service.getRules(API)).resolves.toMatchObject({ ok: true, rules: changed });
    release();
    await expect(before).resolves.toMatchObject({ ok: true, rules: RULES });

    await expect(service.getRules(API)).resolves.toEqual({ ok: true, rules: changed });
  });

  it('reads the repository and its rules file at the same time', async () => {
    const { service, forges } = setup({ version: 1, repos: [API] });
    const forge = forges.get('github:github.com')!;
    const started: string[] = [];
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const getRepository = forge.getRepository.bind(forge);
    const readFile = forge.readFile.bind(forge);
    vi.spyOn(forge, 'getRepository').mockImplementation(async (path) => {
      started.push('repository');
      await gate;
      return getRepository(path);
    });
    vi.spyOn(forge, 'readFile').mockImplementation(async (path, filePath) => {
      started.push('file');
      await gate;
      return readFile(path, filePath);
    });

    const read = service.getRules(API);
    await vi.waitFor(() => expect(started).toHaveLength(2));
    release();
    await expect(read).resolves.toMatchObject({ ok: true, rules: RULES });
  });

  it('serves the rules read by follow from the cache', async () => {
    const { service, forges } = setup();
    await service.follow({ host: 'github.com', path: 'acme/api' });
    forges.set('github:github.com', withoutRules(githubSeed, 'acme/api'));
    await expect(service.getRules(API)).resolves.toEqual({ ok: true, rules: RULES });
  });
});

describe('RepositoryService label provisioning', () => {
  const MIGRATION_YAML = `${RULES_YAML}  migration: { storyPoints: optional }
`;

  function realSetup() {
    const forge = createFakeForge(githubSeed);
    const config = memoryStore();
    const service = createRepositoryService({ config, forgeProvider: () => forge });
    return { service, forge };
  }

  const labelNames = async (forge: FakeForge): Promise<string[]> =>
    (await forge.listLabels('acme/api')).map((label) => label.name).sort();

  it('creates the KanbAI labels when following, by default', async () => {
    const { service, forge } = realSetup();

    const result = await service.follow({ host: 'github.com', path: 'acme/api' });

    expect(result).toMatchObject({ ok: true, labels: { caseConflicts: [] } });
    expect(await labelNames(forge)).toEqual(
      [
        'type:bugfix',
        'priority:critical',
        'priority:high',
        'priority:normal',
        'priority:low',
        'status:in-progress',
        'ready',
        'blocked',
        'abandoned',
        'paused',
      ].sort(),
    );
  });

  it('creates the label of a type added to .kanbai.yaml when the rules are read after refresh', async () => {
    const { service, forge } = realSetup();
    await service.follow({ host: 'github.com', path: 'acme/api' });
    forge.readFile = () => Promise.resolve(MIGRATION_YAML);

    await expect(service.getRules(API)).resolves.not.toHaveProperty('labels');
    service.refresh();
    const result = await service.getRules(API);

    expect(result).toMatchObject({
      ok: true,
      labels: { created: [{ name: 'type:migration', color: '#1d76db' }], caseConflicts: [] },
    });
    expect(await labelNames(forge)).toContain('type:migration');
  });

  it('creates the labels of the teams of .kanbai.yaml, and of a team added to it', async () => {
    const { service, forge } = realSetup();
    forge.readFile = () =>
      Promise.resolve(`${RULES_YAML}teams: [api]
`);
    await service.follow({ host: 'github.com', path: 'acme/api' });
    expect(await labelNames(forge)).toContain('team:api');
    expect((await forge.listLabels('acme/api')).find((label) => label.name === 'team:api')).toEqual(
      {
        name: 'team:api',
        color: '#006b75',
        description: 'Managed by KanbAI',
      },
    );

    forge.readFile = () =>
      Promise.resolve(`${RULES_YAML}teams: [api, web]
`);
    service.refresh();
    expect(await service.getRules(API)).toMatchObject({
      labels: { created: [{ name: 'team:web' }] },
    });
  });

  it('creates the missing labels on the first rules read after the repository list', async () => {
    const forge = createFakeForge(githubSeed);
    const service = createRepositoryService({
      config: memoryStore({ version: 1, repos: [API] }),
      forgeProvider: () => forge,
    });

    await service.list();
    expect(await labelNames(forge)).toEqual([]);
    const result = await service.getRules(API);

    expect(result).toMatchObject({ ok: true, labels: { caseConflicts: [] } });
    expect(await labelNames(forge)).toContain('ready');
    expect(await service.getRules(API)).not.toHaveProperty('labels');
  });

  it('creates the label of a type added to .kanbai.yaml when the list is read after refresh', async () => {
    const forge = createFakeForge(githubSeed);
    const service = createRepositoryService({
      config: memoryStore({ version: 1, repos: [API] }),
      forgeProvider: () => forge,
    });
    await service.getRules(API);
    forge.readFile = () => Promise.resolve(MIGRATION_YAML);

    service.refresh();
    await service.list();
    const result = await service.getRules(API);

    expect(result).toMatchObject({ labels: { created: [{ name: 'type:migration' }] } });
    expect(await labelNames(forge)).toContain('type:migration');
  });

  it('tries a failed provisioning of cached rules once until refresh', async () => {
    const provisionLabels = vi.fn<LabelProvisioner>(() => Promise.reject(new Error('no write')));
    const service = createRepositoryService({
      config: memoryStore({ version: 1, repos: [API] }),
      forgeProvider: () => createFakeForge(githubSeed),
      provisionLabels,
    });

    await service.listCached();
    expect(await service.getRules(API)).toMatchObject({ labelProvisioningError: 'no write' });
    expect(await service.getRules(API)).not.toHaveProperty('labelProvisioningError');
    expect(provisionLabels).toHaveBeenCalledTimes(1);
  });

  it('gives concurrent reads of cached rules the result of the provisioning they wait for', async () => {
    const provisionLabels = vi.fn<LabelProvisioner>(() => Promise.reject(new Error('no write')));
    const service = createRepositoryService({
      config: memoryStore({ version: 1, repos: [API] }),
      forgeProvider: () => createFakeForge(githubSeed),
      provisionLabels,
    });

    await service.listCached();
    const [first, second] = await Promise.all([service.getRules(API), service.getRules(API)]);

    expect(first).toMatchObject({ labelProvisioningError: 'no write' });
    expect(second).toMatchObject({ labelProvisioningError: 'no write' });
    expect(provisionLabels).toHaveBeenCalledTimes(1);
  });

  it('provisions again on a fresh rules read after the list dropped the cached rules', async () => {
    const provisionLabels = vi.fn<LabelProvisioner>(() => Promise.reject(new Error('no write')));
    const forge = createFakeForge(githubSeed);
    const readFile = forge.readFile.bind(forge);
    const service = createRepositoryService({
      config: memoryStore({ version: 1, repos: [API] }),
      forgeProvider: () => forge,
      provisionLabels,
    });

    expect(await service.getRules(API)).toMatchObject({ labelProvisioningError: 'no write' });
    forge.readFile = () => Promise.reject(new Error('forge down'));
    await service.list();
    forge.readFile = readFile;

    expect(await service.getRules(API)).toMatchObject({ labelProvisioningError: 'no write' });
    expect(provisionLabels).toHaveBeenCalledTimes(2);
  });

  it('provisions cached rules again after refresh when the last try failed', async () => {
    const provisionLabels = vi.fn<LabelProvisioner>(() => Promise.reject(new Error('no write')));
    const service = createRepositoryService({
      config: memoryStore({ version: 1, repos: [API] }),
      forgeProvider: () => createFakeForge(githubSeed),
      provisionLabels,
    });
    await service.list();
    expect(await service.getRules(API)).toMatchObject({ labelProvisioningError: 'no write' });

    service.refresh();
    await service.list();

    expect(await service.getRules(API)).toMatchObject({ labelProvisioningError: 'no write' });
    expect(provisionLabels).toHaveBeenCalledTimes(2);
  });

  it('does not provision again after refresh when the types did not change', async () => {
    const provisionLabels = vi.fn<LabelProvisioner>(() => Promise.resolve(NO_LABELS));
    const service = createRepositoryService({
      config: memoryStore(),
      forgeProvider: () => createFakeForge(githubSeed),
      provisionLabels,
    });
    await service.follow({ host: 'github.com', path: 'acme/api' });

    service.refresh();
    await expect(service.getRules(API)).resolves.toEqual({ ok: true, rules: RULES });
    expect(provisionLabels).toHaveBeenCalledTimes(1);
  });

  it('returns the rules with a warning when provisioning fails, and retries after refresh', async () => {
    const provisionLabels = vi.fn<LabelProvisioner>(() => Promise.resolve(NO_LABELS));
    provisionLabels.mockRejectedValueOnce(new Error('Resource not accessible by integration'));
    const service = createRepositoryService({
      config: memoryStore({ version: 1, repos: [API] }),
      forgeProvider: () => createFakeForge(githubSeed),
      provisionLabels,
    });

    await expect(service.getRules(API)).resolves.toEqual({
      ok: true,
      rules: RULES,
      labelProvisioningError: 'Resource not accessible by integration',
    });
    await expect(service.getRules(API)).resolves.toEqual({ ok: true, rules: RULES });

    service.refresh();
    await expect(service.getRules(API)).resolves.toEqual({
      ok: true,
      rules: RULES,
      labels: NO_LABELS,
    });
    expect(provisionLabels).toHaveBeenCalledTimes(2);
  });

  it('provisions once for concurrent reads of the same repository', async () => {
    const forge = createFakeForge(githubSeed);
    const service = createRepositoryService({
      config: memoryStore({ version: 1, repos: [API] }),
      forgeProvider: () => forge,
    });

    const results = await Promise.all([service.getRules(API), service.getRules(API)]);

    for (const result of results) {
      expect(result).not.toHaveProperty('labelProvisioningError');
      expect(result).toMatchObject({ ok: true, labels: { caseConflicts: [] } });
    }
    expect(await labelNames(forge)).toHaveLength(10);
  });

  it('reports labels GitHub has only under another case', async () => {
    const forge = createFakeForge({
      repos: [
        {
          path: 'acme/api',
          files: { '.kanbai.yaml': RULES_YAML },
          labels: [{ name: 'Blocked', color: '#000000' }],
        },
      ],
    });
    const service = createRepositoryService({ config: memoryStore(), forgeProvider: () => forge });

    const result = await service.follow({ host: 'github.com', path: 'acme/api' });

    expect(result).toMatchObject({
      ok: true,
      labels: { caseConflicts: [{ expected: 'blocked', existing: 'Blocked' }] },
    });
  });
  it('reads the rules again for the repository list, and the cached list reuses them', async () => {
    const forge = createFakeForge(githubSeed);
    const service = createRepositoryService({
      config: memoryStore({ version: 1, repos: [API] }),
      forgeProvider: () => forge,
    });
    await service.getRules(API);
    forge.readFile = () => Promise.resolve(`${RULES_YAML}  feature: { storyPoints: required }\n`);

    const [cachedBefore] = await service.listCached();
    const [listed] = await service.list();
    const [cachedAfter] = await service.listCached();

    expect(cachedBefore?.rules).toEqual({ status: 'ok', rules: RULES });
    expect(listed?.rules).toMatchObject({ status: 'ok', rules: { types: { feature: {} } } });
    expect(cachedAfter).toEqual(listed);
  });

  it('drops cached rules when the repository list cannot read the forge', async () => {
    const forge = createFakeForge(githubSeed);
    const service = createRepositoryService({
      config: memoryStore({ version: 1, repos: [API] }),
      forgeProvider: () => forge,
    });
    await service.getRules(API);
    forge.readFile = () => Promise.reject(new Error('forge down'));

    const [listed] = await service.list();
    const [cached] = await service.listCached();

    expect(listed?.rules).toEqual({ status: 'unreachable', message: 'forge down' });
    expect(cached?.rules).toEqual({ status: 'unreachable', message: 'forge down' });
  });

  it('keeps what a refresh read when a repository list started before it ends', async () => {
    const forge = createFakeForge(githubSeed);
    const service = createRepositoryService({
      config: memoryStore({ version: 1, repos: [API] }),
      forgeProvider: () => forge,
    });
    let fail: ((error: Error) => void) | undefined;
    forge.readFile = () => new Promise((_, reject) => (fail = reject));
    const stale = service.list();
    await vi.waitFor(() => expect(fail).toBeDefined());

    service.refresh();
    forge.readFile = () => Promise.resolve(RULES_YAML);
    await service.getRules(API);
    fail?.(new Error('forge down'));
    await stale;

    expect(service.rulesRefused(API)).toBe(false);
    expect((await service.listCached())[0]?.rules).toEqual({ status: 'ok', rules: RULES });
  });

  it('drops cached rules when the repository list finds them refused', async () => {
    const forge = createFakeForge(githubSeed);
    const service = createRepositoryService({
      config: memoryStore({ version: 1, repos: [API] }),
      forgeProvider: () => forge,
    });
    await service.getRules(API);
    forge.readFile = () => Promise.resolve('version: 2\n');

    const [listed] = await service.list();
    const [cached] = await service.listCached();

    expect(listed?.rules.status).toBe('invalid-rules');
    expect(cached?.rules.status).toBe('invalid-rules');
  });

  it('caches valid rules read by list() and reuses them in getRules() and listCached()', async () => {
    const { service, forges } = setup({ version: 1, repos: [API] });
    const forge = forges.get('github:github.com')!;
    const getRepo = vi.spyOn(forge, 'getRepository');
    const readFile = vi.spyOn(forge, 'readFile');

    const listed = await service.list();
    expect(listed[0]?.rules).toEqual({ status: 'ok', rules: RULES });
    expect(getRepo).toHaveBeenCalledTimes(1);
    expect(readFile).toHaveBeenCalledTimes(1);

    await expect(service.getRules(API)).resolves.toMatchObject({ ok: true, rules: RULES });
    const cached = await service.listCached();
    expect(cached[0]?.rules).toEqual({ status: 'ok', rules: RULES });
    expect(getRepo).toHaveBeenCalledTimes(1);
    expect(readFile).toHaveBeenCalledTimes(1);
  });

  it('shares a registered bundle read with getRules() without extra forge calls', async () => {
    const { service, forges } = setup({ version: 1, repos: [API] });
    const forge = forges.get('github:github.com')!;
    const getRepo = vi.spyOn(forge, 'getRepository');
    const readFile = vi.spyOn(forge, 'readFile');

    service.registerRead?.(
      API,
      Promise.resolve({
        repository: {
          path: 'acme/api',
          defaultBranch: 'main',
          webUrl: 'https://github.com/acme/api',
        },
        file: RULES_YAML,
        labels: [],
      }),
      true,
    );

    const read = await service.getRules(API);
    expect(read).toMatchObject({ ok: true, rules: RULES });
    expect(getRepo).not.toHaveBeenCalled();
    expect(readFile).not.toHaveBeenCalled();
  });
});

/** The same forge, with `.kanbai.yaml` deleted from the repository `path`. */
function withoutRules(seed: FakeForgeSeed, path: string): FakeForge {
  return createFakeForge({
    ...seed,
    repos: (seed.repos ?? []).map((repo) => (repo.path === path ? { ...repo, files: {} } : repo)),
  });
}
