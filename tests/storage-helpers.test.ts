import { describe, expect, it } from 'vitest';
import {
  addRangeToRanges,
  mergeWatchedRanges,
  roundSeconds,
  sumRanges,
} from '../src/storage/merge-ranges';

describe('mergeWatchedRanges', () => {
  it('returns an empty list for empty input', () => {
    expect(mergeWatchedRanges([])).toEqual([]);
  });

  it('clamps negative starts to 0 and drops fully negative or invalid ranges', () => {
    expect(
      mergeWatchedRanges([
        [-5, 3],
        [-10, -1],
        [4, 4],
        [5, 2],
        [Number.NaN, 10],
        [10, Number.POSITIVE_INFINITY],
        [Number.NEGATIVE_INFINITY, 2],
        [1, Number.NaN],
      ]),
    ).toEqual([[0, 3]]);
  });

  it('sorts and merges overlapping ranges', () => {
    expect(
      mergeWatchedRanges([
        [20, 30],
        [0, 5],
        [4, 10],
        [25, 40],
        [12, 15],
      ]),
    ).toEqual([
      [0, 10],
      [12, 15],
      [20, 40],
    ]);
  });

  it('merges adjacent ranges whose gap is <= 0.05s, but not larger gaps', () => {
    expect(
      mergeWatchedRanges([
        [0, 10],
        [10.05, 20],
      ]),
    ).toEqual([[0, 20]]);

    expect(
      mergeWatchedRanges([
        [0, 10],
        [10.0501, 20],
      ]),
    ).toEqual([
      [0, 10],
      [10.0501, 20],
    ]);
  });

  it('absorbs a short range contained inside a longer one', () => {
    expect(
      mergeWatchedRanges([
        [0, 100],
        [10, 20],
        [99.98, 120],
      ]),
    ).toEqual([[0, 120]]);
  });

  it('does not mutate its input', () => {
    const input: Array<[number, number]> = [
      [5, 10],
      [0, 6],
    ];
    const result = mergeWatchedRanges(input);
    expect(input).toEqual([
      [5, 10],
      [0, 6],
    ]);
    result[0][1] = 999;
    expect(input[1][1]).toBe(6);
  });
});

describe('sumRanges', () => {
  it('sums merged lengths rounded to 2 decimals', () => {
    expect(sumRanges([])).toBe(0);
    expect(
      sumRanges([
        [0, 10.004],
        [10.004, 20.004],
        [30, 30.126],
      ]),
    ).toBe(20.13);
  });

  it('does not double-count overlapping input', () => {
    expect(
      sumRanges([
        [0, 10],
        [5, 15],
      ]),
    ).toBe(15);
  });

  it('rounds floating point noise away', () => {
    expect(roundSeconds(0.1 + 0.2)).toBe(0.3);
    expect(roundSeconds(-0)).toBe(0);
    expect(roundSeconds(Number.NaN)).toBe(0);
  });
});

describe('addRangeToRanges', () => {
  it('adds and merges a new range', () => {
    const first = addRangeToRanges([], 0, 10);
    expect(first).toEqual({ ranges: [[0, 10]], totalBufferedSeconds: 10 });

    const second = addRangeToRanges(first.ranges, 12, 20);
    expect(second).toEqual({
      ranges: [
        [0, 10],
        [12, 20],
      ],
      totalBufferedSeconds: 18,
    });

    const adjacent = addRangeToRanges(second.ranges, 10.02, 11.98);
    expect(adjacent).toEqual({ ranges: [[0, 20]], totalBufferedSeconds: 20 });
  });

  it('is idempotent when the same range is added twice', () => {
    const once = addRangeToRanges([], 5, 15);
    const twice = addRangeToRanges(once.ranges, 5, 15);
    expect(twice).toEqual(once);
  });

  it('ignores invalid additions without changing existing ranges', () => {
    const existing = addRangeToRanges([], 0, 10);
    expect(addRangeToRanges(existing.ranges, 20, 10)).toEqual(existing);
    expect(addRangeToRanges(existing.ranges, Number.NaN, 10)).toEqual(existing);
  });
});
