import type { DetailsState, TaskDetails } from '@kanbai/poker-server/protocol';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { computed, ref } from 'vue';
import { afterEach, describe, expect, it } from 'vitest';
import { fakeHost, jsonResponse, type SentRequest } from '../fakeHost.js';
import { provideRoom } from '../room.js';
import { testRoom } from '../testRoom.js';
import { toasts } from '../toasts.js';
import IssuePanel from './IssuePanel.vue';

const ISSUE: TaskDetails = {
  ref: 'acme/api#12',
  host: 'github.com',
  path: 'acme/api',
  number: 12,
  title: 'Export invoices',
  url: 'https://github.com/acme/api/issues/12',
  type: 'feature',
  priority: 'normal',
  estimate: null,
  missingStoryPoints: true,
  status: 'Ready',
  assignee: null,
  description: 'Export the month as a file.',
  definitionOfDone: null,
  uploadsUrl: null,
  types: ['feature', 'bug'],
};

function loaded(details: TaskDetails): DetailsState {
  return { ref: details.ref, details, loading: false, error: null };
}

function stale(): Response {
  return jsonResponse(
    {
      error: {
        code: 'content-changed',
        message: 'The title of acme/api#12 changed on the forge since you read it.',
      },
    },
    422,
  );
}

function mountPanel(
  state: DetailsState,
  answer: (request: SentRequest) => Response | undefined = () => undefined,
) {
  const details = ref<DetailsState | null>(state);
  const { facilitate, requests } = fakeHost(answer);
  const room = testRoom({
    details,
    isHost: computed(() => true),
    facilitate,
  });
  const panel = mount(IssuePanel, {
    attachTo: document.body,
    global: { plugins: [{ install: (app) => provideRoom(app, room) }] },
  });
  return { panel, details, requests };
}

function button(panel: VueWrapper, label: string) {
  const found = panel.findAll('button').find((item) => item.text() === label);
  if (found === undefined) throw new Error(`No ${label} button.`);
  return found;
}

function saveButton(panel: VueWrapper) {
  return panel.get('button[type="submit"]');
}

afterEach(() => {
  toasts.value = [];
  document.body.innerHTML = '';
});

