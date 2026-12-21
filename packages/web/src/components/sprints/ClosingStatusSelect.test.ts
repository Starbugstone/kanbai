import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import { createWriteQueue } from '../../composables/useOptimisticField.js';
import { fakeApi, type FakeRoutes } from '../../testing/fake-api.js';
import ClosingStatusSelect from './ClosingStatusSelect.vue';
import type { ClosingTask } from './closing.js';

const REPO = { forge: 'github', host: 'github.com', path: 'acme/api' } as const;
const TASK_URL = '/api/tasks/github.com/acme/api/13';

const ONGOING: ClosingTask = {
  ref: { repo: REPO, number: 13 },
  title: 'Rate limit',
  webUrl: 'https://github.com/acme/api/issues/13',
  type: 'bugfix',
  assignee: 'alice',
  status: 'in-progress',
  estimate: 5,
  estimateAtStart: 5,
  plannedSp: 5,
  planned: true,
  statusAtStart: 'todo',
  closing: null,
  corruptedRecords: false,
};

/** The body of a task route: the task as read back after the write. */
function body(status: string, assignee: string | null = 'alice') {
  return Response.json({
    task: {
      ref: 'acme/api#13',
      repo: REPO,
      number: 13,
      status,
      assignee:
        assignee === null
          ? null
          : { login: assignee, name: null, avatarUrl: `https://avatars.example/${assignee}` },
    },
    warnings: [],
  });
}

function refusal(code: string, message: string) {
  return Response.json({ error: { code, message } }, { status: 409 });
}

/** A route that holds its answer until the test gives it. */
function held() {
  let give: (response: Response) => void = () => undefined;
  const route = () => new Promise<Response>((resolve) => (give = resolve));
  return { route, answer: (response: Response) => give(response) };
}

function mountSelect(routes: FakeRoutes = {}, disabled = false, queue = createWriteQueue()) {
  const api = fakeApi(routes);
  const wrapper = mount(ClosingStatusSelect, {
    props: { task: ONGOING, disabled, queue },
    global: { provide: api.provide },
    attachTo: document.body,
  });
  return { wrapper, api };
}

type Wrapper = ReturnType<typeof mountSelect>['wrapper'];

const select = (wrapper: Wrapper) =>
  wrapper.get<HTMLSelectElement>('[data-testid="closing-status-select"]');
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const inDialog = <E extends HTMLElement = HTMLElement>(testId: string) =>
  dialog()?.querySelector<E>(`[data-testid="${testId}"]`) ?? null;

