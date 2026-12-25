/**
 * Shared deterministic text banks and helpers for the mock adapters.
 *
 * Everything here is pure: same inputs produce the same outputs. No randomness,
 * no wall-clock reads, no network access. Mock text is always clearly labelled
 * as local placeholder output.
 */

import { clamp, hashString, posMod } from '../../shared/format';

/* -------------------------------------------------------------------------- */
/* Numeric and string hygiene                                                 */
/* -------------------------------------------------------------------------- */

const CONTROL_AND_FORMAT_CHARS = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g;

/** Returns a finite number or the fallback. Never NaN/Infinity. */
export function finiteNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** Truncates towards zero and clamps at zero. Invalid input becomes the fallback (default 0). */
export function nonNegativeInt(value: unknown, fallback = 0): number {
  const n = finiteNumber(value, fallback);
  return n > 0 ? Math.floor(n) : 0;
}

export function roundTo(value: number, digits = 2): number {
  const safe = finiteNumber(value, 0);
  const factor = 10 ** digits;
  return Math.round(safe * factor) / factor;
}

export function clampNumber(value: number, min: number, max: number): number {
  return clamp(finiteNumber(value, min), min, max);
}

/** Deterministic non-negative integer hash for a string. */
export function hashInt(input: string): number {
  return hashString(input);
}

/** Deterministic unit float in [0, 1) derived from a string (useful for tests/debugging). */
export function hashUnit(input: string): number {
  return posMod(hashString(input), 100000) / 100000;
}

/** Picks an element by modulo of the supplied (unsigned) hash. */
export function pickOne<T>(items: readonly T[], hash: number, fallback: T): T {
  if (items.length === 0) return fallback;
  const index = posMod(Math.trunc(finiteNumber(hash, 0)), items.length);
  return items[index] ?? fallback;
}

/**
 * Collapses whitespace, strips control/zero-width/bidi characters and trims.
 * Keeps markdown-significant punctuation intact so callers can decide how much
 * escaping they need.
 */
export function cleanInline(input: unknown): string {
  if (typeof input !== 'string') return '';
  return input
    .replace(CONTROL_AND_FORMAT_CHARS, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Word-boundary truncation with an ASCII ellipsis. Never exceeds maxLength. */
export function truncateAtWord(text: string, maxLength: number): string {
  const budget = Math.floor(finiteNumber(maxLength, 0));
  if (budget <= 0) return '';
  const clean = cleanInline(text);
  if (clean.length <= budget) return clean;
  if (budget <= 5) return clean.slice(0, budget).trimEnd();
  const slice = clean.slice(0, budget - 3);
  const lastSpace = slice.lastIndexOf(' ');
  const cut = lastSpace >= Math.ceil(budget * 0.55) ? slice.slice(0, lastSpace) : slice;
  const trimmed = cut.replace(/[\s,;:–—-]+$/g, '').replace(/\.+$/g, '');
  return trimmed ? `${trimmed}...` : '';
}

/** Removes markdown emphasis/code markers from free text so it cannot break headings. */
export function stripInlineMarkdown(text: string): string {
  return cleanInline(text)
    .replace(/[*_`~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Cleans a label and hard-caps its length without adding an ellipsis. */
export function cleanLabel(input: unknown, maxLength = 80): string {
  const limit = Math.max(1, Math.floor(finiteNumber(maxLength, 80)));
  const clean = cleanInline(input);
  return clean.length <= limit ? clean : clean.slice(0, limit).trim();
}

/* -------------------------------------------------------------------------- */
/* Filler / recap / visual cue detection                                      */
/* -------------------------------------------------------------------------- */

const LEADING_NOISE = /^[\s"'“”‘’()[\]{}]+/;
const FILLER_CUE_PATTERN = /^(?:um+|uh+|erm+|ah+|you know|basically|anyway)\b[\s,.;:!?\-–—]/i;
const RECAP_PHRASES = ['mostly recap', 'skip ahead'] as const;
const VISUAL_CUE_PATTERN =
  /\b(?:on screen|look at|slides?|formulas?|equations?|codes?|diagrams?|charts?|graphs?|examples?|tables?|figures?)\b/i;

/** True when the text opens with a hesitation/discourse filler cue ("Um,", "You know," ...). */
export function startsWithFillerCue(text: string): boolean {
  const cleaned = cleanInline(text).replace(LEADING_NOISE, '');
  return FILLER_CUE_PATTERN.test(cleaned);
}

/** Removes a leading filler cue (if any) and leading quote/bracket noise. */
export function stripFillerCue(text: string): string {
  const cleaned = cleanInline(text);
  const withoutNoise = cleaned.replace(LEADING_NOISE, '');
  const match = FILLER_CUE_PATTERN.exec(withoutNoise);
  if (!match) return cleaned;
  return withoutNoise.slice(match[0].length).trim();
}

/** True when the text announces recap or skip-ahead content. */
export function containsRecapCue(text: string): boolean {
  const lower = cleanInline(text).toLowerCase();
  return RECAP_PHRASES.some((phrase) => lower.includes(phrase));
}

/** True when the text points at something visual (slide, formula, code, diagram ...). */
export function hasVisualCue(text: string): boolean {
  return VISUAL_CUE_PATTERN.test(cleanInline(text));
}

/* -------------------------------------------------------------------------- */
/* Deterministic text banks used by the mock transcriber                      */
/* -------------------------------------------------------------------------- */

/** Every line starts with a filler cue and/or announces recap, so the filter skips it. */
export const FILLER_LINES: readonly string[] = [
  'Um, so where was I? Let me pick that thought back up.',
  'Uh, let me think about that for a second before moving on.',
  'You know, this part is mostly recap of what we covered earlier.',
  'Basically, this is the same idea we already went over, so skip ahead if you like.',
  'Anyway, let us keep moving. This section is mostly recap for anyone joining late.',
  'You know, I think that is mostly recap at this point in the video.',
  'Um, okay, so yeah.',
  'Uh, right, anyway.',
];

/** Single short lines used for very short (< 0.8s) chunks. All are under 25 characters. */
export const SHORT_CHUNK_LINES: readonly string[] = [
  'Okay, so, yeah.',
  'Right, moving on.',
  'Got it, noted.',
  'Mm-hmm, exactly.',
  'Sure, that tracks.',
  'All right, next.',
];

/** Noun-phrase fallbacks used when no keyterms are available. */
export const FALLBACK_TERMS: readonly string[] = ['the main idea', 'the key concept', 'the topic'];
