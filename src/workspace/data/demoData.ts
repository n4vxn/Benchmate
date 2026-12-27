/**
 * Test fixture library for workspace tests only. Not imported by production
 * UI or the background service worker; users only ever see real captured
 * sessions.
 *
 * `seedDemoLibrary()` never overwrites an existing library. On an empty
 * database it creates six realistic sessions (two 2-video playlists and two
 * standalone videos) with synthetic 2-second audio chunks, stylish SVG slide
 * frames and real notes generated through the bundled mock adapter pipeline:
 * transcription -> moment filter -> vision -> synthesis -> saveNote.
 *
 * No chrome APIs, no network, no external assets: SVG frames are inline data
 * URLs and the only URLs stored are canonical YouTube watch URLs.
 */

import { buildKeyterms, createAdapters, type AdapterRegistry } from '../../adapters';
import { chunkIdFor, sessionIdForVideo } from '../../shared/ids';
import type {
  AudioChunkRecord,
  FrameRecord,
  FrameTriggerReason,
  VideoChapter,
  VideoMetadata,
} from '../../shared/types';
import {
  addFrame,
  ensureSessionForVideo,
  estimateDataUrlBytes,
  getLibraryData,
  getSession,
  recomputeSessionStats,
  saveNote,
  storeAudioChunk,
  updateChunkTranscription,
} from '../../storage/repository';
import { flattenLibrary } from './sessionLoader';
import { clipText } from './text';

const CHUNK_MIME = 'audio/webm;codecs=opus';
const CHUNK_BYTES = 64;
const CHUNK_SECONDS = 2;
const FRAME_WIDTH = 1280;
const FRAME_HEIGHT = 720;
const HOUR_MS = 3_600_000;

interface DemoSlide {
  title: string;
  lines: string[];
  kind?: 'bullets' | 'code';
}

interface DemoVideo {
  video: VideoMetadata;
  /** 22..30 synthetic 2-second chunks. */
  chunkCount: number;
  /** Session updatedAt / generatedAt relative to "now" (negative = in the past). */
  seedOffsetMs: number;
  accent: string;
  slides: DemoSlide[];
}

/* -------------------------------------------------------------------------- */
/* Demo content                                                               */
/* -------------------------------------------------------------------------- */

function chapters(entries: Array<[number, string]>): VideoChapter[] {
  return entries.map(([time, title]) => ({ time, title }));
}

