import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { actionToast, dismissToast, toast, toastError, toasts } from './toasts.js';

beforeEach(() => {
  vi.useFakeTimers();
  toasts.value = [];
});

afterEach(() => {
  vi.useRealTimers();
});

describe('toasts', () => {
  it('lets a message go after a few seconds, but keeps an error until dismissed', () => {
    toast('Team link copied.', 'success');
    toastError(new Error('The title of acme/api#12 changed on the forge since you read it.'));

    vi.advanceTimersByTime(60_000);

    expect(toasts.value).toMatchObject([
      {
        kind: 'error',
        message: 'The title of acme/api#12 changed on the forge since you read it.',
      },
    ]);
    const key = toasts.value[0]?.key;
    if (key !== undefined) dismissToast(key);
    expect(toasts.value).toEqual([]);
  });

  it('shows the same error once, and only the latest three', () => {
    for (const message of ['A', 'B', 'A', 'C', 'D']) toastError(new Error(message));

    expect(toasts.value.map((item) => item.message)).toEqual(['B', 'C', 'D']);
  });

  it('keeps a toast with a button among errors and messages', () => {
    actionToast('ai-wait', 'Everyone voted but Claude (AI).', { label: 'Remove', run: () => {} });
    toastError('not an error');
    toast('Queued 3 tasks.');
    vi.advanceTimersByTime(5_000);

    expect(toasts.value.map((item) => item.message)).toEqual([
      'Everyone voted but Claude (AI).',
      'Something went wrong.',
    ]);
  });
});
