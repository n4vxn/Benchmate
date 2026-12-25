/**
 * MockTranscriber — deterministic, fully local placeholder transcription.
 *
 * Consumes every real audio chunk (timestamps, duration, id, seq, count) and
 * the supplied metadata/keyterms to emit one or two transcript segments per
 * chunk. Segments are guaranteed to sit inside their chunk's [startTime, endTime]
 * window. No audio bytes are read and no network call is made.
 */

import { formatTimestamp, hashString } from '../../shared/format';
import type { AudioChunkRecord } from '../../shared/types';
import type {
  TranscriberAdapter,
  TranscriberInput,
  TranscriptionResult,
  TranscriptSegment,
} from '../types';
import {
  cleanInline,
  FALLBACK_TERMS,
  FILLER_LINES,
  finiteNumber,
  pickOne,
  roundTo,
  SHORT_CHUNK_LINES,
  truncateAtWord,
} from './mock-fixtures';

export const MOCK_TRANSCRIBER_PROVIDER = 'mock-transcriber';

const MOCK_LANGUAGE_CODE = 'en-IN';
const SHORT_CHUNK_SECONDS = 0.8;
const MAX_SEGMENT_CHARS = 190;
const MAX_SEGMENT_TERMS = 12;

interface TemplateContext {
  t0: string;
  t1: string;
  title: string;
  channel: string;
  chunkSeq: number;
  chunkOrdinal: number;
  startLabel: string;
}

type Template = (ctx: TemplateContext) => string;

/**
 * Substantive speech lines. Kept generic so they read as plausible lecture filler.
 * The first four entries deliberately weave in the real metadata (title, channel,
 * chunk sequence, start timestamp); callers rotate through the list in order.
 */
const SUBSTANTIVE_TEMPLATES: readonly Template[] = [
  ({ t0, t1, title }) =>
    `${title} builds ${t0} from the ground up: start with the definition, then trace how ${t1} changes it.`,
  ({ t0, t1, channel }) =>
    `In ${channel}'s walkthrough, ${t0} works because the inputs are constrained before ${t1} is applied.`,
  ({ t0, t1, chunkSeq }) =>
    `We are on chunk ${chunkSeq}, and ${t0} finally clicks once ${t1} is written out in full.`,
  ({ t0, t1, startLabel }) =>
    `By the ${startLabel} mark, ${t0} is ready to be combined with ${t1} in a worked problem.`,
  ({ t0, t1 }) => `Let us unpack ${t0} step by step and see why it matters for ${t1}.`,
  ({ t0, t1 }) => `The key idea behind ${t0} is that every step stays reversible, so ${t1} follows naturally.`,
  ({ t0, channel }) =>
    `${channel} frames ${t0} around one practical question: when does the rule apply, and when does it break?`,
  ({ t0, t1 }) => `A common mistake with ${t0} is rushing the setup. Slow down and check ${t1} first.`,
  ({ t0, t1 }) => `Notice how ${t0} connects to ${t1}. That link is what makes the method reliable.`,
  ({ t0, t1 }) => `Here is a quick rule of thumb for ${t0}: write down what is given, then apply ${t1}.`,
  ({ t0, t1 }) => `Think of ${t0} as a tool you reach for whenever ${t1} shows up in a problem.`,
  ({ t0, t1 }) => `It is worth pausing on ${t0} here, because ${t1} keeps coming back in later sections.`,
];

