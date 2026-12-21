import { describe, expect, it, vi } from 'vitest';
import { emptyUserConfig, type UserConfig, type UserConfigStore } from '../config/user-config.js';
import type { RepoRef } from '../domain/types.js';
import { ForgeError } from '../forge/errors.js';
import { createFakeForge } from '../forge/fake-forge.js';
import type { FakeRepoSeed } from '../forge/fake-forge-seed.js';
import { createRepositoryService } from './repositories.js';
import { createSprintService } from './sprints.js';
import { createTaskReadService } from './tasks-read.js';

const RULES = 'version: 1\ntypes:\n  bugfix: { storyPoints: optional }\n';
const SHARED_RULES = `${RULES}teams: [api, web]\n`;

const API: RepoRef = { forge: 'github', host: 'github.com', path: 'acme/api' };
const WEB: RepoRef = { forge: 'github', host: 'github.com', path: 'acme/web' };
const SHARED: RepoRef = { forge: 'github', host: 'github.com', path: 'acme/shared' };
const BROKEN: RepoRef = { forge: 'github', host: 'github.com', path: 'acme/broken' };

function repo(path: string, titles: string[], rules: string | null = RULES): FakeRepoSeed {
  return {
    path,
    files: rules === null ? {} : { '.kanbai.yaml': rules },
    issues: [],
    milestones: titles.map((title, index) => ({
      title,
      state: index === 0 ? 'open' : 'closed',
    })),
  };
}

function memoryStore(initial: UserConfig): UserConfigStore {
  let current = initial;
  return {
    read: () => Promise.resolve(current),
    write: (config) => {
      current = config;
      return Promise.resolve();
    },
  };
}

function setup(repos: FakeRepoSeed[], followed: RepoRef[]) {
  const github = createFakeForge({ repos });
  const config = memoryStore({ ...emptyUserConfig(), repos: followed });
  const forgeProvider = () => github;
  const repositories = createRepositoryService({
    config,
    forgeProvider,
    provisionLabels: () => Promise.resolve({ created: [], caseConflicts: [] }),
  });
  const taskReads = createTaskReadService({ config, forgeProvider, repositories });
  const service = createSprintService({ config, repositories, forgeProvider, taskReads });
  return { service, github };
}

describe('sprintTeams', () => {
  it('lists the teams of the sprints of repositories without teams, with their repositories', async () => {
    const { service } = setup(
      [
        repo('acme/api', ['Sprint 4 · api', 'Sprint 3 · api', 'Sprint 2', 'Release 1.0']),
        repo('acme/web', ['Sprint 9 · web', 'Sprint 2 · api']),
        // Declares its teams: its milestones are not read for teams.
        repo('acme/shared', ['Sprint 1 · ops'], SHARED_RULES),
        // No rules: left out.
        repo('acme/broken', ['Sprint 1 · qa'], null),
      ],
      [API, WEB, SHARED, BROKEN],
    );

    expect(await service.sprintTeams()).toEqual({
      teams: [
        { team: 'api', repos: [API, WEB] },
        { team: 'web', repos: [WEB] },
      ],
      warnings: [],
    });
  });

  it('warns about a repository whose milestones cannot be read, and lists the others', async () => {
    const { service, github } = setup(
      [repo('acme/api', ['Sprint 4 · api']), repo('acme/web', ['Sprint 9 · web'])],
      [API, WEB],
    );
    const listMilestones = github.listMilestones.bind(github);
    vi.spyOn(github, 'listMilestones').mockImplementation((path) =>
      path === 'acme/web'
        ? Promise.reject(
            new ForgeError('timeout', { forge: 'github', host: 'github.com', status: null }),
          )
        : listMilestones(path),
    );

    const result = await service.sprintTeams();

    expect(result.teams).toEqual([{ team: 'api', repos: [API] }]);
    expect(result.warnings).toEqual([
      expect.objectContaining({ repo: WEB, code: 'unreachable' }) as unknown,
    ]);
    expect(result.warnings[0]?.message).toContain('timeout');
  });

  it('warns once about each repository without teams whose milestones cannot be read', async () => {
    const OPS: RepoRef = { forge: 'github', host: 'github.com', path: 'acme/ops' };
    const { service, github } = setup(
      [
        repo('acme/api', ['Sprint 4 · api']),
        repo('acme/web', ['Sprint 9 · web']),
        repo('acme/ops', ['Sprint 1 · ops']),
        // Declares its teams: its milestones are not read for teams, nor warned about.
        repo('acme/shared', ['Sprint 1 · qa'], SHARED_RULES),
      ],
      [API, WEB, OPS, SHARED],
    );
    const listMilestones = github.listMilestones.bind(github);
    vi.spyOn(github, 'listMilestones').mockImplementation((path) =>
      path === 'acme/api'
        ? listMilestones(path)
        : Promise.reject(
            new ForgeError('timeout', { forge: 'github', host: 'github.com', status: null }),
          ),
    );

    const result = await service.sprintTeams();

    expect(result.teams).toEqual([{ team: 'api', repos: [API] }]);
    expect(result.warnings).toEqual([
      expect.objectContaining({ repo: WEB, code: 'unreachable' }) as unknown,
      expect.objectContaining({ repo: OPS, code: 'unreachable' }) as unknown,
    ]);
  });

  it('warns about a repository whose rules cannot be read, and lists the others', async () => {
    const { service, github } = setup(
      [repo('acme/api', ['Sprint 4 · api']), repo('acme/web', ['Sprint 9 · web'])],
      [API, WEB],
    );
    const readFile = github.readFile.bind(github);
    vi.spyOn(github, 'readFile').mockImplementation((path, filePath) =>
      path === 'acme/web'
        ? Promise.reject(
            new ForgeError('timeout', { forge: 'github', host: 'github.com', status: null }),
          )
        : readFile(path, filePath),
    );

    const result = await service.sprintTeams();

    expect(result.teams).toEqual([{ team: 'api', repos: [API] }]);
    expect(result.warnings).toEqual([
      expect.objectContaining({ repo: WEB, code: 'unreachable' }) as unknown,
    ]);
    expect(result.warnings[0]?.message).toContain(
      'The rules of github.com/acme/web could not be read',
    );
  });

  it('finds no team when the sprints have none', async () => {
    const { service } = setup([repo('acme/api', ['Sprint 2', 'Sprint 1'])], [API]);

    expect(await service.sprintTeams()).toEqual({ teams: [], warnings: [] });
  });
});
