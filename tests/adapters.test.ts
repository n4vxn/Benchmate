import { AUTO_FRAME_MATCH_WINDOW_SECONDS } from '../src/shared/constants';
import { describe, expect, it } from 'vitest';

import {
  buildKeyterms,
  buildMockMomentDecisions,
  buildMockNoteDraft,
  buildMockTranscript,
  buildMockVisionResults,
  conciseTakeaway,
  createAdapters,
  deriveMomentHeading,
  evaluateMoment,
  findVisionForMoment,
  findVisionForRange,
  MOCK_MOMENT_FILTER_PROVIDER,
  MOCK_NOTE_SYNTHESIZER_PROVIDER,
  MOCK_TRANSCRIBER_PROVIDER,
  MOCK_VISION_PROVIDER,
  MockMomentFilter,
  MockNoteSynthesizer,
  MockTranscriber,
  MockVision,
  sampleEvenly,
} from '../src/adapters';
import { buildMockQuizDraft } from '../src/adapters/mock/mock-note-synthesizer';
import type {
  AdapterRegistry,
  GeneratedNoteDraft,
  MomentDecision,
  MomentFilterResult,
  NoteSynthesizerInput,
  TranscriptionResult,
  VisionResult,
} from '../src/adapters';
import { formatBytes, formatTimestamp, hashString } from '../src/shared/format';
import type {
  AudioChunkRecord,
  FrameRecord,
  PlaylistRecord,
  ReviewQuestion,
  SessionRecord,
  TimelineEntry,
  VideoMetadata,
} from '../src/shared/types';

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                   */
/* -------------------------------------------------------------------------- */

const METADATA: VideoMetadata = {
  videoId: 'dQw4w9WgXcQ',
  title: 'Derivatives Explained: Chain Rule, Product Rule & Limits',
  channel: 'Math Without Fear',
  url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
  duration: 600,
  playlistId: 'PL_calculus',
  playlistTitle: 'Calculus Foundations',
  playlistIndex: 3,
  description:
    'A friendly introduction to derivatives for beginners. We cover the chain rule, the product rule and limits with worked examples step by step. Subscribe for more free tutorials: https://example.com/channel and email hello@example.com.',
  chapters: [
    { time: 0, title: 'Introduction' },
    { time: 60, title: 'Derivatives and the chain rule' },
    { time: 200, title: 'Product rule and quotient rule' },
    { time: 380, title: 'Limits and continuity' },
  ],
  source: 'watch',
};

const EMPTY_METADATA: VideoMetadata = {
  videoId: '',
  title: '',
  channel: '',
  url: '',
  duration: 0,
  playlistId: null,
  playlistTitle: null,
  playlistIndex: null,
  description: '',
  chapters: [],
  source: 'unknown',
};

const PLAYLIST: PlaylistRecord = {
  id: 'PL_calculus',
  title: 'Calculus Foundations',
  channel: 'Math Without Fear',
  videoIds: ['dQw4w9WgXcQ', 'abc123XYZ00'],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z',
};

