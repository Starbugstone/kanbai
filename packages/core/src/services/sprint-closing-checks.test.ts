import { describe, expect, it } from 'vitest';
import type { Status } from '../domain/types.js';
import { validateClosingEntry, type ClosingEntryInput } from './sprint-closing-checks.js';

const codes = (entry: Partial<ClosingEntryInput> & { status: Status }) =>
  validateClosingEntry({
    estimateAtStart: 5,
    doneSp: null,
    remainingSp: null,
    ...entry,
  }).map((violation) => violation.code);

describe('validateClosingEntry', () => {
  it('accepts a Done task whose revised total matches the estimate', () => {
    expect(codes({ status: 'done', doneSp: 5, remainingSp: 0 })).toEqual([]);
  });

  it('requires Done SP, and refuses a negative or unwritable one', () => {
    expect(codes({ status: 'done', remainingSp: 0 })).toEqual(['done-required']);
    expect(codes({ status: 'done', doneSp: -1, remainingSp: 0 })).toEqual(['done-negative']);
    expect(codes({ status: 'done', doneSp: Number.NaN, remainingSp: 0 })).toEqual(['done-invalid']);
    expect(codes({ status: 'done', doneSp: 1e30, remainingSp: 0 })).toEqual(['done-invalid']);
  });

  it('lets Done SP exceed the estimate, with a comment', () => {
    expect(codes({ status: 'done', doneSp: 8, remainingSp: 0, comment: 'Harder.' })).toEqual([]);
  });

  it('requires a positive Remaining SP when the task is not Done', () => {
    expect(codes({ status: 'in-progress', doneSp: 2 })).toEqual(['remaining-required']);
    expect(codes({ status: 'todo', doneSp: 5, remainingSp: 0, comment: 'x' })).toEqual([
      'remaining-must-be-positive',
    ]);
    expect(codes({ status: 'todo', doneSp: 5, remainingSp: -1, comment: 'x' })).toEqual([
      'remaining-must-be-positive',
    ]);
    expect(codes({ status: 'in-progress', doneSp: 2, remainingSp: 3 })).toEqual([]);
  });

  it('counts an Abandoned task for nothing: Done SP and Remaining SP must be 0', () => {
    expect(codes({ status: 'abandoned', doneSp: 0, remainingSp: 0 })).toEqual([]);
    // Written 0, like the 0 a Done task needs.
    expect(codes({ status: 'abandoned', doneSp: 4e-7, remainingSp: 0 })).toEqual([]);
    expect(codes({ status: 'abandoned', doneSp: 1, remainingSp: 4 })).toEqual([
      'done-must-be-zero',
      'remaining-must-be-zero',
    ]);
    expect(codes({ status: 'abandoned' })).toEqual(['done-must-be-zero', 'remaining-must-be-zero']);
    expect(codes({ status: 'abandoned', doneSp: -1, remainingSp: Number.NaN })).toEqual([
      'done-must-be-zero',
      'remaining-invalid',
    ]);
  });

  it('asks no comment for an Abandoned task, though its revised total 0 differs from the estimate', () => {
    expect(codes({ status: 'abandoned', estimateAtStart: 5, doneSp: 0, remainingSp: 0 })).toEqual(
      [],
    );
  });

  it('requires Remaining SP to be 0 when the task is Done', () => {
    expect(codes({ status: 'done', doneSp: 3, remainingSp: 2 })).toEqual([
      'remaining-must-be-zero',
    ]);
    expect(codes({ status: 'done', doneSp: 5 })).toEqual(['remaining-must-be-zero']);
  });

  it('requires a comment when the revised total differs from the estimate at start', () => {
    expect(codes({ status: 'in-progress', doneSp: 2, remainingSp: 5 })).toEqual([
      'comment-required',
    ]);
    expect(codes({ status: 'in-progress', doneSp: 2, remainingSp: 5, comment: '  ' })).toEqual([
      'comment-required',
    ]);
    expect(codes({ status: 'in-progress', doneSp: 2, remainingSp: 5, comment: 'Grew.' })).toEqual(
      [],
    );
  });

  it('compares with a tolerance: 0.1 + 0.2 equals 0.3', () => {
    expect(
      codes({ status: 'in-progress', estimateAtStart: 0.3, doneSp: 0.1, remainingSp: 0.2 }),
    ).toEqual([]);
    expect(
      codes({ status: 'done', estimateAtStart: 0.3, doneSp: 0.1 + 0.2, remainingSp: 0 }),
    ).toEqual([]);
    expect(
      codes({ status: 'in-progress', estimateAtStart: 0.3, doneSp: 0.1, remainingSp: 0.21 }),
    ).toEqual(['comment-required']);
  });

  it('validates the values as the closing writes them, rounded to 6 decimals', () => {
    // 2e-7 is written 0: Remaining would be 0 for a task that is not Done.
    expect(
      codes({
        status: 'in-progress',
        estimateAtStart: 3,
        doneSp: 3,
        remainingSp: 2e-7,
        comment: 'x',
      }),
    ).toEqual(['remaining-must-be-positive']);
    // Done 3 and Remaining 2.0000004 are written 3 and 2: the revised total is the estimate.
    expect(
      codes({ status: 'in-progress', estimateAtStart: 5, doneSp: 3, remainingSp: 2.0000004 }),
    ).toEqual([]);
    // Done 3.0000004 is written 3: the revised total differs from the estimate 3.000001.
    expect(
      codes({ status: 'done', estimateAtStart: 3.000001, doneSp: 3.0000004, remainingSp: 0 }),
    ).toEqual(['comment-required']);
    // A Remaining written 0 is the 0 a Done task needs.
    expect(codes({ status: 'done', doneSp: 5, remainingSp: 4e-7 })).toEqual([]);
  });

  it('asks no comment for a task without estimate at start', () => {
    expect(codes({ status: 'done', estimateAtStart: null, doneSp: 2, remainingSp: 0 })).toEqual([]);
    expect(codes({ status: 'todo', estimateAtStart: null, doneSp: 0, remainingSp: 1 })).toEqual([]);
  });

  it('does not ask for a comment while the numbers are invalid', () => {
    expect(codes({ status: 'in-progress', doneSp: -1, remainingSp: 9 })).toEqual(['done-negative']);
  });
});
