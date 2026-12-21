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

  it('plays nothing for keys typed in a dialog', () => {
    const hand = mount(CardHand, {
      props: { selected: null, locked: false },
      attachTo: document.body,
    });
    const dialog = document.createElement('dialog');
    const arrow = document.createElement('button');
    dialog.append(arrow);
    document.body.append(dialog);

    arrow.dispatchEvent(new KeyboardEvent('keydown', { key: '5', bubbles: true }));

    expect(hand.emitted('play')).toBeUndefined();
    hand.unmount();
    dialog.remove();
  });

  it('hides the emotes and says why while the facilitator has them off', async () => {
    const hand = mount(CardHand, { props: { selected: null, locked: false } });
    expect(hand.findAll('[data-emote]').length).toBeGreaterThan(0);

    await hand.setProps({ emotesOffNote: 'The facilitator turned emotes and throws off.' });

    expect(hand.findAll('[data-emote]')).toHaveLength(0);
    expect(hand.text()).toContain('The facilitator turned emotes and throws off.');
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
