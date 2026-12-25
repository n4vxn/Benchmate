/**
 * SarvamTranscriber — real speech-to-text through Sarvam Saaras v4.
 *
 * Every audio chunk is validated locally first (strictly shorter than 29s of
 * video timeline, non-empty payload) so oversized or empty audio is never
 * uploaded. Chunks are sorted by playback position and transcribed one by one.
 */

import { clamp } from '../../shared/format';
import type { AudioChunkRecord } from '../../shared/types';
import type { TranscriberAdapter, TranscriberInput, TranscriptionResult, TranscriptSegment } from '../types';
import {
  isRecord,
  resolveSarvamConfig,
  sarvamFetchJson,
  SarvamApiError,
  subscriptionHeaders,
  type ResolvedSarvamConfig,
  type SarvamConfig,
} from './config';
import {
  ChunkDurationError,
  EmptyChunkError,
  STT_CHUNK_LIMIT_SECONDS,
  STT_KEYTERM_MAX_CHARS,
  STT_KEYTERM_MAX_COUNT,
} from './limits';
import { resolveSttLanguageCode, resolveTranscriptMode } from './session';

export const SARVAM_TRANSCRIBER_PROVIDER = 'sarvam-saaras-v4';
export const SARVAM_STT_MODEL = 'saaras:v4';
export const SARVAM_STT_PATH = '/speech-to-text';

// Convenience re-exports for callers that import this module directly.
export { SarvamApiError, type SarvamConfig } from './config';
export { STT_CHUNK_LIMIT_SECONDS, ChunkDurationError, EmptyChunkError } from './limits';

