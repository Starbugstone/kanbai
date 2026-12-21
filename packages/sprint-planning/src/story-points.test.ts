import { describe, expect, it } from 'vitest';
import { parseStoryPoints } from './story-points.js';

const NOT_DECIMAL = [
  '0x10',
  '1e2',
  '0b11',
  '0o7',
  'Infinity',
  '-Infinity',
  '3.',
  '.5',
  'abc',
  '1'.repeat(400),
];

describe('story points typed by the user', () => {
  it('reads plain decimal numbers, `.` or `,` as separator', () => {
    expect(parseStoryPoints(' 3 ')).toBe(3);
    expect(parseStoryPoints('0.5')).toBe(0.5);
    expect(parseStoryPoints('0,5')).toBe(0.5);
    // Negative values are read: each field decides whether the server explains the refusal.
    expect(parseStoryPoints('-1')).toBe(-1);
  });

  it('refuses hexadecimal, binary, exponent and infinite values, and digits too many to be finite', () => {
    for (const text of NOT_DECIMAL) {
      expect(parseStoryPoints(text), text).toBeUndefined();
    }
  });

  it('keeps empty text apart', () => {
    expect(parseStoryPoints('  ')).toBeNull();
  });
});
