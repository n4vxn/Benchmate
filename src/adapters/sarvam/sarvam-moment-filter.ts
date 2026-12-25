/**
 * SarvamMomentFilter — real moment filtering through Sarvam Prism
 * (`POST /v2/systemone`).
 *
 * Every segment is classified sequentially with three Prism questions
 * (filler/ad probability, frame-capture probability, instructional choice).
 * Failures are contained per segment: failed segments fall back to the local
 * mock heuristics, and an auth failure on the very first call skips the network
 * for all remaining segments.
 */

import { clamp } from '../../shared/format';
import type {
  MomentDecision,
  MomentFilterAdapter,
  MomentFilterInput,
  MomentFilterResult,
  TranscriptSegment,
} from '../types';
import { buildMockMomentDecisions, evaluateMoment } from '../mock/mock-moment-filter';
import { startsWithFillerCue } from '../mock/mock-fixtures';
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
    const decisions: MomentDecision[] = [];
    const headers = subscriptionHeaders(this.config.apiKey, { 'Content-Type': 'application/json' });

    for (let index = 0; index < segments.length; index += 1) {
      const segment = segments[index];
      try {
        const response = await sarvamFetchJson<unknown>(
          this.config,
          SARVAM_PRISM_PATH,
          {
            method: 'POST',
            headers,
            body: JSON.stringify(buildPrismRequestBody(segment.text)),
          },
          `Sarvam Prism (${segment.id})`,
        );
        if (!isRecord(response)) {
          throw new SarvamApiError('Sarvam Prism returned a malformed response', { status: 0, retryable: false });
        }
        decisions.push(buildPrismDecision(segment, response));
      } catch (error) {
        // Auth failure on the first call: stop hammering the API, use mocks for everything.
        if (index === 0 && error instanceof SarvamApiError && (error.status === 401 || error.status === 403)) {
          return buildResult(buildMockMomentDecisions(segments), this.provider);
        }
        const fallback = buildMockMomentDecisions([segment]);
        decisions.push(fallback[0] ?? evaluateMoment(segment));
      }
    }

    return buildResult(decisions, this.provider);
  }
}

export function createSarvamMomentFilter(config: SarvamConfig): SarvamMomentFilter {
  return new SarvamMomentFilter(config);
}
