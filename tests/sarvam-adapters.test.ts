import { describe, expect, it } from 'vitest';

import {
  buildPrismDecision,
  buildPrismRequestBody,
  buildSarvamNotePayload,
  buildSttSegments,
  buildVisionSummary,
  ChunkDurationError,
  classifyVisionKind,
  createAdapters,
  createAdaptersForSettings,
  createSarvamAdapters,
  createSarvamTranslator,
  dataUrlToBlob,
  EmptyChunkError,
  extractAssistantContent,
  extractDocAiText,
  extractJsonObject,
  extractPrismChoice,
  extractPrismProbability,
  maskMarkdownCode,
  MOCK_TRANSLATOR_PROVIDER,
  MockTranslator,
  parseSynthesizerReply,
  prepareSttKeyterms,
  SARVAM_ADAPTER_PROVIDERS,
  SARVAM_CHAT_PATH,
  SARVAM_DOC_AI_EXTRACT_PATH,
  SARVAM_DOC_AI_INSTRUCTIONS,
  SARVAM_DOC_AI_MODEL,
  SARVAM_NOTE_MODEL,
  SARVAM_PRISM_MODEL,
  SARVAM_PRISM_PATH,
  SARVAM_STT_MODEL,
  SARVAM_STT_PATH,
  SARVAM_SYSTEM_PROMPT,
  SARVAM_TRANSLATE_PATH,
  SarvamApiError,
  SarvamMomentFilter,
  SarvamNoteSynthesizer,
  SarvamTranscriber,
  SarvamTranslator,
  SarvamVision,
  STT_CHUNK_LIMIT_SECONDS,
  stripJsonCodeFence,
} from '../src/adapters';
import type {
  MomentDecision,
  NoteSynthesizerInput,
  TranscriptSegment,
  VisionResult,
} from '../src/adapters';
import type {
  AudioChunkRecord,
  FrameRecord,
  PlaylistRecord,
  SessionRecord,
  VideoMetadata,
} from '../src/shared/types';

/* -------------------------------------------------------------------------- */
/* Fixtures & fakes                                                           */
/* -------------------------------------------------------------------------- */

const BASE_URL = 'https://api.sarvam.ai';
const API_KEY = 'sk-test-key';

const METADATA: VideoMetadata = {
  videoId: 'dQw4w9WgXcQ',
  title: 'Derivatives Explained: Chain Rule & Limits',
  channel: 'Math Without Fear',
  url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
  duration: 900,
  playlistId: 'PL_calculus',
  playlistTitle: 'Calculus Foundations',
  playlistIndex: 2,
  description: 'A friendly introduction to derivatives with worked examples.',
  chapters: [{ time: 0, title: 'Introduction' }],
  source: 'watch',
};

const PLAYLIST: PlaylistRecord = {
  id: 'PL_calculus',
  title: 'Calculus Foundations',
  channel: 'Math Without Fear',
  videoIds: ['dQw4w9WgXcQ'],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z',
};

function makeSession(overrides: Partial<SessionRecord> = {}): SessionRecord {
  return {
    id: 'session_dQw4w9WgXcQ',
    videoId: METADATA.videoId,
    playlistId: 'PL_calculus',
    playlistIndex: 2,
    title: METADATA.title,
    channel: METADATA.channel,
    url: METADATA.url,
    duration: METADATA.duration,
    status: 'paused',
    watchedRanges: [[10, 42]],
    totalBufferedSeconds: 32,
    description: METADATA.description,
    chapters: METADATA.chapters,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:05:00.000Z',
    ...overrides,
  };
}

function makeChunk(
  overrides: Partial<AudioChunkRecord> & { id: string; startTime: number; endTime: number },
): AudioChunkRecord {
  return {
    sessionId: 'session_dQw4w9WgXcQ',
    runId: 'run_1',
    seq: 1,
    blob: new Blob([new Uint8Array(256)], { type: 'audio/webm' }),
    mimeType: 'audio/webm;codecs=opus',
    byteSize: 256,
    createdAt: '2026-01-01T00:01:00.000Z',
    ...overrides,
  };
}

function makeFrame(id: string, timestamp: number, overrides: Partial<FrameRecord> = {}): FrameRecord {
  return {
    id,
    sessionId: 'session_dQw4w9WgXcQ',
    timestamp,
    dataUrl: 'data:image/jpeg;base64,AAAA',
    mimeType: 'image/jpeg',
    width: 1280,
    height: 720,
    sizeBytes: 1024,
    triggerReason: 'moment_filter',
    createdAt: '2026-01-01T00:03:00.000Z',
    ...overrides,
  };
}

function makeSegment(id: string, text: string, startTime = 5, endTime = 8): TranscriptSegment {
  return { id, startTime, endTime, text, confidence: 0.9, chunkId: 'chunk_1' };
}

function makeDecision(overrides: Partial<MomentDecision> & { text: string }): MomentDecision {
  return {
    segmentId: 'seg_kept',
    startTime: 5,
    endTime: 9,
    keep: true,
    reason: 'substantive',
    importance: 0.8,
    shouldCaptureFrame: true,
    ...overrides,
  };
}

function makeVisionResult(overrides: Partial<VisionResult> & { frameId: string; timestamp: number }): VisionResult {
  return {
    kind: 'code',
    extractedText: 'function add(a, b) { return a + b; }',
    summary: 'A code sample.',
    confidence: 0.8,
    provider: 'sarvam-doc-ai',
    ...overrides,
  };
}

function baseSynthInput(overrides: Partial<NoteSynthesizerInput> = {}): NoteSynthesizerInput {
  const session = makeSession({
    noteLanguage: 'hi-IN',
    transcriptMode: 'translate',
    detectedLanguage: 'hi-IN',
    inputLanguageOverride: 'hi-IN',
  });
  return {
    metadata: METADATA,
    playlist: PLAYLIST,
    session,
    transcript: [
      { id: 'seg_1', startTime: 5, endTime: 8, text: 'The derivative measures how a function changes.', confidence: 0.92, chunkId: 'chunk_1' },
      { id: 'seg_2', startTime: 20, endTime: 24, text: 'Look at this slide: the chain rule in three steps.', confidence: 0.88, chunkId: 'chunk_2' },
    ],
    decisions: [],
    kept: [
      makeDecision({
        segmentId: 'seg_2',
        startTime: 20,
        endTime: 24,
        text: 'Look at this slide: the chain rule in three steps.',
      }),
    ],
    skippedCount: 2,
    visionResults: [makeVisionResult({ frameId: 'f1', timestamp: 21.5 })],
    frames: [makeFrame('f1', 21.5, { dataUrl: 'data:image/jpeg;base64,AAAA' })],
    chunkCount: 3,
    bufferedSeconds: 32,
    generatedAt: '2026-01-01T00:10:00.000Z',
    adapters: {
      transcriber: SARVAM_ADAPTER_PROVIDERS.transcriber,
      momentFilter: SARVAM_ADAPTER_PROVIDERS.momentFilter,
      vision: SARVAM_ADAPTER_PROVIDERS.vision,
      synthesizer: SARVAM_ADAPTER_PROVIDERS.synthesizer,
    },
    ...overrides,
  };
}

interface CapturedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
  rawBody: BodyInit | null | undefined;
}

function createFetch(handler: (req: CapturedRequest, index: number) => Response | Promise<Response>) {
  const calls: CapturedRequest[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const headers: Record<string, string> = {};
    const rawHeaders = init?.headers;
    if (rawHeaders instanceof Headers) {
      rawHeaders.forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });
    } else if (Array.isArray(rawHeaders)) {
      for (const [key, value] of rawHeaders) headers[key.toLowerCase()] = value;
    } else if (rawHeaders) {
      for (const [key, value] of Object.entries(rawHeaders)) headers[key.toLowerCase()] = value;
    }
    const rawBody = init?.body;
    let body: unknown = rawBody;
    if (typeof rawBody === 'string') {
      try {
        body = JSON.parse(rawBody);
      } catch {
        body = rawBody;
      }
    }
    const request: CapturedRequest = { url, method: init?.method ?? 'GET', headers, body, rawBody };
    const index = calls.length;
    calls.push(request);
    return handler(request, index);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/* -------------------------------------------------------------------------- */
/* 1) SarvamTranscriber (Saaras v4)                                           */
/* -------------------------------------------------------------------------- */

