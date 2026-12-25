/**
 * Pure helpers for merging watched / buffered time ranges.
 *
 * A range is `[start, end]` in video seconds. The helpers never mutate their
 * input, tolerate non-finite or negative values, and are safe to call from any
 * JS context (no DOM / IndexedDB dependency).
 */

import type { TimeRange } from '../shared/types';

/** Ranges separated by at most this gap (seconds) are treated as contiguous. */
export const RANGE_ADJACENCY_GAP_SECONDS = 0.05;

/** Tolerance used when comparing gaps against the adjacency threshold. */
const GAP_EPSILON = 1e-9;

export type RangeInput = readonly [number, number];

export interface MergedRangeState {
  ranges: TimeRange[];
  totalBufferedSeconds: number;
}

/** Rounds to 2 decimals with a small epsilon so `10.05`-style sums are stable. */
export function roundSeconds(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const rounded = Math.round(value * 100 + Math.sign(value) * 1e-9) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/**
 * Normalizes, sorts and merges ranges:
 * - negatives are clamped to 0 (`[-5, 3]` -> `[0, 3]`, `[-5, -1]` is dropped);
 * - non-finite values and ranges with `end <= start` are dropped;
 * - overlapping and adjacent (gap <= 0.05s) ranges are merged.
 *
 * Returns brand-new `[start, end]` tuples sorted by start.
 */
export function mergeWatchedRanges(ranges: ReadonlyArray<RangeInput>): TimeRange[] {
  if (!Array.isArray(ranges) || ranges.length === 0) return [];

  const normalized: TimeRange[] = [];
  for (const range of ranges) {
    if (!range) continue;
    const rawStart: unknown = range[0];
    const rawEnd: unknown = range[1];
    if (typeof rawStart !== 'number' || typeof rawEnd !== 'number') continue;
    if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) continue;

    const start = Math.max(0, rawStart);
    const end = Math.max(0, rawEnd);
    if (end <= start) continue;

    normalized.push([start, end]);
  }

  normalized.sort((a, b) => a[0] - b[0] || a[1] - b[1]);

  const merged: TimeRange[] = [];
  for (const [start, end] of normalized) {
    const last = merged[merged.length - 1];
    if (last && start <= last[1] + RANGE_ADJACENCY_GAP_SECONDS + GAP_EPSILON) {
      if (end > last[1]) last[1] = end;
    } else {
      merged.push([start, end]);
    }
  }
  return merged;
}

/**
 * Total buffered seconds, rounded to 2 decimals. Input is merged first so
 * overlapping ranges are never double-counted.
 */
export function sumRanges(ranges: ReadonlyArray<RangeInput>): number {
  const merged = mergeWatchedRanges(ranges);
  let total = 0;
  for (const [start, end] of merged) {
    total += end - start;
  }
  return roundSeconds(total);
}

/** Adds `[start, end]` to the existing ranges and returns the merged result + total. */
export function addRangeToRanges(
  existing: ReadonlyArray<RangeInput>,
  start: number,
  end: number,
): MergedRangeState {
  const combined: RangeInput[] = Array.isArray(existing) ? [...existing, [start, end] as const] : [[start, end] as const];
  const ranges = mergeWatchedRanges(combined);
  return { ranges, totalBufferedSeconds: sumRanges(ranges) };
}