const WORD_GAP_BREAK_SECONDS = 0.8;
const DEFAULT_SEGMENT_CONFIDENCE = 0.9;
const SENTENCE_END_PATTERN = /[.!?।॥]["'”’)\]]*$/;

export interface SarvamSttResponse {
  request_id?: string;
  transcript?: string;
  language_code?: string;
  language_probability?: number;
  words?: unknown[];
  segments?: unknown[];
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function firstString(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value;
  }
  return null;
}

function firstFinite(...values: unknown[]): number | null {
  for (const value of values) {
    const num = finiteNumber(value);
    if (num !== null) return num;
  }
  return null;
}

/** Trims, drops empties and overly long terms, de-dupes case-insensitively and caps at 50. */
export function prepareSttKeyterms(keyterms: readonly unknown[] | null | undefined): string[] {
  if (!Array.isArray(keyterms)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of keyterms) {
    if (typeof raw !== 'string') continue;
    const term = raw.trim();
    if (!term || term.length > STT_KEYTERM_MAX_CHARS) continue;
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(term);
    if (result.length >= STT_KEYTERM_MAX_COUNT) break;
  }
  return result;
}

function joinWordTexts(parts: readonly string[]): string {
  let out = '';
  for (const raw of parts) {
    const part = raw.trim();
    if (!part) continue;
    if (!out) {
      out = part;
      continue;
    }
    const hadLeadingSpace = /^\s/.test(raw);
    const previousChar = out.charAt(out.length - 1);
    const firstChar = part.charAt(0);
    const glue =
      !hadLeadingSpace &&
      !/[\s([{\-–—/]/.test(previousChar) &&
      !/^[,.;:!?।॥)\]}]/.test(firstChar);
    out = glue ? `${out} ${part}` : `${out}${part}`;
  }
  return out.trim();
}

/**
 * Converts one Saaras response into transcript segments clamped to the chunk
 * window. Prefers `segments`, then groups `words`, then falls back to the
 * plain `transcript`. Exported for tests.
 */
export function buildSttSegments(
  chunk: AudioChunkRecord,
  response: SarvamSttResponse,
): TranscriptSegment[] {
  const rawStart = finiteNumber(chunk.startTime);
  const chunkStart = rawStart === null ? 0 : Math.max(0, rawStart);
  const rawEnd = finiteNumber(chunk.endTime);
  const chunkEnd = rawEnd === null ? chunkStart : Math.max(chunkStart, rawEnd);
  const duration = chunkEnd - chunkStart;
  const chunkId = typeof chunk.id === 'string' ? chunk.id : '';

  const langProbRaw = finiteNumber(response.language_probability);
  const defaultConfidence = langProbRaw === null ? DEFAULT_SEGMENT_CONFIDENCE : clamp(langProbRaw, 0, 1);

  const segments: TranscriptSegment[] = [];
  const push = (textRaw: unknown, startRaw: number | null, endRaw: number | null, confidenceRaw: number | null): void => {
    const text = typeof textRaw === 'string' ? textRaw.trim() : '';
    if (!text) return;
    const localStart = clamp(startRaw === null ? 0 : startRaw, 0, duration);
    const localEnd = clamp(Math.max(localStart, endRaw === null ? duration : endRaw), 0, duration);
    const confidence = confidenceRaw === null ? defaultConfidence : clamp(confidenceRaw, 0, 1);
    segments.push({
      id: `stt_${chunkId}_${segments.length}`,
      startTime: chunkStart + localStart,
      endTime: chunkStart + localEnd,
      text,
      confidence,
      chunkId: typeof chunk.id === 'string' && chunk.id.length > 0 ? chunk.id : null,
    });
  };

  // 1) Explicit segments.
  if (Array.isArray(response.segments)) {
    for (const item of response.segments) {
      if (!isRecord(item)) continue;
      push(
        firstString(item.text, item.transcript),
        firstFinite(item.start, item.start_time),
        firstFinite(item.end, item.end_time),
        firstFinite(item.confidence, item.probability),
      );
    }
    if (segments.length > 0) return segments;
  }

  // 2) Word-level timings grouped into sentence-ish segments.
  if (Array.isArray(response.words)) {
    const words: Array<{ text: string; start: number | null; end: number | null }> = [];
    for (const item of response.words) {
      if (!isRecord(item)) continue;
      const text = typeof item.text === 'string' ? item.text : typeof item.word === 'string' ? item.word : '';
      if (!text.trim()) continue;
      words.push({
        text,
        start: firstFinite(item.start, item.start_time),
        end: firstFinite(item.end, item.end_time),
      });
    }

    let group: Array<{ text: string; start: number | null; end: number | null }> = [];
    let groupStart: number | null = null;
    let previousEnd: number | null = null;

    const flush = (): void => {
      if (group.length === 0) return;
      const text = joinWordTexts(group.map((word) => word.text));
      if (text) {
        let lastEnd: number | null = null;
        for (let i = group.length - 1; i >= 0; i -= 1) {
          if (group[i].end !== null) {
            lastEnd = group[i].end;
            break;
          }
        }
        const start = groupStart ?? 0;
        push(text, start, lastEnd ?? start, null);
      }
      group = [];
      groupStart = null;
      previousEnd = null;
    };

    for (const word of words) {
      if (group.length > 0 && word.start !== null && previousEnd !== null) {
        if (word.start - previousEnd > WORD_GAP_BREAK_SECONDS) flush();
      }
      if (group.length === 0) groupStart = word.start;
      group.push(word);
      if (word.end !== null) previousEnd = word.end;
      else if (word.start !== null) previousEnd = word.start;
      if (SENTENCE_END_PATTERN.test(word.text.trim())) flush();
    }
    flush();
    if (segments.length > 0) return segments;
  }

  // 3) Plain transcript over the whole chunk window.
  if (typeof response.transcript === 'string' && response.transcript.trim()) {
    push(response.transcript, 0, duration, null);
  }

  return segments;
}

/**
 * Normalizes audio MIME types for Sarvam STT: strips `;codecs=...` parameters
 * (Chrome produces `audio/webm;codecs=opus`, which Sarvam rejects with HTTP 400).
 */
export function normalizeAudioMimeForSarvam(raw?: string | null): string {
  const base = (raw ?? '').split(';')[0]?.trim().toLowerCase() || '';
  if (base === 'audio/webm' || base === 'video/webm') return 'audio/webm';
  if (base === 'audio/ogg') return 'audio/ogg';
  if (base === 'audio/mp4' || base === 'audio/x-m4a') return 'audio/mp4';
  if (base === 'audio/wav' || base === 'audio/x-wav' || base === 'audio/wave') return 'audio/wav';
  if (base === 'audio/mpeg' || base === 'audio/mp3') return 'audio/mpeg';
  return base || 'audio/webm';
}

function filenameForAudioMime(mime: string): string {
  if (mime === 'audio/ogg') return 'chunk.ogg';
  if (mime === 'audio/mp4') return 'chunk.m4a';
  if (mime === 'audio/wav') return 'chunk.wav';
  if (mime === 'audio/mpeg') return 'chunk.mp3';
  return 'chunk.webm';
}

function appendAudioFile(form: FormData, chunk: AudioChunkRecord): void {
  const mime = normalizeAudioMimeForSarvam(chunk.mimeType || chunk.blob?.type);
  const filename = filenameForAudioMime(mime);
  if (typeof File !== 'undefined') {
    try {
      form.append('file', new File([chunk.blob], filename, { type: mime }));
      return;
    } catch {
      // Fall through to the filename argument form.
    }
  }
  form.append('file', chunk.blob, filename);
}

function chunkSortNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

export class SarvamTranscriber implements TranscriberAdapter {
  readonly provider: string = SARVAM_TRANSCRIBER_PROVIDER;
  private readonly config: ResolvedSarvamConfig;

  constructor(config: SarvamConfig) {
    this.config = resolveSarvamConfig(config);
  }

  async transcribe(input: TranscriberInput): Promise<TranscriptionResult> {
    const rawChunks = Array.isArray(input?.chunks) ? input.chunks.filter(Boolean) : [];
    const ordered = rawChunks
      .map((chunk, index) => ({ chunk, index }))
      .sort(
        (a, b) =>
          chunkSortNumber(a.chunk.startTime) - chunkSortNumber(b.chunk.startTime) ||
          chunkSortNumber(a.chunk.seq) - chunkSortNumber(b.chunk.seq) ||
          a.index - b.index,
      )
      .map((entry) => entry.chunk);

    // Validate every chunk BEFORE the first network call.
    for (const chunk of ordered) {
      const duration = Number(chunk.endTime) - Number(chunk.startTime);
      if (!Number.isFinite(duration) || duration >= STT_CHUNK_LIMIT_SECONDS) {
        throw new ChunkDurationError(duration, chunk.id);
      }
      const blobSize = chunk.blob && typeof chunk.blob.size === 'number' ? chunk.blob.size : 0;
      if (!Number.isFinite(blobSize) || blobSize <= 0) {
        throw new EmptyChunkError(chunk.id);
      }
    }

    const mode = resolveTranscriptMode(input.session);
    const languageCode = resolveSttLanguageCode(input.session);
    const keyterms = prepareSttKeyterms(input.keyterms);

    const segments: TranscriptSegment[] = [];
    let detectedLanguage = '';

    for (const chunk of ordered) {
      const form = new FormData();
      appendAudioFile(form, chunk);
      form.append('model', SARVAM_STT_MODEL);
      form.append('mode', mode);
      if (languageCode) form.append('language_code', languageCode);
      if (keyterms.length > 0) form.append('keyterms', JSON.stringify(keyterms));

      const response = await sarvamFetchJson<unknown>(
        this.config,
        SARVAM_STT_PATH,
        {
          method: 'POST',
          headers: subscriptionHeaders(this.config.apiKey),
          body: form,
        },
        `Sarvam STT (${chunk.id})`,
      );

      if (!isRecord(response)) {
        throw new SarvamApiError('Sarvam STT returned a malformed response', { status: 0, retryable: false });
      }

      const stt = response as SarvamSttResponse;
      if (!detectedLanguage && typeof stt.language_code === 'string' && stt.language_code.trim()) {
        detectedLanguage = stt.language_code.trim();
      }
      segments.push(...buildSttSegments(chunk, stt));
    }

    const sorted = segments
      .map((segment, index) => ({ segment, index }))
      .sort((a, b) => a.segment.startTime - b.segment.startTime || a.index - b.index)
      .map((entry) => entry.segment);

    return {
      segments: sorted,
      provider: this.provider,
      languageCode: detectedLanguage || 'unknown',
    };
  }
}

export function createSarvamTranscriber(config: SarvamConfig): SarvamTranscriber {
  return new SarvamTranscriber(config);
}