describe('SarvamTranscriber', () => {
  it('posts multipart audio to /speech-to-text with subscription key only, model and codemix mode (no language_code for auto)', async () => {
    const { fetchImpl, calls } = createFetch(() =>
      jsonResponse({
        request_id: 'req_stt_1',
        transcript: '  नमस्ते दुनिया  ',
        language_code: 'hi-IN',
        language_probability: 0.91,
      }),
    );
    const transcriber = new SarvamTranscriber({ apiKey: `  ${API_KEY}  `, fetchImpl });
    expect(transcriber.provider).toBe('sarvam-saaras-v4');

    const chunk = makeChunk({ id: 'chunk_auto', startTime: 10, endTime: 15 });
    const result = await transcriber.transcribe({
      chunks: [chunk],
      keyterms: [],
      metadata: METADATA,
      session: makeSession({ transcriptMode: 'codemix', inputLanguageOverride: 'auto' }),
    });

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${BASE_URL}/speech-to-text`);
    expect(calls[0].method).toBe('POST');
    expect(calls[0].headers['api-subscription-key']).toBe(API_KEY);
    // Content-Type must be left to fetch so the multipart boundary is correct.
    expect(calls[0].headers['content-type']).toBeUndefined();
    expect(calls[0].headers['authorization']).toBeUndefined();

    const form = calls[0].rawBody as FormData;
    expect(form).toBeInstanceOf(FormData);
    expect(form.get('model')).toBe('saaras:v4');
    expect(form.get('mode')).toBe('codemix');
    expect(form.get('language_code')).toBeNull();
    expect(form.get('keyterms')).toBeNull();

    const file = form.get('file') as File;
    expect(file.name).toBe('chunk.webm');
    expect(file.size).toBe(256);
    // Sarvam rejects `;codecs=opus`, so the adapter normalizes the MIME type.
    expect(file.type).toBe('audio/webm');

    expect(result).toEqual({
      provider: 'sarvam-saaras-v4',
      languageCode: 'hi-IN',
      segments: [
        {
          id: 'stt_chunk_auto_0',
          startTime: 10,
          endTime: 15,
          text: 'नमस्ते दुनिया',
          confidence: 0.91,
          chunkId: 'chunk_auto',
        },
      ],
    });
  });

  it('maps transcriptMode to mode and sends language_code only for explicit overrides', async () => {
    const { fetchImpl, calls } = createFetch(() => jsonResponse({ transcript: 'ok', language_code: 'hi-IN' }));
    const transcriber = new SarvamTranscriber({ apiKey: API_KEY, fetchImpl });

    const run = async (session: Partial<SessionRecord>) => {
      await transcriber.transcribe({
        chunks: [makeChunk({ id: 'c', startTime: 0, endTime: 4 })],
        keyterms: [],
        metadata: METADATA,
        session: makeSession(session),
      });
    };

    await run({ transcriptMode: 'translate', inputLanguageOverride: 'hi-IN' });
    let form = calls[0].rawBody as FormData;
    expect(form.get('mode')).toBe('translate');
    expect(form.get('language_code')).toBe('hi-IN');

    await run({ transcriptMode: 'translit', inputLanguageOverride: 'ta-IN' });
    form = calls[1].rawBody as FormData;
    expect(form.get('mode')).toBe('translit');
    expect(form.get('language_code')).toBe('ta-IN');

    await run({ transcriptMode: 'codemix', inputLanguageOverride: 'unknown' });
    form = calls[2].rawBody as FormData;
    expect(form.get('mode')).toBe('codemix');
    expect(form.get('language_code')).toBeNull();

    // Missing / unknown mode defaults to codemix; blank override is omitted.
    await run({ transcriptMode: undefined, inputLanguageOverride: '   ' });
    form = calls[3].rawBody as FormData;
    expect(form.get('mode')).toBe('codemix');
    expect(form.get('language_code')).toBeNull();

    await run({ transcriptMode: 'bogus' as unknown as SessionRecord['transcriptMode'], inputLanguageOverride: 'Auto' });
    form = calls[4].rawBody as FormData;
    expect(form.get('mode')).toBe('codemix');
    expect(form.get('language_code')).toBeNull();
  });

  it('cleans keyterms (trim, ≤64 chars, de-dupe, cap 50) and sends them as JSON', async () => {
    const { fetchImpl, calls } = createFetch(() => jsonResponse({ transcript: 'ok' }));
    const transcriber = new SarvamTranscriber({ apiKey: API_KEY, fetchImpl });
    const long = 'x'.repeat(65);
    const keyterms = ['  alpha  ', 'alpha', 'beta', long, 'gamma', 'BETA', ...Array.from({ length: 70 }, (_, i) => `topic ${i}`)];

    const prepared = prepareSttKeyterms(keyterms);
    expect(prepared).toHaveLength(50);
    expect(prepared.slice(0, 4)).toEqual(['alpha', 'beta', 'gamma', 'topic 0']);
    expect(prepared.every((term) => term.length <= 64 && term === term.trim())).toBe(true);
    expect(new Set(prepared.map((term) => term.toLowerCase())).size).toBe(prepared.length);

    await transcriber.transcribe({
      chunks: [makeChunk({ id: 'c', startTime: 0, endTime: 4 })],
      keyterms,
      metadata: METADATA,
      session: makeSession(),
    });
    const sent = JSON.parse(String((calls[0].rawBody as FormData).get('keyterms'))) as string[];
    expect(sent).toEqual(prepared);
    expect(sent.length).toBeLessThanOrEqual(50);
    expect(sent.every((term) => term.length <= 64)).toBe(true);
    expect(prepareSttKeyterms(['', '   ', null as unknown as string])).toEqual([]);
  });

  it('parses segment responses with chunk offsets and clamps timestamps to the chunk window (28.9s chunk allowed)', async () => {
    const { fetchImpl, calls } = createFetch(() =>
      jsonResponse({
        language_code: 'en-IN',
        language_probability: 0.7,
        segments: [
          { text: '  First part  ', start: 0.5, start_time: 0.5, end: 4, end_time: 4, confidence: 0.8 },
          { transcript: 'Second part', start_time: -3, end_time: 2.5 },
          { text: 'Too far', start: 25, end: 40 },
          { text: '   ', start: 1, end: 2 },
          { text: 'Missing times' },
        ],
      }),
    );
    const transcriber = new SarvamTranscriber({ apiKey: API_KEY, fetchImpl });
    const chunk = makeChunk({ id: 'chunk_long', startTime: 20, endTime: 48.9 });
    expect(chunk.endTime - chunk.startTime).toBeLessThan(STT_CHUNK_LIMIT_SECONDS);

    const result = await transcriber.transcribe({
      chunks: [chunk],
      keyterms: [],
      metadata: METADATA,
      session: makeSession(),
    });
    expect(calls).toHaveLength(1);
    // Output is chronological (ties keep original order) and every timestamp is clamped into the chunk.
    expect(result.segments).toEqual([
      { id: 'stt_chunk_long_1', startTime: 20, endTime: 22.5, text: 'Second part', confidence: 0.7, chunkId: 'chunk_long' },
      { id: 'stt_chunk_long_3', startTime: 20, endTime: 48.9, text: 'Missing times', confidence: 0.7, chunkId: 'chunk_long' },
      { id: 'stt_chunk_long_0', startTime: 20.5, endTime: 24, text: 'First part', confidence: 0.8, chunkId: 'chunk_long' },
      { id: 'stt_chunk_long_2', startTime: 45, endTime: 48.9, text: 'Too far', confidence: 0.7, chunkId: 'chunk_long' },
    ]);
    const starts = result.segments.map((segment) => segment.startTime);
    expect(starts).toEqual([...starts].sort((a, b) => a - b));
    for (const segment of result.segments) {
      expect(segment.startTime).toBeGreaterThanOrEqual(chunk.startTime);
      expect(segment.endTime).toBeLessThanOrEqual(chunk.endTime);
      expect(segment.endTime).toBeGreaterThanOrEqual(segment.startTime);
    }
  });

  it('groups word timings into segments on gaps > 0.8s or sentence punctuation', () => {
    const chunk = makeChunk({ id: 'chunk_words', startTime: 100, endTime: 110 });
    const response = {
      transcript: 'Hello world. Next part continues',
      language_code: 'en-IN',
      words: [
        { text: 'Hello', start: 0.2, end: 0.5 },
        { text: 'world.', start: 0.6, end: 1.0 },
        { text: 'Next', start: 2.0, end: 2.3 },
        { text: 'part', start: 2.4, end: 2.9 },
        { text: 'continues', start: 2.95, end: 3.4 },
      ],
    };
    const segments = buildSttSegments(chunk, response);
    expect(segments).toEqual([
      { id: 'stt_chunk_words_0', startTime: 100.2, endTime: 101.0, text: 'Hello world.', confidence: 0.9, chunkId: 'chunk_words' },
      { id: 'stt_chunk_words_1', startTime: 102.0, endTime: 103.4, text: 'Next part continues', confidence: 0.9, chunkId: 'chunk_words' },
    ]);

    const punctuationOnly = buildSttSegments(makeChunk({ id: 'w2', startTime: 0, endTime: 5 }), {
      words: [
        { text: 'One.', start: 0, end: 0.2 },
        { text: 'Two', start: 0.3, end: 0.5 },
        { text: 'three', start: 0.6, end: 0.9 },
      ],
    });
    expect(punctuationOnly.map((segment) => segment.text)).toEqual(['One.', 'Two three']);
    expect(punctuationOnly[0].startTime).toBe(0);
    expect(punctuationOnly[0].endTime).toBe(0.2);
  });

  it('falls back to words when segments are empty, and to a single transcript segment over the chunk window', () => {
    const chunk = makeChunk({ id: 'c_fallback', startTime: 50, endTime: 54 });
    const fromWords = buildSttSegments(chunk, {
      segments: [],
      language_probability: 0.66,
      words: [
        { word: 'Fallback', start_time: 0.1, end_time: 0.4 },
        { word: 'words', start_time: 0.5, end_time: 0.9 },
      ],
    });
    expect(fromWords).toHaveLength(1);
    expect(fromWords[0]).toMatchObject({ startTime: 50.1, endTime: 50.9, text: 'Fallback words', confidence: 0.66 });

    const transcriptOnly = buildSttSegments(chunk, { transcript: '  Single transcript line.  ' });
    expect(transcriptOnly).toEqual([
      {
        id: 'stt_c_fallback_0',
        startTime: 50,
        endTime: 54,
        text: 'Single transcript line.',
        confidence: 0.9,
        chunkId: 'c_fallback',
      },
    ]);

    // Empty transcript → no segments; zero-length chunks stay zero-length.
    expect(buildSttSegments(chunk, { transcript: '   ' })).toEqual([]);
    const zero = makeChunk({ id: 'c_zero', startTime: 12, endTime: 12 });
    expect(buildSttSegments(zero, { transcript: 'zero' })).toEqual([
      { id: 'stt_c_zero_0', startTime: 12, endTime: 12, text: 'zero', confidence: 0.9, chunkId: 'c_zero' },
    ]);
  });

  it('sorts chunks, concats segments across chunks, and reports unknown language when absent', async () => {
    const { fetchImpl, calls } = createFetch((req) => {
      const form = req.rawBody as FormData;
      const file = form.get('file') as File;
      const transcript = file.size === 100 ? 'from first' : 'from second';
      return jsonResponse({ transcript });
    });
    const transcriber = new SarvamTranscriber({ apiKey: API_KEY, fetchImpl });
    const first = makeChunk({ id: 'c_first', seq: 2, startTime: 30, endTime: 34, blob: new Blob([new Uint8Array(100)], { type: 'audio/webm' }) });
    const second = makeChunk({ id: 'c_second', seq: 1, startTime: 10, endTime: 14, blob: new Blob([new Uint8Array(200)], { type: 'audio/webm' }) });

    const result = await transcriber.transcribe({
      chunks: [first, second],
      keyterms: [],
      metadata: METADATA,
      session: makeSession(),
    });
    expect(calls).toHaveLength(2);
    expect(result.segments.map((segment) => segment.text)).toEqual(['from second', 'from first']);
    expect(result.segments.map((segment) => segment.id)).toEqual(['stt_c_second_0', 'stt_c_first_0']);
    expect(result.languageCode).toBe('unknown');
    expect(result.segments[0].startTime).toBe(10);
    expect(result.segments[1].endTime).toBe(34);
  });

  it('returns an empty result without network calls for no chunks', async () => {
    const { fetchImpl, calls } = createFetch(() => jsonResponse({}));
    const transcriber = new SarvamTranscriber({ apiKey: API_KEY, fetchImpl });
    const result = await transcriber.transcribe({ chunks: [], keyterms: [], metadata: METADATA, session: makeSession() });
    expect(result).toEqual({ segments: [], provider: 'sarvam-saaras-v4', languageCode: 'unknown' });
    expect(calls).toHaveLength(0);
  });

  it('rejects chunks of 29s or longer (or non-finite duration) with ChunkDurationError before any fetch', async () => {
    const { fetchImpl, calls } = createFetch(() => jsonResponse({ transcript: 'never' }));
    const transcriber = new SarvamTranscriber({ apiKey: API_KEY, fetchImpl });

    for (const [start, end] of [
      [0, 29],
      [10, 40],
      [5, Number.NaN],
      [5, Number.POSITIVE_INFINITY],
    ] as const) {
      const bad = makeChunk({ id: 'c_bad', startTime: start, endTime: end });
      const error = await transcriber
        .transcribe({ chunks: [bad], keyterms: [], metadata: METADATA, session: makeSession() })
        .catch((err: unknown) => err);
      expect(error).toBeInstanceOf(ChunkDurationError);
      expect(error).toMatchObject({ code: 'CHUNK_TOO_LONG', durationSeconds: end - start });
      expect((error as Error).message).toContain('29');
    }
    expect(calls).toHaveLength(0);

    // Even if the oversized chunk is last, nothing is uploaded.
    const good = makeChunk({ id: 'c_good', startTime: 0, endTime: 10 });
    const oversized = makeChunk({ id: 'c_big', seq: 2, startTime: 10, endTime: 40 });
    await expect(
      transcriber.transcribe({ chunks: [good, oversized], keyterms: [], metadata: METADATA, session: makeSession() }),
    ).rejects.toBeInstanceOf(ChunkDurationError);
    expect(calls).toHaveLength(0);
  });

  it('rejects empty audio chunks before any fetch', async () => {
    const { fetchImpl, calls } = createFetch(() => jsonResponse({ transcript: 'never' }));
    const transcriber = new SarvamTranscriber({ apiKey: API_KEY, fetchImpl });
    const empty = makeChunk({ id: 'c_empty', startTime: 0, endTime: 5, blob: new Blob([], { type: 'audio/webm' }) });
    await expect(
      transcriber.transcribe({ chunks: [empty], keyterms: [], metadata: METADATA, session: makeSession() }),
    ).rejects.toBeInstanceOf(EmptyChunkError);
    expect(calls).toHaveLength(0);
  });

  it('throws typed SarvamApiError with retryability for HTTP and network failures', async () => {
    const run = async (fetchImpl: typeof fetch) => {
      const transcriber = new SarvamTranscriber({ apiKey: API_KEY, fetchImpl });
      return transcriber
        .transcribe({
          chunks: [makeChunk({ id: 'c', startTime: 0, endTime: 5 })],
          keyterms: [],
          metadata: METADATA,
          session: makeSession(),
        })
        .catch((err: unknown) => err);
    };

    const limited = await run((async () => new Response('{"detail":"rate limited"}', { status: 429 })) as typeof fetch);
    expect(limited).toBeInstanceOf(SarvamApiError);
    expect(limited).toMatchObject({ status: 429, retryable: true });
    expect((limited as SarvamApiError).body).toContain('rate limited');

    const badRequest = await run((async () => new Response('bad audio', { status: 400 })) as typeof fetch);
    expect(badRequest).toMatchObject({ status: 400, retryable: false });

    const serverError = await run((async () => new Response('oops', { status: 503 })) as typeof fetch);
    expect(serverError).toMatchObject({ status: 503, retryable: true });

    const offline = await run((async () => {
      throw new TypeError('network down');
    }) as typeof fetch);
    expect(offline).toBeInstanceOf(SarvamApiError);
    expect(offline).toMatchObject({ status: 0, retryable: true });
  });

  it('requires a non-empty API key and strips trailing slashes from baseUrl', async () => {
    expect(() => new SarvamTranscriber({ apiKey: '   ' })).toThrow(/API key/i);
    const { fetchImpl, calls } = createFetch(() => jsonResponse({ transcript: 'ok' }));
    const transcriber = new SarvamTranscriber({ apiKey: API_KEY, baseUrl: 'https://sarvam.example.test///', fetchImpl });
    await transcriber.transcribe({
      chunks: [makeChunk({ id: 'c', startTime: 0, endTime: 5 })],
      keyterms: [],
      metadata: METADATA,
      session: makeSession(),
    });
    expect(calls[0].url).toBe('https://sarvam.example.test/speech-to-text');
  });
});

/* -------------------------------------------------------------------------- */
/* 2) SarvamMomentFilter (Prism)                                              */
/* -------------------------------------------------------------------------- */

function prismResponse(filler: number, frame: number, choice?: string) {
  return {
    answers: {
      is_filler_or_ad: { type: 'noul', noul: filler },
      should_capture_frame: { type: 'noul', noul: frame },
      segment_type: choice === undefined ? { type: 'choice' } : { type: 'choice', choice },
    },
  };
}

describe('SarvamMomentFilter', () => {
  it('sends the exact Prism request body/headers/URL for one segment', async () => {
    const { fetchImpl, calls } = createFetch(() =>
      jsonResponse(prismResponse(0.2, 0.8, 'concept')),
    );
    const filter = new SarvamMomentFilter({ apiKey: API_KEY, fetchImpl });
    expect(filter.provider).toBe('sarvam-prism');

    const segment = makeSegment('seg_1', 'The derivative is the limit of the difference quotient.', 12, 16.5);
    const result = await filter.filter({ segments: [segment], metadata: METADATA });

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${BASE_URL}/v2/systemone`);
    expect(calls[0].method).toBe('POST');
    expect(calls[0].headers['api-subscription-key']).toBe(API_KEY);
    expect(calls[0].headers['content-type']).toBe('application/json');
    expect(calls[0].headers['authorization']).toBeUndefined();
    expect(calls[0].body).toEqual({
      model: 'sarvam-prism',
      state: 'The derivative is the limit of the difference quotient.',
      questions: {
        is_filler_or_ad: {
          type: 'noul',
          instructions: 'Is this segment primarily an ad, sponsor read, greeting, or off-topic filler?',
        },
        should_capture_frame: {
          type: 'noul',
          instructions: 'Does the speaker appear to be referencing a slide, code block, diagram, or formula on screen?',
        },
        segment_type: {
          type: 'choice',
          instructions: 'Classify the instructional value of this segment.',
          criteria: {
            concept: 'Core concept, definition, or explanation',
            example: 'Code walkthrough, demo, or worked example',
            filler: 'Chatter, transition, sponsor, or recap',
          },
        },
      },
    });
    expect(buildPrismRequestBody('x').model).toBe(SARVAM_PRISM_MODEL);

    expect(result.provider).toBe('sarvam-prism');
    expect(result.decisions).toEqual([
      {
        segmentId: 'seg_1',
        startTime: 12,
        endTime: 16.5,
        text: segment.text,
        keep: true,
        reason: 'Prism: core concept',
        importance: 0.8,
        shouldCaptureFrame: true,
      },
    ]);
    expect(result.kept).toEqual(result.decisions);
    expect(result.skipped).toEqual([]);
  });

  it('applies keep / importance / frame / reason rules from Prism probabilities', () => {
    const concept = makeSegment('s_concept', 'On screen you can see the chain rule.');
    const example = makeSegment('s_example', 'Let us work through this code sample.');
    const lowFrame = makeSegment('s_lowframe', 'A plain explanation of limits.');

    const keepConcept = buildPrismDecision(concept, prismResponse(0.2, 0.8, 'concept'));
    expect(keepConcept).toMatchObject({ keep: true, importance: 0.8, shouldCaptureFrame: true, reason: 'Prism: core concept' });

    const keepExample = buildPrismDecision(example, prismResponse(0.1, 0.5, 'example'));
    expect(keepExample.keep).toBe(true);
    expect(keepExample.importance).toBeCloseTo(0.9, 6);
    expect(keepExample.shouldCaptureFrame).toBe(true); // frameProb exactly 0.5 counts as capture
    expect(keepExample.reason).toBe('Prism: example/demo');

    const keepNoFrame = buildPrismDecision(lowFrame, prismResponse(0.4, 0.49, 'concept'));
    expect(keepNoFrame).toMatchObject({ keep: true, shouldCaptureFrame: false });
    expect(keepNoFrame.importance).toBeCloseTo(0.6, 6);

    const unknownChoice = buildPrismDecision(lowFrame, prismResponse(0.3, 0.9, 'other'));
    expect(unknownChoice).toMatchObject({ keep: true, shouldCaptureFrame: true, reason: 'Prism: instructional segment' });

    // fillerProb exactly 0.5 → not kept (strictly < 0.5 keeps).
    const boundary = buildPrismDecision(makeSegment('s_boundary', 'Neutral text.'), prismResponse(0.5, 1, 'concept'));
    expect(boundary.keep).toBe(false);
    expect(boundary.importance).toBe(0.5);
    expect(boundary.shouldCaptureFrame).toBe(false);
    expect(boundary.reason).toBe('Prism classified as low-value filler');

    // Filler cue in text or choice 'filler' → specific reason.
    const fillerCue = buildPrismDecision(makeSegment('s_um', 'Um, so where was I again?'), prismResponse(0.9, 0.9, 'concept'));
    expect(fillerCue).toMatchObject({ keep: false, shouldCaptureFrame: false, reason: 'classified as filler/ad by Sarvam Prism' });
    expect(fillerCue.importance).toBeCloseTo(0.1, 6);

    const fillerChoice = buildPrismDecision(makeSegment('s_ad', 'This video is sponsored by Acme.'), prismResponse(0.99, 0.2, 'filler'));
    expect(fillerChoice.reason).toBe('classified as filler/ad by Sarvam Prism');
    expect(fillerChoice.importance).toBeCloseTo(0.1, 6);

    const highFillerChoice = buildPrismDecision(makeSegment('s_ad2', 'Buy Acme today.'), prismResponse(0.75, 0.0, 'example'));
    expect(highFillerChoice.reason).toBe('Prism classified as low-value filler');
    expect(highFillerChoice.importance).toBeCloseTo(0.25, 6);
  });

  it('parses noul/probability/score/value number fields and choice label variants robustly', () => {
    expect(extractPrismProbability({ noul: 0.3 })).toBe(0.3);
    expect(extractPrismProbability({ probability: 1.4 })).toBe(1);
    expect(extractPrismProbability({ score: -2 })).toBe(0);
    expect(extractPrismProbability({ value: 0.65 })).toBe(0.65);
    expect(extractPrismProbability({})).toBe(0.5);
    expect(extractPrismProbability(undefined)).toBe(0.5);
    expect(extractPrismProbability('0.2')).toBe(0.5);
    expect(extractPrismProbability(0.42)).toBe(0.42);

    expect(extractPrismChoice({ type: 'choice', choice: 'Example' })).toBe('example');
    expect(extractPrismChoice({ selected: 'filler' })).toBe('filler');
    expect(extractPrismChoice({ label: 'Core Concept' })).toBe('concept');
    expect(extractPrismChoice({ value: 'worked example' })).toBe('example');
    expect(extractPrismChoice({ value: { concept: 0.7, example: 0.3 } })).toBe('concept');
    expect(extractPrismChoice({ type: 'choice' })).toBeNull();
    expect(extractPrismChoice('filler')).toBe('filler');
    expect(extractPrismChoice(null)).toBeNull();
  });

  it('classifies segments sequentially and tolerates alternative answer field names', async () => {
    const { fetchImpl, calls } = createFetch((_req, index) => {
      if (index === 0) {
        return jsonResponse({
          answers: {
            is_filler_or_ad: { type: 'noul', probability: 0.1 },
            should_capture_frame: { type: 'noul', score: 0.6 },
            segment_type: { type: 'choice', selected: 'concept' },
          },
        });
      }
      return jsonResponse({
        answers: {
          is_filler_or_ad: { type: 'noul', value: 0.8 },
          should_capture_frame: { type: 'noul', value: 1 },
          segment_type: { type: 'choice', label: 'filler' },
        },
      });
    });
    const filter = new SarvamMomentFilter({ apiKey: API_KEY, fetchImpl });
    const segments = [makeSegment('a', 'First explanation.', 0, 4), makeSegment('b', 'Anyway, moving on.', 4, 6)];
    const result = await filter.filter({ segments, metadata: METADATA });

    expect(calls).toHaveLength(2);
    expect((calls[0].body as { state: string }).state).toBe('First explanation.');
    expect((calls[1].body as { state: string }).state).toBe('Anyway, moving on.');
    expect(result.decisions.map((d) => d.segmentId)).toEqual(['a', 'b']);
    expect(result.kept.map((d) => d.segmentId)).toEqual(['a']);
    expect(result.skipped.map((d) => d.segmentId)).toEqual(['b']);
    expect(result.decisions[0]).toMatchObject({ keep: true, shouldCaptureFrame: true, reason: 'Prism: core concept' });
    expect(result.decisions[1]).toMatchObject({ keep: false, shouldCaptureFrame: false, reason: 'classified as filler/ad by Sarvam Prism' });
  });

  it('throws SarvamApiError after retrying a failing segment instead of falling back to mocks', async () => {
    const { fetchImpl, calls } = createFetch((_req, index) => {
      if (index === 0) return jsonResponse(prismResponse(0.2, 0.9, 'concept'));
      return new Response('server exploded', { status: 500 });
    });
    const filter = new SarvamMomentFilter({ apiKey: API_KEY, fetchImpl, retryBaseDelayMs: 0 });
    const segments = [
      makeSegment('s0', 'The derivative measures instantaneous rate of change.', 0, 4),
      makeSegment('s1', 'Um, let me think about that for a second before moving on.', 4, 8),
    ];

    const error = await filter.filter({ segments, metadata: METADATA }).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(SarvamApiError);
    expect(error).toMatchObject({ status: 500, retryable: true });
    // s0 succeeds once; s1 fails once and is retried twice.
    expect(calls).toHaveLength(4);
  });

  it('throws SarvamApiError on 401/403 without retrying', async () => {
    for (const status of [401, 403]) {
      const { fetchImpl, calls } = createFetch(() => new Response('forbidden', { status }));
      const filter = new SarvamMomentFilter({ apiKey: API_KEY, fetchImpl });
      const segments = [
        makeSegment('s0', 'First substantive explanation of the derivative.', 0, 4),
        makeSegment('s1', 'Second substantive explanation of limits.', 4, 8),
        makeSegment('s2', 'Um, okay, so yeah.', 8, 9),
      ];
      const error = await filter.filter({ segments, metadata: METADATA }).catch((err: unknown) => err);
      expect(error).toBeInstanceOf(SarvamApiError);
      expect(error).toMatchObject({ status, retryable: false });
      // All three segments are dispatched once; auth failures are not retried.
      expect(calls).toHaveLength(3);
    }
  });

  it('throws when 401 happens after a successful first call without falling back', async () => {
    const { fetchImpl, calls } = createFetch((_req, index) => {
      if (index === 0) return jsonResponse(prismResponse(0.2, 0.9, 'concept'));
      return new Response('unauthorized', { status: 401 });
    });
    const filter = new SarvamMomentFilter({ apiKey: API_KEY, fetchImpl });
    const segments = [
      makeSegment('s0', 'First substantive explanation of the derivative.', 0, 4),
      makeSegment('s1', 'Second substantive explanation of limits.', 4, 8),
      makeSegment('s2', 'Third substantive explanation of integrals.', 8, 12),
    ];
    const error = await filter.filter({ segments, metadata: METADATA }).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(SarvamApiError);
    expect(error).toMatchObject({ status: 401, retryable: false });
    expect(calls).toHaveLength(3);
  });

  it('returns empty results without any fetch for no segments', async () => {
    const { fetchImpl, calls } = createFetch(() => jsonResponse({}));
    const filter = new SarvamMomentFilter({ apiKey: API_KEY, fetchImpl });
    expect(await filter.filter({ segments: [], metadata: METADATA })).toEqual({
      decisions: [],
      kept: [],
      skipped: [],
      provider: 'sarvam-prism',
    });
    expect(calls).toHaveLength(0);
    expect(() => new SarvamMomentFilter({ apiKey: '' })).toThrow(/API key/i);
  });
});

