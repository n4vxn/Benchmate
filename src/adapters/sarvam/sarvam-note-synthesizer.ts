/**
 * SarvamNoteSynthesizer — real study-note generation through Sarvam 105B
 * (`POST /v2/chat/completions`).
 *
 * The model receives a compact JSON payload (video/session info, transcript,
 * kept moments, slide extractions, frame metadata) plus a strict system prompt
 * demanding one JSON object. If the model replies with non-JSON prose, the
 * prose becomes `contentMarkdown` with no fabricated structured fields.
 */

import { formatTimestamp } from '../../shared/format';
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
  'You are Benchmate, an expert study-notes writer who turns video and lecture transcripts into thorough, well-structured, natural Markdown study notes that read like a great student notebook.',
  '',
  'Write ALL prose, bullets, questions, and answers in the target language specified by the user message (for example: en-IN = English, hi-IN = Hindi, ml-IN = Malayalam, ta-IN = Tamil, bn-IN = Bengali, etc.). Keep the exact English helper headings (## Review Questions, ## Concepts, ## Flashcards) at the end so the app can parse them reliably.',
  '',
  'Rules:',
  '- Use ONLY the supplied transcript. Never invent facts, dates, quotes, examples, UUIDs, frame IDs, or raw decimal seconds.',
  '- Keep code snippets, formulas, equations, and proper nouns intact.',
  '- Do NOT force the main notes into a rigid "## Overview / ## Key Takeaways / ## Timeline" template.',
  '- Instead, organize the main notes naturally around the actual topics taught: clear topic headings (##), readable paragraphs and sub-paragraphs explaining the ideas, and nested points and sub-points for steps, formulas, examples, or distinctions.',
  '- Sprinkle [MM:SS] inline timestamps naturally where helpful so the reader can jump back to the video.',
  '- Output STRICTLY pure Markdown. Do NOT output JSON, and do NOT wrap the response in triple backticks.',
  '',
  'Follow this Markdown structure:',
  '',
  '# <Clear lecture title>',
  '',
  'A concise opening paragraph introducing what the lecture is about and the core intuition.',
  '',
  '## <First topic from the lecture>',
  'One or more clear paragraphs explaining the concept thoroughly in your own words.',
  '- Key point or rule [MM:SS]',
  '  - Supporting detail, example, or derivation',
  '  - Edge case or comparison if mentioned',
  '',
  '## <Additional topics from the lecture>',
  'Continue with natural paragraphs, sub-headings (###), points, and sub-points until all important material in the transcript is covered.',
  '',
  '## Review Questions',
  '1. Short active-recall question grounded in the lecture?',
  '- Write 3 to 5 numbered questions.',
  '',
  '## Concepts',
  '- lowercase topic tag',
  '- List 5 to 10 short topic tags (1 to 3 words each, no sentences).',
  '',
  '## Flashcards',
  '- Q: <Recall question> | A: <Concise 1 to 2 sentence grounded answer> | T: <MM:SS>',
  '- Write 3 to 5 flashcards covering the core ideas.',
].join('\n');

/** Formats the user message cleanly with readable MM:SS timestamps for Markdown generation. */
function buildMarkdownNoteUserMessage(input: NoteSynthesizerInput, noteLanguage: string): string {
  const metadata = (input.metadata ?? {}) as VideoMetadata;
  const session = (input.session ?? {}) as SessionRecord;
  const playlist = (input.playlist ?? null) as PlaylistRecord | null;
  const rawTranscript: TranscriptSegment[] = Array.isArray(input.transcript)
    ? input.transcript.filter(Boolean)
    : [];
  const sampled = sampleEvenly(rawTranscript, MAX_NOTE_TRANSCRIPT_SEGMENTS);

  const lines: string[] = [];
  lines.push(`Target language: ${noteLanguage}`);
  lines.push(`Title: ${safeString(metadata.title) || 'Lecture'}`);
  if (safeString(metadata.channel)) lines.push(`Channel: ${safeString(metadata.channel)}`);
  const playlistTitle = playlist?.title ?? metadata.playlistTitle;
  if (playlistTitle) lines.push(`Playlist: ${playlistTitle}`);
  if (resolveDetectedLanguage(session)) {
    lines.push(`Spoken language: ${resolveDetectedLanguage(session)}`);
  }
  lines.push('');
  lines.push('Transcript:');

  let usedChars = 0;
  for (const segment of sampled) {
    const start = formatTimestamp(Math.max(0, finiteNumber(segment.startTime)));
    const text = safeString(segment.text).replace(/\s+/g, ' ').trim().slice(0, MAX_NOTE_SEGMENT_CHARS);
    if (!text) continue;
    const row = `[${start}] ${text}`;
    if (usedChars + row.length > MAX_NOTE_TRANSCRIPT_CHARS) break;
    lines.push(row);
    usedChars += row.length + 1;
  }

  return lines.join('\n');
}

