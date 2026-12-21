import { mkdir, mkdtemp, readFile, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ForgeAuthError,
  ForgeError,
  ForgePermissionError,
  createFakeForge,
  createFileUserConfigStore,
  createKanbaiServices,
  formatIssueBody,
  type FakeForgeSeed,
  type UserConfig,
} from '@kanbai/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  parseDodFile,
  readVersion,
  runCli,
  type AttachOutput,
  type AvailableTasksOutput,
  type BacklogOutput,
  type CliErrorOutput,
  type CliRuntime,
  type HelpOutput,
  type RepoAddOutput,
  type RepoListOutput,
  type RepoRemoveOutput,
  type RepoRenameOutput,
  type RepoUsersOutput,
  type ReviewsOutput,
  type StartOutput,
  type TaskOutput,
  type TeamOutput,
} from './index.js';

const RULES_YAML = `version: 1
types:
  bugfix: { storyPoints: optional }
  feature-development: { storyPoints: required }
`;

const BODY = formatIssueBody({
  description: 'Users get locked out.',
  definitionOfDone: ['Rate limit applied', '- [x] Test written'],
});
const LABELS = ['type:bugfix', 'priority:normal'];
const T0 = '2026-11-02T09:00:00Z';

const AVAILABLE = 1;
const IN_PROGRESS = 2;
const BLOCKED = 3;
const OUTSIDE_SPRINT = 4;
const BOBS = 5;

const seed: FakeForgeSeed = {
  repos: [
    {
      path: 'acme/api',
      files: { '.kanbai.yaml': RULES_YAML },
      milestones: [{ title: 'Sprint 3' }],
      issues: [
        {
          number: AVAILABLE,
          title: 'Add login rate limit',
          body: BODY,
          labels: [...LABELS, 'priority:high', 'sp:3'].filter((l) => l !== 'priority:normal'),
          milestone: 'Sprint 3',
          createdAt: T0,
          comments: [{ author: 'bob', body: 'Seen on staging too.', createdAt: T0 }],
        },
        {
          number: IN_PROGRESS,
          title: 'Fix the export',
          body: BODY,
          labels: [...LABELS, 'status:in-progress'],
          assignees: ['me'],
          milestone: 'Sprint 3',
          createdAt: T0,
        },
        {
          number: BLOCKED,
          title: 'Migrate the queue',
          body: BODY,
          labels: [...LABELS, 'blocked'],
          milestone: 'Sprint 3',
          createdAt: T0,
        },
        { number: OUTSIDE_SPRINT, title: 'Later', body: BODY, labels: LABELS, createdAt: T0 },
        {
          number: BOBS,
          title: 'Bob works on it',
          body: BODY,
          labels: LABELS,
          assignees: ['bob'],
          milestone: 'Sprint 3',
          // The newest task, last in backlog order: first with --sort newest.
          createdAt: '2026-11-03T09:00:00Z',
        },
      ],
    },
    {
      path: 'acme/web',
      files: { '.kanbai.yaml': RULES_YAML },
      pullRequests: [
        {
          number: 1,
          title: 'Add the health endpoint',
          author: 'bob',
          createdAt: '2026-11-03T09:00:00Z',
          approvedBy: ['alice'],
          approved: true,
        },
        { number: 2, title: 'Fix the export', author: 'alice', createdAt: T0 },
        { number: 3, title: 'Draft', author: 'alice', draft: true },
        { number: 4, title: 'Mine', author: 'me' },
      ],
    },
    { path: 'acme/no-rules' },
  ],
  users: [
    { login: 'alice', name: 'Alice', avatarUrl: '' },
    { login: 'bob', name: 'Bob', avatarUrl: '' },
  ],
};

const config: UserConfig = {
  version: 1,
  repos: [{ forge: 'github', host: 'github.com', path: 'acme/api' }],
};

let dir: string;
let env: Record<string, string>;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'kanbai-cli-'));
  await writeFile(join(dir, 'seed.json'), JSON.stringify(seed));
  await writeFile(join(dir, 'config.json'), JSON.stringify(config));
  env = {
    KANBAI_FORGE: 'fake',
    KANBAI_FAKE_SEED: join(dir, 'seed.json'),
    KANBAI_CONFIG: join(dir, 'config.json'),
  };
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