/* -------------------------------------------------------------------------- */
/* 3) SarvamVision (Doc AI)                                                   */
/* -------------------------------------------------------------------------- */

describe('SarvamVision', () => {
  function docAiFetch(options: {
    jobId?: string | ((index: number) => string | null);
    statuses?: string[];
    results?: (jobIndex: number) => unknown;
    rawResults?: string;
    failSubmitAt?: number[];
  }) {
    let submissions = 0;
    let statusCall = 0;
    const statusSequence = options.statuses ?? ['pending', 'completed'];
    const statusByJob = new Map<string, number>();
    return createFetch((req) => {
      if (req.method === 'POST' && req.url.endsWith(SARVAM_DOC_AI_EXTRACT_PATH)) {
        const submitIndex = submissions;
        submissions += 1;
        if (options.failSubmitAt?.includes(submitIndex)) return new Response('boom', { status: 500 });
        const jobId = typeof options.jobId === 'function' ? options.jobId(submitIndex) : options.jobId ?? `job_${submitIndex + 1}`;
        return jsonResponse(jobId === null ? { status: 'error' } : { job_id: jobId });
      }
      const statusMatch = /\/doc-ai\/v1\/job\/([^/]+)\/status$/.exec(req.url);
      if (req.method === 'GET' && statusMatch) {
        const jobId = decodeURIComponent(statusMatch[1]);
        const jobStatusIndex = statusByJob.get(jobId) ?? 0;
        statusByJob.set(jobId, jobStatusIndex + 1);
        const status = statusSequence[Math.min(jobStatusIndex, statusSequence.length - 1)];
        return jsonResponse({ job_id: jobId, status });
      }
      const resultsMatch = /\/doc-ai\/v1\/job\/([^/]+)\/results$/.exec(req.url);
      if (req.method === 'GET' && resultsMatch) {
        if (options.rawResults !== undefined) return new Response(options.rawResults, { status: 200 });
        const jobNumber = Number(/(\d+)$/.exec(decodeURIComponent(resultsMatch[1]))?.[1] ?? '1');
        return jsonResponse(options.results ? options.results(jobNumber - 1) : { pages: [{ text: 'Plain result' }] });
      }
      statusCall += 1;
      return jsonResponse({ unexpected: true, statusCall }, 404);
    });
  }

  it('submits an extraction job, polls pending→completed, fetches results and builds a code VisionResult', async () => {
    const { fetchImpl, calls } = docAiFetch({
      statuses: ['pending', 'pending', 'completed'],
      results: () => ({ pages: [{ page_number: 1, text: 'function add(a, b) {\n  return a + b;\n}' }] }),
    });
    const vision = new SarvamVision({ apiKey: API_KEY, fetchImpl, pollIntervalMs: 1, pollTimeoutMs: 500 });
    expect(vision.provider).toBe('sarvam-doc-ai');

    const frame = makeFrame('frame_1', 42.5, { mimeType: 'image/png', dataUrl: 'data:image/png;base64,AAAA' });
    const results = await vision.analyzeFrames({ frames: [frame], metadata: METADATA });

    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      `POST ${BASE_URL}/doc-ai/v1/job/extract`,
      `GET ${BASE_URL}/doc-ai/v1/job/job_1/status`,
      `GET ${BASE_URL}/doc-ai/v1/job/job_1/status`,
      `GET ${BASE_URL}/doc-ai/v1/job/job_1/status`,
      `GET ${BASE_URL}/doc-ai/v1/job/job_1/results`,
    ]);
    for (const call of calls) {
      expect(call.headers['api-subscription-key']).toBe(API_KEY);
      expect(call.headers['content-type']).toBeUndefined();
      expect(call.headers['authorization']).toBeUndefined();
    }

    const form = calls[0].rawBody as FormData;
    expect(form).toBeInstanceOf(FormData);
    expect(form.get('model')).toBe(SARVAM_DOC_AI_MODEL);
    expect(form.get('model')).toBe('sarvam-vision-v1');
    expect(form.get('output_format')).toBe('json');
    expect(form.get('mode')).toBe('basic');
    expect(form.get('instructions')).toBe(SARVAM_DOC_AI_INSTRUCTIONS);
    expect(form.get('instructions')).toBe('Extract visible code blocks, slide headings, bullet points, and math formulas verbatim.');
    const file = form.get('file') as File;
    expect(file.name).toBe('frame.png');
    expect(file.type).toBe('image/png');
    expect(file.size).toBe(3);

    expect(results).toEqual([
      {
        frameId: 'frame_1',
        timestamp: 42.5,
        kind: 'code',
        extractedText: 'function add(a, b) {\n  return a + b;\n}',
        summary: 'function add(a, b) { return a + b; }',
        confidence: 0.8,
        provider: 'sarvam-doc-ai',
      },
    ]);
  });

  it('names uploaded files by mime (png/svg/jpg) and decodes data URLs', async () => {
    const { fetchImpl, calls } = docAiFetch({ statuses: ['completed'], results: () => ({ text: 'Plain slide text' }) });
    const vision = new SarvamVision({ apiKey: API_KEY, fetchImpl, pollIntervalMs: 1, pollTimeoutMs: 200 });
    const frames = [
      makeFrame('f_png', 1, { mimeType: 'image/png', dataUrl: 'data:image/png;base64,AAAA' }),
      makeFrame('f_svg', 2, { mimeType: 'image/svg+xml', dataUrl: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' }),
      makeFrame('f_jpg', 3, { mimeType: 'image/jpeg', dataUrl: 'data:image/jpeg;base64,AAAA' }),
    ];
    const results = await vision.analyzeFrames({ frames, metadata: METADATA });
    expect(results.map((result) => result.provider)).toEqual(['sarvam-doc-ai', 'sarvam-doc-ai', 'sarvam-doc-ai']);

    const submissions = calls.filter((call) => call.method === 'POST');
    expect(submissions).toHaveLength(3);
    expect(submissions.map((call) => (call.rawBody as FormData).get('file') instanceof File && ((call.rawBody as FormData).get('file') as File).name)).toEqual([
      'frame.png',
      'frame.svg',
      'frame.jpg',
    ]);
    expect(((submissions[1].rawBody as FormData).get('file') as File).type).toBe('image/svg+xml');

    // Manual decoder: empty/malformed input yields an empty Blob, percent-encoded payloads decode.
    expect(dataUrlToBlob('', 'image/png').size).toBe(0);
    expect(dataUrlToBlob('not-a-data-url', 'image/png').type).toBe('image/png');
    expect(dataUrlToBlob('data:image/png;base64,AAAA').size).toBe(3);
    expect(dataUrlToBlob('data:text/plain,hello%20world').type).toBe('text/plain');
  });

  it('uses 0.55 confidence for partially_completed jobs and accepts raw-text results', async () => {
    const { fetchImpl } = docAiFetch({
      statuses: ['partially_completed'],
      rawResults: 'Slide title\n- first bullet point\n- second bullet point',
    });
    const vision = new SarvamVision({ apiKey: API_KEY, fetchImpl, pollIntervalMs: 1, pollTimeoutMs: 200 });
    const [result] = await vision.analyzeFrames({ frames: [makeFrame('f_slide', 9)], metadata: METADATA });
    expect(result.kind).toBe('slide');
    expect(result.confidence).toBe(0.55);
    expect(result.extractedText).toBe('Slide title\n- first bullet point\n- second bullet point');
    expect(result.provider).toBe('sarvam-doc-ai');
  });

  it('extracts nested result text, preserves lines, caps at 800 chars and classifies kinds', () => {
    const nested = extractDocAiText({
      job_id: 'job_1',
      status: 'completed',
      result: {
        pages: [{ page_number: 1, text: 'Heading line\nSecond line' }, { text: 'Third line' }],
      },
    });
    expect(nested).toBe('Heading line\nSecond line\nThird line');

    const long = extractDocAiText({ text: `${'A'.repeat(500)}\n${'B'.repeat(500)}` });
    expect(long.length).toBeLessThanOrEqual(800);
    expect(long.length).toBeGreaterThan(700);
    expect(extractDocAiText('')).toBe('');
    expect(extractDocAiText({ status: 'completed', job_id: 'x' })).toBe('');

    expect(classifyVisionKind('')).toBe('unknown');
    expect(classifyVisionKind('const total = items.reduce((a, b) => a + b, 0);')).toBe('code');
    expect(classifyVisionKind('function greet(name) {\n  return `hi ${name}`;\n}')).toBe('code');
    expect(classifyVisionKind('def add(a, b): return a + b')).toBe('code');
    expect(classifyVisionKind('E = mc^2')).toBe('formula');
    expect(classifyVisionKind('∑ x_i^2 = ∫ f(t) dt')).toBe('formula');
    expect(classifyVisionKind('sqrt(a^2 + b^2)')).toBe('formula');
    expect(classifyVisionKind('# Agenda\n- First bullet\n- Second bullet')).toBe('slide');
    expect(classifyVisionKind('Key Takeaways: review the chain rule')).toBe('slide');
    expect(classifyVisionKind('Flow diagram: Input -> Encoder -> Decoder -> Output')).toBe('diagram');
    expect(classifyVisionKind('A screenshot of a pipeline architecture chart')).toBe('diagram');
    expect(classifyVisionKind('Just a plain sentence about the topic.')).toBe('text');

    expect(buildVisionSummary('a '.repeat(200)).length).toBeLessThanOrEqual(160);
    expect(buildVisionSummary('  Short   summary  ')).toBe('Short summary');
  });

  it('throws SarvamApiError on API errors without falling back to mock placeholders', async () => {
    const { fetchImpl, calls } = docAiFetch({
      failSubmitAt: [1],
      statuses: ['completed'],
      results: () => ({ pages: [{ text: '- Slide heading\n- bullet point' }] }),
    });
    const vision = new SarvamVision({
      apiKey: API_KEY,
      fetchImpl,
      pollIntervalMs: 1,
      pollTimeoutMs: 200,
      maxRetries: 0,
    });
    const frames = [makeFrame('f_ok', 10), makeFrame('f_fail', 20), makeFrame('f_ok_2', 30)];
    const error = await vision.analyzeFrames({ frames, metadata: METADATA }).catch((err: unknown) => err);

    expect(error).toBeInstanceOf(SarvamApiError);
    expect(error).toMatchObject({ status: 500, retryable: true });
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(3);
  });

  it('throws when a job fails, is rejected, loses its job_id, or times out', async () => {
    const frame = makeFrame('f_bad', 7.5);

    const failed = docAiFetch({ statuses: ['failed'] });
    await expect(
      new SarvamVision({ apiKey: API_KEY, fetchImpl: failed.fetchImpl, pollIntervalMs: 1, pollTimeoutMs: 200 }).analyzeFrames({
        frames: [frame],
        metadata: METADATA,
      }),
    ).rejects.toThrow(/failed/);
    expect(failed.calls.some((call) => call.url.endsWith('/results'))).toBe(false);

    const rejected = docAiFetch({ statuses: ['rejected'] });
    await expect(
      new SarvamVision({ apiKey: API_KEY, fetchImpl: rejected.fetchImpl, pollIntervalMs: 1, pollTimeoutMs: 200 }).analyzeFrames({
        frames: [frame],
        metadata: METADATA,
      }),
    ).rejects.toThrow(/rejected/);

    const noJob = docAiFetch({ jobId: () => null });
    await expect(
      new SarvamVision({ apiKey: API_KEY, fetchImpl: noJob.fetchImpl, pollIntervalMs: 1, pollTimeoutMs: 200 }).analyzeFrames({
        frames: [frame],
        metadata: METADATA,
      }),
    ).rejects.toThrow(/job_id/);
    expect(noJob.calls).toHaveLength(1);

    const pendingForever = docAiFetch({ statuses: ['pending'] });
    const started = Date.now();
    await expect(
      new SarvamVision({
        apiKey: API_KEY,
        fetchImpl: pendingForever.fetchImpl,
        pollIntervalMs: 2,
        pollTimeoutMs: 25,
      }).analyzeFrames({ frames: [frame], metadata: METADATA }),
    ).rejects.toThrow(/timed out/);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(pendingForever.calls.filter((call) => call.url.endsWith('/status')).length).toBeGreaterThan(0);
    expect(pendingForever.calls.some((call) => call.url.endsWith('/results'))).toBe(false);
  });

  it('returns [] for no frames without fetching, and requires an API key', async () => {
    const { fetchImpl, calls } = docAiFetch({});
    const vision = new SarvamVision({ apiKey: API_KEY, fetchImpl });
    expect(await vision.analyzeFrames({ frames: [], metadata: METADATA })).toEqual([]);
    expect(calls).toHaveLength(0);
    expect(() => new SarvamVision({ apiKey: '   ' })).toThrow(/API key/i);
  });
});