function parseTimestampLabel(label: string): number | null {
  const cleaned = label.replace(/[[\]\s]/g, '');
  const parts = cleaned.split(':').map((p) => Number(p));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return null;
}

/** Parses structured fields from pure Markdown notes and strips helper sections for display. */
function parseMarkdownNoteReply(
  markdown: string,
  input: NoteSynthesizerInput,
): ParsedSynthesizerReply['draft'] {
  const cleaned = stripJsonCodeFence(markdown).replace(/\r\n/g, '\n').trim();
  const metadataTitle = cleanInline((input.metadata ?? ({} as VideoMetadata)).title).slice(0, 200);
  const lines = cleaned.split('\n');

  let title = metadataTitle || 'Study Notes';
  for (const line of lines) {
    const h1 = /^#\s+(.+)$/.exec(line.trim());
    if (h1) {
      title = cleanInline(h1[1]).slice(0, 200) || title;
      break;
    }
  }

  const timelineEntries: TimelineEntry[] = [];
  const reviewQuestions: ReviewQuestion[] = [];
  const explicitConcepts: string[] = [];
  const quiz: QuizQuestionDraft[] = [];
  const visibleLines: string[] = [];

  let section = '';
  let hideSection = false;
  for (const line of lines) {
    const h2 = /^##\s+(.+)$/.exec(line.trim());
    if (h2) {
      section = h2[1].trim().toLowerCase();
      hideSection = section === 'concepts' || section === 'flashcards' || section === 'quiz';
      if (!hideSection) visibleLines.push(line);
      continue;
    }

    if (!hideSection) visibleLines.push(line);

    const trimmed = line.trim();
    if (!trimmed) continue;

    if (section === 'timeline') {
      const m = /^[-*+]\s+(?:\*\*)?\[?(\d{1,2}:\d{2}(?::\d{2})?)\]?(?:\*\*)?[\s:–—-]+(.+)$/.exec(trimmed);
      if (m) {
        const sec = parseTimestampLabel(m[1]);
        const takeaway = m[2].trim();
        if (sec !== null && takeaway) {
          timelineEntries.push({ startTime: sec, endTime: sec, takeaway, frameId: null });
        }
      }
    } else if (section === 'review questions') {
      const m = /^(?:\d+[.)]|[-*+])\s+(.+)$/.exec(trimmed);
      if (m) {
        const question = m[1].trim();
        if (question) reviewQuestions.push({ question, timestamp: null });
      }
    } else if (section === 'concepts') {
      const m = /^[-*+]\s+(.+)$/.exec(trimmed);
      if (m) explicitConcepts.push(m[1].replace(/\*\*/g, '').trim());
    } else if (section === 'flashcards' || section === 'quiz') {
      const m = /^[-*+]\s*Q:\s*(.+?)\s*\|\s*A:\s*(.+?)(?:\s*\|\s*T:\s*\[?(\d{1,2}:\d{2}(?::\d{2})?|none|null)?\]?)?$/i.exec(trimmed);
      if (m) {
        const question = m[1].trim();
        const answer = m[2].trim();
        const tsRaw = m[3] ? m[3].trim() : '';
        const timestampSec =
          tsRaw && !/^(none|null)$/i.test(tsRaw) ? parseTimestampLabel(tsRaw) : null;
        if (question) quiz.push({ question, answer, timestampSec });
      }
    }
  }

  const rawVisible = visibleLines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  const contentMarkdown = rawVisible || cleaned;
  const normalizedConcepts = normalizeConcepts(explicitConcepts);
  const concepts =
    normalizedConcepts.length > 0
      ? normalizedConcepts
      : deriveConceptsFromMarkdown(contentMarkdown);

  return {
    title,
    contentMarkdown,
    timelineEntries,
    reviewQuestions,
    concepts,
    quiz:
      quiz.length > 0
        ? quiz
        : reviewQuestions.map((q) => ({ question: q.question, answer: '', timestampSec: q.timestamp })),
  };
}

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
 * Recovers `contentMarkdown` from a truncated or slightly malformed JSON string
 * starting with `{"title":...,"contentMarkdown":"...` so raw JSON is never
 * rendered or saved as study notes.
 */
