import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeApi, type FakeRoutes } from '../testing/fake-api.js';
import RepositoriesView from './RepositoriesView.vue';

const API = { forge: 'github', host: 'github.com', path: 'acme/api' } as const;
const BARE = { forge: 'gitlab', host: 'gitlab.example.com', path: 'group/sub/bare' } as const;
const BROKEN = { forge: 'github', host: 'github.com', path: 'acme/broken' } as const;
const GONE = { forge: 'github', host: 'github.com', path: 'acme/gone' } as const;

const DEFAULT_RULES =
  '# KanbAI repository rules.\nversion: 1\ntypes:\n  bugfix: { storyPoints: maybe }\n';
const RULES = { version: 1, types: { bugfix: { storyPoints: 'required' } } };

const okRepo = (repo: typeof API) => ({ repo, rules: { status: 'ok', rules: RULES } });
const missingRepo = {
  repo: BARE,
  rules: {
    status: 'missing-rules',
    file: '.kanbai.yaml',
    defaultBranch: 'develop',
    defaultRules: DEFAULT_RULES,
  },
};
const brokenRepo = {
  repo: BROKEN,
  rules: {
    status: 'invalid-rules',
    errors: [
      "types.bugfix.storyPoints: expected 'required' or 'optional'",
      'types.oops: unknown key',
    ],
  },
};
const goneRepo = {
  repo: GONE,
  rules: { status: 'unreachable', message: 'github.com/acme/gone does not exist.' },
};

function refusal(code: string, message: string, details: unknown) {
  return Response.json({ error: { code, message, details } }, { status: 422 });
}

async function mountView(routes: FakeRoutes) {
  const api = fakeApi(routes);
  const wrapper = mount(RepositoriesView, {
    global: { provide: api.provide },
    attachTo: document.body,
  });
  await flushPromises();
  return { wrapper, api };
}

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const inDialog = (testId: string) =>
  dialog()?.querySelector<HTMLElement>(`[data-testid="${testId}"]`) ?? null;
const row = (wrapper: Awaited<ReturnType<typeof mountView>>['wrapper'], name: string) =>
  wrapper.get(`[data-testid="repo-row"][data-repo="${name}"]`);

async function follow(
  wrapper: Awaited<ReturnType<typeof mountView>>['wrapper'],
  url: string,
  forge?: string,
) {
  await wrapper.get('[data-testid="follow-url"]').setValue(url);
  if (forge !== undefined) await wrapper.get('[data-testid="follow-forge"]').setValue(forge);
  await wrapper.get('[data-testid="follow-form"]').trigger('submit');
  await flushPromises();
}