/** Visual cues: every line trips the moment filter's shouldCaptureFrame rule. */
const VISUAL_CUE_TEMPLATES: readonly Template[] = [
  ({ t0, t1 }) => `On screen you can see a diagram of ${t0}. Notice how each arrow maps back to ${t1}.`,
  ({ t0, t1 }) => `Look at this slide: it breaks ${t0} into three steps and shows where ${t1} fits.`,
  ({ t0, t1 }) => `Here is the formula for ${t0}; notice how changing ${t1} shifts the result.`,
  ({ t0, t1 }) => `On screen, the code sample walks through ${t0} line by line, then applies ${t1}.`,
  ({ t0, t1 }) => `Look at this chart: ${t0} rises quickly before ${t1} levels off.`,
  ({ t0, t1 }) => `Here is the worked example for ${t0}; follow along as ${t1} changes at each step.`,
  ({ t0 }) => `Look at this diagram of ${t0}. The flow from input to output is the whole point.`,
  ({ t0, t1 }) => `On screen you can see a table comparing ${t0} and ${t1} side by side.`,
];

function sanitizeTerms(keyterms: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  if (!Array.isArray(keyterms)) return result;
  for (const raw of keyterms) {
    if (typeof raw !== 'string') continue;
    const term = cleanInline(raw).replace(/[.,;:!?]+$/g, '');
    if (!term) continue;
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(term);
    if (result.length >= MAX_SEGMENT_TERMS) break;
  }
  return result;
}

/** Guarantees at least two distinct noun phrases for the templates. */
function termPool(keyterms: readonly string[]): string[] {
  const cleaned = sanitizeTerms(keyterms);
  if (cleaned.length >= 2) return cleaned;
  if (cleaned.length === 1) return [cleaned[0], FALLBACK_TERMS[1]];
  return [FALLBACK_TERMS[0], FALLBACK_TERMS[1]];
}

function safeChunkStart(chunk: AudioChunkRecord): number {
  return Math.max(0, finiteNumber(chunk.startTime, 0));
}

function safeChunkEnd(chunk: AudioChunkRecord, start: number): number {
  return Math.max(start, finiteNumber(chunk.endTime, start));
}

