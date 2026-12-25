/**
 * MockVision — deterministic, fully local placeholder frame "analysis".
 *
 * The real frame pixels are never inspected and nothing is uploaded. For every
 * FrameRecord (in order) we use its real timestamp, dimensions, MIME type and
 * byte size, plus a hash of sessionId + frameId, to produce an honest mock OCR
 * line and a summary that explicitly says the content was not read.
 */

import { formatBytes, formatTimestamp, hashString } from '../../shared/format';
import type { FrameRecord, VideoMetadata } from '../../shared/types';
import type { VisionAdapter, VisionInput, VisionResult } from '../types';
import { cleanInline, roundTo } from './mock-fixtures';

export const MOCK_VISION_PROVIDER = 'mock-vision';

export type MockVisionKind = VisionResult['kind'];

const KIND_LABELS: Record<MockVisionKind, string> = {
  slide: 'slide',
  code: 'code panel',
  formula: 'formula',
  diagram: 'diagram',
  text: 'text panel',
  unknown: 'frame',
};

const KIND_SUMMARIES: Record<MockVisionKind, string> = {
  slide: 'a lecture slide with a few bullet points',
  code: 'a code snippet or terminal listing',
  formula: 'a worked equation or formula',
  diagram: 'a labelled diagram or flow chart',
  text: 'a block of on-screen text',
  unknown: 'an unclassified visual that may not contain readable text',
};

const KIND_LAYOUTS: Record<MockVisionKind, (hash: number) => string> = {
  slide: (hash) => `slide with ${3 + (hash % 4)} bullet points`,
  code: (hash) => `code block with ${2 + (hash % 8)} lines`,
  formula: (hash) => `displayed equation with ${2 + (hash % 5)} symbols`,
  diagram: (hash) => `node-and-arrow diagram with ${3 + (hash % 5)} nodes`,
  text: (hash) => `text panel with ${2 + (hash % 5)} lines`,
  unknown: () => 'unclassified visual region',
};

const KNOWN_MIME_FORMATS: Record<string, string> = {
  'image/jpeg': 'JPEG',
  'image/jpg': 'JPEG',
  'image/png': 'PNG',
  'image/webp': 'WEBP',
  'image/gif': 'GIF',
  'image/bmp': 'BMP',
  'image/avif': 'AVIF',
};

/** Deterministic bucket: slide 26%, code 20%, formula 16%, diagram 18%, text 13%, unknown 7%. */
function pickVisionKind(hash: number): MockVisionKind {
  const bucket = hash % 100;
  if (bucket < 26) return 'slide';
  if (bucket < 46) return 'code';
  if (bucket < 62) return 'formula';
  if (bucket < 80) return 'diagram';
  if (bucket < 93) return 'text';
  return 'unknown';
}

function frameFormat(mimeType: unknown): string {
  if (typeof mimeType !== 'string') return 'IMAGE';
  const normalized = mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
  const known = KNOWN_MIME_FORMATS[normalized];
  if (known) return known;
  const match = /^image\/([a-z0-9.+-]+)$/.exec(normalized);
  return match ? match[1].toUpperCase() : 'IMAGE';
}

function positiveDimension(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}

function safeTimestamp(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * Pure, deterministic per-frame analysis. Exported for tests.
 * `metadata` supplies title context only; it never changes the frame order.
 */
export function buildMockVisionResults(frames: readonly FrameRecord[], metadata: VideoMetadata): VisionResult[] {
  if (!Array.isArray(frames) || frames.length === 0) return [];
  const title = cleanInline(metadata?.title).slice(0, 70) || 'this video';

  return frames.filter(Boolean).map((frame) => {
    const frameId = typeof frame.id === 'string' ? frame.id : '';
    const sessionId = typeof frame.sessionId === 'string' ? frame.sessionId : '';
    const timestamp = safeTimestamp(frame.timestamp);
    const width = positiveDimension(frame.width);
    const height = positiveDimension(frame.height);
    const sizeBytes = typeof frame.sizeBytes === 'number' && Number.isFinite(frame.sizeBytes) && frame.sizeBytes > 0
      ? Math.round(frame.sizeBytes)
      : 0;

    const hash = hashString(`mock-vision|${sessionId}|${frameId}`);
    const layoutHash = hashString(`mock-vision-layout|${sessionId}|${frameId}`);
    const kind = pickVisionKind(hash);
    const label = KIND_LABELS[kind];
    const format = frameFormat(frame.mimeType);
    const layout = KIND_LAYOUTS[kind](layoutHash);
    const clock = formatTimestamp(timestamp);

    const extractedText = `[Mock OCR] Captured ${label} at ${clock} · ${width}×${height} ${format} · ${formatBytes(sizeBytes)} · detected layout: ${layout}`;
    const summary = `Mock Vision placeholder for "${title}" at ${clock}: likely ${KIND_SUMMARIES[kind]} (${width}×${height} ${format}). Pixel content was not read and no external AI call was made.`;
    const confidence = roundTo(0.35 + (hash % 26) / 100, 2); // 0.35 .. 0.60

    return {
      frameId,
      timestamp,
      kind,
      extractedText,
      summary,
      confidence,
      provider: MOCK_VISION_PROVIDER,
    };
  });
}

export class MockVision implements VisionAdapter {
  readonly provider: string = MOCK_VISION_PROVIDER;

  async analyzeFrames(input: VisionInput): Promise<VisionResult[]> {
    await Promise.resolve();
    return buildMockVisionResults(input.frames, input.metadata);
  }
}

export function createMockVision(): MockVision {
  return new MockVision();
}
