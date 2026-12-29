/**
 * Sarvam Bulbul v4 Flash Text-to-Speech adapter (`POST /text-to-speech`).
 *
 * Converts study notes, chat replies, flashcards and podcast turns into
 * natural spoken Indian-language or English WAV audio with native
 * language-matched voices and code-switching support. Automatically chunks
 * long inputs under the REST limit (2,400 chars) and stitches WAV buffers so
 * playback is one continuous track.
 */

import { mapWithConcurrency } from '../text-helpers';
import {
  SarvamApiError,
  isRecord,
  resolveSarvamConfig,
  sarvamFetchJson,
  subscriptionHeaders,
  type ResolvedSarvamConfig,
  type SarvamConfig,
} from './config';

export const SARVAM_TTS_MODEL = 'bulbul:v4-flash';
export const SARVAM_TTS_PATH = '/text-to-speech';
export const SARVAM_TTS_MAX_CHARS = 2400;
export const SARVAM_TTS_MAX_CONCURRENCY = 3;
export const SARVAM_TTS_SAMPLE_RATE = 22050;
export const SARVAM_TTS_DEFAULT_SPEAKER = 'shubh_en_audiobook';
export const SARVAM_TTS_COHOST_SPEAKER = 'ritu_en_edtech';

export const BULBUL_V4_VOICES_BY_LANG: Record<
  string,
  { narration: string; tutor: string; learner: string }
> = {
  'en-IN': { narration: 'shubh_en_audiobook', tutor: 'shubh_en_narration', learner: 'ritu_en_edtech' },
  'hi-IN': { narration: 'roopa_hi_narration', tutor: 'aditya_hi_conversational', learner: 'ritu_hi_edtech' },
  'bn-IN': { narration: 'roopa_bn_conversational', tutor: 'arnab_bn_conversation', learner: 'roopa_bn_conversational' },
  'gu-IN': { narration: 'pooja_gu_conversational', tutor: 'bhavik_gu_conversation', learner: 'pooja_gu_conversational' },
  'kn-IN': { narration: 'chaitra_kn_narration', tutor: 'chetan_kn_conversation', learner: 'chaitra_kn_narration' },
  'ml-IN': { narration: 'anagha_ml_companion', tutor: 'midhun_ml_companion', learner: 'anagha_ml_companion' },
  'mr-IN': { narration: 'mrunal_mr_narration', tutor: 'soham_mr_narration', learner: 'mrunal_mr_narration' },
  'od-IN': { narration: 'debasish_or_narration', tutor: 'debasish_or_narration', learner: 'jyotirmayee_or_edtech' },
  'pa-IN': { narration: 'harpreet_pa_narration', tutor: 'anand_pa_conversation', learner: 'harpreet_pa_narration' },
  'ta-IN': { narration: 'meenakshi_ta_narration', tutor: 'gokul_ta_narration', learner: 'meenakshi_ta_narration' },
  'te-IN': { narration: 'kavitha_te_narration', tutor: 'tarun_te_narration', learner: 'kavitha_te_narration' },
};

export function resolveTtsSpeaker(
  languageCode?: string | null,
  role: 'narration' | 'tutor' | 'learner' = 'narration',
): string {
  const resolved = resolveTtsLanguageCode(languageCode);
  return BULBUL_V4_VOICES_BY_LANG[resolved]?.[role] ?? SARVAM_TTS_DEFAULT_SPEAKER;
}

export const BULBUL_V3_SPEAKERS = {
  male: 'shubh_en_audiobook',
  female: 'ritu_en_edtech',
  tutor: 'shubh_en_narration',
  learner: 'ritu_en_edtech',
} as const;

export interface SarvamTtsOptions {
  languageCode?: string;
  speaker?: string;
  pace?: number;
  sampleRate?: number;
}

export interface SarvamTtsResult {
  wavBytes: Uint8Array;
  blob: Blob;
  speaker: string;
  languageCode: string;
  chunkCount: number;
}

interface RawTtsResponse {
  request_id?: string;
  audios?: unknown;
}

/** Supported Bulbul BCP-47 language codes (falls back to `en-IN`). */
const SUPPORTED_TTS_LANGS = new Set([
  'bn-IN', 'en-IN', 'gu-IN', 'hi-IN', 'kn-IN', 'ml-IN',
  'mr-IN', 'od-IN', 'pa-IN', 'ta-IN', 'te-IN',
]);

