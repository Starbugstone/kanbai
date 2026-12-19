import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import { createMemoryHistory } from 'vue-router';
import { createAppRouter } from '../router.js';
import { cachedOnly, fakeApi } from '../testing/fake-api.js';
import ReviewsView from './ReviewsView.vue';

const API = { forge: 'github', host: 'github.com', path: 'acme/api' } as const;
const WEB = { forge: 'gitlab', host: 'gitlab.example.com', path: 'group/web' } as const;

const RULES = { version: 1, types: { bugfix: { storyPoints: 'required' } } };
const REPOS = {
  repos: [
    { repo: API, name: 'API', rules: { status: 'ok', rules: RULES } },
    { repo: WEB, name: null, rules: { status: 'ok', rules: RULES } },
  ],
};

function review(overrides: Record<string, unknown> = {}) {
  const repo = (overrides.repo as typeof API | typeof WEB | undefined) ?? API;
  const number = (overrides.number as number | undefined) ?? 12;
  const sign = repo.forge === 'gitlab' ? '!' : '#';
  return {
    ref: `${repo.path}${sign}${String(number)}`,
    repo,
    number,
    title: 'Add the health endpoint',
    url: `https://${repo.host}/${repo.path}/pull/${String(number)}`,
    author: 'bob',
    createdAt: '2026-11-01T09:00:00Z',
    updatedAt: '2026-11-02T09:00:00Z',
    approvedBy: [],
    approved: false,
    ...overrides,
  };
}

const ITEMS = [
  review(),
  review({
    repo: WEB,
    number: 4,
    title: 'Move to Postgres',
    author: 'carol',
    approvedBy: ['alice', 'dan'],
    approved: true,
  }),
];

interface Options {
  items?: unknown[];
  warnings?: unknown[];
  repos?: unknown;
  /** Answers `GET /api/reviews` instead of the items and warnings above. */
  reviews?: (url: URL) => Response | Promise<Response>;
}

async function mountView(path = '/reviews', options: Options = {}) {
  const urls: URL[] = [];
  const api = fakeApi({
    'GET /api/repos': cachedOnly(() => Response.json(options.repos ?? REPOS)),
    'GET /api/reviews': (request) => {
      const url = new URL(request.url);
      urls.push(url);
      if (options.reviews) return options.reviews(url);
      const items = (options.items ?? ITEMS) as ReturnType<typeof review>[];
      const hide = url.searchParams.get('hideApproved') === 'true';
      return Response.json({
        items: hide ? items.filter((item) => !item.approved) : items,
        warnings: options.warnings ?? [],
      });
    },
  });
  const router = createAppRouter(createMemoryHistory());
  await router.push(path);
  const wrapper = mount(ReviewsView, {
    global: { plugins: [router], provide: api.provide },
    attachTo: document.body,
  });
  await flushPromises();
  return { wrapper, router, urls };
}

type Wrapper = Awaited<ReturnType<typeof mountView>>['wrapper'];
const refs = (wrapper: Wrapper) =>
  wrapper.findAll('[data-testid="review-row"]').map((row) => row.attributes('data-ref'));