describe('RepositoriesView', () => {
  let writeText: ReturnType<typeof vi.fn<(text: string) => Promise<void>>>;

  beforeEach(() => {
    writeText = vi.fn<(text: string) => Promise<void>>(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('saves the display name of a repository when its field loses the focus', async () => {
    const bodies: unknown[] = [];
    const { wrapper } = await mountView({
      'GET /api/repos': () => Response.json({ repos: [{ ...okRepo(API), name: null }] }),
      'PATCH /api/repos/github.com/acme/api': async (request) => {
        bodies.push(await request.json());
        return Response.json({ repo: API, name: 'Billing' });
      },
    });
    const field = row(wrapper, 'github.com/acme/api').get('[data-testid="repo-name"]');
    await field.setValue(' Billing ');
    await field.trigger('change');
    await flushPromises();

    expect(bodies).toEqual([{ name: 'Billing' }]);
    expect(
      row(wrapper, 'github.com/acme/api')
        .get('[data-testid="repo-name-status"]')
        .attributes('data-state'),
    ).toBe('saved');
  });

  it('saves the team of the user among the teams the shared repositories declare', async () => {
    const bodies: unknown[] = [];
    const shared = (repo: typeof API | typeof BROKEN, teams: string[]) => ({
      repo,
      name: null,
      rules: { status: 'ok', rules: { ...RULES, teams } },
    });
    const { wrapper } = await mountView({
      'GET /api/repos': () =>
        Response.json({
          repos: [shared(API, ['api', 'web']), shared(BROKEN, ['web']), goneRepo],
        }),
      'GET /api/team': () => Response.json({ team: null }),
      'PUT /api/team': async (request) => {
        bodies.push(await request.json());
        return Response.json({ team: 'api' });
      },
    });
    const select = wrapper.get('[data-testid="team-select"]');
    expect(select.findAll('option').map((option) => option.text())).toEqual([
      'No team: show every task',
      'api',
      'web',
    ]);

    await select.setValue('api');
    await flushPromises();

    expect(bodies).toEqual([{ team: 'api' }]);
    expect(wrapper.get('[data-testid="team-saved"]').text()).toBe('Saved.');
    expect(wrapper.get('[data-testid="team-missing"]').text()).toContain(
      'github.com/acme/broken does not declare api',
    );
  });

  it('offers the teams found in the sprints of repositories that declare none', async () => {
    const bodies: unknown[] = [];
    const { wrapper } = await mountView({
      'GET /api/repos': () =>
        Response.json({
          repos: [
            { ...okRepo(API), name: 'Billing' },
            {
              repo: BROKEN,
              name: null,
              rules: { status: 'ok', rules: { ...RULES, teams: ['web'] } },
            },
          ],
        }),
      'GET /api/team': () => Response.json({ team: null }),
      'GET /api/repos/names': () =>
        Response.json({ names: [{ host: API.host, path: API.path, name: 'Billing' }] }),
      'GET /api/team/sprint-teams': () =>
        Response.json({
          teams: [{ team: 'api', repos: [API, { ...API, path: 'acme/web' }] }],
          warnings: [],
        }),
      'PUT /api/team': async (request) => {
        bodies.push(await request.json());
        return Response.json({ team: 'api' });
      },
    });
    const select = wrapper.get('[data-testid="team-select"]');
    expect(select.findAll('option').map((option) => option.text())).toEqual([
      'No team: show every task',
      'api',
      'web',
    ]);
    expect(wrapper.get('[data-testid="team-from-sprints"]').text()).toBe(
      'Found in the sprints of repositories that declare no teams: api (Billing, github.com/acme/web).',
    );

    await select.setValue('api');
    await flushPromises();

    expect(bodies).toEqual([{ team: 'api' }]);
  });

  it('shows the team setting for teams found only in sprints', async () => {
    const { wrapper } = await mountView({
      'GET /api/repos': () => Response.json({ repos: [okRepo(API)] }),
      'GET /api/team': () => Response.json({ team: null }),
      'GET /api/team/sprint-teams': () =>
        Response.json({ teams: [{ team: 'api', repos: [API] }], warnings: [] }),
    });
    expect(
      wrapper
        .get('[data-testid="team-select"]')
        .findAll('option')
        .map((option) => option.text()),
    ).toEqual(['No team: show every task', 'api']);
  });

  it('offers once a team both declared and found in the sprints', async () => {
    const { wrapper } = await mountView({
      'GET /api/repos': () =>
        Response.json({
          repos: [
            okRepo(API),
            {
              repo: BROKEN,
              name: null,
              rules: { status: 'ok', rules: { ...RULES, teams: ['api'] } },
            },
          ],
        }),
      'GET /api/team': () => Response.json({ team: null }),
      'GET /api/team/sprint-teams': () =>
        Response.json({ teams: [{ team: 'api', repos: [API] }], warnings: [] }),
    });
    expect(
      wrapper
        .get('[data-testid="team-select"]')
        .findAll('option')
        .map((option) => option.text()),
    ).toEqual(['No team: show every task', 'api']);
  });

  it('keeps the teams of the latest sprint read when an older one answers last', async () => {
    let followed = false;
    let releaseFirst: (response: Response) => void = () => undefined;
    let reads = 0;
    const { wrapper } = await mountView({
      'GET /api/repos': () => Response.json({ repos: followed ? [okRepo(API)] : [] }),
      'GET /api/team': () => Response.json({ team: null }),
      'GET /api/team/sprint-teams': () => {
        reads += 1;
        if (reads === 1) {
          return new Promise<Response>((resolve) => {
            releaseFirst = resolve;
          });
        }
        return Response.json({ teams: [{ team: 'web', repos: [API] }], warnings: [] });
      },
      'POST /api/repos': () => {
        followed = true;
        return Response.json(
          {
            repo: API,
            rules: RULES,
            alreadyFollowed: false,
            labels: { created: [], caseConflicts: [] },
          },
          { status: 201 },
        );
      },
    });

    await follow(wrapper, 'https://github.com/acme/api');
    releaseFirst(Response.json({ teams: [{ team: 'api', repos: [API] }], warnings: [] }));
    await flushPromises();

    expect(reads).toBe(2);
    expect(
      wrapper
        .get('[data-testid="team-select"]')
        .findAll('option')
        .map((option) => option.text()),
    ).toEqual(['No team: show every task', 'web']);
  });

  it('says nothing of an older sprint read that fails once the latest one answered', async () => {
    let followed = false;
    let failFirst: (response: Response) => void = () => undefined;
    let reads = 0;
    const { wrapper } = await mountView({
      'GET /api/repos': () => Response.json({ repos: followed ? [okRepo(API)] : [] }),
      'GET /api/team': () => Response.json({ team: null }),
      'GET /api/team/sprint-teams': () => {
        reads += 1;
        if (reads === 1) {
          return new Promise<Response>((resolve) => {
            failFirst = resolve;
          });
        }
        return Response.json({ teams: [{ team: 'web', repos: [API] }], warnings: [] });
      },
      'POST /api/repos': () => {
        followed = true;
        return Response.json(
          {
            repo: API,
            rules: RULES,
            alreadyFollowed: false,
            labels: { created: [], caseConflicts: [] },
          },
          { status: 201 },
        );
      },
    });

    await follow(wrapper, 'https://github.com/acme/api');
    failFirst(
      Response.json({ error: { code: 'unreachable', message: 'Timeout.' } }, { status: 502 }),
    );
    await flushPromises();

    expect(reads).toBe(2);
    expect(wrapper.find('[data-testid="team-sprint-error"]').exists()).toBe(false);
    expect(
      wrapper
        .get('[data-testid="team-select"]')
        .findAll('option')
        .map((option) => option.text()),
    ).toEqual(['No team: show every task', 'web']);
  });

  it('takes the sprint read error away once a later read answers', async () => {
    let followed = false;
    let reads = 0;
    const { wrapper } = await mountView({
      'GET /api/repos': () => Response.json({ repos: followed ? [okRepo(API)] : [] }),
      'GET /api/team': () => Response.json({ team: null }),
      'GET /api/team/sprint-teams': () => {
        reads += 1;
        return reads === 1
          ? Response.json({ error: { code: 'unreachable', message: 'Timeout.' } }, { status: 502 })
          : Response.json({ teams: [{ team: 'web', repos: [API] }], warnings: [] });
      },
      'POST /api/repos': () => {
        followed = true;
        return Response.json(
          {
            repo: API,
            rules: RULES,
            alreadyFollowed: false,
            labels: { created: [], caseConflicts: [] },
          },
          { status: 201 },
        );
      },
    });
    expect(wrapper.find('[data-testid="team-sprint-error"]').exists()).toBe(true);

    await follow(wrapper, 'https://github.com/acme/api');
    await flushPromises();

    expect(reads).toBe(2);
    expect(wrapper.find('[data-testid="team-sprint-error"]').exists()).toBe(false);
    expect(
      wrapper
        .get('[data-testid="team-select"]')
        .findAll('option')
        .map((option) => option.text()),
    ).toEqual(['No team: show every task', 'web']);
  });

  it('says which repositories have sprints that cannot be read', async () => {
    const { wrapper } = await mountView({
      'GET /api/repos': () => Response.json({ repos: [okRepo(API)] }),
      'GET /api/team': () => Response.json({ team: null }),
      'GET /api/team/sprint-teams': () =>
        Response.json({
          teams: [],
          warnings: [
            {
              repo: API,
              code: 'unreachable',
              message: 'The milestones of github.com/acme/api could not be read: timeout',
            },
          ],
        }),
    });
    const warnings = wrapper.get('[data-testid="team-sprint-warnings"]');
    expect(warnings.get('p').text()).toBe(
      'A team of these sprints may be missing from the list. Refresh to read them again.',
    );
    expect(
      warnings.findAll('[data-testid="team-sprint-warning"]').map((item) => item.text()),
    ).toEqual(['The milestones of github.com/acme/api could not be read: timeout']);
  });

  it('says when the teams of the sprints cannot be read', async () => {
    const { wrapper } = await mountView({
      'GET /api/repos': () => Response.json({ repos: [okRepo(API)] }),
      'GET /api/team': () => Response.json({ team: null }),
      'GET /api/team/sprint-teams': () =>
        Response.json(
          { error: { code: 'forge-error', message: 'GitHub is down.' } },
          { status: 502 },
        ),
    });
    expect(wrapper.get('[data-testid="team-sprint-error"]').text()).toBe(
      'The teams of the sprints cannot be read: a team may be missing from the list. GitHub is down.',
    );
    // Saving a team is not what failed.
    expect(wrapper.text()).not.toContain('Your team cannot be saved.');
  });

  it('hides the team setting when no repository declares teams and the user has no team', async () => {
    const { wrapper } = await mountView({
      'GET /api/repos': () => Response.json({ repos: [okRepo(API)] }),
      'GET /api/team': () => Response.json({ team: null }),
      'GET /api/team/sprint-teams': () => Response.json({ teams: [], warnings: [] }),
    });
    expect(wrapper.find('[data-testid="team-setting"]').exists()).toBe(false);
  });

  it('reads the rules fresh from the forge, never the cached ones', async () => {
    const queries: string[] = [];
    await mountView({
      'GET /api/repos': (request) => {
        queries.push(new URL(request.url).search);
        return Response.json({ repos: [okRepo(API)] });
      },
      'GET /api/team': () => Response.json({ team: null }),
    });
    expect(queries).toEqual(['']);
  });

  it('lists each followed repository with its forge, link and rules status', async () => {
    const { wrapper } = await mountView({
      'GET /api/repos': () =>
        Response.json({ repos: [okRepo(API), missingRepo, brokenRepo, goneRepo] }),
    });

    const rows = wrapper.findAll('[data-testid="repo-row"]');
    expect(rows.map((r) => [r.attributes('data-repo'), r.attributes('data-status')])).toEqual([
      ['github.com/acme/api', 'ok'],
      ['gitlab.example.com/group/sub/bare', 'missing-rules'],
      ['github.com/acme/broken', 'invalid-rules'],
      ['github.com/acme/gone', 'unreachable'],
    ]);
    expect(rows.map((r) => r.get('[data-testid="repo-forge"]').attributes('data-forge'))).toEqual([
      'github',
      'gitlab',
      'github',
      'github',
    ]);
    expect(rows.map((r) => r.get('[data-testid="repo-status"]').text())).toEqual([
      'Rules OK',
      'No .kanbai.yaml',
      'Invalid .kanbai.yaml',
      'Unreachable',
    ]);

    const ok = row(wrapper, 'github.com/acme/api');
    const link = ok.get('[data-testid="repo-link"]');
    expect(link.text()).toBe('github.com/acme/api');
    expect(link.attributes('href')).toBe('https://github.com/acme/api');
    expect(link.attributes('target')).toBe('_blank');
    expect(ok.get('[data-testid="repo-types"]').text()).toBe('Types: bugfix');
    expect(
      row(wrapper, 'gitlab.example.com/group/sub/bare')
        .get('[data-testid="repo-link"]')
        .attributes('href'),
    ).toBe('https://gitlab.example.com/group/sub/bare');
    expect(
      row(wrapper, 'github.com/acme/gone').get('[data-testid="repo-unreachable"]').text(),
    ).toBe('github.com/acme/gone does not exist.');
  });

  it('lists the errors of an invalid .kanbai.yaml with their paths', async () => {
    const { wrapper } = await mountView({
      'GET /api/repos': () => Response.json({ repos: [brokenRepo] }),
    });

    const broken = row(wrapper, 'github.com/acme/broken');
    expect(broken.findAll('[data-testid="rules-error-path"]').map((p) => p.text())).toEqual([
      'types.bugfix.storyPoints',
      'types.oops',
    ]);
    expect(broken.findAll('[data-testid="rules-error-message"]').map((p) => p.text())).toEqual([
      "expected 'required' or 'optional'",
      'unknown key',
    ]);
  });

  it('explains a missing .kanbai.yaml in a dialog, with the default file to copy', async () => {
    const { wrapper } = await mountView({
      'GET /api/repos': () => Response.json({ repos: [missingRepo] }),
    });
    expect(dialog()).toBeNull();

    await row(wrapper, 'gitlab.example.com/group/sub/bare')
      .get('[data-testid="show-rules-dialog"]')
      .trigger('click');
    await flushPromises();

    expect(dialog()?.textContent).toContain(
      'gitlab.example.com/group/sub/bare has no .kanbai.yaml',
    );
    expect(dialog()?.textContent).toContain('at the root of its default branch');
    expect(dialog()?.textContent).toContain('then press Refresh.');
    expect(inDialog('default-branch')?.textContent).toBe('develop');
    expect(inDialog('default-rules')?.textContent).toBe(DEFAULT_RULES);

    inDialog('copy-rules')?.click();
    await flushPromises();
    expect(writeText).toHaveBeenCalledExactlyOnceWith(DEFAULT_RULES);
    expect(inDialog('copy-status')?.textContent).toContain('Copied to the clipboard.');

    inDialog('rules-dialog-close')?.click();
    await flushPromises();
    expect(dialog()).toBeNull();
  });

  it('tells how to copy by hand when the clipboard refuses', async () => {
    writeText.mockRejectedValue(new Error('denied'));
    const { wrapper } = await mountView({
      'GET /api/repos': () => Response.json({ repos: [missingRepo] }),
    });
    await wrapper.get('[data-testid="show-rules-dialog"]').trigger('click');
    await flushPromises();

    inDialog('copy-rules')?.click();
    await flushPromises();
    expect(inDialog('copy-status')?.textContent).toContain('select the text above and copy it');
  });

  it('follows a repository, then lists it with a notice', async () => {
    let followed = false;
    const bodies: unknown[] = [];
    const { wrapper, api } = await mountView({
      'GET /api/repos': () => Response.json({ repos: followed ? [okRepo(API)] : [] }),
      'POST /api/repos': async (request) => {
        bodies.push(await request.json());
        followed = true;
        return Response.json(
          {
            repo: API,
            rules: RULES,
            alreadyFollowed: false,
            labels: {
              created: [
                { name: 'type:bugfix', color: '#1d76db', description: 'Bugfix' },
                { name: 'ready', color: '#2ea44f', description: 'Ready' },
              ],
              caseConflicts: [],
            },
          },
          { status: 201 },
        );
      },
    });
    expect(wrapper.find('[data-testid="repos-empty"]').exists()).toBe(true);

    await follow(wrapper, '  https://github.com/acme/api.git ');

    expect(bodies).toEqual([{ url: 'https://github.com/acme/api.git' }]);
    expect(api.requests).toEqual([
      'GET /api/repos',
      'GET /api/team',
      'GET /api/team/sprint-teams',
      'POST /api/repos',
      'GET /api/repos',
      // The teams of the sprints are read again for the repositories followed now.
      'GET /api/team/sprint-teams',
    ]);
    expect(wrapper.get('[data-testid="repos-notice"]').text()).toBe(
      'Following github.com/acme/api. 2 labels created.',
    );
    expect(wrapper.findAll('[data-testid="repo-row"]')).toHaveLength(1);
    expect((wrapper.get('[data-testid="follow-url"]').element as HTMLInputElement).value).toBe('');
  });

  it('warns about required labels that exist under another case', async () => {
    const { wrapper } = await mountView({
      'GET /api/repos': () => Response.json({ repos: [okRepo(API)] }),
      'POST /api/repos': () =>
        Response.json(
          {
            repo: API,
            rules: RULES,
            alreadyFollowed: false,
            labels: {
              created: [],
              caseConflicts: [
                { expected: 'blocked', existing: 'Blocked' },
                { expected: 'ready', existing: 'READY' },
              ],
            },
          },
          { status: 201 },
        ),
    });

    await follow(wrapper, 'https://github.com/acme/api');

    expect(wrapper.findAll('[data-testid="label-conflict"]').map((w) => w.text())).toEqual([
      'github.com/acme/api: the label "blocked" exists as "Blocked". Rename it to "blocked" on the forge, KanbAI needs this exact name.',
      'github.com/acme/api: the label "ready" exists as "READY". Rename it to "ready" on the forge, KanbAI needs this exact name.',
    ]);
    expect(wrapper.get('[data-testid="repos-notice"]').text()).toBe(
      'Following github.com/acme/api.',
    );
  });

  it('says so when the repository was already followed', async () => {
    const { wrapper } = await mountView({
      'GET /api/repos': () => Response.json({ repos: [okRepo(API)] }),
      'POST /api/repos': () =>
        Response.json({
          repo: API,
          rules: RULES,
          alreadyFollowed: true,
          labels: { created: [], caseConflicts: [] },
        }),
    });

    await follow(wrapper, 'github.com/acme/api');

    expect(wrapper.get('[data-testid="repos-notice"]').text()).toBe(
      'github.com/acme/api is already followed.',
    );
  });

  it('opens the missing-rules dialog when the repository to follow has no .kanbai.yaml', async () => {
    const { wrapper } = await mountView({
      'GET /api/repos': () => Response.json({ repos: [] }),
      'POST /api/repos': () =>
        refusal('missing-rules', 'github.com/acme/new has no .kanbai.yaml.', {
          repo: { forge: 'github', host: 'github.com', path: 'acme/new' },
          file: '.kanbai.yaml',
          defaultBranch: 'main',
          defaultRules: DEFAULT_RULES,
        }),
    });

    await follow(wrapper, 'https://github.com/acme/new');

    expect(wrapper.get('[data-testid="follow-error"]').attributes('data-code')).toBe(
      'missing-rules',
    );
    expect(dialog()?.textContent).toContain('github.com/acme/new has no .kanbai.yaml');
    expect(inDialog('default-branch')?.textContent).toBe('main');
    expect(dialog()?.textContent).toContain('then follow it again.');
    expect(dialog()?.textContent).not.toContain('Refresh');
    expect(inDialog('default-rules')?.textContent).toBe(DEFAULT_RULES);

    inDialog('rules-dialog-close')?.click();
    await flushPromises();
    expect(dialog()).toBeNull();
    await wrapper.get('[data-testid="show-rules-dialog"]').trigger('click');
    await flushPromises();
    expect(dialog()).not.toBeNull();
  });

  it('lists the errors when the repository to follow has an invalid .kanbai.yaml', async () => {
    const { wrapper } = await mountView({
      'GET /api/repos': () => Response.json({ repos: [] }),
      'POST /api/repos': () =>
        refusal('invalid-rules', 'The .kanbai.yaml of github.com/acme/new is invalid.', {
          repo: { forge: 'github', host: 'github.com', path: 'acme/new' },
          file: '.kanbai.yaml',
          errors: ['version: expected 1', 'types: at least one type is required'],
          defaultRules: DEFAULT_RULES,
        }),
    });

    await follow(wrapper, 'https://github.com/acme/new');

    expect(wrapper.get('[data-testid="follow-error"]').text()).toContain(
      'The .kanbai.yaml of github.com/acme/new is invalid.',
    );
    expect(wrapper.findAll('[data-testid="rules-error-path"]').map((p) => p.text())).toEqual([
      'version',
      'types',
    ]);
    expect(wrapper.findAll('[data-testid="rules-error-message"]').map((p) => p.text())).toEqual([
      'expected 1',
      'at least one type is required',
    ]);
    expect(dialog()).toBeNull();
  });

  it('shows the forge select only for hosts other than github.com and gitlab.com', async () => {
    const bodies: unknown[] = [];
    const { wrapper } = await mountView({
      'GET /api/repos': () => Response.json({ repos: [] }),
      'POST /api/repos': async (request) => {
        bodies.push(await request.json());
        return Response.json({
          repo: BARE,
          rules: RULES,
          alreadyFollowed: false,
          labels: { created: [], caseConflicts: [] },
        });
      },
    });
    const url = wrapper.get('[data-testid="follow-url"]');
    const select = () => wrapper.find('[data-testid="follow-forge"]');
    const submit = () => wrapper.get('[data-testid="follow-submit"]');

    expect(select().exists()).toBe(false);
    await url.setValue('https://github.com/acme/api');
    expect(select().exists()).toBe(false);
    await url.setValue('git@gitlab.com:group/web.git');
    expect(select().exists()).toBe(false);

    await url.setValue('git@gitlab.example.com:group/sub/bare.git');
    expect(select().exists()).toBe(true);
    expect(wrapper.text()).toContain('Forge of gitlab.example.com');
    expect(submit().attributes('disabled')).toBeDefined();

    await follow(wrapper, 'git@gitlab.example.com:group/sub/bare.git', 'gitlab');
    expect(bodies).toEqual([{ url: 'git@gitlab.example.com:group/sub/bare.git', forge: 'gitlab' }]);
    expect(select().exists()).toBe(false);
  });

  it('unfollows a repository only after confirmation', async () => {
    let repos = [okRepo(API), missingRepo];
    const { wrapper, api } = await mountView({
      'GET /api/repos': () => Response.json({ repos }),
      'DELETE /api/repos/gitlab.example.com/group/sub/bare': () => {
        repos = [okRepo(API)];
        return Response.json({ repo: BARE });
      },
    });
    const trigger = () =>
      row(wrapper, 'gitlab.example.com/group/sub/bare').get('[data-testid="confirm-trigger"]');

    await trigger().trigger('click');
    await flushPromises();
    expect(dialog()?.textContent).toContain('Unfollow gitlab.example.com/group/sub/bare?');
    expect(dialog()?.textContent).toContain('Nothing changes on the forge');
    inDialog('confirm-cancel')?.click();
    await flushPromises();
    expect(api.requests).toEqual(['GET /api/repos', 'GET /api/team', 'GET /api/team/sprint-teams']);

    await trigger().trigger('click');
    await flushPromises();
    inDialog('confirm-confirm')?.click();
    await flushPromises();

    expect(api.requests).toEqual([
      'GET /api/repos',
      'GET /api/team',
      'GET /api/team/sprint-teams',
      'DELETE /api/repos/gitlab.example.com/group/sub/bare',
      'GET /api/repos',
      'GET /api/team/sprint-teams',
    ]);
    expect(
      wrapper.findAll('[data-testid="repo-row"]').map((r) => r.attributes('data-repo')),
    ).toEqual(['github.com/acme/api']);
    expect(wrapper.get('[data-testid="repos-notice"]').text()).toBe(
      'gitlab.example.com/group/sub/bare is no longer followed.',
    );
  });

  it('shows why the list cannot be read', async () => {
    const { wrapper } = await mountView({
      'GET /api/repos': () =>
        Response.json(
          { error: { code: 'invalid-config', message: 'The configuration file is invalid.' } },
          { status: 500 },
        ),
    });

    expect(wrapper.get('[role="alert"]').text()).toContain('The configuration file is invalid.');
  });
});