export function resolveTtsLanguageCode(code?: string | null): string {
  const clean = (code ?? '').trim();
  if (SUPPORTED_TTS_LANGS.has(clean)) return clean;
  const base = clean.split('-')[0]?.toLowerCase() ?? '';
  for (const candidate of SUPPORTED_TTS_LANGS) {
    if (candidate.toLowerCase().startsWith(`${base}-`)) return candidate;
  }
  return 'en-IN';
}

/** Strips Markdown syntax so TTS reads clean natural prose instead of asterisks or hashes. */
export function prepareTextForSpeech(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]+\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^>\s*/gm, '')
    .replace(/^[-*+]\s+/gm, '')
    .replace(/^\d+\.\s+/gm, '')
    .replace(/[*_~]{1,3}/g, '')
    .replace(/\[\d{1,2}:\d{2}(?::\d{2})?\]/g, ' ')
    .replace(/\|/g, ', ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Splits text into chunks under `maxChars`, preferring sentence boundaries. */
export function splitTextForTts(text: string, maxChars = SARVAM_TTS_MAX_CHARS): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];

  const sentences = clean.match(/[^.!?\n।]+[.!?\n।]*/g) ?? [clean];
  const chunks: string[] = [];
  let current = '';

  for (const rawSentence of sentences) {
    const sentence = rawSentence.trim();
    if (!sentence) continue;
    if (sentence.length > maxChars) {
      if (current) {
        chunks.push(current);
        current = '';
      }
      for (let i = 0; i < sentence.length; i += maxChars) {
        chunks.push(sentence.slice(i, i + maxChars).trim());
      }
      continue;
    }
    const candidate = current ? `${current} ${sentence}` : sentence;
    if (candidate.length > maxChars) {
      chunks.push(current);
      current = sentence;
    } else {
      current = candidate;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

export function decodeBase64Bytes(base64: string): Uint8Array {
  const clean = base64.replace(/\s+/g, '');
  if (typeof atob === 'function') {
    const binary = atob(clean);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }
  return new Uint8Array(Buffer.from(clean, 'base64'));
}

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += String.fromCharCode(bytes[offset + i] ?? 0);
  }
  return out;
}

function findWavDataChunk(wav: Uint8Array): { dataOffset: number; dataSize: number } | null {
  if (wav.length < 44) return null;
  if (readAscii(wav, 0, 4) !== 'RIFF' || readAscii(wav, 8, 4) !== 'WAVE') return null;
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  let offset = 12;
  while (offset + 8 <= wav.length) {
    const id = readAscii(wav, offset, 4);
    const size = view.getUint32(offset + 4, true);
    if (id === 'data') {
      const clampedSize = Math.min(size, wav.length - (offset + 8));
      return { dataOffset: offset + 8, dataSize: Math.max(0, clampedSize) };
    }
    offset += 8 + size + (size % 2);
  }
  return null;
}

/**
 * Concatenates multiple PCM WAV buffers (same sample rate/format) into a
 * single valid RIFF/WAVE buffer. Optionally inserts a short silence gap.
 */
export function concatWavBuffers(
  buffers: readonly Uint8Array[],
  gapMs = 0,
  sampleRate = SARVAM_TTS_SAMPLE_RATE,
): Uint8Array {
  const valid = buffers.filter((b) => b.length > 0);
  if (valid.length === 0) return new Uint8Array(0);
  if (valid.length === 1) return valid[0]!;

  const first = valid[0]!;
  const firstChunk = findWavDataChunk(first);
  if (!firstChunk) {
    // Fallback: raw concatenation when headers are unexpected.
    const total = valid.reduce((sum, b) => sum + b.length, 0);
    const out = new Uint8Array(total);
    let pos = 0;
    for (const b of valid) {
      out.set(b, pos);
      pos += b.length;
    }
    return out;
  }

  // Extract PCM format metadata from first buffer header.
  const firstView = new DataView(first.buffer, first.byteOffset, first.byteLength);
  const blockAlign = first.length >= 34 ? firstView.getUint16(32, true) || 2 : 2;
  const gapBytes = gapMs > 0
    ? Math.floor(((sampleRate * gapMs) / 1000)) * blockAlign
    : 0;
  const silence = gapBytes > 0 ? new Uint8Array(gapBytes) : null;

  const pcmSegments: Uint8Array[] = [];
  for (let i = 0; i < valid.length; i += 1) {
    const chunk = findWavDataChunk(valid[i]!);
    if (!chunk) continue;
    if (silence && pcmSegments.length > 0) pcmSegments.push(silence);
    pcmSegments.push(valid[i]!.subarray(chunk.dataOffset, chunk.dataOffset + chunk.dataSize));
  }

  const totalDataSize = pcmSegments.reduce((sum, seg) => sum + seg.length, 0);
  const header = first.subarray(0, firstChunk.dataOffset);
  const out = new Uint8Array(header.length + totalDataSize);
  out.set(header, 0);

  const outView = new DataView(out.buffer, out.byteOffset, out.byteLength);
  outView.setUint32(4, 36 + totalDataSize, true);
  outView.setUint32(header.length - 4, totalDataSize, true);

  let pos = header.length;
  for (const seg of pcmSegments) {
    out.set(seg, pos);
    pos += seg.length;
  }
  return out;
}