/* -------------------------------------------------------------------------- */
/* 4) SarvamNoteSynthesizer (105B)                                            */
/* -------------------------------------------------------------------------- */

const VALID_REPLY = {
  title: 'कलन के नोट्स',
  contentMarkdown: '# कलन के नोट्स\n\n## Overview\n\nव्युत्पन्न की व्याख्या।\n\n## Key Takeaways\n\n- मुख्य बात\n\n## Timeline\n\n### [00:20 – 00:24] चेन रूल\n\n## Visual Snapshots\n\n- code\n\n## Review Questions\n\n1. प्रश्न?\n\n## Session Stats\n\n- 3 chunks',
  timelineEntries: [
    { startTime: 20, endTime: 24, takeaway: 'चेन रूल को तीन चरणों में समझाया गया।', frameId: 'f1' },
    { startTime: 30, endTime: 20, takeaway: 'दूसरा बिंदु।', frameId: null },
  ],
  reviewQuestions: [
    { question: 'व्युत्पन्न क्या है?', timestamp: 5 },
    { question: 'चेन रूल कैसे लागू करें?', timestamp: null },
  ],
  concepts: ['Derivative', 'Chain Rule', 'derivative', 'Limits', 'Function', 'Three Steps'],
  quiz: [
    { question: 'व्युत्पन्न क्या है?', answer: 'यह परिवर्तन की दर है।', timestampSec: 5 },
    { question: 'चेन रूल कैसे लागू करें?', answer: '  ', timestampSec: -2 },
    { question: '   ', answer: 'ignored', timestampSec: 1 },
    'स्ट्रिंग प्रश्न?',
    { question: 'चेन रूल कैसे लागू करें?', answer: 'duplicate', timestampSec: 9 },
  ],
};