function clampToWindow(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function padSegmentOrdinal(value: number): string {
  return String(value).padStart(4, '0');
}

/**
 * Pure, deterministic transcription used by MockTranscriber. Exported for tests.
 */
export function buildMockTranscript(input: TranscriberInput): TranscriptSegment[] {
  const chunks = Array.isArray(input.chunks) ? input.chunks.filter(Boolean) : [];
  if (chunks.length === 0) return [];

  const metadata = input.metadata ?? ({} as TranscriberInput['metadata']);
  const title = cleanInline(metadata.title).slice(0, 64) || 'this video';
  const channel = cleanInline(metadata.channel).slice(0, 48) || 'the channel';
  const pool = termPool(input.keyterms);
  const poolFingerprint = pool.length > 0 ? pool[0] : '';

  // Sort a copy by real playback position so segment ids and visual/filler
  // cadence are stable even if the caller's chunk list is out of order.
  const ordered = chunks
    .map((chunk, index) => ({ chunk, index, start: safeChunkStart(chunk) }))
    .sort((a, b) => a.start - b.start || a.index - b.index)
    .map((entry) => entry.chunk);

  const segments: TranscriptSegment[] = [];
  let substantiveCount = 0;
  let visualCount = 0;

  for (let orderedIndex = 0; orderedIndex < ordered.length; orderedIndex += 1) {
    const chunk = ordered[orderedIndex];
    const chunkOrdinal = orderedIndex + 1;
    const start = safeChunkStart(chunk);
    const end = safeChunkEnd(chunk, start);
    const duration = end - start;
    const chunkSeq = Number.isFinite(chunk.seq) ? Math.max(0, Math.floor(chunk.seq)) : chunkOrdinal;
    const chunkIdText = cleanInline(chunk.id) || `chunk_${chunkOrdinal}`;

    const isShortChunk = duration < SHORT_CHUNK_SECONDS;
    const countHash = hashString(`count|${chunkIdText}|${chunkSeq}|${chunkOrdinal}`);
    const segmentCount = !isShortChunk && countHash % 3 !== 0 ? 2 : 1;
    const startLabel = formatTimestamp(start);

    for (let k = 0; k < segmentCount; k += 1) {
      const globalIndex = segments.length;
      const localHash = hashString(
        `${chunkIdText}#${chunkSeq}#${k}#${start.toFixed(3)}#${poolFingerprint}`,
      );

      const isVisual = !isShortChunk && (globalIndex % 4 === 3 || localHash % 13 === 0);
      const isFiller = !isVisual && !isShortChunk && (globalIndex % 5 === 2 || localHash % 4 === 0);

      // Pick the two keyterms this segment talks about (pool always has >= 2 entries).
      const termOffset = localHash % pool.length;
      const t0Index = (chunkOrdinal + k * 2 + termOffset) % pool.length;
      const t0 = pool[t0Index];
      const t1 = pool[(t0Index + 1) % pool.length];

      let rawText: string;
      if (isShortChunk) {
        rawText = pickOne(SHORT_CHUNK_LINES, localHash, SHORT_CHUNK_LINES[0]);
      } else if (isFiller) {
        rawText = pickOne(FILLER_LINES, localHash >>> 2, FILLER_LINES[0]);
      } else {
        const ctx: TemplateContext = {
          t0,
          t1,
          title,
          channel,
          chunkSeq,
          chunkOrdinal,
          startLabel,
        };
        if (isVisual) {
          // Rotate through visual cues so repeated chunks never read identically.
          const template = VISUAL_CUE_TEMPLATES[(visualCount + chunkOrdinal) % VISUAL_CUE_TEMPLATES.length];
          visualCount += 1;
          rawText = template(ctx);
        } else {
          // Rotate in order so the first four substantive lines always surface the
          // real title, channel, chunk sequence and chunk start timestamp.
          const template = SUBSTANTIVE_TEMPLATES[substantiveCount % SUBSTANTIVE_TEMPLATES.length];
          substantiveCount += 1;
          rawText = template(ctx);
        }
      }

      const text = truncateAtWord(cleanInline(rawText), MAX_SEGMENT_CHARS) || 'Okay.';

      // Timestamps strictly inside this chunk's real [start, end] window.
      let segStart: number;
      let segEnd: number;
      if (segmentCount === 1) {
        segStart = roundTo(start + duration * 0.08, 3);
        segEnd = roundTo(start + duration * 0.94, 3);
      } else {
        const split = 0.44 + (localHash % 13) / 100; // 0.44 .. 0.56 of the chunk
        if (k === 0) {
          segStart = roundTo(start + duration * 0.06, 3);
          segEnd = roundTo(start + duration * (split - 0.01), 3);
        } else {
          segStart = roundTo(start + duration * (split + 0.01), 3);
          segEnd = roundTo(start + duration * 0.94, 3);
        }
      }
      segStart = clampToWindow(segStart, start, end);
      segEnd = clampToWindow(segEnd, segStart, end);

      const confidence = roundTo(0.72 + (localHash % 25) / 100, 2);

      segments.push({
        id: `seg_${padSegmentOrdinal(globalIndex + 1)}_${chunkIdText}_${k + 1}`,
        startTime: segStart,
        endTime: segEnd,
        text,
        confidence,
        chunkId: typeof chunk.id === 'string' && chunk.id.length > 0 ? chunk.id : null,
      });
    }
  }

  // Output must be sorted by startTime; ties keep generation order.
  return segments
    .map((segment, index) => ({ segment, index }))
    .sort((a, b) => a.segment.startTime - b.segment.startTime || a.index - b.index)
    .map((entry) => entry.segment);
}

export class MockTranscriber implements TranscriberAdapter {
  readonly provider: string = MOCK_TRANSCRIBER_PROVIDER;

  async transcribe(input: TranscriberInput): Promise<TranscriptionResult> {
    await Promise.resolve();
    return {
      segments: buildMockTranscript(input),
      provider: this.provider,
      languageCode: MOCK_LANGUAGE_CODE,
    };
  }
}

export function createMockTranscriber(): MockTranscriber {
  return new MockTranscriber();
}
