/**
 * SarvamMomentFilter — real moment filtering through Sarvam Prism
 * (`POST /v2/systemone`).
 *
 * Every segment is classified with three Prism questions (filler/ad
 * probability, frame-capture probability, instructional choice). Short clips
 * send one request per segment; long lectures group consecutive segments into
 * small windows so an hour-long recording stays within a sensible call budget.
 * Requests run with bounded concurrency and retry transient failures; any
 * remaining failure throws so the learner sees an explicit error.
 */

import { clamp } from '../../shared/format';
import type {
  MomentDecision,
  MomentFilterAdapter,
  MomentFilterInput,
  MomentFilterResult,
  TranscriptSegment,
} from '../types';
import { mapWithConcurrency, startsWithFillerCue } from '../text-helpers';
import {
  isRecord,
  resolveSarvamConfig,
  sarvamFetchJson,
  SarvamApiError,
  subscriptionHeaders,
  type ResolvedSarvamConfig,
  type SarvamConfig,
} from './config';

export const SARVAM_MOMENT_FILTER_PROVIDER = 'sarvam-prism';
export const SARVAM_PRISM_MODEL = 'sarvam-prism';
export const SARVAM_PRISM_PATH = '/v2/systemone';
/** Segments are classified one-by-one up to this count; longer lectures use grouped windows. */
export const SARVAM_PRISM_SINGLE_SEGMENT_LIMIT = 60;
/** Consecutive segments grouped per Prism request for long lectures. */
export const SARVAM_PRISM_WINDOW_SEGMENTS = 3;
export const SARVAM_PRISM_WINDOW_MAX_CHARS = 900;
export const SARVAM_PRISM_MAX_CONCURRENCY = 4;

// Convenience re-exports for callers that import this module directly.
export { SarvamApiError, type SarvamConfig } from './config';

export type PrismSegmentChoice = 'concept' | 'example' | 'filler';

export interface PrismRequestBody {
  model: typeof SARVAM_PRISM_MODEL;
  state: string;
  questions: {
    is_filler_or_ad: { type: 'noul'; instructions: string };
    should_capture_frame: { type: 'noul'; instructions: string };
    segment_type: {
      type: 'choice';
      instructions: string;
      criteria: {
        concept: string;
        example: string;
        filler: string;
      };
    };
  };
}

/** Builds the exact request payload Prism expects for one transcript segment. */
export function buildPrismRequestBody(text: string): PrismRequestBody {
  return {
    model: SARVAM_PRISM_MODEL,
    state: text,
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
  };
}

/** Reads a probability from Prism's `noul` answer shape; missing/invalid → 0.5. */
export function extractPrismProbability(answer: unknown): number {
  if (typeof answer === 'number' && Number.isFinite(answer)) return clamp(answer, 0, 1);
  if (isRecord(answer)) {
    for (const key of ['noul', 'probability', 'score', 'value']) {
      const value = answer[key];
      if (typeof value === 'number' && Number.isFinite(value)) return clamp(value, 0, 1);
    }
  }
  return 0.5;
}

/** Reads a choice label from Prism's `choice` answer shape. */
export function extractPrismChoice(answer: unknown): string | null {
  if (typeof answer === 'string') return normalizeChoice(answer);
  if (!isRecord(answer)) return null;
  for (const key of ['choice', 'selected', 'label', 'value']) {
    const value = answer[key];
    if (typeof value === 'string' && value.trim()) return normalizeChoice(value);
    if (isRecord(value)) {
      const keys = Object.keys(value);
      if (keys.length > 0) return normalizeChoice(keys[0]);
    }
  }
  return null;
}

function normalizeChoice(raw: string): string | null {
  const lower = raw.trim().toLowerCase();
  if (!lower) return null;
  if (lower === 'concept' || lower === 'example' || lower === 'filler') return lower;
  if (lower.includes('concept')) return 'concept';
  if (lower.includes('example')) return 'example';
  if (lower.includes('filler')) return 'filler';
  return lower;
}