export class SarvamTts {
  readonly model = SARVAM_TTS_MODEL;
  private readonly config: ResolvedSarvamConfig;

  constructor(config: SarvamConfig | ResolvedSarvamConfig) {
    this.config = 'fetchImpl' in config && 'baseUrl' in config && 'pollIntervalMs' in config
      ? (config as ResolvedSarvamConfig)
      : resolveSarvamConfig(config);
  }

  async synthesize(text: string, options: SarvamTtsOptions = {}): Promise<SarvamTtsResult> {
    const cleaned = prepareTextForSpeech(text);
    const chunks = splitTextForTts(cleaned, SARVAM_TTS_MAX_CHARS);
    if (chunks.length === 0) {
      throw new SarvamApiError('Nothing to read aloud — note text is empty.', {
        status: 0,
        retryable: false,
      });
    }

    const languageCode = resolveTtsLanguageCode(options.languageCode);
    const defaultSpeaker = resolveTtsSpeaker(languageCode, 'narration');
    const speaker = (options.speaker ?? defaultSpeaker).trim() || defaultSpeaker;
    const pace = typeof options.pace === 'number' && Number.isFinite(options.pace)
      ? Math.min(2, Math.max(0.5, options.pace))
      : 1.0;
    const sampleRate = options.sampleRate ?? SARVAM_TTS_SAMPLE_RATE;

    const audioGroups = await mapWithConcurrency(chunks, SARVAM_TTS_MAX_CONCURRENCY, async (chunk) => {
      const response = await sarvamFetchJson<RawTtsResponse>(
        this.config,
        SARVAM_TTS_PATH,
        {
          method: 'POST',
          headers: subscriptionHeaders(this.config.apiKey, { 'Content-Type': 'application/json' }),
          body: JSON.stringify({
            text: chunk,
            target_language_code: languageCode,
            model: SARVAM_TTS_MODEL,
            speaker,
            pace,
            speech_sample_rate: sampleRate,
          }),
        },
        'Sarvam Bulbul TTS',
      );

      if (!isRecord(response) || !Array.isArray(response.audios) || response.audios.length === 0) {
        throw new SarvamApiError('Sarvam Bulbul TTS: no audio returned in response', {
          status: 200,
          retryable: false,
        });
      }
      return response.audios.filter((b64): b64 is string => typeof b64 === 'string' && b64.trim().length > 0);
    });
    const wavParts: Uint8Array[] = [];
    for (const group of audioGroups) {
      for (const b64 of group) wavParts.push(decodeBase64Bytes(b64));
    }
    if (wavParts.length === 0) {
      throw new SarvamApiError('Sarvam Bulbul TTS: no audio returned in response', {
        status: 200,
        retryable: false,
      });
    }

    const wavBytes = concatWavBuffers(wavParts, 120, sampleRate);
    const blob = new Blob([wavBytes.buffer.slice(wavBytes.byteOffset, wavBytes.byteOffset + wavBytes.byteLength) as ArrayBuffer], {
      type: 'audio/wav',
    });

    return {
      wavBytes,
      blob,
      speaker,
      languageCode,
      chunkCount: chunks.length,
    };
  }
}

export function createSarvamTts(config: SarvamConfig): SarvamTts {
  return new SarvamTts(config);
}
