import { describe, expect, it } from 'vitest';
import { readCardInput, settleCardInput } from './cardInput.js';

describe('readCardInput', () => {
  it('plays a card at once when no longer card starts with the keys', () => {
    expect(readCardInput('5')).toEqual({ state: 'card', card: '5' });
    expect(readCardInput('13')).toEqual({ state: 'card', card: '13' });
    expect(readCardInput('.5')).toEqual({ state: 'card', card: '0.5' });
    expect(readCardInput('?')).toEqual({ state: 'card', card: '?' });
    expect(readCardInput('c')).toEqual({ state: 'card', card: 'coffee' });
  });

  it('waits when a longer card may follow', () => {
    expect(readCardInput('1')).toEqual({ state: 'wait' });
    expect(readCardInput('10')).toEqual({ state: 'wait' });
    expect(readCardInput('0')).toEqual({ state: 'wait' });
    expect(readCardInput('.')).toEqual({ state: 'wait' });
    expect(settleCardInput('.')).toBeNull();
    expect(settleCardInput('1')).toBe('1');
    expect(settleCardInput('10')).toBeNull();
  });

  it('drops keys no card starts with', () => {
    expect(readCardInput('7')).toEqual({ state: 'none' });
    expect(readCardInput('14')).toEqual({ state: 'none' });
  });
});