describe('ReviewsView', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('lists each request with its repository, number, author and approvals, opening on the forge', async () => {
    const { wrapper } = await mountView();

    expect(refs(wrapper)).toEqual(['acme/api#12', 'group/web!4']);
    expect(wrapper.get('[data-testid="reviews-count"]').text()).toBe('2 requests');

    const first = wrapper.get('[data-ref="acme/api#12"]');
    expect(first.get('[data-testid="review-title"]').text()).toBe('Add the health endpoint');
    expect(first.get('[data-testid="review-repo"]').text()).toBe('API');
    expect(first.get('[data-testid="review-number"]').text()).toBe('#12');
    expect(first.get('[data-testid="review-author"]').text()).toBe('@bob');
    expect(first.get('[data-testid="review-approvals"]').text()).toBe('0 approvals');
    const link = first.get('[data-testid="review-link"]');
    expect(link.attributes('href')).toBe('https://github.com/acme/api/pull/12');
    expect(link.attributes('target')).toBe('_blank');
    expect(link.attributes('rel')).toBe('noopener noreferrer');

    const second = wrapper.get('[data-ref="group/web!4"]');
    expect(second.get('[data-testid="review-repo"]').text()).toBe('gitlab.example.com/group/web');
    expect(second.get('[data-testid="review-number"]').text()).toBe('!4');
    const approvals = second.get('[data-testid="review-approvals"]');
    expect(approvals.text()).toBe('Enough approvals');
    expect(approvals.attributes('data-approved')).toBe('true');
    expect(approvals.attributes('title')).toBe(
      'Approved by alice, dan. The forge says it can be merged.',
    );
  });

  it('hides the requests with enough approvals, keeping the choice in the URL', async () => {
    const { wrapper, router, urls } = await mountView();
    expect(urls.at(-1)?.searchParams.has('hideApproved')).toBe(false);

    await wrapper.get('[data-testid="reviews-hide-approved"]').setValue(true);
    await flushPromises();

    expect(router.currentRoute.value.query).toEqual({ hideApproved: 'true' });
    expect(urls.at(-1)?.searchParams.get('hideApproved')).toBe('true');
    expect(refs(wrapper)).toEqual(['acme/api#12']);
  });

  it('starts hidden from the URL, and offers to show all when nothing is left', async () => {
    const { wrapper, router } = await mountView('/reviews?hideApproved=true', {
      items: [ITEMS[1]],
    });
    expect(
      wrapper.get<HTMLInputElement>('[data-testid="reviews-hide-approved"]').element.checked,
    ).toBe(true);
    expect(wrapper.get('[data-testid="reviews-empty"]').text()).toContain(
      'Every open request is approved by you or has enough approvals.',
    );

    await wrapper.get('[data-testid="reviews-empty-show-all"]').trigger('click');
    await flushPromises();

    expect(router.currentRoute.value.query).toEqual({});
    expect(refs(wrapper)).toEqual(['group/web!4']);
  });

  it('says when there is nothing to review, and lists the repositories it cannot read', async () => {
    const { wrapper } = await mountView('/reviews', {
      items: [],
      warnings: [
        {
          repo: WEB,
          code: 'unreachable',
          message: 'gitlab.example.com/group/web could not be read: offline.',
        },
      ],
    });
    expect(wrapper.get('[data-testid="reviews-empty"]').text()).toContain('Nothing to review');
    expect(wrapper.get('[data-testid="repo-warnings"]').text()).toContain(
      'One repository cannot be read: its requests are missing.',
    );
    expect(wrapper.get('[data-testid="repo-warning"]').attributes('data-code')).toBe('unreachable');
  });

  it('shows the answer of the latest request when an older one answers last', async () => {
    let releaseFirst: (response: Response) => void = () => undefined;
    const { wrapper } = await mountView('/reviews', {
      reviews: (url) =>
        url.searchParams.get('hideApproved') === 'true'
          ? Response.json({ items: [ITEMS[0]], warnings: [] })
          : new Promise<Response>((resolve) => (releaseFirst = resolve)),
    });

    await wrapper.get('[data-testid="reviews-hide-approved"]').setValue(true);
    await flushPromises();
    releaseFirst(Response.json({ items: ITEMS, warnings: [] }));
    await flushPromises();

    expect(refs(wrapper)).toEqual(['acme/api#12']);
  });

  it('ignores the failure of an older request once a newer one answered', async () => {
    let releaseFirst: (response: Response) => void = () => undefined;
    const { wrapper } = await mountView('/reviews', {
      reviews: (url) =>
        url.searchParams.get('hideApproved') === 'true'
          ? Response.json({ items: [ITEMS[0]], warnings: [] })
          : new Promise<Response>((resolve) => (releaseFirst = resolve)),
    });

    await wrapper.get('[data-testid="reviews-hide-approved"]').setValue(true);
    await flushPromises();
    releaseFirst(
      Response.json(
        { error: { code: 'forge-error', message: 'GitHub answered 502.' } },
        { status: 502 },
      ),
    );
    await flushPromises();

    expect(refs(wrapper)).toEqual(['acme/api#12']);
    expect(wrapper.find('[role="alert"][data-code="forge-error"]').exists()).toBe(false);
  });

  it('shows why the requests cannot be read', async () => {
    const { wrapper } = await mountView('/reviews', {
      reviews: () =>
        Response.json(
          { error: { code: 'forge-auth', message: 'GitHub refused the token.' } },
          { status: 401 },
        ),
    });

    const alert = wrapper.get('[role="alert"][data-code="forge-auth"]');
    expect(alert.text()).toContain('The requests cannot be read.');
    expect(alert.text()).toContain('GitHub refused the token.');
  });

  it('sends to the Repositories screen when no repository is followed', async () => {
    const { wrapper } = await mountView('/reviews', { items: [], repos: { repos: [] } });
    expect(wrapper.get('[data-testid="reviews-empty"]').text()).toContain('No repository followed');
  });
});
