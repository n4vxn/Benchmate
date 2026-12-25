/**
 * Pure Markdown helpers for the translation pipeline.
 *
 * 1. `maskMarkdownCode` replaces fenced code blocks and inline code spans with
 *    plain-ASCII sentinel tokens (`ANXCODE0XNA`, ...) so the translator never
 *    sees (or rewrites) code.
 * 2. `splitMarkdownForTranslation` splits the masked text into chunks that
 *    each fit the model's per-request character limit without ever cutting a
 *    placeholder in half. Concatenating the chunks returns the input exactly.
 * 3. `resolveTranslateModel` picks Mayura v1 (11 languages, 1000 chars) or
 *    Sarvam Translate v1 (extended 22-language set, 2000 chars).
 */

import type { TranslatorPreferredModel } from './types';

/* -------------------------------------------------------------------------- */
/* Code masking                                                               */
/* -------------------------------------------------------------------------- */

export const CODE_PLACEHOLDER_PREFIX = 'ANXCODE';
export const CODE_PLACEHOLDER_SUFFIX = 'XNA';
/** Matches a single sentinel token. */
export const CODE_PLACEHOLDER_REGEX = /ANXCODE\d+XNA/g;

export interface MaskedCodeToken {
  token: string;
  original: string;
}

export interface MaskedMarkdown {
  masked: string;
  tokens: MaskedCodeToken[];
}

export function makeCodePlaceholder(index: number): string {
  return `${CODE_PLACEHOLDER_PREFIX}${index}${CODE_PLACEHOLDER_SUFFIX}`;
}

interface FenceInfo {
  char: '`' | '~';
  length: number;
  /** Index of the first character after the opening fence line. */
  contentStart: number;
}

function matchFenceOpen(source: string, lineStart: number): FenceInfo | null {
  let p = lineStart;
  let spaces = 0;
  while (p < source.length && source.charAt(p) === ' ' && spaces < 3) {
    p += 1;
    spaces += 1;
  }
  const ch = source.charAt(p);
  if (ch !== '`' && ch !== '~') return null;
  let length = 0;
  while (p + length < source.length && source.charAt(p + length) === ch) length += 1;
  if (length < 3) return null;

  const lineEnd = source.indexOf('\n', p + length);
  const lineEndSafe = lineEnd === -1 ? source.length : lineEnd;
  // Per CommonMark a backtick fence's info string cannot contain another backtick
  // (so "```code```" on one line is an inline code span, not a fence).
  if (ch === '`' && source.slice(p + length, lineEndSafe).includes('`')) return null;
  if (lineEnd === -1) return null; // no room for a closing fence line
  return { char: ch, length, contentStart: lineEnd + 1 };
}

function findFenceClose(source: string, fence: FenceInfo): number {
  let lineStart = fence.contentStart;
  while (lineStart < source.length) {
    const newline = source.indexOf('\n', lineStart);
    const lineEnd = newline === -1 ? source.length : newline;
    const line = source.slice(lineStart, lineEnd);
    const match = /^ {0,3}(`{3,}|~{3,})[ \t]*\r?$/.exec(line);
    if (match && match[1].charAt(0) === fence.char && match[1].length >= fence.length) {
      // End of the closing fence line; a trailing newline stays outside the token.
      return lineEnd;
    }
    if (newline === -1) break;
    lineStart = newline + 1;
  }
  return -1;
}

function findInlineCodeClose(source: string, from: number, runLength: number): number {
  let p = from;
  while (p < source.length) {
    const ch = source.charAt(p);
    if (ch === '\n') return -1; // inline spans never cross a line break here
    if (ch === '`') {
      let run = 0;
      while (p + run < source.length && source.charAt(p + run) === '`') run += 1;
      if (run === runLength) return p;
      p += run;
      continue;
    }
    p += 1;
  }
  return -1;
}

/**
 * Replaces fenced code blocks (``` or ~~~) and inline code spans (`...`, ``...``)
 * with unique ASCII placeholders. Unmatched backticks are copied verbatim and
 * never break the scan.
 */