/** Pure decision builder for one segment + Prism response. Exported for tests. */
export function buildPrismDecision(segment: TranscriptSegment, response: unknown): MomentDecision {
  const answers = isRecord(response) && isRecord(response.answers) ? response.answers : {};
  const fillerProb = extractPrismProbability(answers.is_filler_or_ad);
  const frameProb = extractPrismProbability(answers.should_capture_frame);
  const choice = extractPrismChoice(answers.segment_type);

  const keep = fillerProb < 0.5;
  const importance = clamp(1 - fillerProb, 0.1, 0.95);
  const shouldCaptureFrame = keep && frameProb >= 0.5;

  let reason: string;
  if (!keep) {
    reason =
      startsWithFillerCue(segment.text) || choice === 'filler'
        ? 'classified as filler/ad by Sarvam Prism'
        : 'Prism classified as low-value filler';
  } else if (choice === 'concept') {
    reason = 'Prism: core concept';
  } else if (choice === 'example') {
    reason = 'Prism: example/demo';
  } else {
    reason = 'Prism: instructional segment';
  }

  return {
    segmentId: segment.id,
    startTime: segment.startTime,
    endTime: segment.endTime,
    text: segment.text,
    keep,
    reason,
    importance,
    shouldCaptureFrame,
  };
}

function buildResult(decisions: MomentDecision[], provider: string): MomentFilterResult {
  return {
    decisions,
    kept: decisions.filter((decision) => decision.keep),
    skipped: decisions.filter((decision) => !decision.keep),
    provider,
  };
}

export class SarvamMomentFilter implements MomentFilterAdapter {
  readonly provider: string = SARVAM_MOMENT_FILTER_PROVIDER;
  private readonly config: ResolvedSarvamConfig;

  constructor(config: SarvamConfig) {
    this.config = resolveSarvamConfig(config);
  }

  async filter(input: MomentFilterInput): Promise<MomentFilterResult> {
    const segments = Array.isArray(input?.segments) ? input.segments : [];
    if (segments.length === 0) return buildResult([], this.provider);
    const headers = subscriptionHeaders(this.config.apiKey, { 'Content-Type': 'application/json' });

    const windows: TranscriptSegment[][] = [];
    if (segments.length <= SARVAM_PRISM_SINGLE_SEGMENT_LIMIT) {
      for (const segment of segments) windows.push([segment]);
    } else {
      let current: TranscriptSegment[] = [];
      let currentChars = 0;
      for (const segment of segments) {
        const length = Math.min(600, (segment.text ?? '').trim().length) + 1;
        if (
          current.length > 0 &&
          (current.length >= SARVAM_PRISM_WINDOW_SEGMENTS ||
            currentChars + length > SARVAM_PRISM_WINDOW_MAX_CHARS)
        ) {
          windows.push(current);
          current = [];
          currentChars = 0;
        }
        current.push(segment);
        currentChars += length;
      }
      if (current.length > 0) windows.push(current);
    }

    const grouped = await mapWithConcurrency(windows, SARVAM_PRISM_MAX_CONCURRENCY, async (window) => {
      const state = window
        .map((segment) => (segment.text ?? '').trim().slice(0, 600))
        .filter(Boolean)
        .join('\n');
      const label =
        window.length === 1
          ? `Sarvam Prism (${window[0]!.id})`
          : `Sarvam Prism (${window[0]!.id} +${window.length - 1})`;
      const response = await sarvamFetchJson<unknown>(
        this.config,
        SARVAM_PRISM_PATH,
        {
          method: 'POST',
          headers,
          body: JSON.stringify(buildPrismRequestBody(state)),
        },
        label,
      );
      if (!isRecord(response)) {
        throw new SarvamApiError('Sarvam Prism returned a malformed response', { status: 0, retryable: false });
      }
      return window.map((segment) => buildPrismDecision(segment, response));
    });

    return buildResult(grouped.flat(), this.provider);
  }
}

export function createSarvamMomentFilter(config: SarvamConfig): SarvamMomentFilter {
  return new SarvamMomentFilter(config);
}