function makeSession(overrides: Partial<SessionRecord> = {}): SessionRecord {
  return {
    id: 'session_dQw4w9WgXcQ',
    videoId: 'dQw4w9WgXcQ',
    playlistId: 'PL_calculus',
    playlistIndex: 3,
    title: METADATA.title,
    channel: METADATA.channel,
    url: METADATA.url,
    duration: 600,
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

const CHUNK_DURATIONS = [4, 4, 4, 0.5, 4, 4, 4, 4];

function makeChunks(session: SessionRecord = makeSession()): AudioChunkRecord[] {
  const chunks: AudioChunkRecord[] = [];
  let cursor = 10;
  CHUNK_DURATIONS.forEach((duration, index) => {
    const seq = index + 1;
    chunks.push({
      id: `${session.id}__run_1__${String(seq).padStart(6, '0')}`,
      sessionId: session.id,
      runId: 'run_1',
      seq,
      startTime: cursor,
      endTime: cursor + duration,
      blob: new Blob([new Uint8Array(512)], { type: 'audio/webm' }),
      mimeType: 'audio/webm;codecs=opus',
      byteSize: 4096 + index * 137,
      createdAt: '2026-01-01T00:01:00.000Z',
    });
    cursor += duration;
  });
  return chunks;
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
    sizeBytes: 145_600,
    triggerReason: 'moment_filter',
    createdAt: '2026-01-01T00:03:00.000Z',
    ...overrides,
  };
}

function baseSynthInput(overrides: Partial<NoteSynthesizerInput> = {}): NoteSynthesizerInput {
  return {
    metadata: METADATA,
    playlist: PLAYLIST,
    session: makeSession(),
    transcript: [],
    decisions: [],
    kept: [],
    skippedCount: 0,
    visionResults: [],
    frames: [],
    chunkCount: 0,
    bufferedSeconds: 0,
    generatedAt: '2026-01-01T00:10:00.000Z',
    adapters: {
      transcriber: MOCK_TRANSCRIBER_PROVIDER,
      momentFilter: MOCK_MOMENT_FILTER_PROVIDER,
      vision: MOCK_VISION_PROVIDER,
      synthesizer: MOCK_NOTE_SYNTHESIZER_PROVIDER,
    },
    ...overrides,
  };
}

function makeDecision(overrides: Partial<MomentDecision> & { text: string }): MomentDecision {
  return {
    segmentId: 'seg_test',
    startTime: 0,
    endTime: 1,
    keep: true,
    reason: 'test fixture',
    importance: 0.7,
    shouldCaptureFrame: false,
    ...overrides,
  };
}

function makeVisionResult(overrides: Partial<VisionResult> & { frameId: string; timestamp: number }): VisionResult {
  return {
    kind: 'code',
    extractedText: '[Mock OCR] Captured code panel at 00:20 · 1280×720 JPEG · 142.2 KB · detected layout: code block with 4 lines',
    summary: 'Mock Vision placeholder: likely a code snippet. Pixel content was not read.',
    confidence: 0.48,
    provider: MOCK_VISION_PROVIDER,
    ...overrides,
  };
}

/** Runs the full mock pipeline for tests. */
async function runPipeline(): Promise<{
  adapters: AdapterRegistry;
  transcription: TranscriptionResult;
  filtered: MomentFilterResult;
  vision: VisionResult[];
  draft: GeneratedNoteDraft;
  frames: FrameRecord[];
  chunks: AudioChunkRecord[];
  session: SessionRecord;
}> {
  const adapters = createAdapters();
  const session = makeSession();
  const chunks = makeChunks(session);
  const keyterms = buildKeyterms(METADATA);
  const transcription = await adapters.transcriber.transcribe({ chunks, keyterms, metadata: METADATA, session });
  const filtered = await adapters.momentFilter.filter({ segments: transcription.segments, metadata: METADATA });

  // Capture a frame for every kept moment the filter flagged, at the segment start (clamped into the chunk).
  const frames: FrameRecord[] = [];
  let frameIndex = 0;
  for (const decision of filtered.kept) {
    if (!decision.shouldCaptureFrame) continue;
    frameIndex += 1;
    frames.push(makeFrame(`frame_${String(frameIndex).padStart(3, '0')}`, decision.startTime + 0.05));
  }
  // Plus one manual frame that does not belong to any kept moment.
  frames.push(makeFrame('frame_manual', 679.5, { triggerReason: 'manual', width: 640, height: 360, sizeBytes: 2048 }));

  const vision = await adapters.vision.analyzeFrames({ frames, metadata: METADATA });
  const bufferedSeconds = chunks.reduce((sum, chunk) => sum + (chunk.endTime - chunk.startTime), 0);
  const draft = await adapters.synthesizer.synthesize({
    metadata: METADATA,
    playlist: PLAYLIST,
    session,
    transcript: transcription.segments,
    decisions: filtered.decisions,
    kept: filtered.kept,
    skippedCount: filtered.skipped.length,
    visionResults: vision,
    frames,
    chunkCount: chunks.length,
    bufferedSeconds,
    generatedAt: '2026-01-01T00:10:00.000Z',
    adapters: {
      transcriber: adapters.transcriber.provider,
      momentFilter: adapters.momentFilter.provider,
      vision: adapters.vision.provider,
      synthesizer: adapters.synthesizer.provider,
    },
  });

  return { adapters, transcription, filtered, vision, draft, frames, chunks, session };
}

/* -------------------------------------------------------------------------- */
/* Registry                                                                   */
/* -------------------------------------------------------------------------- */

describe('createAdapters', () => {
  it('returns the mock registry with the documented provider names', () => {
    const adapters = createAdapters();
    expect(adapters.transcriber).toBeInstanceOf(MockTranscriber);
    expect(adapters.momentFilter).toBeInstanceOf(MockMomentFilter);
    expect(adapters.vision).toBeInstanceOf(MockVision);
    expect(adapters.synthesizer).toBeInstanceOf(MockNoteSynthesizer);
    expect(adapters.transcriber.provider).toBe('mock-transcriber');
    expect(adapters.momentFilter.provider).toBe('mock-moment-filter');
    expect(adapters.vision.provider).toBe('mock-vision');
    expect(adapters.synthesizer.provider).toBe('mock-note-synthesizer');
  });

  it('hands out fresh adapter instances per call', () => {
    const a = createAdapters();
    const b = createAdapters();
    expect(a.transcriber).not.toBe(b.transcriber);
    expect(a.synthesizer).not.toBe(b.synthesizer);
  });
});

/* -------------------------------------------------------------------------- */
/* buildKeyterms                                                              */
/* -------------------------------------------------------------------------- */

describe('buildKeyterms', () => {
  it('derives 5–10 meaningful keyterms with title words first', () => {
    const keyterms = buildKeyterms(METADATA);
    expect(keyterms.length).toBeGreaterThanOrEqual(5);
    expect(keyterms.length).toBeLessThanOrEqual(10);

    const lower = keyterms.map((term) => term.toLowerCase());
    const titleLower = METADATA.title.toLowerCase();
    // Title words that survive stopword filtering come first.
    expect(lower.slice(0, 4)).toEqual(expect.arrayContaining(['chain', 'rule', 'product']));
    for (const term of keyterms.slice(0, 4)) {
      expect(titleLower).toContain(term.toLowerCase());
    }
    // Readable words survive.
    expect(lower).toContain('derivatives');
    expect(lower).toContain('limits');

    // No duplicates (case-insensitive) and no stopwords / URL junk.
    expect(new Set(lower).size).toBe(lower.length);
    for (const banned of ['the', 'and', 'for', 'with', 'from', 'https', 'example', 'com', 'tutorials', 'subscribe', 'introduction', 'intro']) {
      expect(lower).not.toContain(banned);
    }
    // Every term is a single clean word of at least 3 characters.
    for (const term of keyterms) {
      expect(term.length).toBeGreaterThanOrEqual(3);
      expect(term).not.toMatch(/[^A-Za-z0-9\u00C0-\u024F]/);
    }
  });

  it('preserves acronyms and mixed-case names', () => {
    const keyterms = buildKeyterms({
      ...EMPTY_METADATA,
      title: 'React and HTTP deep dive with TypeScript',
      description: 'We build a React app that talks to an HTTP API over WebSockets.',
    });
    expect(keyterms).toContain('React');
    expect(keyterms).toContain('HTTP');
    expect(keyterms).toContain('TypeScript');
  });

  it('returns an empty list for empty metadata and tolerates partial metadata', () => {
    expect(buildKeyterms(EMPTY_METADATA)).toEqual([]);
    expect(() => buildKeyterms(null as unknown as VideoMetadata)).not.toThrow();
    expect(buildKeyterms(null as unknown as VideoMetadata)).toEqual([]);
    const sparse = buildKeyterms({ ...EMPTY_METADATA, title: 'Derivative' });
    expect(sparse).toEqual(['Derivative']);
  });

  it('is deterministic', () => {
    expect(buildKeyterms(METADATA)).toEqual(buildKeyterms(METADATA));
  });
});

/* -------------------------------------------------------------------------- */
/* MockTranscriber                                                            */
/* -------------------------------------------------------------------------- */

describe('MockTranscriber', () => {
  it('returns provider, language and no segments for an empty chunk list', async () => {
    const transcriber = createAdapters().transcriber;
    const result = await transcriber.transcribe({
      chunks: [],
      keyterms: buildKeyterms(METADATA),
      metadata: METADATA,
      session: makeSession(),
    });
    expect(result).toEqual({ segments: [], provider: 'mock-transcriber', languageCode: 'en-IN' });
  });

  it('emits one or two segments per real chunk, sorted, with timestamps inside the chunk window', async () => {
    const chunks = makeChunks();
    const result = await createAdapters().transcriber.transcribe({
      chunks,
      keyterms: buildKeyterms(METADATA),
      metadata: METADATA,
      session: makeSession(),
    });

    expect(result.provider).toBe('mock-transcriber');
    expect(result.segments.length).toBeGreaterThanOrEqual(chunks.length);
    expect(result.segments.length).toBeLessThanOrEqual(chunks.length * 2);

    const perChunk = new Map<string, number>();
    for (const segment of result.segments) {
      expect(segment.chunkId).not.toBeNull();
      const chunk = chunks.find((candidate) => candidate.id === segment.chunkId);
      expect(chunk).toBeDefined();
      if (!chunk) continue;
      expect(segment.startTime).toBeGreaterThanOrEqual(chunk.startTime);
      expect(segment.endTime).toBeLessThanOrEqual(chunk.endTime);
      expect(segment.endTime).toBeGreaterThanOrEqual(segment.startTime);
      expect(segment.confidence).toBeGreaterThanOrEqual(0.72);
      expect(segment.confidence).toBeLessThanOrEqual(0.96);
      expect(segment.text.length).toBeGreaterThan(0);
      expect(segment.text.length).toBeLessThanOrEqual(193);
      expect(segment.text).not.toMatch(/[\u0000-\u001f]/);
      perChunk.set(chunk.id, (perChunk.get(chunk.id) ?? 0) + 1);
    }

    // Every real chunk is consumed, with 1–2 segments each.
    for (const chunk of chunks) {
      const count = perChunk.get(chunk.id) ?? 0;
      expect(count).toBeGreaterThanOrEqual(1);
      expect(count).toBeLessThanOrEqual(2);
    }
    // Sorted by startTime, unique ids.
    const starts = result.segments.map((segment) => segment.startTime);
    expect(starts).toEqual([...starts].sort((a, b) => a - b));
    expect(new Set(result.segments.map((segment) => segment.id)).size).toBe(result.segments.length);
  });

  it('emits a single short segment for chunks shorter than 0.8s', () => {
    const chunks = makeChunks();
    const shortChunk = chunks.find((chunk) => chunk.endTime - chunk.startTime < 0.8);
    expect(shortChunk).toBeDefined();
    const segments = buildMockTranscript({ chunks, keyterms: buildKeyterms(METADATA), metadata: METADATA, session: makeSession() });
    const forShort = segments.filter((segment) => segment.chunkId === shortChunk?.id);
    expect(forShort).toHaveLength(1);
    expect(forShort[0].startTime).toBeGreaterThanOrEqual(shortChunk?.startTime ?? 0);
    expect(forShort[0].endTime).toBeLessThanOrEqual(shortChunk?.endTime ?? 0);
  });

  it('uses video metadata and keyterms in the generated speech', async () => {
    const chunks = makeChunks();
    const keyterms = ['derivative', 'tangent line', 'chain rule', 'limit'];
    const result = await createAdapters().transcriber.transcribe({
      chunks,
      keyterms,
      metadata: { ...METADATA, title: 'Calculus in Motion', channel: 'Professor Ada' },
      session: makeSession(),
    });
    const all = result.segments.map((segment) => segment.text).join('\n');
    expect(all).toMatch(/derivative|tangent line|chain rule|limit/);
    expect(all).toMatch(/Calculus in Motion|Professor Ada|chunk \d+|00:\d\d/);
  });

  it('mixes filler, substantive and visual-cue segments', async () => {
    const chunks = makeChunks();
    const segments = buildMockTranscript({ chunks, keyterms: buildKeyterms(METADATA), metadata: METADATA, session: makeSession() });
    const decisions = buildMockMomentDecisions(segments);
    const kept = decisions.filter((decision) => decision.keep);
    const skipped = decisions.filter((decision) => !decision.keep);
    const visualKept = kept.filter((decision) => decision.shouldCaptureFrame && /on screen|look at (this|the) (slide|chart|diagram)|here is the (formula|worked example)/i.test(decision.text));

    expect(kept.length).toBeGreaterThan(0);
    expect(skipped.length).toBeGreaterThan(0);
    expect(kept.length).toBeGreaterThan(skipped.length);
    expect(visualKept.length).toBeGreaterThanOrEqual(1);
    // Filler/short segments are skipped; filler lines come from the documented cues.
    for (const decision of skipped) {
      if (decision.text.length >= 25) {
        expect(decision.text).toMatch(/^(Um|Uh|You know|Basically|Anyway)/);
      }
    }
  });

  it('produces identical sorted output when the chunk list arrives out of order', () => {
    const chunks = makeChunks();
    const keyterms = buildKeyterms(METADATA);
    const inOrder = buildMockTranscript({ chunks, keyterms, metadata: METADATA, session: makeSession() });
    const reversed = buildMockTranscript({ chunks: [...chunks].reverse(), keyterms, metadata: METADATA, session: makeSession() });
    expect(reversed).toEqual(inOrder);
    const starts = reversed.map((segment) => segment.startTime);
    expect(starts).toEqual([...starts].sort((a, b) => a - b));
  });

  it('is deterministic and does not mutate the input chunks', async () => {
    const chunks = makeChunks();
    const snapshot = chunks.map((chunk) => ({ id: chunk.id, start: chunk.startTime, end: chunk.endTime }));
    const input = { chunks, keyterms: buildKeyterms(METADATA), metadata: METADATA, session: makeSession() };
    const a = await createAdapters().transcriber.transcribe(input);
    const b = await createAdapters().transcriber.transcribe(input);
    expect(a).toEqual(b);
    expect(chunks.map((chunk) => ({ id: chunk.id, start: chunk.startTime, end: chunk.endTime }))).toEqual(snapshot);
  });

  it('handles zero-length chunks, missing metadata and empty keyterms without NaN timestamps', () => {
    const zeroChunk: AudioChunkRecord = {
      ...makeChunks()[0],
      id: 'chunk_zero',
      startTime: 12,
      endTime: 12,
    };
    const segments = buildMockTranscript({
      chunks: [zeroChunk],
      keyterms: [],
      metadata: { ...EMPTY_METADATA },
      session: makeSession(),
    });
    expect(segments).toHaveLength(1);
    expect(segments[0].startTime).toBe(12);
    expect(segments[0].endTime).toBe(12);
    expect(segments[0].text.length).toBeGreaterThan(0);
    expect(segments[0].confidence).toBeGreaterThanOrEqual(0.72);
    expect(Number.isFinite(segments[0].confidence)).toBe(true);
    expect(segments[0].text).not.toContain('undefined');
  });
});

/* -------------------------------------------------------------------------- */
/* MockMomentFilter                                                           */
/* -------------------------------------------------------------------------- */

describe('MockMomentFilter', () => {
  const segment = (id: string, text: string, startTime = 5, endTime = 8) => ({
    id,
    startTime,
    endTime,
    text,
    confidence: 0.9,
    chunkId: 'chunk_1',
  });

  it('returns empty arrays for empty input', async () => {
    const result = await createAdapters().momentFilter.filter({ segments: [], metadata: METADATA });
    expect(result).toEqual({ decisions: [], kept: [], skipped: [], provider: 'mock-moment-filter' });
  });

  it('skips filler cues, recap/skip-ahead phrasing and very short text', async () => {
    const segments = [
      segment('s_um', 'Um, so where was I? Let me pick that thought back up.'),
      segment('s_uh', 'Uh, let me think about that for a second before moving on.'),
      segment('s_youknow', 'You know, that is mostly recap at this point in the video.'),
      segment('s_basically', 'Basically, this is the same idea we already went over.'),
      segment('s_anyway', 'Anyway, let us keep moving and cover the next part.'),
      segment('s_recap', 'This section is mostly recap of the earlier chapter.'),
      segment('s_skip', 'If you already know this part, skip ahead to the next example.'),
      segment('s_short', 'Okay, so, yeah.'),
    ];
    const result = await createAdapters().momentFilter.filter({ segments, metadata: METADATA });
    expect(result.provider).toBe('mock-moment-filter');
    expect(result.kept).toEqual([]);
    expect(result.skipped).toHaveLength(segments.length);
    expect(result.decisions).toHaveLength(segments.length);
    for (const decision of result.decisions) {
      expect(decision.keep).toBe(false);
      expect(decision.shouldCaptureFrame).toBe(false);
      expect(decision.importance).toBeGreaterThanOrEqual(0.2);
      expect(decision.importance).toBeLessThanOrEqual(0.95);
      expect(decision.reason.length).toBeGreaterThan(0);
    }
    // Short-text and recap rules fire independently.
    expect(result.skipped.find((d) => d.segmentId === 's_short')?.reason).toContain('too short');
    expect(result.skipped.find((d) => d.segmentId === 's_recap')?.reason).toContain('recap');
    expect(result.skipped.find((d) => d.segmentId === 's_um')?.reason).toContain('filler cue');
  });

  it('keeps substantive segments and flags visual cues for frame capture', async () => {
    const segments = [
      segment('s_visual', 'On screen you can see the diagram of the chain rule and how each layer maps to the next.'),
      segment('s_formula', 'Here is the formula for the derivative of a composite function.'),
      segment('s_slide', 'Look at this slide: it breaks the product rule into three separate steps.'),
      segment('s_plain', 'The key idea is that every step stays reversible, so the result follows naturally.'),
    ];
    const result = await createAdapters().momentFilter.filter({ segments, metadata: METADATA });
    expect(result.kept).toHaveLength(segments.length);
    expect(result.skipped).toEqual([]);
    for (const decision of result.kept) {
      expect(decision.keep).toBe(true);
      expect(decision.importance).toBeGreaterThanOrEqual(0.45);
      expect(decision.importance).toBeLessThanOrEqual(0.95);
      expect(decision.startTime).toBe(5);
      expect(decision.endTime).toBe(8);
    }
    for (const id of ['s_visual', 's_formula', 's_slide']) {
      const decision = result.kept.find((d) => d.segmentId === id);
      expect(decision?.shouldCaptureFrame).toBe(true);
      expect(decision?.reason).toContain('visual cue');
    }
    // Plain text follows the deterministic hash bucket only.
    const plain = segment('s_plain', 'The key idea is that every step stays reversible, so the result follows naturally.');
    const plainDecision = evaluateMoment(plain);
    expect(plainDecision.shouldCaptureFrame).toBe(hashString(`${plain.id}|${plain.text.toLowerCase()}`) % 5 === 0);
  });

  it('fills decisions, kept and skipped consistently and keeps input order', async () => {
    const segments = [
      segment('a', 'Um, let me think about that for a second before moving on.'),
      segment('b', 'The derivative measures how a function changes as its input changes.'),
      segment('c', 'Okay, so, yeah.'),
      segment('d', 'Look at this chart: the slope rises quickly and then levels off near the limit.'),
    ];
    const result = await createAdapters().momentFilter.filter({ segments, metadata: METADATA });
    expect(result.decisions.map((d) => d.segmentId)).toEqual(['a', 'b', 'c', 'd']);
    expect(result.kept.map((d) => d.segmentId)).toEqual(['b', 'd']);
    expect(result.skipped.map((d) => d.segmentId)).toEqual(['a', 'c']);
    expect([...result.kept, ...result.skipped].length).toBe(result.decisions.length);
    expect(result.decisions.filter((d) => d.keep)).toEqual(result.kept);
    expect(result.decisions.filter((d) => !d.keep)).toEqual(result.skipped);
    // Decisions carry the original text and timestamps.
    expect(result.decisions[1].text).toBe(segments[1].text);
    expect(result.kept[1].shouldCaptureFrame).toBe(true);
  });

  it('is deterministic', async () => {
    const segments = makeChunks().flatMap((_, index) =>
      segment(`seg_${index}`, `Substantive explanation number ${index} about derivatives and limits in detail.`, index, index + 1),
    );
    const a = await createAdapters().momentFilter.filter({ segments, metadata: METADATA });
    const b = await createAdapters().momentFilter.filter({ segments, metadata: METADATA });
    expect(a).toEqual(b);
  });
});

/* -------------------------------------------------------------------------- */
/* MockVision                                                                 */
/* -------------------------------------------------------------------------- */

describe('MockVision', () => {
  it('returns an empty array for empty frames', async () => {
    const result = await createAdapters().vision.analyzeFrames({ frames: [], metadata: METADATA });
    expect(result).toEqual([]);
  });

  it('consumes every frame in order using real timestamp, dimensions and size', async () => {
    const frames = Array.from({ length: 24 }, (_, index) =>
      makeFrame(`frame_${index}`, 10 + index * 3.25, {
        sessionId: 'session_dQw4w9WgXcQ',
        width: index === 0 ? 1280 : 640,
        height: index === 0 ? 720 : 360,
        sizeBytes: index === 0 ? 145_600 : 20_480,
        mimeType: index === 0 ? 'image/jpeg' : index === 1 ? 'image/png' : 'image/jpeg',
      }),
    );
    const results = await createAdapters().vision.analyzeFrames({ frames, metadata: METADATA });

    expect(results).toHaveLength(frames.length);
    const kinds = new Set<string>();
    results.forEach((result, index) => {
      const frame = frames[index];
      expect(result.frameId).toBe(frame.id);
      expect(result.timestamp).toBe(frame.timestamp);
      expect(result.provider).toBe('mock-vision');
      expect(['slide', 'code', 'formula', 'diagram', 'text', 'unknown']).toContain(result.kind);
      expect(result.confidence).toBeGreaterThanOrEqual(0.35);
      expect(result.confidence).toBeLessThanOrEqual(0.6);
      expect(result.extractedText.startsWith('[Mock OCR]')).toBe(true);
      expect(result.extractedText).toContain(formatTimestamp(frame.timestamp));
      expect(result.extractedText).toContain(`${frame.width}×${frame.height}`);
      expect(result.extractedText).toContain(formatBytes(frame.sizeBytes));
      expect(result.summary.length).toBeGreaterThan(20);
      expect(result.summary).toMatch(/not read|placeholder/i);
      expect(result.summary).not.toMatch(/undefined|NaN/);
      kinds.add(result.kind);
    });

    // Real format and size make it into the first OCR line.
    expect(results[0].extractedText).toContain('JPEG');
    expect(results[0].extractedText).toContain('142.2 KB');
    expect(results[1].extractedText).toContain('PNG');
    // Over 24 frames the deterministic bucket covers several kinds.
    expect(kinds.size).toBeGreaterThanOrEqual(3);
  });

  it('depends on sessionId + frameId and stays deterministic', async () => {
    const frame = makeFrame('frame_x', 42.5, { sessionId: 'session_one' });
    const otherSession = { ...frame, sessionId: 'session_two' };
    const a = await createAdapters().vision.analyzeFrames({ frames: [frame], metadata: METADATA });
    const b = await createAdapters().vision.analyzeFrames({ frames: [frame], metadata: METADATA });
    const c = await createAdapters().vision.analyzeFrames({ frames: [otherSession], metadata: METADATA });
    expect(a).toEqual(b);
    const hash = hashString('mock-vision|session_one|frame_x');
    const bucket = hash % 100;
    const expectedKind =
      bucket < 26 ? 'slide' : bucket < 46 ? 'code' : bucket < 62 ? 'formula' : bucket < 80 ? 'diagram' : bucket < 93 ? 'text' : 'unknown';
    expect(a[0].kind).toBe(expectedKind);
    expect(a[0].confidence).toBe(Math.round((0.35 + (hash % 26) / 100) * 100) / 100);
    // A different session id is a different hash input: deterministic in its own right.
    expect(await createAdapters().vision.analyzeFrames({ frames: [otherSession], metadata: METADATA })).toEqual(c);
  });

  it('tolerates missing metadata and odd dimensions without NaN', async () => {
    const frame = makeFrame('frame_odd', Number.NaN, { width: 0, height: Number.NaN, sizeBytes: -5, mimeType: 'image/x-weird' });
    const results = buildMockVisionResults([frame], EMPTY_METADATA);
    expect(results).toHaveLength(1);
    expect(results[0].timestamp).toBe(0);
    expect(results[0].extractedText).toContain('0×0');
    expect(results[0].extractedText).not.toMatch(/NaN|undefined/);
    expect(results[0].summary).not.toMatch(/NaN|undefined/);
    expect(results[0].confidence).toBeGreaterThanOrEqual(0.35);
    expect(results[0].confidence).toBeLessThanOrEqual(0.6);
  });
});

/* -------------------------------------------------------------------------- */
/* MockNoteSynthesizer helpers                                                */
/* -------------------------------------------------------------------------- */

describe('synthesizer helpers', () => {
  it('sampleEvenly covers the start, middle and end without duplicates', () => {
    const items = Array.from({ length: 23 }, (_, index) => index + 1);
    const sampled = sampleEvenly(items, 6);
    expect(sampled).toHaveLength(6);
    expect(sampled[0]).toBe(1);
    expect(sampled[sampled.length - 1]).toBe(23);
    expect(new Set(sampled).size).toBe(sampled.length);
    expect(sampled).toEqual([...sampled].sort((a, b) => a - b));
    expect(sampleEvenly(items.slice(0, 3), 6)).toEqual([1, 2, 3]);
    expect(sampleEvenly([], 6)).toEqual([]);
    expect(sampleEvenly(items, 0)).toEqual([]);
  });

  it('conciseTakeaway strips filler and visual boilerplate and ends as a sentence', () => {
    expect(conciseTakeaway('Um, so the derivative measures how a function changes.')).toBe(
      'The derivative measures how a function changes.',
    );
    expect(conciseTakeaway('On screen you can see a diagram of the chain rule and how each layer maps to the next.')).toBe(
      'A diagram of the chain rule and how each layer maps to the next.',
    );
    expect(conciseTakeaway('Look at this slide: it breaks the product rule into three steps')).toBe(
      'It breaks the product rule into three steps.',
    );
    expect(conciseTakeaway('')).toBe('');
    expect(conciseTakeaway(undefined)).toBe('');
    const long = conciseTakeaway('word '.repeat(120), 80);
    expect(long.length).toBeLessThanOrEqual(83);
    expect(long.endsWith('...')).toBe(true);
    expect(long).not.toMatch(/undefined|NaN/);
  });

  it('deriveMomentHeading produces a short heading', () => {
    const heading = deriveMomentHeading('The key idea behind the chain rule is that every step stays reversible, so the result follows naturally.');
    expect(heading.length).toBeGreaterThan(0);
    expect(heading.length).toBeLessThanOrEqual(60);
    expect(heading).not.toMatch(/[.!?,;:]$/);
    expect(deriveMomentHeading('')).toBe('Key moment');
  });

  it('findVisionForRange picks the nearest vision result inside the range only', () => {
    const visions = [
      makeVisionResult({ frameId: 'f_early', timestamp: 9.9 }),
      makeVisionResult({ frameId: 'f_in_far', timestamp: 10.5 }),
      makeVisionResult({ frameId: 'f_in_near', timestamp: 12.4 }),
      makeVisionResult({ frameId: 'f_late', timestamp: 20.1 }),
    ];
    expect(findVisionForRange(visions, 10, 20)?.frameId).toBe('f_in_near');
    expect(findVisionForRange(visions, 10.6, 11.9)).toBeNull();
    expect(findVisionForRange(visions, 20, 25)?.frameId).toBe('f_late');
    expect(findVisionForRange([], 0, 100)).toBeNull();
    // Exact boundary timestamps count as inside the range.
    expect(findVisionForRange(visions, 9.9, 10.0)?.frameId).toBe('f_early');
  });

  it('findVisionForMoment relaxes matching to the nearest ambient frame within tolerance', () => {
    const visions = [
      makeVisionResult({ frameId: 'f_before', timestamp: 12 }),
      makeVisionResult({ frameId: 'f_inside', timestamp: 30 }),
      makeVisionResult({ frameId: 'f_after', timestamp: 41 }),
      makeVisionResult({ frameId: 'f_far', timestamp: 80 }),
    ];
    // A frame inside the segment always wins over closer outside frames.
    expect(findVisionForMoment(visions, 29, 31, 12)?.frameId).toBe('f_inside');
    // Otherwise the nearest saved frame within the window is attached.
    expect(findVisionForMoment(visions, 20, 22, 12)?.frameId).toBe('f_before');
    expect(findVisionForMoment(visions, 48, 50, 12)?.frameId).toBe('f_after');
    // Outside the tolerance window the moment stays unillustrated.
    expect(findVisionForMoment(visions, 60, 64, 12)).toBeNull();
    expect(findVisionForMoment([], 0, 10, 12)).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* MockNoteSynthesizer                                                        */
/* -------------------------------------------------------------------------- */

describe('MockNoteSynthesizer', () => {
  it('builds a complete, polished draft from the full mock pipeline', async () => {
    const { draft, filtered, transcription, vision, chunks } = await runPipeline();

    expect(draft.title).toBe(METADATA.title);

    const md = draft.contentMarkdown;
    // H1 and all required sections.
    expect(md.startsWith(`# ${METADATA.title}\n`)).toBe(true);
    for (const section of ['## Overview', '## Key Takeaways', '## Timeline', '## Visual Snapshots', '## Review Questions', '## Session Stats']) {
      expect(md).toContain(section);
    }

    // Metadata blockquote: channel, playlist, buffered stats, adapters, local-only notice.
    expect(md).toContain('> **Channel:** Math Without Fear · **Playlist:** Calculus Foundations (video 3) · **Buffered:** 00:28 across 8 chunks · **Segments:**');
    expect(md).toContain('mock-transcriber (transcription) → mock-moment-filter (moment filter) → mock-vision (vision) → mock-note-synthesizer (synthesis)');
    expect(md).toContain('No external AI calls were made');

    // No leaked JS values anywhere.
    expect(md).not.toMatch(/undefined|NaN|\[object Object\]/);
    expect(md).not.toContain('data:image');

    // Overview mentions title, channel, topics and kept/skipped counts.
    const overviewMatch = /## Overview\n\n([^\n]+)/.exec(md);
    expect(overviewMatch).not.toBeNull();
    const overview = overviewMatch?.[1] ?? '';
    expect(overview).toContain(METADATA.title);
    expect(overview).toContain(METADATA.channel);
    expect(overview).toContain(`${filtered.kept.length} substantive moments were kept`);
    expect(overview).toContain(`${filtered.skipped.length} filler or low-value moments were skipped`);
    expect(overview).toContain('key topics');
    const sentenceCount = overview.split(/(?<=[.!?])\s+/).length;
    expect(sentenceCount).toBeGreaterThanOrEqual(2);
    expect(sentenceCount).toBeLessThanOrEqual(3);

    // Key takeaways: 4–6 bullets, each with a timestamp, derived from kept decisions.
    const takeawaysBlock = /## Key Takeaways\n\n([\s\S]*?)\n\n## Timeline/.exec(md)?.[1] ?? '';
    const takeawayBullets = takeawaysBlock.split('\n').filter((line) => line.startsWith('- '));
    expect(takeawayBullets.length).toBeGreaterThanOrEqual(4);
    expect(takeawayBullets.length).toBeLessThanOrEqual(6);
    for (const bullet of takeawayBullets) {
      expect(bullet).toMatch(/^- \*\*\[\d{2}:\d{2}\]\*\* \S/);
    }
    // Every takeaway timestamp belongs to a real kept decision.
    const keptStarts = new Set(filtered.kept.map((decision) => formatTimestamp(decision.startTime)));
    for (const bullet of takeawayBullets) {
      const stamp = /\[(\d{2}:\d{2})\]/.exec(bullet)?.[1] ?? '';
      expect(keptStarts.has(stamp)).toBe(true);
    }

    // Timeline: 1–10 entries with matching headings, timestamps and visual notes.
    const timelineBlock = /## Timeline\n\n([\s\S]*?)\n\n## Visual Snapshots/.exec(md)?.[1] ?? '';
    const headings = timelineBlock.split('\n').filter((line) => line.startsWith('### '));
    expect(headings.length).toBeGreaterThanOrEqual(1);
    expect(headings.length).toBeLessThanOrEqual(10);
    expect(draft.timelineEntries).toHaveLength(headings.length);
    headings.forEach((heading, index) => {
      expect(heading).toMatch(/^### \[\d{2}:\d{2} – \d{2}:\d{2}\] \S/);
      const entry = draft.timelineEntries[index];
      expect(entry.startTime).toBeLessThanOrEqual(entry.endTime);
      expect(entry.takeaway.length).toBeGreaterThan(0);
      if (entry.frameId !== null) {
        expect(entry.frameId).toMatch(/^frame_/);
        const visionResult = vision.find((result) => result.frameId === entry.frameId);
        expect(visionResult).toBeDefined();
        if (visionResult) {
          // Prefer frames inside the moment, otherwise allow a nearby ambient frame.
          const distance =
            visionResult.timestamp < entry.startTime
              ? entry.startTime - visionResult.timestamp
              : visionResult.timestamp > entry.endTime
                ? visionResult.timestamp - entry.endTime
                : 0;
          expect(distance).toBeLessThanOrEqual(AUTO_FRAME_MATCH_WINDOW_SECONDS + 1e-6);
        }
        expect(timelineBlock).toContain('_Visual captured at');
      }
    });
    // At least one kept moment carried a vision match in this fixture.
    expect(draft.timelineEntries.some((entry) => entry.frameId !== null)).toBe(true);

    // Visual snapshots: one bullet per vision result, using its real timestamp.
    const snapshotsBlock = /## Visual Snapshots\n\n([\s\S]*?)\n\n## Review Questions/.exec(md)?.[1] ?? '';
    for (const result of vision) {
      expect(snapshotsBlock).toContain(`[${formatTimestamp(result.timestamp)}]`);
      expect(snapshotsBlock).toContain(result.extractedText.slice(0, 40));
      expect(snapshotsBlock).toContain(result.frameId);
    }
    expect(snapshotsBlock).toContain('[Mock OCR]');
    expect(snapshotsBlock).not.toMatch(/undefined|NaN/);

    // Review questions: 3–5, matching the markdown list, timestamps valid.
    const questionsBlock = /## Review Questions\n\n([\s\S]*?)\n\n## Session Stats/.exec(md)?.[1] ?? '';
    const questionLines = questionsBlock.split('\n').filter((line) => /^\d+\. /.test(line));
    expect(questionLines).toHaveLength(draft.reviewQuestions.length);
    expect(draft.reviewQuestions.length).toBeGreaterThanOrEqual(3);
    expect(draft.reviewQuestions.length).toBeLessThanOrEqual(5);
    const usedStamps = new Set<string>([...keptStarts, ...vision.map((result) => formatTimestamp(result.timestamp))]);
    draft.reviewQuestions.forEach((question: ReviewQuestion, index: number) => {
      const rendered = questionLines[index].replace(/^\d+\. /, '');
      const prefix = question.timestamp !== null ? `**[${formatTimestamp(question.timestamp)}]** ` : '';
      expect(rendered).toBe(`${prefix}${question.question}`);
      if (question.timestamp !== null) {
        expect(usedStamps.has(formatTimestamp(question.timestamp))).toBe(true);
      }
    });

    // Session stats reflect the real inputs.
    const statsBlock = /## Session Stats\n\n([\s\S]*)$/.exec(md)?.[1] ?? '';
    expect(statsBlock).toContain(`- **Audio chunks:** ${chunks.length}`);
    expect(statsBlock).toContain('- **Buffered audio (merged):** 29s (00:28)');
    expect(statsBlock).toContain(`- **Transcript segments:** ${transcription.segments.length}`);
    expect(statsBlock).toContain(`- **Kept moments:** ${filtered.kept.length}`);
    expect(statsBlock).toContain(`- **Skipped moments:** ${filtered.skipped.length}`);
    expect(statsBlock).toContain(`- **Frames analyzed:** ${vision.length}`);
    expect(statsBlock).toContain('- **Draft generated at:** 2026-01-01T00:10:00.000Z');
    expect(statsBlock).not.toContain('version');
  });

  it('is deterministic across repeated runs', async () => {
    const a = await runPipeline();
    const b = await runPipeline();
    expect(a.transcription).toEqual(b.transcription);
    expect(a.filtered).toEqual(b.filtered);
    expect(a.vision).toEqual(b.vision);
    expect(a.draft).toEqual(b.draft);
  });

  it('handles a completely empty session without undefined, NaN or crashes', async () => {
    const draft = await createAdapters().synthesizer.synthesize(
      baseSynthInput({
        metadata: EMPTY_METADATA,
        playlist: null,
        session: makeSession({ title: '', channel: '', playlistId: null, playlistIndex: null, description: '', chapters: [] }),
      }),
    );
    const md = draft.contentMarkdown;
    expect(draft.title).toBe('Untitled YouTube video');
    expect(md).not.toMatch(/undefined|NaN|\[object Object\]|null/);
    expect(md.startsWith('# Untitled YouTube video\n')).toBe(true);
    expect(md).toContain('> **Channel:** Unknown channel · **Buffered:** 00:00 across 0 chunks · **Segments:** 0');
    expect(md).toContain('## Overview');
    expect(md).toContain('No transcript segments were produced for this draft');
    expect(md).toContain('No substantive speech was retained for this draft.');
    expect(md).toContain('_No substantive moments were retained, so no timeline was generated._');
    expect(md).toContain('_No frames were analyzed for this draft._');
    expect(draft.timelineEntries).toEqual([]);
    expect(draft.reviewQuestions.length).toBeGreaterThanOrEqual(3);
    expect(draft.reviewQuestions.length).toBeLessThanOrEqual(5);
    for (const section of ['## Overview', '## Key Takeaways', '## Timeline', '## Visual Snapshots', '## Review Questions', '## Session Stats']) {
      expect(md).toContain(section);
    }
  });

  it('omits the playlist when there is none and handles sparse kept moments', async () => {
    const draft = buildMockNoteDraft(
      baseSynthInput({
        playlist: null,
        metadata: { ...METADATA, playlistTitle: null, playlistIndex: null },
        transcript: [
          { id: 's1', startTime: 0, endTime: 2, text: 'x', confidence: 0.8, chunkId: 'c1' },
          { id: 's2', startTime: 2, endTime: 4, text: 'y', confidence: 0.8, chunkId: 'c1' },
        ],
        kept: [makeDecision({ segmentId: 's2', startTime: 20, endTime: 24, text: 'Um, this is filler that should never be kept.' })],
        skippedCount: 1,
        chunkCount: 2,
        bufferedSeconds: 125,
        visionResults: [],
        frames: [],
      }),
    );
    const md = draft.contentMarkdown;
    expect(md).not.toContain('**Playlist:**');
    expect(md).toContain('**Buffered:** 02:05 across 2 chunks');
    expect(md).toContain('- **Buffered audio (merged):** 2m 5s (02:05)');
    expect(md).toContain('_No frames were analyzed for this draft._');
    expect(draft.timelineEntries).toHaveLength(1);
    expect(draft.timelineEntries[0].frameId).toBeNull();
    // Filler cue is stripped from derived text.
    expect(draft.timelineEntries[0].takeaway).toBe('This is filler that should never be kept.');
    expect(md).toContain('- **[00:20]** This is filler that should never be kept.');
    expect(md).toContain('1 substantive moment was kept and 1 filler or low-value moment was skipped');
    // Only one kept moment means only one takeaway bullet (not padded with invented content).
    const takeawaysBlock = /## Key Takeaways\n\n([\s\S]*?)\n\n## Timeline/.exec(md)?.[1] ?? '';
    expect(takeawaysBlock.split('\n').filter((line) => line.startsWith('- '))).toHaveLength(1);
  });

  it('spreads takeaways and timeline entries across long kept lists (max 6 / 10, first and last covered)', () => {
    const kept: MomentDecision[] = Array.from({ length: 27 }, (_, index) =>
      makeDecision({
        segmentId: `seg_${index}`,
        startTime: index * 10,
        endTime: index * 10 + 6,
        text: `Substantive explanation number ${index} covering the chain rule with a distinct worked example.`,
      }),
    );
    const draft = buildMockNoteDraft(
      baseSynthInput({
        kept,
        skippedCount: 4,
        chunkCount: 27,
        bufferedSeconds: 270,
      }),
    );
    const md = draft.contentMarkdown;
    const takeawaysBlock = /## Key Takeaways\n\n([\s\S]*?)\n\n## Timeline/.exec(md)?.[1] ?? '';
    const bullets = takeawaysBlock.split('\n').filter((line) => line.startsWith('- '));
    expect(bullets).toHaveLength(6);
    expect(bullets[0]).toContain('[00:00]');
    expect(bullets[bullets.length - 1]).toContain(`[${formatTimestamp(26 * 10)}]`);

    expect(draft.timelineEntries).toHaveLength(10);
    expect(draft.timelineEntries[0].startTime).toBe(0);
    expect(draft.timelineEntries[draft.timelineEntries.length - 1].startTime).toBe(26 * 10);
    const starts = draft.timelineEntries.map((entry) => entry.startTime);
    expect(new Set(starts).size).toBe(starts.length);
  });

  it('matches frames to timeline entries by preferring frames inside the range and falling back within tolerance', () => {
    const kept: MomentDecision[] = [
      makeDecision({ segmentId: 'seg_a', startTime: 10, endTime: 20, text: 'The chain rule lets you differentiate composite functions step by step.' }),
      makeDecision({ segmentId: 'seg_b', startTime: 30, endTime: 40, text: 'The product rule keeps one factor fixed while the other one changes.' }),
      makeDecision({ segmentId: 'seg_c', startTime: 50, endTime: 60, text: 'Limits describe the value a function approaches near a point without reaching it.' }),
    ];
    const visionResults: VisionResult[] = [
      makeVisionResult({ frameId: 'f_far', timestamp: 10.2, kind: 'slide' }),
      makeVisionResult({ frameId: 'f_near', timestamp: 18.7, kind: 'diagram' }),
      makeVisionResult({ frameId: 'f_between', timestamp: 25, kind: 'code' }),
      makeVisionResult({ frameId: 'f_late', timestamp: 59.9, kind: 'formula' }),
    ];
    const draft = buildMockNoteDraft(
      baseSynthInput({
        transcript: kept.map((decision, index) => ({
          id: decision.segmentId,
          startTime: decision.startTime,
          endTime: decision.endTime,
          text: decision.text,
          confidence: 0.9,
          chunkId: `c${index}`,
        })),
        decisions: kept,
        kept,
        skippedCount: 0,
        visionResults,
        frames: visionResults.map((result, index) => makeFrame(result.frameId, result.timestamp, { triggerReason: index === 0 ? 'manual' : 'moment_filter' })),
        chunkCount: 3,
        bufferedSeconds: 30,
      }),
    );

    // seg_a spans 10–20 and holds f_far (10.2) and f_near (18.7); midpoint 15 → f_near is nearer.
    // seg_b has no frame inside 30–40, so the nearest ambient frame f_between (25, 5s away) is attached.
    // seg_c holds f_late at 59.9 inside the range.
    expect(draft.timelineEntries.map((entry: TimelineEntry) => entry.frameId)).toEqual(['f_near', 'f_between', 'f_late']);

    const md = draft.contentMarkdown;
    const timelineBlock = /## Timeline\n\n([\s\S]*?)\n\n## Visual Snapshots/.exec(md)?.[1] ?? '';
    expect(timelineBlock).toContain('_Visual captured at 00:18 (Mock Vision: diagram, confidence 0.48)_');
    expect(timelineBlock).toContain('_Visual captured at 00:25');
    expect(timelineBlock).toContain('_Visual captured at 00:59 (Mock Vision: formula, confidence 0.48)_');
    // No data URLs are ever embedded in the markdown.
    expect(md).not.toContain('data:image');
    expect(md).not.toContain('frame://');
  });

  it('honours the optional translation note and sanitises control characters', async () => {
    const draft = await createAdapters().synthesizer.synthesize(
      baseSynthInput({
        metadata: {
          ...METADATA,
          title: 'Line one\u0000\u0007 line two\u202e',
          channel: 'Math\tChannel',
        },
        translationNote: 'Translated from Hindi with a local glossary.',
        kept: [
          makeDecision({
            segmentId: 'seg\u0001',
            startTime: 12.5,
            endTime: 16,
            text: 'Look at this slide:\u0000 the chain rule\u202e builds on\u0007 simpler derivatives.',
          }),
        ],
        skippedCount: 0,
        chunkCount: 1,
        bufferedSeconds: 16,
      }),
    );
    const md = draft.contentMarkdown;
    expect(md).not.toMatch(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u202e]/);
    expect(md).toContain('> **Translation note:** Translated from Hindi with a local glossary.');
    expect(draft.title).not.toMatch(/[\u0000-\u001f\u202e]/);
    expect(md).not.toMatch(/undefined|NaN/);
    // Frame/video ids of geometry never leak into the translation-note draft.
    expect(md).toContain('_No frames were analyzed for this draft._');
    expect(draft.timelineEntries).toHaveLength(1);
    expect(draft.timelineEntries[0].startTime).toBe(12.5);
    expect(draft.timelineEntries[0].endTime).toBe(16);
    expect(draft.timelineEntries[0].takeaway).toBe('The chain rule builds on simpler derivatives.');
  });

  it('never emits NaN/undefined when stats are invalid and clamps odd vision confidences', () => {
    const draft = buildMockNoteDraft(
      baseSynthInput({
        chunkCount: Number.NaN,
        bufferedSeconds: Number.POSITIVE_INFINITY,
        generatedAt: '',
        visionResults: [
          makeVisionResult({
            frameId: 'f_bad',
            timestamp: 5,
            kind: 'hologram' as unknown as VisionResult['kind'],
            confidence: Number.NaN,
            extractedText: '',
            summary: '',
          }),
        ],
        kept: [makeDecision({ startTime: Number.NaN, endTime: Number.POSITIVE_INFINITY, text: 'Valid substantive text survives bad numbers.' })],
        skippedCount: Number.NaN,
      }),
    );
    const md = draft.contentMarkdown;
    expect(md).not.toMatch(/undefined|NaN|Infinity/);
    expect(md).toContain('- **Audio chunks:** 0');
    expect(md).toContain('- **Buffered audio (merged):** 0s (00:00)');
    expect(md).toContain('- **Skipped moments:** 0');
    expect(md).toContain('- **Frames analyzed:** 1');
    expect(md).toContain('confidence 0.00');
    expect(draft.timelineEntries[0].startTime).toBe(0);
    expect(draft.reviewQuestions.length).toBeGreaterThanOrEqual(3);
    expect(draft.reviewQuestions.length).toBeLessThanOrEqual(5);
  });

  it('piggybacks normalized concept tags (6–12) and grounded quiz items on the draft', async () => {
    const { draft, transcription, filtered, vision } = await runPipeline();
    const concepts = draft.concepts ?? [];
    expect(concepts.length).toBeGreaterThanOrEqual(6);
    expect(concepts.length).toBeLessThanOrEqual(12);
    expect(new Set(concepts).size).toBe(concepts.length);
    for (const concept of concepts) {
      expect(concept).toBe(concept.toLowerCase());
      expect(concept).toBe(concept.trim());
      expect(concept.length).toBeGreaterThanOrEqual(2);
      expect(concept.length).toBeLessThanOrEqual(48);
      expect(concept).not.toMatch(/[*#`]/);
    }

    const quiz = draft.quiz ?? [];
    expect(quiz).toHaveLength(draft.reviewQuestions.length);
    const material = [
      ...transcription.segments.map((segment) => segment.text),
      ...filtered.kept.map((decision) => decision.text),
      ...vision.map((result) => `${result.summary} ${result.extractedText}`),
      ...draft.timelineEntries.map((entry) => entry.takeaway),
    ]
      .join(' ')
      .toLowerCase();
    quiz.forEach((item, index) => {
      const question = draft.reviewQuestions[index];
      expect(item.question).toBe(question.question);
      expect(item.timestampSec).toBe(question.timestamp);
      const answer = item.answer ?? '';
      expect(answer.length).toBeGreaterThan(0);
      expect(answer.length).toBeLessThanOrEqual(260);
      expect(answer).not.toMatch(/\*\*|undefined|NaN/);
      if (!/^Review \d{2}:\d{2} in the transcript/.test(answer)) {
        const words = answer.toLowerCase().match(/[a-z]{4,}/g) ?? [];
        if (words.length > 0) {
          expect(words.some((word) => material.includes(word))).toBe(true);
        }
      }
    });
  });

  it('keeps concepts/quiz deterministic and degrades gracefully on empty input', async () => {
    const { draft: a } = await runPipeline();
    const { draft: b } = await runPipeline();
    expect(a.concepts).toEqual(b.concepts);
    expect(a.quiz).toEqual(b.quiz);

    const empty = await createAdapters().synthesizer.synthesize(
      baseSynthInput({
        metadata: EMPTY_METADATA,
        playlist: null,
        session: makeSession({ title: '', channel: '', playlistId: null, playlistIndex: null, description: '', chapters: [] }),
      }),
    );
    expect(Array.isArray(empty.concepts)).toBe(true);
    expect((empty.quiz ?? []).length).toBe(empty.reviewQuestions.length);
    for (const item of empty.quiz ?? []) {
      expect(item.answer).toMatch(/^Review \d{2}:\d{2} in the transcript and explain this idea in your own words\.$/);
    }
  });

  it('grounds a quiz answer in the best keyword-matching transcript line and falls back cleanly', () => {
    const grounded = buildMockQuizDraft(
      [{ question: 'How would you explain **chain rule** in your own words?', timestamp: 22 }],
      [
        { id: 's1', startTime: 0, endTime: 4, text: 'Um, an unrelated introduction about limits.', confidence: 0.9, chunkId: null },
        {
          id: 's2',
          startTime: 20,
          endTime: 24,
          text: 'Look at this slide: the chain rule composes derivatives of nested functions.',
          confidence: 0.9,
          chunkId: null,
        },
      ],
      [],
      [],
      [],
    );
    expect(grounded).toHaveLength(1);
    expect(grounded[0].question).toBe('How would you explain **chain rule** in your own words?');
    expect(grounded[0].timestampSec).toBe(22);
    expect(grounded[0].answer).toContain('chain rule composes derivatives');
    expect(grounded[0].answer).not.toContain('**');

    const fallback = buildMockQuizDraft(
      [
        { question: 'What is entropy?', timestamp: 75 },
        { question: 'Explain fields.', timestamp: null },
      ],
      [],
      [],
      [],
      [],
    );
    expect(fallback).toEqual([
      {
        question: 'What is entropy?',
        answer: 'Review 01:15 in the transcript and explain this idea in your own words.',
        timestampSec: 75,
      },
      {
        question: 'Explain fields.',
        answer: 'Review 00:00 in the transcript and explain this idea in your own words.',
        timestampSec: null,
      },
    ]);
  });
});