export function maskMarkdownCode(markdown: string): MaskedMarkdown {
  const source = typeof markdown === 'string' ? markdown : '';
  const tokens: MaskedCodeToken[] = [];
  let masked = '';

  const emit = (original: string): void => {
    const token = makeCodePlaceholder(tokens.length);
    tokens.push({ token, original });
    masked += token;
  };

  let i = 0;
  while (i < source.length) {
    const ch = source.charAt(i);
    const atLineStart = i === 0 || source.charAt(i - 1) === '\n';

    if (atLineStart && (ch === '`' || ch === '~')) {
      const fence = matchFenceOpen(source, i);
      if (fence) {
        const closeEnd = findFenceClose(source, fence);
        if (closeEnd > i) {
          emit(source.slice(i, closeEnd));
          i = closeEnd;
          continue;
        }
        // Unclosed fence: leave it as ordinary text and continue scanning normally.
      }
    }

    if (ch === '`') {
      let run = 1;
      while (i + run < source.length && source.charAt(i + run) === '`') run += 1;
      const close = findInlineCodeClose(source, i + run, run);
      if (close >= 0) {
        const end = close + run;
        emit(source.slice(i, end));
        i = end;
        continue;
      }
      masked += source.slice(i, i + run);
      i += run;
      continue;
    }

    masked += ch;
    i += 1;
  }

  return { masked, tokens };
}

/* -------------------------------------------------------------------------- */
/* Chunking                                                                   */
/* -------------------------------------------------------------------------- */

export interface PlaceholderRange {
  start: number;
  end: number;
}