const DEMO_VIDEOS: readonly DemoVideo[] = [
  /* --------------------------- Agentic AI playlist -------------------------- */
  {
    seedOffsetMs: -5 * HOUR_MS,
    chunkCount: 26,
    accent: '#34d399',
    video: {
      videoId: 'agnt1Tools1',
      title: 'Building Your First Tool-Using Agent',
      channel: 'Ambient Lab',
      url: 'https://www.youtube.com/watch?v=agnt1Tools1',
      duration: 186,
      playlistId: 'PL_AMBIENT_AGENTS',
      playlistTitle: 'Agentic AI Foundations',
      playlistIndex: 1,
      description:
        'A hands-on introduction to agentic AI workflows: how a language model becomes an agent when it can call tools, inspect results and loop toward a goal. We design a small research assistant, define tool schemas, add stopping conditions, and test guardrails against hallucinated tool calls. Covers planning, tool use, memory, evaluation and safety.',
      chapters: chapters([
        [0, 'Why agents need tools'],
        [36, 'Designing tool schemas'],
        [84, 'The observe-think-act loop'],
        [132, 'Guardrails and evaluation'],
      ]),
      source: 'watch',
    },
    slides: [
      {
        title: 'Agents = Model + Tools + Loop',
        lines: [
          'A language model proposes the next action',
          'Tools ground each step in real data',
          'The loop repeats until a stopping condition',
        ],
      },
      {
        title: 'Designing a Tool Schema',
        kind: 'code',
        lines: [
          'search_notes(query: str, limit: int = 5)',
          'read_page(url: str) -> Document',
          'save_summary(title: str, bullets: list[str])',
        ],
      },
      {
        title: 'Observe, Think, Act',
        lines: [
          'Observe: read the tool result carefully',
          'Think: decide the single next step',
          'Act: call one tool with valid arguments',
          'Stop: answer, or hand off to a human',
        ],
      },
      {
        title: 'Guardrails That Actually Work',
        lines: [
          'Validate arguments before every call',
          'Cap loop iterations and total spend',
          'Log each action and tool result for review',
        ],
      },
      {
        title: 'Evaluating an Agent',
        lines: [
          'Score task success, not just fluency',
          'Replay failing traces as regression tests',
          'Track latency, tool errors and cost per task',
        ],
      },
    ],
  },
  {
    seedOffsetMs: -4 * HOUR_MS,
    chunkCount: 27,
    accent: '#60a5fa',
    video: {
      videoId: 'agnt2Loops1',
      title: 'Planning, Memory and Reflection in Agent Loops',
      channel: 'Ambient Lab',
      url: 'https://www.youtube.com/watch?v=agnt2Loops1',
      duration: 214,
      playlistId: 'PL_AMBIENT_AGENTS',
      playlistTitle: 'Agentic AI Foundations',
      playlistIndex: 2,
      description:
        'How to make agents more reliable with explicit planning, short-term and long-term memory, and reflection. We compare plan-and-execute with ReAct-style reasoning, store facts in a vector memory, critique failed runs, and measure when reflection improves results on multi-step tasks.',
      chapters: chapters([
        [0, 'Plan-and-execute vs ReAct'],
        [52, 'Short-term and long-term memory'],
        [118, 'Reflection and self-critique'],
        [170, 'Measuring reliability'],
      ]),
      source: 'watch',
    },
    slides: [
      {
        title: 'Plan First, Then Execute',
        lines: [
          'Break the goal into ordered subtasks',
          'Re-plan when a tool result surprises you',
          'Keep the plan visible to the user',
        ],
      },
      {
        title: 'Three Layers of Agent Memory',
        lines: [
          'Working memory: the current scratchpad',
          'Episodic memory: past tool traces',
          'Semantic memory: retrieved facts and notes',
        ],
      },
      {
        title: 'The Reflection Loop',
        kind: 'code',
        lines: ['trace -> critique -> revise -> retry (max 2)'],
      },
      {
        title: 'When Reflection Helps',
        lines: [
          'Multi-step tasks with clear checks',
          'Recovering from a failed tool call',
          'Not worth it for simple lookups',
        ],
      },
      {
        title: 'Reliability Metrics',
        lines: [
          'Success rate per task family',
          'Average steps and retries per task',
          'Cost per completed task',
        ],
      },
    ],
  },

  /* ------------------------- System design playlist ------------------------- */
  {
    seedOffsetMs: -3 * HOUR_MS,
    chunkCount: 28,
    accent: '#fbbf24',
    video: {
      videoId: 'sysd1Caches',
      title: 'Caching Strategies: From LRU to Consistent Hashing',
      channel: 'Kernel Notes',
      url: 'https://www.youtube.com/watch?v=sysd1Caches',
      duration: 240,
      playlistId: 'PL_KERNEL_SYSTEMS',
      playlistTitle: 'System Design Deep Dives',
      playlistIndex: 1,
      description:
        'A tour of caching in distributed systems: least-recently-used eviction, time-to-live, write-through and write-back policies, cache stampedes, and consistent hashing rings that keep keys balanced when nodes join or leave. Includes capacity estimation and hit-rate math.',
      chapters: chapters([
        [0, 'Why caching is a trade-off'],
        [48, 'Eviction policies: LRU, LFU, TTL'],
        [116, 'Write policies and invalidation'],
        [178, 'Consistent hashing rings'],
      ]),
      source: 'watch',
    },
    slides: [
      {
        title: 'Cache Hit Ratio Math',
        lines: [
          'hit_rate = hits / (hits + misses)',
          'Latency = h * L_cache + (1 - h) * L_db',
          'Small hit-rate gains move latency a lot',
        ],
      },
      {
        title: 'Eviction Policies',
        lines: [
          'LRU: evict the least recently used key',
          'LFU: evict the least frequently used key',
          'TTL: expire stale entries on a timer',
        ],
      },
      {
        title: 'Write Policies',
        lines: [
          'Write-through: durable, slower writes',
          'Write-back: fast writes, risk of data loss',
          'Write-around: keep cold data out of cache',
        ],
      },
      {
        title: 'Consistent Hashing',
        kind: 'code',
        lines: ['node = ring[hash(key) -> first node clockwise]'],
      },
      {
        title: 'Avoiding a Cache Stampede',
        lines: [
          'Request coalescing with a single-flight lock',
          'Probabilistic early expiration',
          'Pre-warm hot keys after every deploy',
        ],
      },
    ],
  },
  {
    seedOffsetMs: -1 * HOUR_MS,
    chunkCount: 25,
    accent: '#f472b6',
    video: {
      videoId: 'sysd2Queues',
      title: 'Message Queues, Backpressure and Delivery Guarantees',
      channel: 'Kernel Notes',
      url: 'https://www.youtube.com/watch?v=sysd2Queues',
      duration: 258,
      playlistId: 'PL_KERNEL_SYSTEMS',
      playlistTitle: 'System Design Deep Dives',
      playlistIndex: 2,
      description:
        'How queues decouple producers and consumers, and what changes when the consumer is slow. Covers at-most-once, at-least-once and exactly-once delivery, idempotency keys, consumer lag, backpressure with bounded buffers, retries, dead-letter queues and the outbox pattern.',
      chapters: chapters([
        [0, 'Decoupling with a queue'],
        [44, 'Delivery guarantees'],
        [112, 'Backpressure and bounded buffers'],
        [186, 'Retries, idempotency and dead letters'],
      ]),
      source: 'watch',
    },
    slides: [
      {
        title: 'What a Queue Does',
        lines: [
          'Producers enqueue without waiting',
          'Consumers pull at their own pace',
          'Buffers absorb bursts of traffic',
        ],
      },
      {
        title: 'Delivery Guarantees',
        lines: [
          'At-most-once: may lose messages',
          'At-least-once: may duplicate messages',
          'Exactly-once: needs idempotent consumers',
        ],
      },
      {
        title: 'Backpressure',
        kind: 'code',
        lines: ['if queue.depth > limit: pause producer()'],
      },
      {
        title: 'Retries and Dead Letters',
        lines: [
          'Exponential backoff with random jitter',
          'Retry only transient failures',
          'Move poison messages to a dead-letter queue',
        ],
      },
      {
        title: 'The Transactional Outbox',
        lines: [
          'Write event and row in one transaction',
          'A relay publishes pending outbox rows',
          'Consumers dedupe with idempotency keys',
        ],
      },
    ],
  },

  /* ------------------------------- Standalone ------------------------------- */
  {
    seedOffsetMs: -2 * HOUR_MS,
    chunkCount: 24,
    accent: '#a78bfa',
    video: {
      videoId: 'attnV1sual1',
      title: 'The Attention Mechanism, Visually Explained',
      channel: 'Gradient Studio',
      url: 'https://www.youtube.com/watch?v=attnV1sual1',
      duration: 300,
      playlistId: null,
      playlistTitle: null,
      playlistIndex: null,
      description:
        'A visual walkthrough of scaled dot-product attention in transformers: queries, keys and values, the softmax weighting, why we divide by the square root of the key dimension, causal masks for autoregressive decoding, and how multi-head attention lets a model look at several relationships at once.',
      chapters: chapters([
        [0, 'Queries, keys and values'],
        [60, 'Scaled dot-product attention'],
        [140, 'Why the square-root scaling'],
        [210, 'Causal masks and multi-head attention'],
      ]),
      source: 'watch',
    },
    slides: [
      {
        title: 'Queries, Keys and Values',
        lines: [
          'Query: what this token is looking for',
          'Key: what each token offers to others',
          'Value: the information we mix together',
        ],
      },
      {
        title: 'Scaled Dot-Product Attention',
        kind: 'code',
        lines: ['Attention(Q, K, V) = softmax(Q K^T / sqrt(d_k)) V'],
      },
      {
        title: 'Why Divide by sqrt(d_k)',
        lines: [
          'Dot products grow with dimension d_k',
          'Large scores saturate the softmax',
          'Scaling keeps gradients healthy',
        ],
      },
      {
        title: 'The Causal Mask',
        lines: [
          'Future tokens get score minus infinity',
          'Softmax turns that into zero weight',
          'Parallel training, sequential decoding',
        ],
      },
      {
        title: 'Multi-Head Attention',
        lines: [
          'Each head learns a different relation',
          'Concatenate heads, then project',
          'Several views beat one average view',
        ],
      },
    ],
  },
  {
    seedOffsetMs: -0.5 * HOUR_MS,
    chunkCount: 29,
    accent: '#22d3ee',
    video: {
      videoId: 'git1Packfl1',
      title: 'Git Internals: Commits, Trees and Packfiles',
      channel: 'Bytecraft',
      url: 'https://www.youtube.com/watch?v=git1Packfl1',
      duration: 276,
      playlistId: null,
      playlistTitle: null,
      playlistIndex: null,
      description:
        'What actually lives in the .git directory. We walk through content-addressed blobs, tree objects, commit objects, refs and the index, then explain how packfiles delta-compress history, how garbage collection prunes loose objects, and why git status is mostly a diff between the index and the working tree.',
      chapters: chapters([
        [0, 'Content-addressed storage'],
        [52, 'Blobs, trees and commits'],
        [126, 'Refs and the index'],
        [196, 'Packfiles, deltas and garbage collection'],
      ]),
      source: 'watch',
    },
    slides: [
      {
        title: 'Content-Addressed Objects',
        lines: [
          'Hash the bytes with SHA-1 or SHA-256',
          'The hash becomes the object id',
          'Same content, same id, stored once',
        ],
      },
      {
        title: 'Anatomy of a Commit',
        kind: 'code',
        lines: ['commit -> tree -> blobs (and parent commits)'],
      },
      {
        title: 'Packfiles and Delta Compression',
        lines: [
          'Loose objects get packed by git gc',
          'Deltas store one object plus differences',
          'Pack indexes make lookups fast',
        ],
      },
      {
        title: 'The Index Is the Staging Area',
        lines: [
          'A binary snapshot of the next commit',
          'git diff compares worktree to index',
          'git diff --cached compares index to HEAD',
        ],
      },
      {
        title: 'Reading Objects by Hand',
        kind: 'code',
        lines: ['git cat-file -p HEAD^{tree}'],
      },
    ],
  },
];

