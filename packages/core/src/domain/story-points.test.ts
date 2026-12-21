import { describe, expect, it } from 'vitest';
import { parseStoryPointsLabel, storyPointsLabel } from './labels.js';
import {
  canFormatStoryPoints,
  formatStoryPoints,
  formatStoryPointsOrRaw,
  parseStoryPoints,
} from './story-points.js';

describe('formatStoryPoints', () => {
  it.each([
    [0, '0'],
    [-0, '0'],
    [0.5, '0.5'],
    [3, '3'],
    [13, '13'],
    [2.25, '2.25'],
    [1.5, '1.5'],
    [0.000001, '0.000001'],
    [1000, '1000'],
  ])('writes %s as %s', (value, text) => {
    expect(formatStoryPoints(value)).toBe(text);
  });

  it('rounds to at most 6 decimals', () => {
    expect(formatStoryPoints(0.1 + 0.2)).toBe('0.3');
    expect(formatStoryPoints(1.23456789)).toBe('1.234568');
    expect(formatStoryPoints(0.0000001)).toBe('0');
    expect(formatStoryPoints(2.9999999)).toBe('3');
  });

  it.each([-1, -0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 1e21])(
    'rejects %s',
    (value) => {
      expect(() => formatStoryPoints(value)).toThrow(RangeError);
    },
  );
});

describe('canFormatStoryPoints', () => {
  it.each([0, 3, 0.1 + 0.2, -1, -0.5])('accepts %s, whatever its sign', (value) => {
    expect(canFormatStoryPoints(value)).toBe(true);
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 1e21, -1e21, '3', null])(
    'rejects %s',
    (value) => {
      expect(canFormatStoryPoints(value)).toBe(false);
    },
  );
});

describe('formatStoryPointsOrRaw', () => {
  it('writes the canonical format when it can', () => {
    expect(formatStoryPointsOrRaw(0.1 + 0.2)).toBe('0.3');
  });

  it.each([
    [-1, '-1'],
    [Number.NaN, 'NaN'],
    [1e21, '1e+21'],
  ])('falls back to the plain text of %s', (value, text) => {
    expect(formatStoryPointsOrRaw(value)).toBe(text);
  });
});

describe('parseStoryPointsLabel', () => {
  it.each([
    ['sp:0', 0],
    ['sp:0.5', 0.5],
    ['sp:3', 3],
    ['sp:13', 13],
    ['sp:2.25', 2.25],
    ['sp:0.000001', 0.000001],
  ])('reads %s as %s', (label, value) => {
    expect(parseStoryPointsLabel(label)).toBe(value);
  });

  it.each([
    'sp:-1',
    'sp:03',
    'sp:1.50',
    'sp:abc',
    'sp:1e3',
    'sp:',
    'sp:.5',
    'sp:5.',
    'sp:+1',
    'sp: 1',
    'sp:1 ',
    'sp:0.0',
    'sp:00',
    'sp:1,5',
    'sp:0.1234567',
    'sp:Infinity',
    'sp:NaN',
    'sp:0x10',
    'sp:99999999999999999999999',
  ])('rejects %s', (label) => {
    expect(parseStoryPointsLabel(label)).toBeNull();
  });

  it('ignores labels that are not story points labels', () => {
    expect(parseStoryPointsLabel('priority:high')).toBeNull();
    expect(parseStoryPointsLabel('SP:3')).toBeNull();
  });

  it('round-trips 1000 random values with up to 6 decimals', () => {
    const random = mulberry32(20261128);
    for (let i = 0; i < 1000; i += 1) {
      const decimals = Math.floor(random() * 7);
      const value = Math.floor(random() * 100_000_000) / 10 ** decimals;
      const label = storyPointsLabel(value);
      expect(parseStoryPointsLabel(label), label).toBe(value);
      expect(parseStoryPoints(formatStoryPoints(value))).toBe(value);
    }
  });

  it('round-trips computed values after rounding', () => {
    const sum = 0.1 + 0.2;
    expect(parseStoryPointsLabel(storyPointsLabel(sum))).toBe(0.3);
  });
});

/** Small seeded PRNG, so the random round-trip is reproducible. */
function mulberry32(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