interface Run {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

async function run(argv: string[], overrides: Partial<CliRuntime> = {}): Promise<Run> {
  let stdout = '';
  let stderr = '';
  const code = await runCli(
    argv,
    {
      stdout: (text) => (stdout += text),
      stderr: (text) => (stderr += text),
      env,
      cwd: dir,
      ...overrides,
    },
    '1.2.3',
  );
  return { code, stdout, stderr };
}

/** Runs with --json and parses stdout. */
async function runJson<T>(argv: string[], overrides: Partial<CliRuntime> = {}): Promise<T> {
  const result = await run([...argv, '--json'], overrides);
  expect(result.stderr).toBe('');
  expect(result.code).toBe(0);
  return JSON.parse(result.stdout) as T;
}

/** Runs with --json, expects a failure, and parses stderr. */
async function runJsonError(
  argv: string[],
  exitCode: number,
  overrides: Partial<CliRuntime> = {},
): Promise<CliErrorOutput['error']> {
  const result = await run([...argv, '--json'], overrides);
  expect(result.code).toBe(exitCode);
  expect(result.stdout).toBe('');
  const lines = result.stderr.trimEnd().split('\n');
  expect(lines).toHaveLength(1);
  return (JSON.parse(result.stderr) as CliErrorOutput).error;
}

async function writeInput(name: string, content: string): Promise<string> {
  await writeFile(join(dir, name), content);
  return name;
}

describe('program', () => {
  it('reads its version from package.json', async () => {
    const manifest = JSON.parse(
      await readFile(new URL('../package.json', import.meta.url), 'utf8'),
    ) as { version: string };
    expect(readVersion()).toBe(manifest.version);
  });

  it('prints the version with --version', async () => {
    expect(await run(['--version'])).toEqual({ code: 0, stdout: '1.2.3\n', stderr: '' });
  });

  it('says in --help that tasks are finished by a pull request', async () => {
    const result = await run(['--help']);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('To finish a task, open a pull/merge request');
    expect(result.stdout).toContain('Closes #<number>');
    expect(result.stdout).toContain('Exit codes: 0 success, 1 business refusal, 2 usage error');
    expect(result.stdout).not.toContain('finish <');
  });

  it('prints the agent guide with help agents, as Markdown or in HelpOutput', async () => {
    const guide = await readFile(new URL('../../../docs/agent-guide.md', import.meta.url), 'utf8');
    expect(await run(['help', 'agents'])).toEqual({ code: 0, stdout: guide, stderr: '' });
    expect(await runJson<HelpOutput>(['help', 'agents'])).toEqual({ topic: 'agents', text: guide });

    const footer = await run(['--help']);
    expect(footer.stdout).toContain('kanbai help agents');
  });

  it('prints the help of the program or of a command with help', async () => {
    expect(await run(['help'])).toEqual(await run(['--help']));
    const add = await run(['help', 'repo', 'add']);
    expect(add).toEqual(await run(['repo', 'add', '--help']));
    expect(add.stdout).toContain('--forge <forge>');

    // The same text as --help, footer included.
    expect(await runJson<HelpOutput>(['help'])).toEqual({
      topic: null,
      text: (await run(['--help'])).stdout,
    });
    const output = await runJson<HelpOutput>(['help', 'repo', 'add']);
    expect(output.topic).toBe('repo add');
    expect(output.text).toBe(add.stdout);

    // --help with --json prints the same HelpOutput as help --json.
    expect(await run(['repo', 'add', '--help', '--json'])).toEqual(
      await run(['help', 'repo', 'add', '--json']),
    );
    expect(await runJson<HelpOutput>(['-h'])).toEqual({
      topic: null,
      text: (await run(['--help'])).stdout,
    });

    const error = await runJsonError(['help', 'finish'], 2);
    expect(error.code).toBe('usage');
    expect(error.message).toContain('kanbai help agents');
  });

  it('exits 2 on an unknown option, as JSON on stderr with --json', async () => {
    const text = await run(['get', 'acme/api#1', '--nope']);
    expect(text.code).toBe(2);
    expect(text.stderr).toContain("unknown option '--nope'");

    const error = await runJsonError(['get', 'acme/api#1', '--nope'], 2);
    expect(error).toEqual({ code: 'usage', message: "unknown option '--nope'", details: null });
  });

  it('decides JSON errors from the --json option, not from a --json option value or operand', async () => {
    // --json is the value of --body: an error raised while parsing comes out as text.
    const parsing = await run(['comment', 'acme/api#1', '--body', '--json', '--nope']);
    expect(parsing.code).toBe(2);
    expect(parsing.stderr).toContain("unknown option '--nope'");
    expect(() => JSON.parse(parsing.stderr) as unknown).toThrow();

    // The same in the action: the command runs without --json.
    const action = await run(['comment', 'acme/api#999', '--body', '--json']);
    expect(action.code).not.toBe(0);
    expect(action.stdout).toBe('');
    expect(() => JSON.parse(action.stderr) as unknown).toThrow();

    // After --, --json is an operand (too many arguments: a parse error).
    const operand = await run(['get', '--', 'acme/api#1', '--json']);
    expect(operand.code).toBe(2);
    expect(() => JSON.parse(operand.stderr) as unknown).toThrow();

    // A real --json after an option value still gives JSON errors.
    const error = await runJsonError(['comment', 'acme/api#999', '--body', 'x'], action.code);
    expect(error.code).toBeTypeOf('string');
  });

  it('exits 2 when the configuration file is invalid', async () => {
    await writeFile(join(dir, 'config.json'), '{"version": 2}');
    const error = await runJsonError(['list'], 2);
    expect(error.code).toBe('invalid-config');
    expect(error.details).toEqual({ file: join(dir, 'config.json') });
  });

  it('exits 2 when the fake forge seed is missing or invalid', async () => {
    env.KANBAI_FAKE_SEED = join(dir, 'missing.json');
    const missing = await runJsonError(['list'], 2);
    expect(missing.code).toBe('invalid-fake-seed');
    expect(missing.message).toContain('missing.json');

    await writeFile(join(dir, 'seed.json'), '{"repos": "nope"}');
    env.KANBAI_FAKE_SEED = join(dir, 'seed.json');
    expect((await runJsonError(['list'], 2)).code).toBe('invalid-fake-seed');
  });

  it('exits 2 when KANBAI_FORGE is neither fake nor real', async () => {
    env.KANBAI_FORGE = 'mock';
    const error = await runJsonError(['repo', 'list'], 2);
    expect(error.code).toBe('invalid-forge-mode');
  });
});

describe('kanbai repo', () => {
  it('adds a repository, in text and JSON', async () => {
    const text = await run(['repo', 'add', 'https://github.com/acme/web']);
    expect(text).toMatchObject({ code: 0, stderr: '' });
    expect(text.stdout).toContain('Following github.com/acme/web.');
    expect(text.stdout).toContain('Created labels: type:bugfix');
    const saved = JSON.parse(await readFile(join(dir, 'config.json'), 'utf8')) as UserConfig;
    expect(saved.repos.map((repo) => repo.path)).toEqual(['acme/api', 'acme/web']);

    const output = await runJson<RepoAddOutput>(['repo', 'add', 'git@github.com:acme/api.git']);
    expect(output.repo).toEqual({ forge: 'github', host: 'github.com', path: 'acme/api' });
    expect(output.alreadyFollowed).toBe(true);
    expect(Object.keys(output.rules.types)).toEqual(['bugfix', 'feature-development']);
    expect(output.labels.created.length).toBeGreaterThan(0);
  });

  it('prints the default .kanbai.yaml and where to commit it when the repository has none', async () => {
    const text = await run(['repo', 'add', 'github.com/acme/no-rules']);
    expect(text.code).toBe(1);
    expect(text.stdout).toBe('');
    expect(text.stderr).toContain('github.com/acme/no-rules has no .kanbai.yaml');
    expect(text.stderr).toContain('default branch (main)');
    expect(text.stderr).toContain('Default .kanbai.yaml:');
    expect(text.stderr).toContain('feature: { storyPoints: required }');

    const error = await runJsonError(['repo', 'add', 'github.com/acme/no-rules'], 1);
    expect(error.code).toBe('missing-rules');
    expect(error.details).toMatchObject({ file: '.kanbai.yaml', defaultBranch: 'main' });
    expect((error.details as { defaultRules: string }).defaultRules).toContain('version: 1');
  });

  it('refuses a self-hosted host without --forge, and a URL that is not one', async () => {
    const forge = await runJsonError(['repo', 'add', 'git.example.com/acme/api'], 1);
    expect(forge.code).toBe('forge-required');

    const invalid = await runJsonError(['repo', 'add', 'not a url'], 2);
    expect(invalid.code).toBe('invalid-repo-url');

    const userInfoHost = await runJsonError(
      ['repo', 'add', 'git@gitlab.com@evil.example:acme/api', '--forge', 'gitlab'],
      2,
    );
    expect(userInfoHost.code).toBe('invalid-repo-url');

    const choice = await runJsonError(['repo', 'add', 'github.com/acme/api', '--forge', 'svn'], 2);
    expect(choice.code).toBe('usage');
  });

  it('lists the followed repositories, in text and JSON', async () => {
    const text = await run(['repo', 'list']);
    expect(text).toEqual({
      code: 0,
      stdout: 'github.com/acme/api  github  ok (types: bugfix, feature-development)\n',
      stderr: '',
    });

    const output = await runJson<RepoListOutput>(['repo', 'list']);
    expect(output.repos).toEqual([
      {
        repo: { forge: 'github', host: 'github.com', path: 'acme/api' },
        name: null,
        rules: { status: 'ok', rules: expect.anything() as unknown },
      },
    ]);
  });

  it('removes a repository, in text and JSON, and refuses one that is not followed', async () => {
    const output = await runJson<RepoRemoveOutput>(['repo', 'remove', 'acme/api']);
    expect(output.repo.path).toBe('acme/api');
    const saved = JSON.parse(await readFile(join(dir, 'config.json'), 'utf8')) as UserConfig;
    expect(saved.repos).toEqual([]);

    const text = await run(['repo', 'remove', 'github.com/acme/api']);
    expect(text.code).toBe(1);
    expect(text.stderr).toBe(
      'error: github.com/acme/api is not followed. Follow it first: kanbai repo add <url>.\n',
    );

    await writeFile(join(dir, 'config.json'), JSON.stringify(config));
    const removed = await run(['repo', 'remove', 'https://github.com/ACME/api']);
    expect(removed).toEqual({
      code: 0,
      stdout: 'Stopped following github.com/acme/api.\n',
      stderr: '',
    });
  });
});

describe('kanbai list', () => {
  it('lists the tasks available for agents, in text and JSON', async () => {
    const text = await run(['list']);
    expect(text.code).toBe(0);
    expect(text.stdout).toContain('Sprint 3: tasks To do, unassigned and not blocked.');
    expect(text.stdout).toMatch(
      /acme\/api#1 {2}To do {2}ready {2}bugfix {2}high {2}3 SP {2}- {2}Add login rate limit/,
    );
    expect(text.stdout).not.toContain('acme/api#2');
    expect(text.stdout).toContain('To finish a task, open a pull/merge request');

    const output = await runJson<AvailableTasksOutput>(['list']);
    expect(output.sprint).toBe(3);
    expect(output.items.map((item) => item.ref)).toEqual(['acme/api#1']);
    expect(output.finish).toContain('Closes #<number>');
    expect(output.warnings).toEqual([]);
  });

  it('says when there is no active sprint', async () => {
    await writeFile(join(dir, 'config.json'), JSON.stringify({ version: 1, repos: [] }));
    const text = await run(['list']);
    expect(text.stdout).toContain('No active sprint');
    const output = await runJson<AvailableTasksOutput>(['list']);
    expect(output).toMatchObject({ sprint: null, items: [] });
  });

  it('lists the pull requests waiting for my approval, in text and JSON', async () => {
    await writeFile(
      join(dir, 'config.json'),
      JSON.stringify({
        ...config,
        repos: [{ forge: 'github', host: 'github.com', path: 'acme/web' }],
      }),
    );
    const all = await runJson<ReviewsOutput>(['reviews']);
    expect(all.warnings).toEqual([]);
    expect(all.items.map((item) => [item.ref, item.approved])).toEqual([
      ['acme/web#2', false],
      ['acme/web#1', true],
    ]);
    expect(all.items[0]).toMatchObject({
      title: 'Fix the export',
      author: 'alice',
      url: 'https://github.com/acme/web/pull/2',
      approvedBy: [],
    });

    const hidden = await runJson<ReviewsOutput>(['reviews', '--hide-approved']);
    expect(hidden.items.map((item) => item.ref)).toEqual(['acme/web#2']);

    const text = await run(['reviews']);
    expect(text).toEqual({
      code: 0,
      stderr: '',
      stdout:
        'acme/web#2  0 approvals  @alice  Fix the export  https://github.com/acme/web/pull/2\n' +
        'acme/web#1  approved     @bob    Add the health endpoint  https://github.com/acme/web/pull/1\n',
    });
  });

  it('lists the backlog with filters, in text and JSON', async () => {
    const all = await runJson<BacklogOutput>(['backlog']);
    expect(all.items.map((item) => item.number)).toEqual([
      AVAILABLE,
      IN_PROGRESS,
      BLOCKED,
      OUTSIDE_SPRINT,
      BOBS,
    ]);

    const blocked = await runJson<BacklogOutput>(['backlog', '--blocked']);
    expect(blocked.items.map((item) => item.number)).toEqual([BLOCKED]);

    const filtered = await runJson<BacklogOutput>([
      'backlog',
      '--repo',
      'acme/api',
      '--type',
      'bugfix',
      '--priority',
      'normal,low',
      '--status',
      'todo',
      '--no-blocked',
      '--ready',
    ]);
    expect(filtered.items.map((item) => item.number)).toEqual([OUTSIDE_SPRINT, BOBS]);

    const newest = await runJson<BacklogOutput>(['backlog', '--sort', 'newest']);
    expect(newest.items.map((item) => item.number)).toEqual([
      BOBS,
      AVAILABLE,
      IN_PROGRESS,
      BLOCKED,
      OUTSIDE_SPRINT,
    ]);

    const text = await run(['backlog', '--status', 'in-progress']);
    expect(text).toMatchObject({ code: 0, stderr: '' });
    expect(text.stdout).toMatch(/^acme\/api#2 {2}In progress .* @me {2}Fix the export\n$/);
  });

  it('resolves --repo like other repository arguments', async () => {
    const byUrl = await runJson<BacklogOutput>([
      'backlog',
      '--repo',
      'https://github.com/acme/api',
    ]);
    expect(byUrl.items).toHaveLength(5);
    for (const empty of ['', ',', ' ']) {
      const error = await runJsonError(['backlog', '--repo', empty], 2);
      expect(error.code).toBe('usage');
      expect(error.message).toContain('A value is required.');
    }
    expect((await runJsonError(['backlog', '--type', ''], 2)).code).toBe('usage');
    expect((await runJsonError(['backlog', '--repo', 'acme/apj'], 1)).code).toBe('not-followed');
  });

  it('exits 2 on filters given to list, and on unknown filter values', async () => {
    expect((await runJsonError(['list', '--type', 'bugfix'], 2)).message).toBe(
      "unknown option '--type'",
    );
    expect((await runJsonError(['backlog', '--status', 'done'], 2)).message).toBe(
      '--status must be one of todo, in-progress, not "done".',
    );
    expect((await runJsonError(['backlog', '--priority', 'urgent'], 2)).message).toBe(
      '--priority must be one of critical, high, normal, low, not "urgent".',
    );
    const sort = await runJsonError(['backlog', '--sort', 'title'], 2);
    expect(sort.code).toBe('usage');
    expect(sort.message).toContain('newest');
  });

  it('exits 2 when a filter and its negation are given together, in either order', async () => {
    for (const name of ['ready', 'blocked']) {
      for (const args of [
        [`--${name}`, `--no-${name}`],
        [`--no-${name}`, `--${name}`],
      ]) {
        const error = await runJsonError(['backlog', ...args], 2);
        expect(error.code).toBe('usage');
        expect(error.message).toBe(`option '--${name}' cannot be used with option '--no-${name}'`);
      }
      const text = await run(['backlog', `--${name}`, `--no-${name}`]);
      expect(text).toMatchObject({ code: 2, stdout: '' });
      expect(text.stderr).toContain(`cannot be used with option '--no-${name}'`);
    }
  });

  it('filters on the assignee and the type, like the web UI', async () => {
    // The current user is carol, so that @me cannot match the login "me" by chance.
    const forge = createFakeForge({
      ...seed,
      currentUser: { login: 'carol', name: 'Carol', avatarUrl: '' },
    });
    // No type and no Definition of Done: the task needs attention.
    await forge.createIssue('acme/api', { title: 'Untyped', body: '', labels: [] });
    const configStore = createFileUserConfigStore(join(dir, 'config.json'));
    const services = createKanbaiServices({ config: configStore, forgeProvider: () => forge });
    const runtime = { services: () => Promise.resolve(services) };
    const numbers = async (filters: string[]) =>
      (await runJson<BacklogOutput>(['backlog', ...filters], runtime)).items.map(
        (item) => item.number,
      );

    expect(await numbers(['--assignee', 'me'])).toEqual([IN_PROGRESS]);
    expect(await numbers(['--assignee', 'me,@bob'])).toEqual([IN_PROGRESS, BOBS]);
    expect(await numbers(['--assignee', '@me'])).toEqual([]);
    expect(await numbers(['--unassigned', '--type', 'bugfix'])).toEqual([
      AVAILABLE,
      BLOCKED,
      OUTSIDE_SPRINT,
    ]);
    expect(await numbers(['--assignee', 'bob', '--unassigned', '--blocked'])).toEqual([BLOCKED]);
    expect(await numbers(['--untyped'])).toEqual([6]);
    expect(await numbers(['--type', 'bugfix', '--untyped', '--priority', 'high'])).toEqual([
      AVAILABLE,
    ]);

    // @me is the current user of the host, as with gh and glab.
    await runJson<TaskOutput>(['assign', 'acme/api#4', '--me'], runtime);
    expect(await numbers(['--assignee', '@me'])).toEqual([OUTSIDE_SPRINT]);
    expect(await numbers(['--assignee', '@me,bob'])).toEqual([OUTSIDE_SPRINT, BOBS]);
  });

  it('reports unreadable repositories as warnings', async () => {
    await writeFile(
      join(dir, 'config.json'),
      JSON.stringify({
        ...config,
        repos: [...config.repos, { forge: 'github', host: 'github.com', path: 'acme/no-rules' }],
      }),
    );
    const text = await run(['backlog']);
    expect(text.code).toBe(0);
    expect(text.stderr).toContain('warning: github.com/acme/no-rules:');
    const output = await run(['backlog', '--json']);
    expect(output.stderr).toBe('');
    expect((JSON.parse(output.stdout) as BacklogOutput).warnings[0]?.code).toBe('missing-rules');
  });
});

describe('kanbai get', () => {
  it('prints title, status, labels, description, Definition of Done and comments', async () => {
    const text = await run(['get', 'acme/api#1']);
    expect(text).toMatchObject({ code: 0, stderr: '' });
    expect(text.stdout).toContain('acme/api#1 · Add login rate limit');
    expect(text.stdout).toContain('Status: To do');
    expect(text.stdout).toContain('Labels: type: bugfix, priority: high, estimate: 3 SP, ready');
    expect(text.stdout).toContain('Milestone: Sprint 3');
    expect(text.stdout).toContain('## Description\n\nUsers get locked out.');
    expect(text.stdout).toContain(
      '## Definition of Done\n\n- [ ] Rate limit applied\n- [x] Test written',
    );
    expect(text.stdout).toContain('## Comments (1)\n\n@bob on 2026-11-02:\nSeen on staging too.');
  });

  it('prints the pull requests that close or mention the task', async () => {
    const repos = (seed.repos ?? []).map((repo) =>
      repo.path === 'acme/api'
        ? {
            ...repo,
            pullRequests: [
              { number: 6, closes: [IN_PROGRESS] },
              { number: 7, closes: [IN_PROGRESS], state: 'merged' as const },
              { number: 8, mentions: [IN_PROGRESS] },
            ],
          }
        : repo,
    );
    await writeFile(join(dir, 'seed.json'), JSON.stringify({ ...seed, repos }));

    const text = await run(['get', 'acme/api#2']);
    expect(text.stdout).toContain(
      'Pull request: https://github.com/acme/api/pull/6 (open, closes the task)\n' +
        'Pull request: https://github.com/acme/api/pull/7 (merged, closes the task)\n' +
        'Pull request: https://github.com/acme/api/pull/8 (open, mentions the task)\n',
    );
    const json = await runJson<TaskOutput>(['get', 'acme/api#2']);
    expect(json.task.linkedChangeRequests).toEqual([
      {
        url: 'https://github.com/acme/api/pull/6',
        path: 'acme/api',
        number: 6,
        title: 'Pull request 6',
        merged: false,
        closes: true,
      },
      {
        url: 'https://github.com/acme/api/pull/7',
        path: 'acme/api',
        number: 7,
        title: 'Pull request 7',
        merged: true,
        closes: true,
      },
      {
        url: 'https://github.com/acme/api/pull/8',
        path: 'acme/api',
        number: 8,
        title: 'Pull request 8',
        merged: false,
        closes: false,
      },
    ]);
    expect((await run(['get', 'acme/api#1'])).stdout).not.toContain('Pull request:');
    expect((await runJson<TaskOutput>(['get', 'acme/api#1'])).task.linkedChangeRequests).toEqual(
      [],
    );
  });

  it('prints the full detail in JSON', async () => {
    const output = await runJson<TaskOutput>(['get', 'github.com/acme/api#1']);
    expect(output.task).toMatchObject({
      ref: 'acme/api#1',
      number: 1,
      status: 'todo',
      priority: 'high',
      estimate: 3,
      ready: true,
      description: 'Users get locked out.',
      definitionOfDone: {
        criteria: [
          { text: 'Rate limit applied', checked: false },
          { text: 'Test written', checked: true },
        ],
      },
    });
    expect(output.task.comments).toHaveLength(1);
    expect(output.task).toHaveProperty('sprintHistory');
    expect(output.warnings).toEqual([]);
  });

  it('exits 2 on a malformed reference, 1 on an unknown repository or issue', async () => {
    expect((await runJsonError(['get', 'acme/api'], 2)).code).toBe('invalid-ref');
    expect((await runJsonError(['get', 'acme/api#0'], 2)).code).toBe('invalid-ref');
    expect((await runJsonError(['get', 'acme/other#1'], 1)).code).toBe('not-followed');
    expect((await runJsonError(['get', 'acme/api#99'], 1)).code).toBe('task-not-found');
  });

  it('exits 2 when a path names two followed repositories', async () => {
    await writeFile(
      join(dir, 'config.json'),
      JSON.stringify({
        version: 1,
        repos: [...config.repos, { forge: 'gitlab', host: 'gitlab.example.com', path: 'acme/api' }],
      }),
    );
    const error = await runJsonError(['get', 'acme/api#1'], 2);
    expect(error.code).toBe('ambiguous-repo');
    expect(error.message).toContain('Prefix it with its host');
    expect((await runJson<TaskOutput>(['get', 'github.com/acme/api#1'])).task.number).toBe(1);
  });
});

describe('kanbai create', () => {
  const base = ['create', '--repo', 'acme/api', '--title', 'Add an audit log', '--type', 'bugfix'];

  it('creates a task with --dod, in text and JSON', async () => {
    const text = await run([...base, '--dod', 'Log written', '--dod', 'Log rotated']);
    expect(text).toMatchObject({ code: 0, stderr: '' });
    expect(text.stdout).toMatch(
      /^Created acme\/api#6 · Add an audit log\nhttps:\/\/github\.com\/acme\/api\/issues\/6\n$/,
    );

    const output = await runJson<TaskOutput>([
      ...base,
      '--priority',
      'critical',
      '--story-points',
      '2.5',
      '--description',
      'Who did what.',
      '--dod',
      'Log written',
    ]);
    expect(output.task).toMatchObject({
      title: 'Add an audit log',
      type: 'bugfix',
      priority: 'critical',
      estimate: 2.5,
      status: 'todo',
      description: 'Who did what.',
      definitionOfDone: { criteria: [{ text: 'Log written', checked: false }] },
    });
  });

  it('creates a task assigned to --assignee, a leading @ dropped, @me being you', async () => {
    const alice = await runJson<TaskOutput>([...base, '--assignee', '@alice']);
    expect(alice.task.assignee?.login).toBe('alice');
    const me = await runJson<TaskOutput>([...base, '--assignee', '@me']);
    expect(me.task.assignee?.login).toBe('me');
    const nobody = await runJson<TaskOutput>(base);
    expect(nobody.task.assignee).toBeNull();
    expect((await runJsonError([...base, '--assignee', ' '], 1)).code).toBe('invalid-assignee');
    expect((await runJsonError([...base, '--assignee', 'nobody'], 1)).code).toBe(
      'invalid-assignee',
    );
  });

  it('keeps commas inside a --dod criterion', async () => {
    const output = await runJson<TaskOutput>([...base, '--dod', 'Works on GitHub, GitLab']);
    expect(output.task.definitionOfDone.criteria).toEqual([
      { text: 'Works on GitHub, GitLab', checked: false },
    ]);
  });

  it('reads --dod-file as one criterion per line', async () => {
    const file = await writeInput('dod.txt', 'Log written\n\n  Log rotated  \n');
    const output = await runJson<TaskOutput>([...base, '--dod-file', file]);
    expect(output.task.definitionOfDone.criteria).toEqual([
      { text: 'Log written', checked: false },
      { text: 'Log rotated', checked: false },
    ]);
  });

  it('reads --dod-file as a Markdown checklist, and --description-file', async () => {
    const dod = await writeInput(
      'dod.md',
      '# Done when\n\n- [ ] Log written\n* [x] Log rotated\nNotes are ignored.\n',
    );
    const description = await writeInput('description.md', 'Who did **what**.\n');
    const output = await runJson<TaskOutput>([
      ...base,
      '--dod-file',
      dod,
      '--description-file',
      description,
    ]);
    expect(output.task.definitionOfDone.criteria).toEqual([
      { text: 'Log written', checked: false },
      { text: 'Log rotated', checked: true },
    ]);
    expect(output.task.description).toBe('Who did **what**.');
  });

  it('creates without a Definition of Done, exits 2 with both forms or an unreadable file', async () => {
    const created = await runJson<TaskOutput>(base);
    expect(created.task.anomalies.map((anomaly) => anomaly.code)).toContain('missing-dod');
    const file = await writeInput('dod.txt', 'Log written\n');
    expect((await runJsonError([...base, '--dod', 'a', '--dod-file', file], 2)).code).toBe('usage');
    expect((await runJsonError([...base, '--dod-file', 'missing.txt'], 2)).code).toBe(
      'file-unreadable',
    );
    expect((await runJsonError([...base, '--dod', 'a', '--story-points', 'many'], 2)).code).toBe(
      'usage',
    );
    expect(
      (await runJsonError(['create', '--repo', 'acme/api', '--dod', 'a'], 2)).message,
    ).toContain("required option '--title <title>' not specified");
  });

  it('exits 1 when the service refuses', async () => {
    const type = await runJsonError([...base.slice(0, -1), 'chore', '--dod', 'a'], 1);
    expect(type.code).toBe('unknown-type');
    const points = await runJsonError([...base, '--dod', 'a', '--story-points', '-1'], 1);
    expect(points.code).toBe('invalid-story-points');

    const text = await run([...base.slice(0, -1), 'chore', '--dod', 'a']);
    expect(text.code).toBe(1);
    expect(text.stderr).toMatch(/^error: .*chore/);
  });
});

describe('kanbai start', () => {
  it('starts a task, in text and JSON, and says how to finish it', async () => {
    const text = await run(['start', 'acme/api#1']);
    expect(text).toMatchObject({ code: 0, stderr: '' });
    expect(text.stdout).toContain(
      'Started acme/api#1 · Add login rate limit (In progress, assigned to @me).',
    );
    expect(text.stdout).toContain('"Closes #1"');

    const output = await runJson<StartOutput>(['start', 'acme/api#1']);
    expect(output.task).toMatchObject({ status: 'in-progress', assignee: { login: 'me' } });
    expect(output.finish).toContain('Closes #1');
  });

  it('refuses a task assigned to someone else, unless --take-over', async () => {
    const error = await runJsonError(['start', 'acme/api#5'], 1);
    expect(error.code).toBe('assigned-to-someone-else');

    const output = await runJson<StartOutput>(['start', 'acme/api#5', '--take-over']);
    expect(output.task.assignee?.login).toBe('me');
  });

  it('starts a task assigned to someone else with --keep-assignee, keeping the assignee', async () => {
    const text = await run(['start', 'acme/api#5', '--keep-assignee']);
    expect(text).toMatchObject({ code: 0, stderr: '' });
    expect(text.stdout).toContain('(In progress, assigned to @bob).');

    const output = await runJson<StartOutput>(['start', 'acme/api#5', '--keep-assignee']);
    expect(output.task).toMatchObject({ status: 'in-progress', assignee: { login: 'bob' } });

    const error = await runJsonError(['start', 'acme/api#5', '--take-over', '--keep-assignee'], 2);
    expect(error.code).toBe('usage');
  });
});

describe('kanbai comment, block, unblock', () => {
  it('comments with --body or --body-file, in text and JSON', async () => {
    const text = await run(['comment', 'acme/api#1', '--body', 'On it.']);
    expect(text).toEqual({ code: 0, stdout: 'Commented on acme/api#1.\n', stderr: '' });

    const file = await writeInput('comment.md', 'Found the **cause**.\n');
    const output = await runJson<TaskOutput>(['comment', 'acme/api#1', '--body-file', file]);
    expect(output.task.comments.at(-1)?.body).toBe('Found the **cause**.\n');
  });

  it('exits 2 without a body, 1 with a blank one', async () => {
    expect((await runJsonError(['comment', 'acme/api#1'], 2)).code).toBe('usage');
    expect((await runJsonError(['comment', 'acme/api#1', '--body', ' '], 1)).code).toBe(
      'empty-comment',
    );
  });

  it('blocks with a reason, in text and JSON', async () => {
    const text = await run(['block', 'acme/api#1', '--reason', 'Waiting for staging.']);
    expect(text).toEqual({
      code: 0,
      stdout: 'Blocked acme/api#1: Waiting for staging.\n',
      stderr: '',
    });

    const output = await runJson<TaskOutput>([
      'block',
      'acme/api#1',
      '--reason',
      'Waiting for staging.',
    ]);
    expect(output.task.blocked).toBe(true);
    expect(output.task.comments.at(-1)?.body).toContain('**KanbAI · Blocked**');
  });

  it('exits 2 without --reason, 1 when already blocked', async () => {
    expect((await runJsonError(['block', 'acme/api#1'], 2)).message).toContain('--reason');
    expect((await runJsonError(['block', 'acme/api#3', '--reason', 'x'], 1)).code).toBe(
      'already-blocked',
    );
  });

  it('unblocks, in text and JSON, and refuses a task that is not blocked', async () => {
    const text = await run(['unblock', 'acme/api#3']);
    expect(text).toEqual({ code: 0, stdout: 'Unblocked acme/api#3.\n', stderr: '' });

    const output = await runJson<TaskOutput>(['unblock', 'acme/api#3']);
    expect(output.task.blocked).toBe(false);

    expect((await runJsonError(['unblock', 'acme/api#1'], 1)).code).toBe('not-blocked');
  });
});

describe('kanbai pause, resume', () => {
  // Every run reads the seed again: each command starts from the seeded forge.
  it('pauses the time tracking of a task in progress, in text and JSON', async () => {
    const text = await run(['pause', 'acme/api#2']);
    expect(text).toEqual({
      code: 0,
      stdout: 'Paused acme/api#2: its time is no longer tracked.\n',
      stderr: '',
    });
    const output = await runJson<TaskOutput>(['pause', 'acme/api#2']);
    expect(output.task).toMatchObject({ paused: true, timeTracking: { running: false } });
  });

  it('shows the time tracked on a task', async () => {
    expect((await run(['get', 'acme/api#2'])).stdout).toMatch(
      /Time tracked: \d+h \d{2}m \(running\)/,
    );
    expect((await run(['get', 'acme/api#1'])).stdout).toContain('Time tracked: 0m\n');
  });

  it('refuses to pause a task not in progress, and to resume one not paused', async () => {
    expect((await runJsonError(['pause', 'acme/api#1'], 1)).code).toBe('not-in-progress');
    expect((await runJsonError(['resume', 'acme/api#2'], 1)).code).toBe('not-paused');
  });
});

/** One fake forge for several runs, so that what a command writes shows in the next one. */
function sharedRuntime(): Partial<CliRuntime> {
  const forge = createFakeForge(seed);
  const configStore = createFileUserConfigStore(join(dir, 'config.json'));
  const services = createKanbaiServices({ config: configStore, forgeProvider: () => forge });
  return { services: () => Promise.resolve(services) };
}

describe('kanbai edit', () => {
  it('changes the content, type, priority and estimate, in text and JSON', async () => {
    const text = await run(['edit', 'acme/api#1', '--title', 'Rate limit logins']);
    expect(text).toEqual({
      code: 0,
      stdout: 'Updated acme/api#1: content.\n',
      stderr: '',
    });

    const file = await writeInput('dod.md', '- [x] Limit applied\n- [ ] Lock logged\n');
    const output = await runJson<TaskOutput>([
      'edit',
      'acme/api#1',
      '--description',
      'Five tries, then a lock.',
      '--dod-file',
      file,
      '--type',
      'feature-development',
      '--priority',
      'critical',
      '--story-points',
      '5',
    ]);
    expect(output.task).toMatchObject({
      type: 'feature-development',
      priority: 'critical',
      estimate: 5,
      description: 'Five tries, then a lock.',
      definitionOfDone: {
        criteria: [
          { text: 'Limit applied', checked: true },
          { text: 'Lock logged', checked: false },
        ],
      },
    });
  });

  it('says which parts were written when a later part is refused', async () => {
    const runtime = sharedRuntime();
    const error = await runJsonError(
      ['edit', 'acme/api#1', '--title', 'Rate limit logins', '--type', 'chore'],
      1,
      runtime,
    );
    expect(error.code).toBe('unknown-type');
    expect(error.message).toMatch(/ Already written: content\.$/);
    // The title stays on the forge.
    expect((await runJson<TaskOutput>(['get', 'acme/api#1'], runtime)).task.title).toBe(
      'Rate limit logins',
    );
  });

  it('exits 2 when --story-points is not a plain decimal number', async () => {
    const runtime = sharedRuntime();
    for (const text of ['0x10', '1e2', '0b11', 'Infinity', '', '3.']) {
      const error = await runJsonError(['edit', 'acme/api#1', '--story-points', text], 2, runtime);
      expect(error.code, text).toBe('usage');
      expect(error.message, text).toContain(`--story-points must be a number, not "${text}".`);
    }
    expect((await runJson<TaskOutput>(['get', 'acme/api#1'], runtime)).task.estimate).not.toBe(16);
    const output = await runJson<TaskOutput>(['edit', 'acme/api#1', '--story-points', '0.5']);
    expect(output.task.estimate).toBe(0.5);
  });

  it('removes the estimate with --no-story-points', async () => {
    const output = await runJson<TaskOutput>(['edit', 'acme/api#1', '--no-story-points']);
    expect(output.task.estimate).toBeNull();
  });

  it('exits 2 with both --story-points and --no-story-points, and changes nothing', async () => {
    const runtime = sharedRuntime();
    for (const args of [
      ['--story-points', '5', '--no-story-points'],
      ['--no-story-points', '--story-points', '5'],
    ]) {
      const error = await runJsonError(['edit', 'acme/api#1', ...args], 2, runtime);
      expect(error.code).toBe('usage');
      expect(error.message).toBe(
        "option '--story-points <n>' cannot be used with option '--no-story-points'",
      );
    }
    expect((await runJson<TaskOutput>(['get', 'acme/api#1'], runtime)).task.estimate).toBe(3);
  });

  it('exits 2 without a change, 1 when the service refuses', async () => {
    expect((await runJsonError(['edit', 'acme/api#1'], 2)).message).toContain('Nothing to change');
    expect((await runJsonError(['edit', 'acme/api#1', '--type', 'chore'], 1)).code).toBe(
      'unknown-type',
    );
    expect((await runJsonError(['edit', 'acme/api#1', '--priority', 'top'], 2)).code).toBe('usage');
  });
});

describe('kanbai todo, done, reopen, abandon', () => {
  it('moves a task through the statuses, in text and JSON', async () => {
    const runtime = sharedRuntime();
    expect(await run(['todo', 'acme/api#2'], runtime)).toEqual({
      code: 0,
      stdout: 'Moved acme/api#2 to To do.\n',
      stderr: '',
    });
    expect(await run(['done', 'acme/api#2'], runtime)).toMatchObject({
      code: 0,
      stdout: 'Marked acme/api#2 Done.\n',
    });
    const done = await runJson<TaskOutput>(['get', 'acme/api#2'], runtime);
    expect(done.task.status).toBe('done');

    const reopened = await runJson<TaskOutput>(['reopen', 'acme/api#2'], runtime);
    expect(reopened.task.status).toBe('todo');

    const abandoned = await runJson<TaskOutput>(
      ['abandon', 'acme/api#2', '--reason', 'Replaced by #1.'],
      runtime,
    );
    expect(abandoned.task.status).toBe('abandoned');
    expect(abandoned.task.comments.at(-1)?.body).toContain('Replaced by #1.');
    expect(await run(['reopen', 'acme/api#2'], runtime)).toMatchObject({
      code: 0,
      stdout: 'Reopened acme/api#2 (To do).\n',
    });
  });

  it('exits 2 without --reason to abandon', async () => {
    expect((await runJsonError(['abandon', 'acme/api#1'], 2)).message).toContain('--reason');
  });
});

describe('kanbai assign, repo users', () => {
  it('assigns to a user, to me, or to nobody, in text and JSON', async () => {
    expect(await run(['assign', 'acme/api#1', '@bob'])).toEqual({
      code: 0,
      stdout: 'Assigned acme/api#1 to @bob.\n',
      stderr: '',
    });
    const me = await runJson<TaskOutput>(['assign', 'acme/api#5', '--me']);
    expect(me.task.assignee?.login).toBe('me');
    expect(await run(['assign', 'acme/api#5', '--none'])).toMatchObject({
      code: 0,
      stdout: 'Unassigned acme/api#5.\n',
    });
  });

  it('exits 1 with invalid-assignee for a login the forge cannot assign', async () => {
    const error = await runJsonError(['assign', 'acme/api#1', '@nobody'], 1);
    expect(error).toMatchObject({ code: 'invalid-assignee', details: { value: 'nobody' } });
  });

  it('exits 2 unless exactly one of <login>, --me and --none is given', async () => {
    expect((await runJsonError(['assign', 'acme/api#1'], 2)).code).toBe('usage');
    expect((await runJsonError(['assign', 'acme/api#1', 'bob', '--none'], 2)).code).toBe('usage');
  });

  it('reads @me only on the hosts in scope, and skips a host whose user cannot be read', async () => {
    const github = createFakeForge({
      ...seed,
      currentUser: { login: 'carol', name: 'Carol', avatarUrl: '' },
    });
    const gitlab = createFakeForge({
      forge: 'gitlab',
      host: 'gitlab.example.com',
      repos: [{ path: 'group/web', files: { '.kanbai.yaml': RULES_YAML } }],
    });
    const expired = vi.spyOn(gitlab, 'getCurrentUser').mockRejectedValue(
      new ForgeAuthError('Token expired.', {
        forge: 'gitlab',
        host: 'gitlab.example.com',
        status: 401,
      }),
    );
    await writeFile(
      join(dir, 'config.json'),
      JSON.stringify({
        version: 1,
        repos: [
          ...config.repos,
          { forge: 'gitlab', host: 'gitlab.example.com', path: 'group/web' },
        ],
      }),
    );
    const services = createKanbaiServices({
      config: createFileUserConfigStore(join(dir, 'config.json')),
      forgeProvider: (forge) => (forge === 'github' ? github : gitlab),
    });
    const runtime = { services: () => Promise.resolve(services) };
    await runJson<TaskOutput>(['assign', 'acme/api#4', '--me'], runtime);

    // GitLab cannot say who you are: its tasks are left out, GitHub's are listed.
    const both = await runJson<BacklogOutput>(['backlog', '--assignee', '@me'], runtime);
    expect(both.items.map((item) => item.ref)).toEqual(['acme/api#4']);
    expect(expired).toHaveBeenCalledTimes(1);

    // --repo keeps the other hosts out of it.
    const scoped = await runJson<BacklogOutput>(
      ['backlog', '--repo', 'acme/api', '--assignee', '@me'],
      runtime,
    );
    expect(scoped.items.map((item) => item.ref)).toEqual(['acme/api#4']);
    expect(expired).toHaveBeenCalledTimes(1);

    // Only the failing host: no login to filter on, so the forge error is reported.
    const error = await runJsonError(
      ['backlog', '--repo', 'group/web', '--assignee', '@me'],
      3,
      runtime,
    );
    expect(error.code).toBe('forge-auth');
    const unassigned = await runJson<BacklogOutput>(
      ['backlog', '--repo', 'group/web', '--assignee', '@me', '--unassigned'],
      runtime,
    );
    expect(unassigned.items).toEqual([]);
  });

  it('matches @me against the login of the host of each repository', async () => {
    // You are alice on GitHub and bob on GitLab; another alice works on GitLab.
    const github = createFakeForge({
      ...seed,
      currentUser: { login: 'alice', name: 'Alice', avatarUrl: '' },
    });
    const gitlab = createFakeForge({
      forge: 'gitlab',
      host: 'gitlab.example.com',
      currentUser: { login: 'bob', name: 'Bob', avatarUrl: '' },
      repos: [
        {
          path: 'group/web',
          files: { '.kanbai.yaml': RULES_YAML },
          issues: [
            { number: 1, title: 'Not mine', body: BODY, labels: LABELS, assignees: ['alice'] },
            { number: 2, title: 'Mine', body: BODY, labels: LABELS, assignees: ['bob'] },
          ],
        },
      ],
    });
    await writeFile(
      join(dir, 'config.json'),
      JSON.stringify({
        version: 1,
        repos: [
          ...config.repos,
          { forge: 'gitlab', host: 'gitlab.example.com', path: 'group/web' },
        ],
      }),
    );
    const services = createKanbaiServices({
      config: createFileUserConfigStore(join(dir, 'config.json')),
      forgeProvider: (forge) => (forge === 'github' ? github : gitlab),
    });
    const runtime = { services: () => Promise.resolve(services) };
    await runJson<TaskOutput>(['assign', 'acme/api#4', '--me'], runtime);

    const mine = await runJson<BacklogOutput>(['backlog', '--assignee', '@me'], runtime);
    expect(mine.items.map((item) => item.ref).sort()).toEqual(['acme/api#4', 'group/web#2']);
    // An explicit login still matches on every host.
    const alices = await runJson<BacklogOutput>(['backlog', '--assignee', 'alice'], runtime);
    expect(alices.items.map((item) => item.ref).sort()).toEqual(['acme/api#4', 'group/web#1']);
  });

  it('renames a repository, and removes its display name with --clear', async () => {
    expect(await run(['repo', 'rename', 'acme/api', 'Public API'])).toEqual({
      code: 0,
      stdout: 'github.com/acme/api is now shown as "Public API".\n',
      stderr: '',
    });
    const listed = await runJson<RepoListOutput>(['repo', 'list']);
    expect(listed.repos[0]?.name).toBe('Public API');

    const cleared = await runJson<RepoRenameOutput>(['repo', 'rename', 'acme/api', '--clear']);
    expect(cleared).toMatchObject({ repo: { path: 'acme/api' }, name: null });
    expect((await runJson<RepoListOutput>(['repo', 'list'])).repos[0]?.name).toBeNull();

    expect((await runJsonError(['repo', 'rename', 'acme/api'], 2)).code).toBe('usage');
    expect((await runJsonError(['repo', 'rename', 'acme/api', 'X', '--clear'], 2)).code).toBe(
      'usage',
    );
    expect((await runJsonError(['repo', 'rename', 'acme/apj', 'X'], 1)).code).toBe('not-followed');
  });

  it('shows, sets and removes the team of the user', async () => {
    expect(await run(['team'])).toEqual({
      code: 0,
      stdout: 'You have no team: every task is shown.\n',
      stderr: '',
    });
    expect(await run(['team', 'api'])).toMatchObject({ code: 0, stdout: 'Your team is api.\n' });
    expect(await runJson<TeamOutput>(['team'])).toEqual({ team: 'api' });
    expect(await runJson<TeamOutput>(['team', '--clear'])).toEqual({ team: null });

    expect((await runJsonError(['team', 'API'], 1)).code).toBe('invalid-team');
    expect((await runJsonError(['team', 'api', '--clear'], 2)).code).toBe('usage');
  });

  it('refuses a team the repository does not declare', async () => {
    expect((await runJsonError(['edit', 'acme/api#1', '--team', 'api'], 1)).code).toBe(
      'unknown-team',
    );
  });

  it('lists the users a task can be assigned to', async () => {
    const output = await runJson<RepoUsersOutput>(['repo', 'users', 'acme/api']);
    expect(output.repo).toMatchObject({ host: 'github.com', path: 'acme/api' });
    expect(output.users.map((user) => user.login)).toEqual(['alice', 'bob', 'me']);
    const text = await run(['repo', 'users', 'acme/api']);
    expect(text.stdout).toContain('@me');
  });
});

describe('forge errors', () => {
  function failingServices(error: Error) {
    const forge = createFakeForge(seed);
    vi.spyOn(forge, 'getIssue').mockRejectedValue(error);
    const configStore = createFileUserConfigStore(join(dir, 'config.json'));
    const forgeProvider = () => forge;
    const services = createKanbaiServices({ config: configStore, forgeProvider });
    return { services: () => Promise.resolve(services) };
  }

  it('exits 3 on a forge error, in text and JSON', async () => {
    const runtime = failingServices(
      new ForgeError('GitHub answered 502.', { forge: 'github', host: 'github.com', status: 502 }),
    );
    const text = await run(['start', 'acme/api#1'], runtime);
    expect(text).toEqual({ code: 3, stdout: '', stderr: 'error: GitHub answered 502.\n' });

    const error = await runJsonError(['start', 'acme/api#1'], 3, runtime);
    expect(error).toEqual({
      code: 'forge-error',
      message: 'GitHub answered 502.',
      details: { forge: 'github', host: 'github.com', status: 502 },
    });
  });

  it('exits 3 on an authentication error, with the login command', async () => {
    const runtime = failingServices(
      new ForgeAuthError('Bad credentials.', { forge: 'github', host: 'github.com', status: 401 }),
    );
    const error = await runJsonError(['comment', 'acme/api#1', '--body', 'x'], 3, runtime);
    expect(error.code).toBe('forge-auth');
    expect(error.details).toMatchObject({ login: 'gh auth login --hostname github.com' });
  });

  it('exits 3 on a permission denied, without a login command', async () => {
    const runtime = failingServices(
      new ForgePermissionError('Not allowed.', {
        forge: 'github',
        host: 'github.com',
        status: 403,
      }),
    );
    const error = await runJsonError(['comment', 'acme/api#1', '--body', 'x'], 3, runtime);
    expect(error).toEqual({
      code: 'forge-forbidden',
      message: 'Not allowed.',
      details: { forge: 'github', host: 'github.com' },
    });
  });

  it('exits 3 on an unexpected error, with secrets redacted', async () => {
    const runtime = failingServices(new Error('boom with ghp_abcdefghijklmnopqrstuvwxyz0123'));
    const error = await runJsonError(['get', 'acme/api#1'], 3, runtime);
    expect(error).toEqual({
      code: 'internal-error',
      message: 'Unexpected error: boom with [redacted]',
      details: null,
    });
  });
});

describe('parseDodFile', () => {
  it('takes checkbox items when there are any, else every non-blank line', () => {
    expect(parseDodFile('a\r\n\r\n b \n')).toEqual(['a', 'b']);
    expect(parseDodFile('- a\n* b\n1. c\n2) d\n-\n')).toEqual(['a', 'b', 'c', 'd', '-']);
    expect(parseDodFile('## DoD\n- [ ] a\n1. [X] b\n- not a criterion\n')).toEqual([
      '- [ ] a',
      '1. [X] b',
    ]);
  });
});

describe('kanbai attach', () => {
  /** The same world on gitlab.com, where files can be uploaded. */
  async function onGitLab(): Promise<void> {
    await writeFile(
      join(dir, 'gitlab-seed.json'),
      JSON.stringify({ ...seed, forge: 'gitlab', host: 'gitlab.com' }),
    );
    await writeFile(
      join(dir, 'gitlab-config.json'),
      JSON.stringify({
        version: 1,
        repos: [{ forge: 'gitlab', host: 'gitlab.com', path: 'acme/api' }],
      }),
    );
    env = {
      ...env,
      KANBAI_FAKE_SEED: join(dir, 'gitlab-seed.json'),
      KANBAI_CONFIG: join(dir, 'gitlab-config.json'),
    };
  }

  it('uploads the file and links it at the end of the description, in text and JSON', async () => {
    await onGitLab();
    await writeInput('login screen.png', 'png bytes');
    const secret = '00000000000000000000000000000001';

    const output = await runJson<AttachOutput>(['attach', 'acme/api#1', 'login screen.png']);
    expect(output.file).toEqual({
      name: 'login_screen.png',
      url: `https://gitlab.com/-/project/1/uploads/${secret}/login_screen.png`,
      uploadsUrl: 'https://gitlab.com/-/project/1',
      markdown: `![login_screen](/uploads/${secret}/login_screen.png)`,
    });
    expect(output.task.description).toBe(
      `Users get locked out.\n\n![login_screen](/uploads/${secret}/login_screen.png)`,
    );

    // Writes of the fake forge last as long as one command.
    expect(await run(['attach', 'acme/api#1', 'login screen.png'])).toEqual({
      code: 0,
      stdout: `Attached login_screen.png to acme/api#1.\nhttps://gitlab.com/-/project/1/uploads/${secret}/login_screen.png\n`,
      stderr: '',
    });
  });

  it('exits 1 with uploads-unsupported on GitHub, and 2 for a file it cannot read', async () => {
    await writeInput('notes.txt', 'n');
    const refused = await runJsonError(['attach', 'acme/api#1', 'notes.txt'], 1);
    expect(refused.code).toBe('uploads-unsupported');
    expect(refused.message).toContain('GitHub has no API to upload files');

    // Checked before reading: a sparse file larger than Node could read is refused by its size.
    const huge = join(dir, 'huge.bin');
    await writeFile(huge, '');
    await truncate(huge, 3 * 1024 ** 3);
    expect(await runJsonError(['attach', 'acme/api#1', 'huge.bin'], 1)).toMatchObject({
      code: 'file-too-large',
      details: { name: 'huge.bin', size: 3 * 1024 ** 3 },
    });
    await writeInput('empty.txt', '');
    expect((await runJsonError(['attach', 'acme/api#1', 'empty.txt'], 1)).code).toBe(
      'invalid-file',
    );

    // Not a regular file: its size says nothing, reading it fails.
    await mkdir(join(dir, 'folder'));
    expect((await runJsonError(['attach', 'acme/api#1', 'folder'], 2)).code).toBe(
      'file-unreadable',
    );

    const missing = await runJsonError(['attach', 'acme/api#1', 'missing.png'], 2);
    expect(missing).toMatchObject({
      code: 'file-unreadable',
      details: { option: '<file>', path: 'missing.png' },
    });
  });
});
