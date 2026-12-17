import { flushPromises, mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { defineComponent, h, onMounted } from 'vue';
import { createMemoryHistory } from 'vue-router';
import App from './App.vue';
import { createAppRouter, routes } from './router.js';
import { fakeApi, meBody, type FakeRoutes } from './testing/fake-api.js';

const health = () => Response.json({ ok: true, name: 'KanbAI', mode: 'fake', pokerUrl: null });

async function mountShell(path: string, apiRoutes: FakeRoutes = {}) {
  const api = fakeApi({
    'GET /api/health': health,
    'GET /api/me': () => Response.json(meBody()),
    'POST /api/refresh': () => Response.json({ ok: true }),
    ...apiRoutes,
  });
  const router = createAppRouter(createMemoryHistory());
  await router.push(path);
  const wrapper = mount(App, { global: { plugins: [router], provide: api.provide } });
  await flushPromises();
  return { wrapper, router, api };
}

describe('App shell', () => {
  it('opens the backlog by default', async () => {
    const { wrapper, router } = await mountShell('/');

    expect(router.currentRoute.value.path).toBe('/backlog');
    expect(wrapper.get('[data-testid="screen-title"]').text()).toBe('Backlog');
    expect(wrapper.get('[data-testid="nav-backlog"]').attributes('aria-current')).toBe('page');
  });

  it('links the five sections, and highlights Reports on every sprint report screen', async () => {
    const { wrapper } = await mountShell('/reports/12/report');

    const links = wrapper.findAll('nav a');
    expect(links.map((link) => [link.text(), link.attributes('href')])).toEqual([
      ['Backlog', '/backlog'],
      ['Kanban', '/kanban'],
      ['Reports', '/reports'],
      ['Reviews', '/reviews'],
      ['Repositories', '/repositories'],
    ]);
    expect(wrapper.get('[data-testid="nav-reports"]').attributes('aria-current')).toBe('page');
    expect(wrapper.get('[data-testid="nav-backlog"]').attributes('aria-current')).toBeUndefined();
    expect(wrapper.get('[data-testid="screen-title"]').text()).toBe('Sprint report');
    expect(wrapper.find('[data-testid="view-sprint-report"]').exists()).toBe(true);
  });

  it('links the scrum poker room when KanbAI was started with one', async () => {
    const { wrapper } = await mountShell('/backlog', {
      'GET /api/health': () =>
        Response.json({ ok: true, name: 'KanbAI', mode: 'real', pokerUrl: 'http://poker' }),
    });

    const link = wrapper.get('[data-testid="nav-poker"]');
    expect(link.text()).toBe('Scrum poker (new tab)');
    expect(link.get('.sr-only').text()).toBe('(new tab)');
    const form = link.element.closest('form');
    expect(form?.getAttribute('action')).toBe('/api/poker/launch');
    expect(form?.getAttribute('method')).toBe('post');
    expect(form?.getAttribute('target')).toBe('_blank');
  });

  it('shows no Ceremonies section when KanbAI has no scrum poker room', async () => {
    const { wrapper, api } = await mountShell('/backlog');

    expect(api.requests).toContain('GET /api/health');
    expect(wrapper.find('[data-testid="fake-forge"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="nav-poker"]').exists()).toBe(false);
    expect(wrapper.text()).not.toContain('Ceremonies');
  });

  it('highlights the section the sprint closing was opened from', async () => {
    const { wrapper, router } = await mountShell('/sprints/close');
    const current = () => wrapper.findAll('nav a[aria-current="page"]').map((link) => link.text());
    const open = async (path: string) => {
      await router.push(path);
      await flushPromises();
      return current();
    };
    // Without `?from=` (an address typed, or reloaded without it): the closing belongs to the
    // Kanban.
    expect(current()).toEqual(['Kanban']);
    // `?from=` names the section, and survives a reload since it is in the address.
    expect(await open('/sprints/close?from=backlog')).toEqual(['Backlog']);
    expect(await open('/sprints/close?from=kanban')).toEqual(['Kanban']);
    // A section the screen is not opened from is ignored.
    expect(await open('/sprints/close?from=reviews')).toEqual(['Kanban']);
    // Other screens ignore it.
    expect(await open('/reports?from=backlog')).toEqual(['Reports']);
  });

  it.each([
    ['/reports', 'Reports'],
    ['/sprints', 'Page not found'],
    ['/sprints/3', 'Page not found'],
    ['/sprints/start', 'Page not found'],
    ['/sprints/close', 'Close the sprint'],
    ['/reports/3', 'Sprint'],
    ['/reports/next', 'Page not found'],
    ['/reports/0', 'Page not found'],
    ['/reports/007/report', 'Page not found'],
    ['/repositories', 'Repositories'],
    ['/reviews', 'Reviews'],
  ])('routes %s to its screen', async (path, title) => {
    const { wrapper } = await mountShell(path);

    expect(wrapper.get('[data-testid="screen-title"]').text()).toBe(title);
  });

  it('takes a task reference with its # percent-encoded', async () => {
    const repo = { forge: 'gitlab', host: 'gitlab.example.com', path: 'group/sub/web' };
    const { wrapper, api } = await mountShell('/tasks/group/sub/web%237', {
      'GET /api/repos': () =>
        Response.json({ repos: [{ repo, rules: { status: 'ok', rules: {} } }] }),
      'GET /api/repos/followed': () => Response.json({ repos: [repo] }),
    });

    expect(wrapper.get('[data-testid="screen-title"]').text()).toBe('Task');
    expect(api.requests).toContain('GET /api/tasks/gitlab.example.com/group/sub/web/7');
  });

  it('shows the current user of each followed host, and the fake forge', async () => {
    const { wrapper } = await mountShell('/kanban');

    const avatar = wrapper.get('[data-testid="current-users"] [role="img"]');
    expect(avatar.attributes('aria-label')).toBe('Alice Martin (alice) on github.com');
    expect(wrapper.find('[data-testid="fake-forge"]').exists()).toBe(true);
  });

  it('explains how to log in again when a host refuses the token', async () => {
    const { wrapper } = await mountShell('/backlog', {
      'GET /api/me': () =>
        Response.json({
          hosts: [
            {
              ok: false,
              forge: 'gitlab',
              host: 'gitlab.example.com',
              error: {
                code: 'forge-auth',
                message: 'The GitLab token of gitlab.example.com was refused.',
                details: { login: 'glab auth login --hostname gitlab.example.com' },
              },
            },
          ],
        }),
    });

    expect(wrapper.get('[role="alert"]').text()).toContain('gitlab.example.com:');
    expect(wrapper.get('[data-testid="error-login-hint"] code').text()).toBe(
      'glab auth login --hostname gitlab.example.com',
    );
  });

  it('shows a page not found for unknown paths', async () => {
    const { wrapper } = await mountShell('/nowhere');

    expect(wrapper.find('[data-testid="not-found-view"]').exists()).toBe(true);
  });
});

describe('Refresh', () => {
  /** Replaces the backlog screen by one that counts how often it opens (and reads its data). */
  function withCountingScreen() {
    const opened: string[] = [];
    const Screen = defineComponent(() => {
      onMounted(() => opened.push('opened'));
      return () => h('p', 'screen');
    });
    const backlog = routes.find((route) => route.path === '/backlog');
    if (backlog === undefined || !('component' in backlog)) throw new Error('No backlog route.');
    const original = backlog.component;
    backlog.component = Screen;
    return { opened, restore: () => (backlog.component = original) };
  }

  it('calls POST /api/refresh, then reads the current screen and the users again', async () => {
    const screen = withCountingScreen();
    try {
      const { wrapper, api } = await mountShell('/backlog');
      expect(screen.opened).toHaveLength(1);
      api.requests.length = 0;

      await wrapper.get('[data-testid="refresh-button"]').trigger('click');
      await flushPromises();

      expect(api.requests).toEqual(['POST /api/refresh', 'GET /api/me']);
      expect(screen.opened).toHaveLength(2);
    } finally {
      screen.restore();
    }
  });

  it('does not mount the screen again when only the query changes', async () => {
    const screen = withCountingScreen();
    try {
      const { router } = await mountShell('/backlog');

      await router.push('/backlog?type=bugfix');
      await flushPromises();

      expect(screen.opened).toHaveLength(1);
    } finally {
      screen.restore();
    }
  });

  it('keeps the screen and shows the error when the refresh fails', async () => {
    const screen = withCountingScreen();
    try {
      const { wrapper, api } = await mountShell('/backlog', {
        'POST /api/refresh': () =>
          Response.json(
            { error: { code: 'internal-error', message: 'Something went wrong.' } },
            { status: 500 },
          ),
      });
      api.requests.length = 0;

      await wrapper.get('[data-testid="refresh-button"]').trigger('click');
      await flushPromises();

      expect(api.requests).toEqual(['POST /api/refresh']);
      expect(screen.opened).toHaveLength(1);
      expect(wrapper.get('[role="alert"]').text()).toBe('Refresh failed. Something went wrong.');
    } finally {
      screen.restore();
    }
  });
});
