import { isStoryPoints, type StoryPoints } from './types.js';

/** Maximum number of decimals kept by the canonical story points format. */
export const STORY_POINTS_MAX_DECIMALS = 6;

/** Tolerance of story points comparisons, so that `0.1 + 0.2` equals `0.3`. */
export const SP_TOLERANCE = 1e-9;

/**
 * Canonical text of a story points value: rounded to at most 6 decimals, no trailing zeros, no
 * leading zeros, `0` for zero (`0.1 + 0.2` gives `0.3`). Throws a `RangeError` for a negative,
 * NaN or infinite value, or one too large to be written without an exponent.
 */
export function formatStoryPoints(value: number): string {
  if (!isStoryPoints(value)) {
    throw new RangeError(
      `Story points must be a non-negative finite number, got ${String(value)}.`,
    );
  }
  const fixed = value.toFixed(STORY_POINTS_MAX_DECIMALS);
  if (fixed.includes('e')) {
    throw new RangeError(`Story points value is too large: ${String(value)}.`);
  }
  return fixed.replace(/\.?0+$/, '');
}

/**
 * Whether `formatStoryPoints` can write the magnitude of the value: false for a non-number, NaN,
 * an infinite value or one too large to be written without an exponent. The sign is ignored.
 */
export function canFormatStoryPoints(value: unknown): boolean {
  if (typeof value !== 'number' || !Number.isFinite(value)) return false;
  try {
    formatStoryPoints(Math.abs(value));
    return true;
  } catch {
    return false;
  }
}

/** `formatStoryPoints`, or the plain `String` of a value it cannot write (for messages). */
export function formatStoryPointsOrRaw(value: number): string {
  try {
    return formatStoryPoints(value);
  } catch {
    return String(value);
  }
}

const CANONICAL_STORY_POINTS = /^(0|[1-9]\d*)(\.\d*[1-9])?$/;

/**
 * Parses a story points number written in the canonical format, the one `formatStoryPoints`
 * writes. Returns null for any other text (`03`, `1.50`, `-1`, `1e3`, `abc`, more than 6 decimals).
 */
export function parseStoryPoints(text: string): StoryPoints | null {
  if (!CANONICAL_STORY_POINTS.test(text)) return null;
  const value = Number(text);
  if (!isStoryPoints(value)) return null;
  try {
    return formatStoryPoints(value) === text ? value : null;
  } catch {
    return null;
  }
}