function chatFetch(content: unknown) {
  return createFetch(() =>
    jsonResponse({ id: 'chatcmpl_1', choices: [{ index: 0, message: { role: 'assistant', content } }] }),
  );
}

describe('SarvamNoteSynthesizer', () => {
  it('calls /v2/chat/completions with bearer auth and the exact Markdown payload, then maps the Markdown reply', async () => {
    const markdownReply = [
      '# कलन के नोट्स',
      '',
      '## Overview',
      '',
      'व्युत्पन्न और चेन रूल की व्याख्या।',
      '',
      '## Key Takeaways',
      '',
      '- **Derivative:** यह परिवर्तन की दर है।',
      '',
      '## Timeline',
      '',
      '- **[00:20]** चेन रूल को तीन चरणों में समझाया गया।',
      '',
      '## Review Questions',
      '',
      '1. व्युत्पन्न क्या है?',
      '',
      '## Concepts',
      '',
      '- derivative',
      '- chain rule',
      '',
      '## Flashcards',
      '',
      '- Q: चेन रूल कैसे लागू करें? | A: बाहरी और भीतरी फलन के अवकलज गुणा करें। | T: 00:20',
    ].join('\n');
    const { fetchImpl, calls } = chatFetch(markdownReply);
    const synthesizer = new SarvamNoteSynthesizer({ apiKey: ` ${API_KEY} `, fetchImpl });
    expect(synthesizer.provider).toBe('sarvam-105b');

    const input = baseSynthInput();
    const draft = await synthesizer.synthesize(input);

    const chatCalls = calls.filter((c) => c.url.endsWith(SARVAM_CHAT_PATH));
    expect(chatCalls).toHaveLength(1);
    expect(chatCalls[0].url).toBe(`${BASE_URL}${SARVAM_CHAT_PATH}`);
    expect(chatCalls[0].url).toBe(`${BASE_URL}/v2/chat/completions`);
    expect(chatCalls[0].method).toBe('POST');
    expect(chatCalls[0].headers['authorization']).toBe(`Bearer ${API_KEY}`);
    expect(chatCalls[0].headers['content-type']).toBe('application/json');
    expect(chatCalls[0].headers['api-subscription-key']).toBeUndefined();

    const body = chatCalls[0].body as {
      model: string;
      reasoning_effort: string;
      temperature: number;
      max_tokens: number;
      messages: Array<{ role: string; content: string }>;
    };
    expect(body.model).toBe('sarvam-105b');
    expect(SARVAM_NOTE_MODEL).toBe('sarvam-105b');
    expect(body.reasoning_effort).toBe('none');
    expect(Object.prototype.hasOwnProperty.call(body, 'reasoning_effort')).toBe(true);
    expect(body.temperature).toBe(0.35);
    expect(body.max_tokens).toBe(8192);
    expect(body.messages).toHaveLength(2);
    expect(body.messages.map((message) => message.role)).toEqual(['system', 'user']);
    expect(body.messages[0].content).toContain(SARVAM_SYSTEM_PROMPT);
    expect(body.messages[0].content).toContain('Strict language & formatting check:');
    expect(body.messages[0].content).toContain('hi-IN');
    for (const phrase of [
      'Markdown',
      '## Review Questions',
      '## Concepts',
      '## Flashcards',
      '(M:SS)',
      'Do NOT output JSON',
      'No em dashes',
      '3 to 5',
      '5 to 10',
    ]) {
      expect(body.messages[0].content).toContain(phrase);
    }

    expect(body.messages[1].content).toBe(
      [
        'Target language: hi-IN',
        'Title: Derivatives Explained: Chain Rule & Limits',
        'Channel: Math Without Fear',
        'Playlist: Calculus Foundations',
        'Spoken language: hi-IN',
        '',
        'Transcript:',
        '[00:05] The derivative measures how a function changes.',
        '[00:20] Look at this slide: the chain rule in three steps.',
      ].join('\n'),
    );
    expect(body.messages[1].content).not.toContain('data:image');
    expect(body.messages[1].content).not.toContain('base64');

    expect(draft).toEqual({
      title: 'कलन के नोट्स',
      contentMarkdown: [
        '# कलन के नोट्स',
        '',
        '## Overview',
        '',
        'व्युत्पन्न और चेन रूल की व्याख्या।',
        '',
        '## Key Takeaways',
        '',
        '- **Derivative:** यह परिवर्तन की दर है।',
        '',
        '## Timeline',
        '',
        '- **[00:20]** चेन रूल को तीन चरणों में समझाया गया।',
        '',
        '## Review Questions',
        '',
        '1. व्युत्पन्न क्या है?',
      ].join('\n'),
      timelineEntries: [
        { startTime: 20, endTime: 20, takeaway: 'चेन रूल को तीन चरणों में समझाया गया।', frameId: null },
      ],
      reviewQuestions: [{ question: 'व्युत्पन्न क्या है?', timestamp: null }],
      concepts: ['derivative', 'chain rule'],
      quiz: [
        {
          question: 'चेन रूल कैसे लागू करें?',
          answer: 'बाहरी और भीतरी फलन के अवकलज गुणा करें।',
          timestampSec: 20,
        },
      ],
      language: 'hi-IN',
      translationSource: 'sarvam-105b',
    });
  });

  it('parses fenced JSON, array-part content, and JSON embedded in surrounding prose', async () => {
    const fenced = chatFetch(['```json\n', JSON.stringify(VALID_REPLY), '\n```']);
    const fencedDraft = await new SarvamNoteSynthesizer({ apiKey: API_KEY, fetchImpl: fenced.fetchImpl }).synthesize(baseSynthInput());
    expect(fencedDraft.title).toBe(VALID_REPLY.title);
    expect(fencedDraft.contentMarkdown).toBe(VALID_REPLY.contentMarkdown);
    expect(fencedDraft.translationSource).toBe('sarvam-105b');

    const prose = chatFetch(`Here is your study note:\n\n${JSON.stringify({ ...VALID_REPLY, title: 'Embedded Title' })}\n\nHope this helps!`);
    const proseDraft = await new SarvamNoteSynthesizer({ apiKey: API_KEY, fetchImpl: prose.fetchImpl }).synthesize(baseSynthInput());
    expect(proseDraft.title).toBe('Embedded Title');
    expect(proseDraft.contentMarkdown).toBe(VALID_REPLY.contentMarkdown);

    // Helper-level checks.
    expect(stripJsonCodeFence('```json\n{"a":1}\n```')).toBe('{"a":1}');
    expect(stripJsonCodeFence('~~~\n{"a":1}\n~~~')).toBe('{"a":1}');
    expect(stripJsonCodeFence('{"a":1}')).toBe('{"a":1}');
    expect(extractJsonObject('prefix {"a":{"b":"}"}} suffix')).toBe('{"a":{"b":"}"}}');
    expect(extractJsonObject('{broken} then {"ok":true}')).toBe('{"ok":true}');
    expect(extractJsonObject('no json here')).toBeNull();
    expect(
      extractAssistantContent({ choices: [{ message: { content: [{ type: 'text', text: 'A' }, 'B', { text: { value: 'C' } }] } }] }),
    ).toBe('ABC');
    expect(extractAssistantContent({ choices: [] })).toBe('');
    expect(extractAssistantContent(null)).toBe('');
  });

  it('parses prose Markdown replies without inventing structured fields', async () => {
    const content = '## Overview\n\nHere are your notes without any JSON wrapper.\n\n- Point one\n- Point two';
    const { fetchImpl } = chatFetch(content);
    const input = baseSynthInput();
    const draft = await new SarvamNoteSynthesizer({ apiKey: API_KEY, fetchImpl }).synthesize(input);

    expect(draft.title).toBe(METADATA.title);
    expect(draft.contentMarkdown).toBe(content);
    expect(draft.timelineEntries).toEqual([]);
    expect(draft.reviewQuestions).toEqual([]);
    expect(draft.concepts).toEqual([]);
    expect(draft.quiz).toEqual([]);
    expect(draft.language).toBe('hi-IN');
    expect(draft.translationSource).toBe('sarvam-105b');

    // Braces that are not valid JSON still take the non-JSON path.
    const broken = parseSynthesizerReply('Not JSON {broken} but still {more broken', input);
    expect(broken.parsed).toBe(false);
    expect(broken.draft.contentMarkdown).toBe('Not JSON {broken} but still {more broken');
    expect(broken.draft.reviewQuestions).toEqual([]);
    expect(broken.draft.concepts).toEqual([]);
    expect(broken.draft.quiz).toEqual([]);

    // Empty reply parses to an empty draft (the adapter rejects it before returning).
    const empty = parseSynthesizerReply('', input);
    expect(empty.parsed).toBe(false);
    expect(empty.draft.title).toBe(METADATA.title);
    expect(empty.draft.contentMarkdown).toBe('');
  });

  it('sanitizes timeline entries and review questions (finite times, non-empty text, string|null frameId)', () => {
    const input = baseSynthInput();
    const reply = {
      title: '  Sanitized Title  ',
      contentMarkdown: '  # Sanitized Title\n\nBody  ',
      timelineEntries: [
        { startTime: 'nope', endTime: 4, takeaway: 'Bad start', frameId: null },
        { startTime: 5, endTime: Number.NaN, takeaway: '   ', frameId: 7 },
        { startTime: -3, endTime: 4, takeaway: '  Kept takeaway  ', frameId: '  f9  ' },
        { startTime: 10, takeaway: 'No end time', frameId: 123 },
        { startTime: Number.POSITIVE_INFINITY, endTime: 12, takeaway: 'Infinite', frameId: null },
      ],
      reviewQuestions: [
        { question: '', timestamp: 1 },
        { question: 'Valid question?', timestamp: 'later' },
        'String question',
        { question: 'Negative timestamp?', timestamp: -4 },
        42,
      ],
    };
    const { fetchImpl } = chatFetch(JSON.stringify(reply));
    return new SarvamNoteSynthesizer({ apiKey: API_KEY, fetchImpl })
      .synthesize(input)
      .then((draft) => {
        expect(draft.title).toBe('Sanitized Title');
        expect(draft.contentMarkdown).toBe('# Sanitized Title\n\nBody');
        expect(draft.timelineEntries).toEqual([
          { startTime: 0, endTime: 4, takeaway: 'Kept takeaway', frameId: 'f9' },
          { startTime: 10, endTime: 10, takeaway: 'No end time', frameId: null },
        ]);
        expect(draft.reviewQuestions).toEqual([
          { question: 'Valid question?', timestamp: null },
          { question: 'String question', timestamp: null },
          { question: 'Negative timestamp?', timestamp: 0 },
        ]);
      });
  });

  it('falls back to markdown-derived concepts and reviewQuestion-derived quiz when a JSON reply omits them', () => {
    const input = baseSynthInput();
    const parsed = parseSynthesizerReply(
      JSON.stringify({
        title: 'Calculus',
        contentMarkdown: '# Calculus\n\n## Chain Rule\n\nBody.\n\n## Limits\n\nBody.',
        timelineEntries: [],
        reviewQuestions: [
          { question: 'What is a limit?', timestamp: 12 },
          { question: 'Explain the chain rule.', timestamp: null },
        ],
      }),
      input,
    );
    expect(parsed.parsed).toBe(true);
    expect(parsed.draft.concepts).toEqual(['chain rule', 'limits']);
    expect(parsed.draft.quiz).toEqual([
      { question: 'What is a limit?', answer: '', timestampSec: 12 },
      { question: 'Explain the chain rule.', answer: '', timestampSec: null },
    ]);

    // Alternate field aliases are accepted and sanitized.
    const aliased = parseSynthesizerReply(
      JSON.stringify({
        title: 'T',
        contentMarkdown: '# T',
        keyConcepts: ['Algebra', 'Geometry', 'algebra'],
        quizCards: [
          { question: '  What is a vector?  ', answer: '  A quantity with magnitude and direction.  ', timestampSec: 4 },
          { question: 'Bad answer type', answer: 7, timestampSec: 'later' },
        ],
      }),
      input,
    ).draft;
    expect(aliased.concepts).toEqual(['algebra', 'geometry']);
    expect(aliased.quiz).toEqual([
      { question: 'What is a vector?', answer: 'A quantity with magnitude and direction.', timestampSec: 4 },
      { question: 'Bad answer type', answer: '', timestampSec: null },
    ]);
  });

  it('throws on an empty note, fills a missing title, defaults the language to en-IN, and keeps sanitized arrays empty', async () => {
    const input = baseSynthInput({ session: makeSession() });

    const empty = chatFetch(JSON.stringify({ title: '', contentMarkdown: '' }));
    const error = await new SarvamNoteSynthesizer({ apiKey: API_KEY, fetchImpl: empty.fetchImpl })
      .synthesize(input)
      .catch((err: unknown) => err);
    expect(error).toBeInstanceOf(SarvamApiError);
    expect(error).toMatchObject({ status: 0, retryable: true });
    expect(String((error as Error).message)).toContain('empty note');
    // Non-empty JSON with empty contentMarkdown is rejected without a second chat call.
    expect(empty.calls.filter((c) => c.url.endsWith(SARVAM_CHAT_PATH))).toHaveLength(1);

    const valid = chatFetch(JSON.stringify({ title: '', contentMarkdown: '# T' }));
    const draft = await new SarvamNoteSynthesizer({ apiKey: API_KEY, fetchImpl: valid.fetchImpl }).synthesize(input);
    expect(draft.title).toBe(METADATA.title);
    expect(draft.contentMarkdown).toBe('# T');
    expect(draft.timelineEntries).toEqual([]);
    expect(draft.reviewQuestions).toEqual([]);
    expect(draft.language).toBe('en-IN');
    expect(draft.translationSource).toBe('sarvam-105b');

    // Arrays containing only invalid entries sanitize to [] (no mock content invented for valid JSON).
    const bad = parseSynthesizerReply(
      JSON.stringify({
        title: 'T',
        contentMarkdown: '# T',
        timelineEntries: [{ startTime: 'bad', takeaway: '' }],
        reviewQuestions: [{ question: '  ' }],
      }),
      input,
    );
    expect(bad.parsed).toBe(true);
    expect(bad.draft.timelineEntries).toEqual([]);
    expect(bad.draft.reviewQuestions).toEqual([]);
  });

  it('caps the transcript to 400 segments and 120k chars and keeps heavy frame data out of the payload', () => {
    const shortSegments: TranscriptSegment[] = Array.from({ length: 500 }, (_, i) => ({
      id: `seg_${i}`,
      startTime: i * 2,
      endTime: i * 2 + 1.5,
      text: `short text ${i}`,
      confidence: 0.9,
      chunkId: `chunk_${i}`,
    }));
    const capped = buildSarvamNotePayload(baseSynthInput({ transcript: shortSegments }), 'en-IN');
    expect(capped.transcript).toHaveLength(400);
    expect(capped.transcript[0].id).toBe('seg_0');
    expect(capped.transcript[capped.transcript.length - 1].id).toBe('seg_499');
    expect(JSON.stringify(capped.transcript).length).toBeLessThanOrEqual(120_000);

    const longSegments: TranscriptSegment[] = Array.from({ length: 400 }, (_, i) => ({
      id: `seg_${i}`,
      startTime: i,
      endTime: i + 1,
      text: 'word '.repeat(90),
      confidence: 0.9,
      chunkId: `chunk_${i}`,
    }));
    const charCapped = buildSarvamNotePayload(baseSynthInput({ transcript: longSegments }), 'en-IN');
    expect(charCapped.transcript.length).toBeGreaterThan(0);
    expect(charCapped.transcript.length).toBeLessThan(400);
    const transcriptJson = JSON.stringify(charCapped.transcript);
    expect(transcriptJson.length).toBeLessThanOrEqual(120_000);
    expect(transcriptJson.length).toBeGreaterThan(110_000);
    expect(transcriptJson).not.toContain('data:image');
    // Kept moments are passed through untouched; frames are reduced to id + timestamp.
    expect(charCapped.keptMoments).toHaveLength(1);
    expect(charCapped.frames).toEqual([{ id: 'f1', timestamp: 21.5 }]);
  });

  it('throws SarvamApiError on HTTP errors without falling back, retrying only retryable statuses', async () => {
    for (const [status, retryable] of [
      [500, true],
      [429, true],
      [401, false],
      [400, false],
    ] as const) {
      const { fetchImpl, calls } = createFetch(() => new Response(`error ${status}`, { status }));
      const synthesizer = new SarvamNoteSynthesizer({ apiKey: API_KEY, fetchImpl, retryBaseDelayMs: 0 });
      const error = await synthesizer.synthesize(baseSynthInput()).catch((err: unknown) => err);
      expect(error).toBeInstanceOf(SarvamApiError);
      expect(error).toMatchObject({ status, retryable });
      expect(calls.filter((c) => c.url.endsWith(SARVAM_CHAT_PATH))).toHaveLength(retryable ? 3 : 1);
    }

    const network = (async () => {
      throw new TypeError('offline');
    }) as typeof fetch;
    await expect(
      new SarvamNoteSynthesizer({ apiKey: API_KEY, fetchImpl: network, retryBaseDelayMs: 0 }).synthesize(baseSynthInput()),
    ).rejects.toMatchObject({
      name: 'SarvamApiError',
      status: 0,
      retryable: true,
    });
  });

  it('requires an API key', () => {
    expect(() => new SarvamNoteSynthesizer({ apiKey: '' })).toThrow(/API key/i);
    expect(() => new SarvamNoteSynthesizer({ apiKey: '  \n ' })).toThrow(/API key/i);
  });
});

