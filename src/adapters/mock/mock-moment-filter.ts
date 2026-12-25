/**
 * MockMomentFilter — deterministic heuristic gate between transcription and
 * note synthesis. It never calls an external model: it only inspects each
 * segment's text and id.
 *
 * Skip rules: filler cue at the start ("Um,", "You know," ...), recap /
 * skip-ahead phrasing, or text shorter than 25 characters after normalisation.
 * Keep rules: everything else. Kept segments request a frame when they mention
 * something visual or when a deterministic hash bucket says so.
 */

import { clamp, hashString } from '../../shared/format';
import type { TranscriptSegment } from '../types';
import type { MomentDecision, MomentFilterAdapter, MomentFilterInput, MomentFilterResult } from '../types';
import {
  cleanInline,
  containsRecapCue,
  hasVisualCue,
  roundTo,
  startsWithFillerCue,
} from './mock-fixtures';

export const MOCK_MOMENT_FILTER_PROVIDER = 'mock-moment-filter';

/** Segments shorter than this (after cleanInline) are treated as non-substantive. */
export const MIN_SUBSTANTIVE_CHARS = 25;

export const FILLER_SKIP_REASON = 'filler cue at the start of the segment';
export const RECAP_SKIP_REASON = 'signals recap or skip-ahead content';
export const SHORT_SKIP_REASON = 'too short to be substantive';
export const EMPTY_SKIP_REASON = 'empty transcript text';

/**
 * Evaluates one segment. Pure and deterministic: identical segments always yield
 * identical decisions.
 */
export function evaluateMoment(segment: TranscriptSegment): MomentDecision {
  const text = cleanInline(segment.text);
  const lower = text.toLowerCase();
  const hash = hashString(`${segment.id}|${lower}`);

  const base = {
    segmentId: segment.id,
    startTime: segment.startTime,
    endTime: segment.endTime,
    text: segment.text,
  };

  let skipReason: string | null = null;
  if (text.length === 0) {
    skipReason = EMPTY_SKIP_REASON;
  } else if (startsWithFillerCue(text)) {
    skipReason = FILLER_SKIP_REASON;
  } else if (containsRecapCue(text)) {
    skipReason = RECAP_SKIP_REASON;
  } else if (text.length < MIN_SUBSTANTIVE_CHARS) {
    skipReason = `${SHORT_SKIP_REASON} (${text.length} characters, minimum ${MIN_SUBSTANTIVE_CHARS})`;
  }

  if (skipReason !== null) {
    const importance = roundTo(0.2 + (hash % 16) / 100, 2); // 0.20 .. 0.35
    return {
      ...base,
      keep: false,
      reason: skipReason,
      importance,
      shouldCaptureFrame: false,
    };
  }

  const visual = hasVisualCue(text);
  const hashCue = hash % 5 === 0;
  const shouldCaptureFrame = visual || hashCue;
  const rawImportance = 0.45 + (hash % 41) / 100 + (visual ? 0.08 : 0) + (hashCue && !visual ? 0.04 : 0);
  const importance = roundTo(clamp(rawImportance, 0.2, 0.95), 2);
  const reason = visual
    ? 'substantive segment with a visual cue'
    : hashCue
      ? 'substantive segment selected for a periodic frame capture'
      : 'substantive explanation or example';

  return {
    ...base,
    keep: true,
    reason,
    importance,
    shouldCaptureFrame,
  };
}

/**
 * Pure, deterministic filtering used by MockMomentFilter. Exported for tests.
 */
export function buildMockMomentDecisions(segments: readonly TranscriptSegment[]): MomentDecision[] {
  if (!Array.isArray(segments) || segments.length === 0) return [];
  return segments.map((segment) => evaluateMoment(segment));
}

export class MockMomentFilter implements MomentFilterAdapter {
  readonly provider: string = MOCK_MOMENT_FILTER_PROVIDER;

  async filter(input: MomentFilterInput): Promise<MomentFilterResult> {
    await Promise.resolve();
    const decisions = buildMockMomentDecisions(input.segments);
    return {
      decisions,
      kept: decisions.filter((decision) => decision.keep),
      skipped: decisions.filter((decision) => !decision.keep),
      provider: this.provider,
    };
  }
}

export function createMockMomentFilter(): MockMomentFilter {
  return new MockMomentFilter();
}
