import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CARD_INPUT_WAIT_MS } from '../cardInput.js';
import CardHand from './CardHand.vue';

afterEach(() => {
  vi.useRealTimers();
});

describe('CardHand', () => {
  it('plays the clicked card, and takes it back on a second click', async () => {
    const hand = mount(CardHand, { props: { selected: null, locked: false } });

    await hand.get('button[aria-pressed="false"]:nth-child(6)').trigger('click');
    expect(hand.emitted('play')).toEqual([['5']]);

    await hand.setProps({ selected: '5' });
    await hand.get('button[aria-pressed="true"]').trigger('click');
    expect(hand.emitted('play')?.[1]).toEqual([null]);
  });

  it('plays the typed card, waiting for a second digit when one may follow', () => {
    vi.useFakeTimers();
    const hand = mount(CardHand, {
      props: { selected: null, locked: false },
      attachTo: document.body,
    });

    window.dispatchEvent(new KeyboardEvent('keydown', { key: '8' }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '1' }));
    expect(hand.emitted('play')).toEqual([['8']]);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '3' }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '2' }));
    vi.advanceTimersByTime(CARD_INPUT_WAIT_MS);

    expect(hand.emitted('play')).toEqual([['8'], ['13'], ['2']]);
    hand.unmount();
  });

  it('plays nothing once the cards are revealed', async () => {
    const hand = mount(CardHand, {
      props: { selected: '3', locked: true },
      attachTo: document.body,
    });

    await hand.get('button').trigger('click');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '5' }));

    expect(hand.emitted('play')).toBeUndefined();
    hand.unmount();
  });
});
