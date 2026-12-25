/**
 * SarvamNoteSynthesizer — real study-note generation through Sarvam 105B
 * (`POST /v2/chat/completions`).
 *
 * The model receives a compact JSON payload (video/session info, transcript,
 * kept moments, slide extractions, frame metadata) plus a strict system prompt
 * demanding one JSON object. If the model replies with non-JSON prose, the
 * prose becomes `contentMarkdown` with no fabricated structured fields.
 */

import { deriveConceptsFromMarkdown, normalizeConcepts } from '../../shared/graph';
import type {
  PlaylistRecord,
  QuizQuestionDraft,
  ReviewQuestion,
  SessionRecord,
  TimelineEntry,
  VideoMetadata,
} from '../../shared/types';
import type {
  GeneratedNoteDraft,
  NoteSynthesizerAdapter,
  NoteSynthesizerInput,
  TranscriptSegment,
} from '../types';
import { cleanInline, sampleEvenly } from '../text-helpers';
import {
  SarvamApiError,
  bearerJsonHeaders,
  isRecord,
  resolveSarvamConfig,
  sarvamFetchJson,
  type ResolvedSarvamConfig,
  type SarvamConfig,
} from './config';
import { resolveDetectedLanguage, resolveNoteLanguage, resolveTranscriptMode } from './session';

export const SARVAM_NOTE_SYNTHESIZER_PROVIDER = 'sarvam-105b';
export const SARVAM_NOTE_MODEL = 'sarvam-105b';
export const SARVAM_CHAT_PATH = '/v2/chat/completions';

// Convenience re-exports for callers that import this module directly.
export { SarvamApiError, type SarvamConfig } from './config';

export const MAX_NOTE_TRANSCRIPT_SEGMENTS = 400;
export const MAX_NOTE_TRANSCRIPT_CHARS = 120_000;
export const MAX_NOTE_SEGMENT_CHARS = 900;
export const MAX_NOTE_KEPT_MOMENTS = 60;
export const MAX_NOTE_SLIDES = 24;
export const MAX_NOTE_FRAMES = 24;
export const MAX_NOTE_MOMENT_CHARS = 600;
export const MAX_NOTE_SLIDE_TEXT_CHARS = 700;

export const SARVAM_SYSTEM_PROMPT = [
  'You are an expert study-notes writer who turns lecture transcripts, kept moments and on-screen slide extractions into clear, well-structured Markdown study notes.',
  '',
  'Write all prose in the language identified by payload.session.noteLanguage (a BCP-47 language code such as "en-IN" or "hi-IN"; default to "en-IN" when it is missing or empty).',
  '',
  'Rules:',
  '- Preserve the timestamps present in the transcript and kept moments; never invent timestamps, facts, examples, numbers or quotes that are not supported by the provided transcript, kept moments, slides or frames.',
  '- Keep code snippets, formulas and equations verbatim; do not paraphrase or translate them.',
  '- Use only the supplied data. Skipped filler/ad moments were intentionally excluded; do not reconstruct them.',
  '- contentMarkdown must start with an H1 title and contain these H2 sections in order: Overview, Key Takeaways, Timeline, Visual Snapshots, Review Questions, Session Stats.',
  '- Include 3 to 5 reviewQuestions grounded in the material.',
  '- Include "concepts": 6 to 12 short lowercase topic tags (single topics, no sentences, no numbering) extracted from the material.',
  '- Include "quiz": 3 to 5 active-recall items matching the reviewQuestions, each with a concise grounded answer (no invented facts) and its timestampSec or null.',
  '- Reply with ONLY one strict JSON object (no prose, no Markdown, no code fences) with exactly this shape:',
  '{"title": string, "contentMarkdown": string, "timelineEntries": [{"startTime": number, "endTime": number, "takeaway": string, "frameId": string|null}], "reviewQuestions": [{"question": string, "timestamp": number|null}], "concepts": [string], "quiz": [{"question": string, "answer": string, "timestampSec": number|null}]}',
].join('\n');

/** Alias kept for callers/tests that look for the conventional name. */
export const SYSTEM_PROMPT = SARVAM_SYSTEM_PROMPT;

/* -------------------------------------------------------------------------- */
/* Request payload                                                            */
/* -------------------------------------------------------------------------- */