export function unwrapRawNoteJson(raw: string): string {
  const unfenced = stripJsonCodeFence(typeof raw === 'string' ? raw : '').trim();
  const braceIdx = unfenced.indexOf('{');
  const trimmed = braceIdx >= 0 ? unfenced.slice(braceIdx) : unfenced;
  if (!trimmed.startsWith('{') || !trimmed.includes('"contentMarkdown"')) {
    return raw;
  }
  const parsed = parseJsonRecord(trimmed);
  if (parsed && typeof parsed.contentMarkdown === 'string' && parsed.contentMarkdown.trim()) {
    return parsed.contentMarkdown.trim();
  }
  const keyMatch = /"contentMarkdown"\s*:\s*"/.exec(trimmed);
  if (!keyMatch) return raw;
  let i = keyMatch.index + keyMatch[0].length;
  let out = '';
  while (i < trimmed.length) {
    const ch = trimmed.charAt(i);
    if (ch === '\\' && i + 1 < trimmed.length) {
      const next = trimmed.charAt(i + 1);
      if (next === 'n') out += '\n';
      else if (next === 'r') out += '\r';
      else if (next === 't') out += '\t';
      else if (next === '"') out += '"';
      else if (next === '\\') out += '\\';
      else if (next === '/') out += '/';
      else if (next === 'u' && i + 5 < trimmed.length) {
        const hex = trimmed.slice(i + 2, i + 6);
        const code = parseInt(hex, 16);
        if (Number.isFinite(code)) {
          out += String.fromCharCode(code);
          i += 4;
        } else {
          out += next;
        }
      } else {
        out += next;
      }
      i += 2;
      continue;
    }
    if (ch === '"') break;
    out += ch;
    i += 1;
  }
  return out.trim() || raw;
}

/**
 * Turns the assistant message into a draft. Handles plain JSON, fenced JSON,
 * JSON embedded in prose, and truncated JSON containing `contentMarkdown`.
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

  // Pure Markdown reply (or recovered from truncated/legacy JSON): parse structured sections cleanly.
  const unwrapped = unwrapRawNoteJson(stripped);
  return {
    parsed: false,
    draft: parseMarkdownNoteReply(unwrapped, input),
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
    const userMessage = buildMarkdownNoteUserMessage(input, noteLanguage);
    const runOnce = async (temperature: number) => {
      const requestBody = {
        model: SARVAM_NOTE_MODEL,
        reasoning_effort: 'none',
        temperature,
        max_tokens: 8192,
        messages: [
          { role: 'system', content: SARVAM_SYSTEM_PROMPT },
          { role: 'user', content: userMessage },
        ],
      };
      return sarvamFetchJson<unknown>(
        this.config,
        SARVAM_CHAT_PATH,
        {
          method: 'POST',
          headers: bearerJsonHeaders(this.config.apiKey),
          body: JSON.stringify(requestBody),
        },
        'Sarvam 105B chat',
      );
    };

    let response = await runOnce(0.35);
    let content = extractAssistantContent(response);
    if (!content.trim()) {
      // Retry once with lower temperature in case of a transient empty completion.
      response = await runOnce(0.2);
      content = extractAssistantContent(response);
    }

    const { draft } = parseSynthesizerReply(content, input);
    if (!draft.contentMarkdown.trim()) {
      const choice =
        isRecord(response) && Array.isArray(response.choices) && isRecord(response.choices[0])
          ? response.choices[0]
          : null;
      const finishReason = choice && typeof choice.finish_reason === 'string' ? choice.finish_reason : 'unknown';
      const refusal =
        choice && isRecord(choice.message) && typeof choice.message.refusal === 'string' && choice.message.refusal.trim()
          ? `, refusal=${choice.message.refusal.trim()}`
          : '';
      const usage = isRecord(response) && isRecord(response.usage) ? response.usage : null;
      const completionTokens = usage && typeof usage.completion_tokens === 'number' ? usage.completion_tokens : '?';
      const details = usage && isRecord(usage.completion_tokens_details) ? usage.completion_tokens_details : null;
      const reasoningTokens = details && typeof details.reasoning_tokens === 'number' ? details.reasoning_tokens : '?';
      throw new SarvamApiError(
        `Sarvam 105B returned an empty note (finish=${finishReason}, tokens=${completionTokens}, reasoning=${reasoningTokens}${refusal}).`,
        { status: 0, retryable: true },
      );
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