const BLANK_LINE_REGEX = /\r?\n[ \t]*\r?\n/g;
const SENTENCE_BOUNDARY_REGEX = /[.!?।॥](?:["'”’)\]]?)[ \t]+/g;

/** Locations of every `ANXCODE<n>XNA` placeholder in `text`. */
export function findPlaceholderRanges(text: string): PlaceholderRange[] {
  const ranges: PlaceholderRange[] = [];
  const regex = new RegExp(CODE_PLACEHOLDER_REGEX.source, 'g');
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    ranges.push({ start: match.index, end: match.index + match[0].length });
  }
  return ranges;
}

/** End index (relative to `slice`) of the last match of `regex`, or -1. */
function lastMatchEnd(slice: string, regex: RegExp): number {
  const scanner = new RegExp(regex.source, regex.flags.includes('g') ? regex.flags : `${regex.flags}g`);
  let last = -1;
  let match: RegExpExecArray | null;
  while ((match = scanner.exec(slice)) !== null) {
    last = match.index + match[0].length;
    if (match[0].length === 0) scanner.lastIndex += 1;
  }
  return last;
}

/**
 * Makes `candidate` a legal cut position: cuts inside a placeholder are moved
 * to the placeholder start (or rejected when the placeholder starts the chunk).
 */
function adjustCut(candidate: number, chunkStart: number, ranges: readonly PlaceholderRange[]): number | null {
  if (candidate <= chunkStart) return null;
  for (const range of ranges) {
    if (range.start >= candidate) break;
    if (range.start < candidate && candidate < range.end) {
      return range.start > chunkStart ? range.start : null;
    }
  }
  return candidate;
}

/**
 * Splits `masked` into chunks of at most `maxChars` characters. Prefers cutting
 * after blank lines, then newlines, then sentence boundaries, then whitespace,
 * and only hard-cuts when none of those exist. Never splits inside a
 * placeholder; concatenating the returned chunks reproduces `masked` exactly.
 */
export function splitMarkdownForTranslation(masked: string, maxChars: number): string[] {
  const source = typeof masked === 'string' ? masked : '';
  const limit = Math.floor(Number(maxChars));
  if (!Number.isFinite(limit) || limit < 1) {
    throw new RangeError('maxChars must be a positive integer');
  }
  if (source.length === 0) return [];
  if (source.length <= limit) return [source];

  const ranges = findPlaceholderRanges(source);
  for (const range of ranges) {
    if (range.end - range.start > limit) {
      throw new RangeError(
        `A masked code placeholder is ${range.end - range.start} characters long, which exceeds the ${limit}-character translation limit.`,
      );
    }
  }

  const chunks: string[] = [];
  let pos = 0;
  while (pos < source.length) {
    if (source.length - pos <= limit) {
      chunks.push(source.slice(pos));
      break;
    }
    const hardLimit = pos + limit;
    const slice = source.slice(pos, hardLimit);
    let cut: number | null = null;

    // 1) Blank line (paragraph boundary).
    const blankEnd = lastMatchEnd(slice, BLANK_LINE_REGEX);
    if (blankEnd > 0) cut = adjustCut(pos + blankEnd, pos, ranges);

    // 2) Any newline.
    if (cut === null) {
      const newline = slice.lastIndexOf('\n');
      if (newline >= 0) cut = adjustCut(pos + newline + 1, pos, ranges);
    }

    // 3) Sentence boundary followed by whitespace.
    if (cut === null) {
      const sentenceEnd = lastMatchEnd(slice, SENTENCE_BOUNDARY_REGEX);
      if (sentenceEnd > 0) cut = adjustCut(pos + sentenceEnd, pos, ranges);
    }

    // 4) Last whitespace character.
    if (cut === null) {
      for (let i = slice.length - 1; i >= 0; i -= 1) {
        if (/\s/.test(slice.charAt(i))) {
          cut = adjustCut(pos + i + 1, pos, ranges);
          break;
        }
      }
    }

    // 5) Hard cut (moved before any placeholder that straddles the limit).
    if (cut === null) cut = adjustCut(hardLimit, pos, ranges);

    if (cut === null || cut <= pos || cut > hardLimit) {
      throw new RangeError(
        `Cannot split the masked markdown into chunks of at most ${limit} characters without breaking a code placeholder.`,
      );
    }

    chunks.push(source.slice(pos, cut));
    pos = cut;
  }

  return chunks;
}

/* -------------------------------------------------------------------------- */
/* Model selection                                                            */
/* -------------------------------------------------------------------------- */

/** The 11 languages handled by Mayura v1 (1000 chars, modern colloquial mode). */
export const MAYURA_LANGUAGE_CODES = [
  'en-IN',
  'hi-IN',
  'bn-IN',
  'gu-IN',
  'kn-IN',
  'ml-IN',
  'mr-IN',
  'or-IN',
  'pa-IN',
  'ta-IN',
  'te-IN',
] as const;

/** The other 12 extended codes that route to Sarvam Translate v1 (2000 chars, formal mode). */
export const SARVAM_TRANSLATE_EXTENDED_LANGUAGE_CODES = [
  'as-IN',
  'ur-IN',
  'ne-IN',
  'sa-IN',
  'kok-IN',
  'ks-IN',
  'sd-IN',
  'mai-IN',
  'mni-IN',
  'brx-IN',
  'sat-IN',
  'doi-IN',
] as const;

export type TranslateModelId = 'mayura:v1' | 'sarvam-translate:v1';
export type TranslateMode = 'modern-colloquial' | 'formal';

export interface ResolvedTranslateModel {
  model: TranslateModelId;
  maxChars: 1000 | 2000;
  mode: TranslateMode;
}

export const MAYURA_MAX_CHARS = 1000 as const;
export const SARVAM_TRANSLATE_MAX_CHARS = 2000 as const;

const MAYURA_LOWER_SET = new Set<string>(MAYURA_LANGUAGE_CODES.map((code) => code.toLowerCase()));

const MAYURA_MODEL: ResolvedTranslateModel = {
  model: 'mayura:v1',
  maxChars: MAYURA_MAX_CHARS,
  mode: 'modern-colloquial',
};

const EXTENDED_MODEL: ResolvedTranslateModel = {
  model: 'sarvam-translate:v1',
  maxChars: SARVAM_TRANSLATE_MAX_CHARS,
  mode: 'formal',
};

/**
 * Resolves the translation model for a target language.
 * - `auto` (default): the 11 Mayura languages → Mayura v1; everything else → Sarvam Translate v1.
 * - Explicit `mayura` or `sarvam-translate` overrides the language-based default.
 */
export function resolveTranslateModel(
  targetLanguageCode: string,
  preferredModel: TranslatorPreferredModel = 'auto',
): ResolvedTranslateModel {
  if (preferredModel === 'mayura') return { ...MAYURA_MODEL };
  if (preferredModel === 'sarvam-translate') return { ...EXTENDED_MODEL };
  const normalized = typeof targetLanguageCode === 'string' ? targetLanguageCode.trim().toLowerCase() : '';
  return MAYURA_LOWER_SET.has(normalized) ? { ...MAYURA_MODEL } : { ...EXTENDED_MODEL };
}