async function typeReason(value: string) {
  const field = inDialog<HTMLInputElement>('closing-abandon-reason');
  if (field === null) throw new Error('No reason field.');
  field.value = value;
  field.dispatchEvent(new Event('input'));
  await flushPromises();
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('ClosingStatusSelect', () => {
  it('shows the status of the task, and is locked when disabled', () => {
    expect(select(mountSelect().wrapper).element.value).toBe('in-progress');
    expect(select(mountSelect({}, true).wrapper).element.disabled).toBe(true);
  });

  it('writes the status chosen and emits the status and assignee read back', async () => {
    const bodies: unknown[] = [];
    const { wrapper } = mountSelect({
      [`POST ${TASK_URL}/done`]: async (request) => {
        bodies.push(await request.text());
        return body('done', 'Alice');
      },
    });

    await select(wrapper).setValue('done');
    await flushPromises();

    expect(bodies).toEqual(['']);
    expect(select(wrapper).attributes('data-status')).toBe('done');
    expect(wrapper.emitted('changed')).toEqual([[{ status: 'done', assignee: 'Alice' }]]);
  });

  it('starts a task again keeping its assignees', async () => {
    const bodies: unknown[] = [];
    const { wrapper } = mountSelect({
      [`POST ${TASK_URL}/todo`]: () => body('todo'),
      [`POST ${TASK_URL}/start`]: async (request) => {
        bodies.push(await request.json());
        return body('in-progress');
      },
    });

    await select(wrapper).setValue('todo');
    await flushPromises();
    await select(wrapper).setValue('in-progress');
    await flushPromises();

    expect(bodies).toEqual([{ keepAssignee: true }]);
    expect(wrapper.emitted('changed')?.at(-1)).toEqual([
      { status: 'in-progress', assignee: 'alice' },
    ]);
  });

  it('says it is saving, and is locked, while the forge is written', async () => {
    const write = held();
    const { wrapper } = mountSelect({ [`POST ${TASK_URL}/todo`]: write.route });

    await select(wrapper).setValue('todo');
    await flushPromises();
    expect(wrapper.emitted('saving')).toEqual([[true]]);
    expect(select(wrapper).element.disabled).toBe(true);
    expect(select(wrapper).element.value).toBe('todo');

    write.answer(body('todo'));
    await flushPromises();
    expect(wrapper.emitted('saving')).toEqual([[true], [false]]);
    expect(select(wrapper).element.disabled).toBe(false);
  });

  it('puts a refused status back and says why', async () => {
    const { wrapper } = mountSelect({
      [`POST ${TASK_URL}/done`]: () => refusal('already-closed', 'acme/api#13 is closed.'),
    });

    await select(wrapper).setValue('done');
    await flushPromises();

    expect(select(wrapper).element.value).toBe('in-progress');
    expect(wrapper.get('[data-testid="closing-status-error"]').text()).toBe(
      'acme/api#13 is closed.',
    );
    expect(wrapper.emitted('changed')).toBeUndefined();
    expect(wrapper.emitted('saving')).toEqual([[true], [false]]);
  });

  describe('Abandon', () => {
    it('asks for a reason first, keeping the status shown, and sends it', async () => {
      const bodies: unknown[] = [];
      const { wrapper, api } = mountSelect({
        [`POST ${TASK_URL}/abandon`]: async (request) => {
          bodies.push(await request.json());
          return body('abandoned');
        },
      });

      await select(wrapper).setValue('abandoned');
      await flushPromises();
      expect(api.requests).toEqual([]);
      expect(select(wrapper).element.value).toBe('in-progress');
      expect(dialog()?.textContent).toContain('Abandon acme/api#13?');
      expect(inDialog<HTMLButtonElement>('confirm-confirm')?.disabled).toBe(true);

      await typeReason('Out of scope');
      inDialog('confirm-confirm')?.click();
      await flushPromises();

      expect(bodies).toEqual([{ reason: 'Out of scope' }]);
      expect(dialog()).toBeNull();
      expect(select(wrapper).element.value).toBe('abandoned');
      expect(wrapper.emitted('changed')).toEqual([[{ status: 'abandoned', assignee: 'alice' }]]);
    });

    it('takes the reason on one line and confirms on Enter once it is given', async () => {
      const bodies: unknown[] = [];
      const { wrapper, api } = mountSelect({
        [`POST ${TASK_URL}/abandon`]: async (request) => {
          bodies.push(await request.json());
          return body('abandoned');
        },
      });
      const enter = () =>
        inDialog('closing-abandon-reason')?.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
        );

      await select(wrapper).setValue('abandoned');
      await flushPromises();
      expect(inDialog<HTMLInputElement>('closing-abandon-reason')?.type).toBe('text');
      enter();
      await flushPromises();
      expect(api.requests).toEqual([]);

      await typeReason('Out of scope');
      enter();
      await flushPromises();

      expect(bodies).toEqual([{ reason: 'Out of scope' }]);
      expect(dialog()).toBeNull();
      expect(select(wrapper).element.value).toBe('abandoned');
    });

    it('writes nothing when cancelled', async () => {
      const { wrapper, api } = mountSelect();

      await select(wrapper).setValue('abandoned');
      await flushPromises();
      await typeReason('Out of scope');
      inDialog('confirm-cancel')?.click();
      await flushPromises();

      expect(dialog()).toBeNull();
      expect(api.requests).toEqual([]);
      expect(select(wrapper).element.value).toBe('in-progress');
    });

    it('keeps a refusal in the dialog with its reason, locked while it runs', async () => {
      const write = held();
      const { wrapper } = mountSelect({ [`POST ${TASK_URL}/abandon`]: write.route });

      await select(wrapper).setValue('abandoned');
      await flushPromises();
      await typeReason('Out of scope');
      inDialog('confirm-confirm')?.click();
      await flushPromises();
      expect(inDialog<HTMLButtonElement>('confirm-confirm')?.disabled).toBe(true);
      expect(inDialog<HTMLButtonElement>('confirm-cancel')?.disabled).toBe(true);

      write.answer(refusal('already-closed', 'acme/api#13 is closed.'));
      await flushPromises();

      expect(dialog()?.textContent).toContain('acme/api#13 is closed.');
      expect(inDialog<HTMLInputElement>('closing-abandon-reason')?.value).toBe('Out of scope');
      expect(inDialog<HTMLInputElement>('closing-abandon-reason')?.readOnly).toBe(false);
      // Shown in the dialog only, not under the select too.
      expect(wrapper.find('[data-testid="closing-status-error"]').exists()).toBe(false);
      expect(select(wrapper).element.value).toBe('in-progress');
      expect(wrapper.emitted('changed')).toBeUndefined();
    });

    it('stays locked while it waits behind another write of the task, and sends the reason confirmed', async () => {
      const bodies: unknown[] = [];
      const queue = createWriteQueue();
      // A type write of the task, still on its way.
      let release: () => void = () => undefined;
      void queue(() => new Promise<void>((resolve) => (release = resolve)));
      const { wrapper } = mountSelect(
        {
          [`POST ${TASK_URL}/abandon`]: async (request) => {
            bodies.push(await request.json());
            return body('abandoned');
          },
        },
        false,
        queue,
      );
      const enter = () =>
        inDialog('closing-abandon-reason')?.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
        );

      await select(wrapper).setValue('abandoned');
      await flushPromises();
      await typeReason('Out of scope');
      enter();
      await flushPromises();
      // The reason sent is the one confirmed: it cannot change while the abandon waits.
      expect(inDialog<HTMLInputElement>('closing-abandon-reason')?.readOnly).toBe(true);
      expect(inDialog<HTMLButtonElement>('confirm-cancel')?.disabled).toBe(true);
      expect(inDialog<HTMLButtonElement>('confirm-confirm')?.disabled).toBe(true);

      // Neither a second Enter, Cancel nor Escape closes it meanwhile.
      enter();
      inDialog('confirm-cancel')?.click();
      inDialog('closing-abandon-reason')?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
      await flushPromises();
      expect(dialog()).not.toBeNull();
      expect(bodies).toEqual([]);

      release();
      await flushPromises();

      expect(bodies).toEqual([{ reason: 'Out of scope' }]);
      expect(dialog()).toBeNull();
      expect(select(wrapper).element.value).toBe('abandoned');
    });
  });
});