export interface SarvamNotePayload {
  video: {
    title: string;
    channel: string;
    playlistTitle: string | null;
    duration: number;
  };
  session: {
    id: string;
    noteLanguage: string;
    transcriptMode: string;
    detectedLanguage: string | null;
    bufferedSeconds: number;
    chunkCount: number;
  };
  transcript: Array<{ id: string; startTime: number; endTime: number; text: string }>;
  keptMoments: NoteSynthesizerInput['kept'];
  skippedCount: number;
  slides: NoteSynthesizerInput['visionResults'];
  frames: Array<{ id: string; timestamp: number }>;
  generatedAt: string;
}

function finiteNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function safeString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** Builds the compact JSON-serialisable payload sent as the user message. */
export function buildSarvamNotePayload(input: NoteSynthesizerInput, noteLanguage: string): SarvamNotePayload {
  const metadata = (input.metadata ?? {}) as VideoMetadata;
  const session = (input.session ?? {}) as SessionRecord;
  const playlist = (input.playlist ?? null) as PlaylistRecord | null;

  const rawTranscript: TranscriptSegment[] = Array.isArray(input.transcript) ? input.transcript.filter(Boolean) : [];
  const sampled = sampleEvenly(rawTranscript, MAX_NOTE_TRANSCRIPT_SEGMENTS);
  const transcript: SarvamNotePayload['transcript'] = [];
  let usedChars = 0;
  for (const segment of sampled) {
    const item = {
      id: safeString(segment.id),
      startTime: finiteNumber(segment.startTime),
      endTime: finiteNumber(segment.endTime),
      text: safeString(segment.text).slice(0, MAX_NOTE_SEGMENT_CHARS),
    };
    const cost = JSON.stringify(item).length + 1;
    if (usedChars + cost > MAX_NOTE_TRANSCRIPT_CHARS) break;
    transcript.push(item);
    usedChars += cost;
  }

  const frames = (Array.isArray(input.frames) ? input.frames : [])
    .filter(Boolean)
    .slice(0, MAX_NOTE_FRAMES)
    .map((frame) => ({ id: safeString(frame.id), timestamp: finiteNumber(frame.timestamp) }));

  const keptMoments = (Array.isArray(input.kept) ? input.kept : [])
    .filter(Boolean)
    .slice(0, MAX_NOTE_KEPT_MOMENTS)
    .map((moment) => ({
      ...moment,
      text: safeString(moment.text).slice(0, MAX_NOTE_MOMENT_CHARS),
      reason: safeString(moment.reason).slice(0, 160),
    }));

  const slides = (Array.isArray(input.visionResults) ? input.visionResults : [])
    .filter(Boolean)
    .slice(0, MAX_NOTE_SLIDES)
    .map((slide) => ({
      ...slide,
      extractedText: safeString(slide.extractedText).slice(0, MAX_NOTE_SLIDE_TEXT_CHARS),
      summary: safeString(slide.summary).slice(0, 200),
    }));

  return {
    video: {
      title: safeString(metadata.title),
      channel: safeString(metadata.channel),
      playlistTitle: playlist?.title ?? metadata.playlistTitle ?? null,
      duration: finiteNumber(metadata.duration),
    },
    session: {
      id: safeString(session.id),
      noteLanguage,
      transcriptMode: resolveTranscriptMode(session),
      detectedLanguage: resolveDetectedLanguage(session),
      bufferedSeconds: finiteNumber(input.bufferedSeconds),
      chunkCount: finiteNumber(input.chunkCount),
    },
    transcript,
    keptMoments,
    skippedCount: finiteNumber(input.skippedCount),
    slides,
    frames,
    generatedAt: safeString(input.generatedAt),
  };
}

/* -------------------------------------------------------------------------- */
/* Response parsing                                                           */
/* -------------------------------------------------------------------------- */

/** Extracts `choices[0].message.content` whether it is a string or an array of text parts. */
export function extractAssistantContent(response: unknown): string {
  if (!isRecord(response)) return '';
  const choices = response.choices;
  if (!Array.isArray(choices) || choices.length === 0) return '';
  const first = choices[0];
  if (!isRecord(first)) return '';
  const message = first.message;
  if (!isRecord(message)) return '';
  const content = message.content;

  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const part of content) {
      if (typeof part === 'string') {
        parts.push(part);
      } else if (isRecord(part)) {
        if (typeof part.text === 'string') parts.push(part.text);
        else if (isRecord(part.text) && typeof part.text.value === 'string') parts.push(part.text.value);
      }
    }
    return parts.join('');
  }
  return '';
}