describe('IssuePanel', () => {
  it('sanitizes the Markdown of the issue', () => {
    const { panel } = mountPanel(
      loaded({
        ...ISSUE,
        description:
          '<img src="x" onerror="alert(1)"><script>alert(2)</script> [link](javascript:alert(3)) <a href="https://example.com" onclick="alert(4)">site</a>',
        definitionOfDone: '- [ ] <iframe src="https://evil.example"></iframe>Tested',
      }),
    );

    const rendered = panel.findAll('.markdown');
    expect(rendered).toHaveLength(2);
    const elements = rendered.flatMap((block) => [...block.element.querySelectorAll('*')]);
    expect(elements.filter((element) => ['SCRIPT', 'IFRAME'].includes(element.tagName))).toEqual(
      [],
    );
    expect(
      elements.flatMap((element) =>
        element.getAttributeNames().filter((name) => name.startsWith('on')),
      ),
    ).toEqual([]);
    expect(panel.findAll('.markdown a').map((link) => link.attributes('href'))).toEqual([
      'https://example.com',
    ]);
    expect(panel.text()).toContain('site');
    expect(panel.text()).toContain('Tested');
  });

  it('focuses the title on edit and returns focus on Escape', async () => {
    const { panel, requests } = mountPanel(loaded(ISSUE));
    expect(panel.get('a[target="_blank"]').text()).toContain('(new tab)');
    await button(panel, 'Edit').trigger('click');
    const title = panel.get('input');
    expect(document.activeElement).toBe(title.element);
    await title.setValue('Changed');
    await title.trigger('keydown', { key: 'Escape' });
    await flushPromises();
    expect(document.activeElement).toBe(button(panel, 'Edit').element);
    expect(requests).toEqual([]);
  });

  it('keeps the new editor usable when a refusal arrives after a task switch', async () => {
    const { panel, details, requests } = mountPanel(loaded(ISSUE), () => {
      details.value = loaded({ ...ISSUE, ref: 'acme/api#13', number: 13, title: 'Import' });
      return stale();
    });
    await button(panel, 'Edit').trigger('click');
    await panel.get('input').setValue('Export invoices as CSV');
    await panel.get('form').trigger('submit');
    await flushPromises();
    expect(requests).toHaveLength(1);
    await button(panel, 'Edit').trigger('click');
    expect(panel.get<HTMLInputElement>('input').element.value).toBe('Import');
    expect(panel.find('[role="alert"]').exists()).toBe(false);
    expect(saveButton(panel).attributes('disabled')).toBeUndefined();
  });

  it('keeps the draft after a stale refusal and saves it again on the issue read back', async () => {
    let answers = [stale()];
    const { panel, details, requests } = mountPanel(loaded(ISSUE), (request) =>
      request.path === '/api/host/details' ? answers.shift() : undefined,
    );
    await button(panel, 'Edit').trigger('click');
    await panel.get('input').setValue('Export invoices as CSV');

    await panel.get('form').trigger('submit');
    await flushPromises();

    expect(panel.get('[role="alert"]').text()).toContain('Reading it again, your draft is kept');
    expect(saveButton(panel).attributes('disabled')).toBeDefined();
    details.value = { ref: ISSUE.ref, details: null, loading: true, error: null };
    await flushPromises();
    expect(panel.get<HTMLInputElement>('input').element.value).toBe('Export invoices as CSV');

    const fresh = {
      ...ISSUE,
      title: 'Export all invoices',
      description: 'Export the month as a CSV file.',
      priority: 'high',
    };
    details.value = loaded(fresh);
    await flushPromises();

    expect(panel.get<HTMLInputElement>('input').element.value).toBe('Export invoices as CSV');
    expect(panel.get<HTMLTextAreaElement>('textarea').element.value).toBe(
      'Export the month as a CSV file.',
    );
    expect(panel.findAll<HTMLSelectElement>('select')[1]?.element.value).toBe('high');
    expect(panel.get('[data-conflict="title"]').text()).toContain('Export all invoices');
    expect(panel.find('[data-conflict="description"]').exists()).toBe(false);
    expect(saveButton(panel).attributes('disabled')).toBeDefined();

    await button(panel, 'Keep mine').trigger('click');
    answers = [new Response(null, { status: 204 })];
    await panel.get('form').trigger('submit');
    await flushPromises();

    expect(requests.map((request) => request.body)).toEqual([
      {
        ref: ISSUE.ref,
        title: 'Export invoices as CSV',
        base: {
          title: 'Export invoices',
          description: 'Export the month as a file.',
          definitionOfDone: null,
          type: 'feature',
          priority: 'normal',
        },
      },
      {
        ref: ISSUE.ref,
        title: 'Export invoices as CSV',
        base: {
          title: 'Export all invoices',
          description: 'Export the month as a CSV file.',
          definitionOfDone: null,
          type: 'feature',
          priority: 'high',
        },
      },
    ]);
    expect(panel.find('form').exists()).toBe(false);
    expect(toasts.value.map((item) => item.message)).toEqual(['acme/api#12 updated']);
  });

  it("takes the forge's value of a field when asked, even when it came before the refusal", async () => {
    const fresh = { ...ISSUE, title: 'Export all invoices' };
    let answers: Response[] = [];
    const { panel, details, requests } = mountPanel(loaded(ISSUE), (request) => {
      if (request.path !== '/api/host/details') return undefined;
      if (requests.length === 1) {
        details.value = loaded(fresh);
        return stale();
      }
      return answers.shift();
    });
    await button(panel, 'Edit').trigger('click');
    await panel.get('input').setValue('Export invoices as CSV');

    await panel.get('form').trigger('submit');
    await flushPromises();
    await button(panel, "Use the forge's").trigger('click');

    expect(panel.get<HTMLInputElement>('input').element.value).toBe('Export all invoices');
    answers = [new Response(null, { status: 204 })];
    await panel.get('form').trigger('submit');
    await flushPromises();

    expect(requests).toHaveLength(1);
    expect(panel.find('form').exists()).toBe(false);
  });

  it('drops the draft and the refusal when the table moves to another task', async () => {
    const { panel, details } = mountPanel(loaded(ISSUE), () => stale());
    await button(panel, 'Edit').trigger('click');
    await panel.get('input').setValue('Export invoices as CSV');
    await panel.get('form').trigger('submit');
    await flushPromises();

    details.value = loaded({ ...ISSUE, ref: 'acme/api#13', number: 13, title: 'Import' });
    await flushPromises();

    expect(panel.find('form').exists()).toBe(false);
    expect(panel.find('[role="alert"]').exists()).toBe(false);
    await button(panel, 'Edit').trigger('click');
    expect(panel.get<HTMLInputElement>('input').element.value).toBe('Import');
  });
});