/* -------------------------------------------------------------------------- */
/* SVG slide frames                                                           */
/* -------------------------------------------------------------------------- */

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** Wraps words into at most `maxLines` lines of ~`maxChars` characters. */
function wrapText(text: string, maxChars: number, maxLines: number): string[] {
  const words = (text ?? '').split(/\s+/).filter(Boolean);
  if (words.length === 0 || maxLines <= 0) return [];
  const lines: string[] = [];
  let current = '';
  let index = 0;
  while (index < words.length) {
    const word = words[index];
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= maxChars || current === '') {
      current = candidate;
      index += 1;
      continue;
    }
    lines.push(current);
    current = '';
    if (lines.length === maxLines) break;
  }
  if (current && lines.length < maxLines) {
    lines.push(current);
    return lines;
  }
  if (lines.length === maxLines && index < words.length) {
    const last = lines[maxLines - 1];
    lines[maxLines - 1] = `${last.slice(0, Math.max(1, maxChars - 1)).trimEnd()}...`;
  }
  return lines;
}

interface SlideSvgInput {
  kicker: string;
  title: string;
  lines: string[];
  kind: 'bullets' | 'code';
  accent: string;
  footer: string;
  index: number;
  total: number;
}

/** Builds a self-contained dark-gradient lecture slide (no external assets). */
function buildSlideSvg(input: SlideSvgInput): string {
  const font = "'Helvetica Neue', Helvetica, Arial, sans-serif";
  const mono = "'Inter Variable', 'Inter', 'Helvetica Neue', Helvetica, Arial, sans-serif";
  const titleLines = wrapText(input.title, 26, 2);
  const titleSvg = titleLines
    .map(
      (line, i) =>
        `<text x="88" y="${212 + i * 68}" font-family="${font}" font-size="58" font-weight="700" fill="#f8fafc" letter-spacing="-1.5">${escapeXml(line)}</text>`,
    )
    .join('');

  let bodySvg: string;
  if (input.kind === 'code') {
    const codeLines = input.lines.slice(0, 5);
    const boxHeight = Math.max(122, 80 + codeLines.length * 46);
    const rows = codeLines
      .map(
        (line, i) =>
          `<text x="132" y="${408 + i * 46}" font-family="${mono}" font-size="28" fill="#e2e8f0">${escapeXml(line)}</text>`,
      )
      .join('');
    bodySvg =
      `<rect x="88" y="336" width="1104" height="${boxHeight}" rx="22" fill="#0b1220" fill-opacity="0.88" stroke="${input.accent}" stroke-opacity="0.4" stroke-width="2"/>` +
      `<circle cx="132" cy="366" r="7" fill="#f87171"/><circle cx="156" cy="366" r="7" fill="#fbbf24"/><circle cx="180" cy="366" r="7" fill="#34d399"/>` +
      rows;
  } else {
    bodySvg = input.lines
      .slice(0, 4)
      .map((line, i) => {
        const y = 392 + i * 62;
        const wrapped = wrapText(line, 52, 1)[0] ?? line;
        return (
          `<circle cx="106" cy="${y - 9}" r="8" fill="${input.accent}"/>` +
          `<text x="138" y="${y}" font-family="${font}" font-size="32" fill="#dbe4f0">${escapeXml(wrapped)}</text>`
        );
      })
      .join('');
  }

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${FRAME_WIDTH}" height="${FRAME_HEIGHT}" viewBox="0 0 ${FRAME_WIDTH} ${FRAME_HEIGHT}">`,
    `<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#070b14"/><stop offset="0.55" stop-color="#0f172a"/><stop offset="1" stop-color="#1e293b"/></linearGradient>` +
      `<radialGradient id="glow" cx="0.86" cy="0.08" r="0.72"><stop offset="0" stop-color="${input.accent}" stop-opacity="0.3"/><stop offset="1" stop-color="${input.accent}" stop-opacity="0"/></radialGradient></defs>`,
    `<rect width="${FRAME_WIDTH}" height="${FRAME_HEIGHT}" fill="url(#bg)"/>`,
    `<rect width="${FRAME_WIDTH}" height="${FRAME_HEIGHT}" fill="url(#glow)"/>`,
    `<rect x="0" y="0" width="16" height="${FRAME_HEIGHT}" fill="${input.accent}"/>`,
    `<text x="88" y="108" font-family="${font}" font-size="24" font-weight="600" fill="${input.accent}" letter-spacing="3">${escapeXml(input.kicker.toUpperCase())}</text>`,
    titleSvg,
    bodySvg,
    `<line x1="88" y1="652" x2="1192" y2="652" stroke="#334155" stroke-width="2"/>`,
    `<text x="88" y="688" font-family="${font}" font-size="20" fill="#94a3b8">${escapeXml(input.footer)}</text>`,
    `<text x="1192" y="688" text-anchor="end" font-family="${font}" font-size="20" fill="#94a3b8">${input.index + 1} / ${input.total}</text>`,
    `</svg>`,
  ].join('');
}