/* -------------------------------------------------------------------------- */
/* 5) Factories & registry                                                    */
/* -------------------------------------------------------------------------- */

describe('adapter factories', () => {
  it('createAdapters returns mocks for all five adapters including the no-op MockTranslator', async () => {
    const adapters = createAdapters();
    expect(adapters.transcriber.provider).toBe('mock-transcriber');
    expect(adapters.momentFilter.provider).toBe('mock-moment-filter');
    expect(adapters.vision.provider).toBe('mock-vision');
    expect(adapters.synthesizer.provider).toBe('mock-note-synthesizer');
    expect(adapters.translator).toBeInstanceOf(MockTranslator);
    expect(adapters.translator.provider).toBe(MOCK_TRANSLATOR_PROVIDER);
    expect(adapters.translator.provider).toBe('mock-translator');

    const result = await adapters.translator.translateMarkdown({
      markdown: '# Title\n\n```js\nconst a = 1;\n```',
      sourceLanguageCode: 'en-IN',
      targetLanguageCode: 'hi-IN',
    });
    expect(result).toEqual({
      markdown: '# Title\n\n```js\nconst a = 1;\n```',
      provider: 'mock-translator',
      model: 'mock',
    });
  });

  it('createAdaptersForSettings always returns real Sarvam adapters, routing blank keys through the proxy', () => {
    for (const key of ['', '   ', '\n\t']) {
      const adapters = createAdaptersForSettings(key);
      expect(adapters.transcriber).toBeInstanceOf(SarvamTranscriber);
      expect(adapters.momentFilter).toBeInstanceOf(SarvamMomentFilter);
      expect(adapters.vision).toBeInstanceOf(SarvamVision);
      expect(adapters.synthesizer).toBeInstanceOf(SarvamNoteSynthesizer);
      expect(adapters.translator).toBeInstanceOf(SarvamTranslator);
      expect({
        transcriber: adapters.transcriber.provider,
        momentFilter: adapters.momentFilter.provider,
        vision: adapters.vision.provider,
        synthesizer: adapters.synthesizer.provider,
        translator: adapters.translator.provider,
      }).toEqual(SARVAM_ADAPTER_PROVIDERS);
    }

    const real = createAdaptersForSettings(`  ${API_KEY}  `);
    expect(real.transcriber).toBeInstanceOf(SarvamTranscriber);
    expect(real.momentFilter).toBeInstanceOf(SarvamMomentFilter);
    expect(real.vision).toBeInstanceOf(SarvamVision);
    expect(real.synthesizer).toBeInstanceOf(SarvamNoteSynthesizer);
    expect(real.translator).toBeInstanceOf(SarvamTranslator);
    expect({
      transcriber: real.transcriber.provider,
      momentFilter: real.momentFilter.provider,
      vision: real.vision.provider,
      synthesizer: real.synthesizer.provider,
      translator: real.translator.provider,
    }).toEqual(SARVAM_ADAPTER_PROVIDERS);
    expect(SARVAM_ADAPTER_PROVIDERS).toEqual({
      transcriber: 'sarvam-saaras-v4',
      momentFilter: 'sarvam-prism',
      vision: 'sarvam-doc-ai',
      synthesizer: 'sarvam-105b',
      translator: 'sarvam-translate',
    });
  });

  it('createSarvamAdapters builds fresh real instances and rejects an empty key', () => {
    const a = createSarvamAdapters({ apiKey: API_KEY });
    const b = createSarvamAdapters({ apiKey: API_KEY });
    expect(a.transcriber).not.toBe(b.transcriber);
    expect(a.translator).not.toBe(b.translator);
    expect(createSarvamTranslator({ apiKey: API_KEY })).toBeInstanceOf(SarvamTranslator);
    expect(() => createSarvamAdapters({ apiKey: '' })).toThrow(/API key/i);
    expect(() => createSarvamAdapters({ apiKey: '   ' })).toThrow(/API key/i);
  });

  it('never embeds a hardcoded API key in the adapter sources', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const { fileURLToPath } = await import('node:url');
    const root = fileURLToPath(new URL('../src/adapters', import.meta.url));
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.ts')) files.push(full);
      }
    };
    walk(root);
    expect(files.length).toBeGreaterThan(10);
    for (const file of files) {
      const source = fs.readFileSync(file, 'utf8');
      expect(source, file).not.toMatch(/sk-[A-Za-z0-9_-]{16,}/);
      expect(source, file).not.toMatch(/api[_-]?key\s*[:=]\s*['"`][A-Za-z0-9_-]{12,}['"`]/i);
    }
  });
});

/* -------------------------------------------------------------------------- */
/* Pure helper smoke checks                                                   */
/* -------------------------------------------------------------------------- */

describe('adapter helper smoke checks', () => {
  it('exposes placeholder masking through the adapter barrel', () => {
    const { masked, tokens } = maskMarkdownCode('a `b` c');
    expect(masked).toBe('a ANXCODE0XNA c');
    expect(tokens).toEqual([{ token: 'ANXCODE0XNA', original: '`b`' }]);
  });

  it('keeps the documented STT/translate constants stable', () => {
    expect(STT_CHUNK_LIMIT_SECONDS).toBe(29);
    expect(SARVAM_STT_PATH).toBe('/speech-to-text');
    expect(SARVAM_STT_MODEL).toBe('saaras:v4');
    expect(SARVAM_PRISM_PATH).toBe('/v2/systemone');
    expect(SARVAM_TRANSLATE_PATH).toBe('/translate');
    expect(SARVAM_DOC_AI_EXTRACT_PATH).toBe('/doc-ai/v1/job/extract');
  });
});