/** Removes a single surrounding ``` / ```json / ~~~ fence when the whole reply is fenced. */
export function stripJsonCodeFence(text: string): string {
  const trimmed = typeof text === 'string' ? text.trim() : '';
  const match = /^(`{3,}|~{3,})[^\n]*\n([\s\S]*?)\n?\1[ \t]*$/.exec(trimmed);
  return match ? match[2].trim() : trimmed;
}

/**
 * Returns the first balanced `{...}` substring that parses as JSON, skipping
 * braces inside JSON strings. Returns null when nothing parses.
 */
export function extractJsonObject(text: string): string | null {
  const source = typeof text === 'string' ? text : '';
  for (let start = source.indexOf('{'); start !== -1; start = source.indexOf('{', start + 1)) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < source.length; i += 1) {
      const ch = source.charAt(i);
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') {
        inString = true;
        continue;
      }
      if (ch === '{') {
        depth += 1;
      } else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          const candidate = source.slice(start, i + 1);
          try {
            JSON.parse(candidate);
            return candidate;
          } catch {
            break; // balanced but invalid: try the next opening brace
          }
        }
      }
    }
  }
  return null;
}

function strictFinite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function sanitizeTimelineEntries(raw: unknown): TimelineEntry[] {
  if (!Array.isArray(raw)) return [];
  const entries: TimelineEntry[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const startRaw = strictFinite(item.startTime) ?? strictFinite(item.start_time);
    const endRaw = strictFinite(item.endTime) ?? strictFinite(item.end_time);
    const takeaway =
      typeof item.takeaway === 'string'
        ? item.takeaway.trim()
        : typeof item.text === 'string'
          ? item.text.trim()
          : '';
    if (startRaw === null || !takeaway) continue;
    const startTime = Math.max(0, startRaw);
    const endTime = endRaw === null ? startTime : Math.max(startTime, endRaw);
    const frameRaw = item.frameId ?? item.frame_id;
    const frameId = typeof frameRaw === 'string' && frameRaw.trim() ? frameRaw.trim() : null;
    entries.push({ startTime, endTime, takeaway, frameId });
  }
  return entries;
}

function sanitizeReviewQuestions(raw: unknown): ReviewQuestion[] {
  if (!Array.isArray(raw)) return [];
  const questions: ReviewQuestion[] = [];
  for (const item of raw) {
    if (typeof item === 'string') {
      const question = item.trim();
      if (question) questions.push({ question, timestamp: null });
      continue;
    }
    if (!isRecord(item)) continue;
    const question = typeof item.question === 'string' ? item.question.trim() : '';
    if (!question) continue;
    const timestamp = strictFinite(item.timestamp);
    questions.push({ question, timestamp: timestamp === null ? null : Math.max(0, timestamp) });
  }
  return questions;
}

function sanitizeTimestampSec(value: unknown): number | null {
  const timestamp = strictFinite(value);
  return timestamp === null ? null : Math.max(0, timestamp);
}

function sanitizeQuizDrafts(raw: unknown): QuizQuestionDraft[] {
  if (!Array.isArray(raw)) return [];
  const drafts: QuizQuestionDraft[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    let question = '';
    let answer = '';
    let timestampSec: number | null = null;
    if (typeof item === 'string') {
      question = item.trim();
    } else if (isRecord(item)) {
      question = typeof item.question === 'string' ? item.question.trim() : '';
      answer = typeof item.answer === 'string' ? item.answer.trim() : '';
      timestampSec = sanitizeTimestampSec(
        item.timestampSec ?? item.timestamp_sec ?? item.timestamp,
      );
    }
    if (!question) continue;
    const key = question.toLowerCase().replace(/\s+/g, ' ');
    if (seen.has(key)) continue;
    seen.add(key);
    drafts.push({ question, answer, timestampSec });
  }
  return drafts;
}

function parseQuizFromReply(obj: Record<string, unknown>, reviewQuestions: readonly ReviewQuestion[]): QuizQuestionDraft[] {
  const raw = obj.quiz ?? obj.quizCards ?? obj.quizQuestions;
  const sanitized = sanitizeQuizDrafts(raw);
  if (sanitized.length > 0) return sanitized;
  return reviewQuestions.map((question) => ({
    question: question.question,
    answer: '',
    timestampSec:
      typeof question.timestamp === 'number' && Number.isFinite(question.timestamp) && question.timestamp >= 0
        ? question.timestamp
        : null,
  }));
}

function parseJsonRecord(candidate: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(candidate);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export interface ParsedSynthesizerReply {
  /** True when the reply contained a parseable JSON note object. */
  parsed: boolean;
  draft: Pick<
    GeneratedNoteDraft,
    'title' | 'contentMarkdown' | 'timelineEntries' | 'reviewQuestions' | 'concepts' | 'quiz'
  >;
}

/**
 * Turns the assistant message into a draft. Handles plain JSON, fenced JSON and
 * JSON embedded in prose; falls back to prose-as-Markdown + mock structured
 * fields when no JSON object can be recovered.
 */
export function parseSynthesizerReply(content: string, input: NoteSynthesizerInput): ParsedSynthesizerReply {
  const raw = typeof content === 'string' ? content : '';
  const stripped = stripJsonCodeFence(raw);

  let obj = parseJsonRecord(stripped);
  if (!obj) {
    const candidate = extractJsonObject(stripped) ?? extractJsonObject(raw);
    if (candidate) obj = parseJsonRecord(candidate);
  }

  const metadataTitle = cleanInline((input.metadata ?? ({} as VideoMetadata)).title).slice(0, 200);

  if (obj) {
    const rawTitle = cleanInline(obj.title).slice(0, 200);
    const rawContent =
      typeof obj.contentMarkdown === 'string' && obj.contentMarkdown.trim()
        ? obj.contentMarkdown.trim()
        : typeof obj.content_markdown === 'string' && obj.content_markdown.trim()
          ? obj.content_markdown.trim()
          : '';

    const timelineEntries = sanitizeTimelineEntries(obj.timelineEntries ?? obj.timeline_entries);
    const reviewQuestions = sanitizeReviewQuestions(obj.reviewQuestions ?? obj.review_questions);
    const explicitConcepts = normalizeConcepts(obj.concepts ?? obj.keyConcepts);
    const concepts =
      explicitConcepts.length > 0 ? explicitConcepts : deriveConceptsFromMarkdown(rawContent);
    const quiz = parseQuizFromReply(obj, reviewQuestions);

    return {
      parsed: true,
      draft: {
        title: rawTitle || metadataTitle || 'Study Notes',
        contentMarkdown: rawContent,
        timelineEntries,
        reviewQuestions,
        concepts,
        quiz,
      },
    };
  }

  // Non-JSON reply: keep the prose as the note body, without inventing structured fields.
  const prose = raw.trim();
  return {
    parsed: false,
    draft: {
      title: metadataTitle || 'Study Notes',
      contentMarkdown: prose,
      timelineEntries: [],
      reviewQuestions: [],
      concepts: deriveConceptsFromMarkdown(prose),
      quiz: [],
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Adapter                                                                    */
/* -------------------------------------------------------------------------- */

export class SarvamNoteSynthesizer implements NoteSynthesizerAdapter {
  readonly provider: string = SARVAM_NOTE_SYNTHESIZER_PROVIDER;
  private readonly config: ResolvedSarvamConfig;

  constructor(config: SarvamConfig) {
    this.config = resolveSarvamConfig(config);
  }

  async synthesize(input: NoteSynthesizerInput): Promise<GeneratedNoteDraft> {
    const noteLanguage = resolveNoteLanguage(input.session);
    const payload = buildSarvamNotePayload(input, noteLanguage);
    const requestBody = {
      model: SARVAM_NOTE_MODEL,
      reasoning_effort: 'low',
      temperature: 0.4,
      max_tokens: 8192,
      messages: [
        { role: 'system', content: SARVAM_SYSTEM_PROMPT },
        { role: 'user', content: JSON.stringify(payload) },
      ],
    };

    const response = await sarvamFetchJson<unknown>(
      this.config,
      SARVAM_CHAT_PATH,
      {
        method: 'POST',
        headers: bearerJsonHeaders(this.config.apiKey),
        body: JSON.stringify(requestBody),
      },
      'Sarvam 105B chat',
    );

    const content = extractAssistantContent(response);
    const { draft } = parseSynthesizerReply(content, input);
    if (!draft.contentMarkdown.trim()) {
      throw new SarvamApiError('Sarvam 105B returned an empty note.', { status: 0, retryable: true });
    }
    return {
      title: draft.title,
      contentMarkdown: draft.contentMarkdown,
      timelineEntries: draft.timelineEntries,
      reviewQuestions: draft.reviewQuestions,
      concepts: draft.concepts,
      quiz: draft.quiz,
      language: noteLanguage,
      translationSource: 'sarvam-105b',
    };
  }
}

export function createSarvamNoteSynthesizer(config: SarvamConfig): SarvamNoteSynthesizer {
  return new SarvamNoteSynthesizer(config);
}