/** Frame timestamps spread across the buffered chunk timeline. */
function frameTimestamps(totalSeconds: number, count: number): number[] {
  if (count <= 0) return [];
  const safeTotal = Math.max(0, totalSeconds);
  if (count === 1) return [Math.round(Math.min(2, safeTotal * 0.5) * 100) / 100];
  const start = Math.min(2, safeTotal * 0.05);
  const end = Math.max(start + 0.5, safeTotal - 4);
  const out: number[] = [];
  for (let i = 0; i < count; i += 1) {
    const raw = start + ((end - start) * i) / (count - 1);
    out.push(Math.round(Math.max(0, Math.min(safeTotal, raw)) * 100) / 100);
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Seeding                                                                    */
/* -------------------------------------------------------------------------- */

async function seedOneVideo(
  demo: DemoVideo,
  adapters: AdapterRegistry,
  now: number,
): Promise<void> {
  const video = demo.video;
  const sessionId = sessionIdForVideo(video.videoId);
  const iso = new Date(now + demo.seedOffsetMs).toISOString();

  const { session: created, playlist } = await ensureSessionForVideo(video, iso);

  // 1. Synthetic 2-second audio chunks, contiguous from 0.
  const runId = `run_demo_${video.videoId}`;
  const chunkBytes = new Uint8Array(CHUNK_BYTES);
  const chunks: AudioChunkRecord[] = [];
  for (let seq = 1; seq <= demo.chunkCount; seq += 1) {
    const startTime = (seq - 1) * CHUNK_SECONDS;
    const record: AudioChunkRecord = {
      id: chunkIdFor(sessionId, runId, seq),
      sessionId,
      runId,
      seq,
      startTime,
      endTime: seq * CHUNK_SECONDS,
      blob: new Blob([chunkBytes], { type: CHUNK_MIME }),
      mimeType: CHUNK_MIME,
      byteSize: CHUNK_BYTES,
      createdAt: new Date(now + demo.seedOffsetMs + seq * CHUNK_SECONDS * 1000).toISOString(),
    };
    await storeAudioChunk(record);
    chunks.push(record);
  }
  await recomputeSessionStats(sessionId, { touch: false });
  const session = (await getSession(sessionId)) ?? created;
  const timelineSeconds = demo.chunkCount * CHUNK_SECONDS;
  const bufferedSeconds = session.totalBufferedSeconds > 0 ? session.totalBufferedSeconds : timelineSeconds;

  // 2. Stylish SVG slide frames (first + majority scene_change, rest periodic).
  const timestamps = frameTimestamps(timelineSeconds, demo.slides.length);
  const frames: FrameRecord[] = [];
  for (let i = 0; i < demo.slides.length; i += 1) {
    const slide = demo.slides[i];
    const svg = buildSlideSvg({
      kicker: video.channel,
      title: slide.title,
      lines: slide.lines,
      kind: slide.kind ?? 'bullets',
      accent: demo.accent,
      footer: clipText(video.title, 84),
      index: i,
      total: demo.slides.length,
    });
    const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    const triggerReason: FrameTriggerReason = i === 0 || i % 2 === 1 ? 'scene_change' : 'periodic';
    const frame = await addFrame({
      id: `${sessionId}__demo_frame_${String(i + 1).padStart(2, '0')}`,
      sessionId,
      timestamp: timestamps[i] ?? 0,
      dataUrl,
      mimeType: 'image/svg+xml',
      width: FRAME_WIDTH,
      height: FRAME_HEIGHT,
      triggerReason,
      sizeBytes: estimateDataUrlBytes(dataUrl),
      createdAt: new Date(now + demo.seedOffsetMs + i * 1000).toISOString(),
    });
    frames.push(frame);
  }

  // 3. Real mock pipeline: transcription -> filter -> vision -> synthesis.
  const keyterms = buildKeyterms(video);
  const transcription = await adapters.transcriber.transcribe({ chunks, keyterms, metadata: video, session });
  const segmentsByChunk = new Map<string, typeof transcription.segments>();
  for (const segment of transcription.segments) {
    if (!segment.chunkId) continue;
    const list = segmentsByChunk.get(segment.chunkId) ?? [];
    list.push(segment);
    segmentsByChunk.set(segment.chunkId, list);
  }
  for (const chunk of chunks) {
    const segments = segmentsByChunk.get(chunk.id) ?? [];
    await updateChunkTranscription(chunk.id, {
      transcriptStatus: 'done',
      transcriptText: segments.map((segment) => segment.text).join(' '),
      transcriptSegments: segments,
      transcriptLanguage: transcription.languageCode,
    });
  }
  const filterResult = await adapters.momentFilter.filter({ segments: transcription.segments, metadata: video });
  const visionResults = await adapters.vision.analyzeFrames({ frames, metadata: video });
  const draft = await adapters.synthesizer.synthesize({
    metadata: video,
    playlist,
    session,
    transcript: transcription.segments,
    decisions: filterResult.decisions,
    kept: filterResult.kept,
    skippedCount: filterResult.skipped.length,
    visionResults,
    frames,
    chunkCount: chunks.length,
    bufferedSeconds,
    generatedAt: iso,
    adapters: {
      transcriber: transcription.provider || adapters.transcriber.provider,
      momentFilter: filterResult.provider || adapters.momentFilter.provider,
      vision: adapters.vision.provider,
      synthesizer: adapters.synthesizer.provider,
    },
  });

  await saveNote({
    sessionId,
    title: draft.title,
    contentMarkdown: draft.contentMarkdown,
    timelineEntries: draft.timelineEntries,
    reviewQuestions: draft.reviewQuestions,
    status: 'draft',
    provider: adapters.synthesizer.provider,
    chunkCount: chunks.length,
    keptMomentCount: filterResult.kept.length,
    skippedMomentCount: filterResult.skipped.length,
    frameIds: frames.map((frame) => frame.id),
    generatedAt: iso,
    concepts: draft.concepts,
    quiz: draft.quiz,
  });

  // saveNote bumps session.updatedAt to "now" and marks it noted. Re-apply the
  // seeded timestamp (and playlist ordering) so recency ordering is stable.
  await ensureSessionForVideo(video, iso);
}

/**
 * Seeds the polished demo library when IndexedDB has no sessions yet. Returns
 * `true` when the demo was written, `false` when an existing library was left
 * untouched. Entirely local: no chrome APIs, no network.
 */
export async function seedDemoLibrary(): Promise<boolean> {
  const existing = await getLibraryData();
  if (flattenLibrary(existing).length > 0) return false;

  const adapters = createAdapters();
  const now = Date.now();
  for (const demo of DEMO_VIDEOS) {
    await seedOneVideo(demo, adapters, now);
  }
  return true;
}
