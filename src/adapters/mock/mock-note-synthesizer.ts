/**
 * MockNoteSynthesizer — builds a polished, deterministic Markdown study-note
 * draft purely from the real data the background collected (metadata, session
 * stats, transcript, moment decisions, frames and placeholder vision results).
 *
 * There is no language model involved: every sentence is assembled from
 * templates plus concise text derived from the input. Nothing is fetched from
 * the network and nothing is invented beyond clearly-labelled placeholders.
 */

import { AUTO_FRAME_MATCH_WINDOW_SECONDS } from '../../shared/constants';
import { clamp, formatDurationWords, formatTimestamp } from '../../shared/format';
import { deriveConceptsFromMarkdown, normalizeConcepts } from '../../shared/graph';
import { UNKNOWN_CHANNEL_NAME, UNKNOWN_VIDEO_TITLE } from '../../shared/types';
import type { QuizQuestionDraft, ReviewQuestion, TimelineEntry } from '../../shared/types';
import { buildKeyterms, isKeytermStopword } from '../keyterms';
import type {
  GeneratedNoteDraft,
  MomentDecision,
  NoteSynthesizerAdapter,
  NoteSynthesizerInput,
  TranscriptSegment,
  VisionResult,
} from '../types';
import {
  cleanInline,
  cleanLabel,
  finiteNumber,
  nonNegativeInt,
  stripFillerCue,
  stripInlineMarkdown,
  truncateAtWord,
} from './mock-fixtures';

export const MOCK_NOTE_SYNTHESIZER_PROVIDER = 'mock-note-synthesizer';

const MAX_TAKEAWAY_BULLETS = 6;
const MAX_TIMELINE_ENTRIES = 10;
const TAKEAWAY_MAX_CHARS = 150;
const TIMELINE_TEXT_MAX_CHARS = 180;

const VISION_KINDS: readonly VisionResult['kind'][] = ['slide', 'code', 'formula', 'diagram', 'text', 'unknown'];

const LEADING_VISUAL_BOILERPLATE =
  /^(?:on screen(?:\s*,?\s*(?:you|we) can see)?\s*[:,–—-]?\s*|look at (?:this|the) (?:slide|diagram|chart|graph|figure|table|screen|example)\s*[:,–—]\s*)/i;
const LEADING_CONNECTOR = /^(?:and|but|so|now|then|next|okay|ok|right|well)\b[\s,]+/i;

/* -------------------------------------------------------------------------- */
/* Pure helpers (exported for tests)                                          */
/* -------------------------------------------------------------------------- */

/**
 * Picks up to `max` items spread evenly across the list so the first, middle
 * and last items are represented. Never returns duplicates; never mutates input.
 */
export function sampleEvenly<T>(items: readonly T[], max: number): T[] {
  const limit = Math.max(0, Math.floor(finiteNumber(max, 0)));
  if (limit === 0 || items.length === 0) return [];
  if (items.length <= limit) return items.slice();
  if (limit === 1) return [items[0]];

  const lastIndex = items.length - 1;
  const result: T[] = [];
  let previous = -1;
  for (let i = 0; i < limit; i += 1) {
    const index = Math.round((i * lastIndex) / (limit - 1));
    if (index === previous) continue;
    previous = index;
    result.push(items[index]);
  }
  return result;
}

/** Derives a concise, readable sentence from raw segment or decision text. */
export function conciseTakeaway(text: unknown, maxLength = TIMELINE_TEXT_MAX_CHARS): string {
  const cleaned = cleanInline(text);
  if (!cleaned) return '';

  let out = stripFillerCue(cleaned);
  const withoutBoilerplate = out.replace(LEADING_VISUAL_BOILERPLATE, '').trim();
  if (withoutBoilerplate.length >= 12) out = withoutBoilerplate;
  out = stripInlineMarkdown(out.replace(LEADING_CONNECTOR, '').trim());
  if (!out) out = stripInlineMarkdown(cleaned);
  if (!out) return '';

  const sentence = `${out.charAt(0).toUpperCase()}${out.slice(1)}`;
  const truncated = truncateAtWord(sentence, maxLength);
  if (!truncated) return '';
  if (truncated.endsWith('...')) return truncated;
  const finished = truncated.replace(/[\s,;:–—-]+$/g, '');
  return /[.!?]$/.test(finished) ? finished : `${finished}.`;
}

const TRAILING_HEADING_FILLER = new Set([
  'is', 'are', 'was', 'were', 'be', 'been', 'being', 'that', 'which', 'who', 'and', 'or', 'but', 'so',
  'the', 'a', 'an', 'of', 'to', 'in', 'on', 'at', 'for', 'with', 'as', 'by', 'from', 'into', 'than',
  'then', 'this', 'these', 'those', 'it', 'its', 'every', 'each', 'very', 'just', 'really', 'about',
  'around', 'like', 'when', 'while', 'if', 'because', 'have', 'has', 'had', 'will', 'can', 'could',
]);

/** Keeps the first sentence or a well-formed leading clause; drops clock colons and trailing filler. */
function shortenForHeading(sentence: string): string {
  const sentenceBreak = /[.!?]\s+/.exec(sentence);
  let out = sentenceBreak && sentenceBreak.index > 0 ? sentence.slice(0, sentenceBreak.index) : sentence;

  let cut = -1;
  for (let i = 0; i < out.length; i += 1) {
    const ch = out.charAt(i);
    if (ch === ':' && !(/\d/.test(out.charAt(i - 1)) && /\d/.test(out.charAt(i + 1)))) {
      cut = i;
      break;
    }
    if (ch === ';') {
      cut = i;
      break;
    }
    if (ch === ',') {
      const leadWords = out.slice(0, i).trim().split(/\s+/).filter(Boolean).length;
      if (leadWords >= 3) {
        cut = i;
        break;
      }
    }
  }
  if (cut > 0) {
    const lead = out.slice(0, cut).trim();
    if (lead.split(/\s+/).filter(Boolean).length >= 2) out = lead;
  }

  const words = out.split(/\s+/).filter(Boolean).slice(0, 7);
  while (words.length > 2 && TRAILING_HEADING_FILLER.has(words[words.length - 1].toLowerCase().replace(/[^a-z']/g, ''))) {
    words.pop();
  }
  return words.join(' ');
}

/** Short heading for a timeline section, derived from the moment's text. */
export function deriveMomentHeading(text: unknown, fallback = 'Key moment'): string {
  const sentence = conciseTakeaway(text, 96);
  if (!sentence) return fallback;

  const stripped = stripInlineMarkdown(sentence.replace(/[.!?]+$/, '').replace(/^#+\s*/, ''));
  const shortened = shortenForHeading(stripped)
    .replace(/^(?:the|a|an|this|that)\s+/i, '')
    .trim();
  if (!shortened) return fallback;

  const clipped = truncateAtWord(shortened, 56);
  const trimmed = clipped.endsWith('...') ? clipped : clipped.replace(/[.!?,;:&]+$/g, '');
  if (!trimmed) return fallback;
  return `${trimmed.charAt(0).toUpperCase()}${trimmed.slice(1)}`;
}

/**
 * Finds the VisionResult whose real frame timestamp is nearest the midpoint of
 * [startTime, endTime] and still inside that range. Ties break on frameId.
 */
export function findVisionForRange(
  visionResults: readonly VisionResult[],
  startTime: number,
  endTime: number,
): VisionResult | null {
  const start = Math.max(0, finiteNumber(startTime, 0));
  const end = Math.max(start, finiteNumber(endTime, start));
  const middle = (start + end) / 2;
  const epsilon = 1e-6;

  let best: VisionResult | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const result of visionResults) {
    if (!result || typeof result !== 'object') continue;
    const timestamp = finiteNumber(result.timestamp, Number.NaN);
    if (!Number.isFinite(timestamp)) continue;
    if (timestamp < start - epsilon || timestamp > end + epsilon) continue;
    const distance = Math.abs(timestamp - middle);
    const isCloser = distance < bestDistance - 1e-9;
    const isTie = Math.abs(distance - bestDistance) <= 1e-9;
    if (best === null || isCloser || (isTie && String(result.frameId) < String(best.frameId))) {
      best = result;
      bestDistance = distance;
    }
  }
  return best;
}

/**
 * Relaxed matching used when building the timeline: first prefer a frame whose
 * real timestamp falls inside the moment, otherwise accept the nearest saved
 * frame within `toleranceSeconds`. Ambient frames are sampled every ~18s (and
 * on scene changes), so the closest frame to a spoken moment is often a few
 * seconds before or after its exact segment. Ties break on frameId.
 */
export function findVisionForMoment(
  visionResults: readonly VisionResult[],
  startTime: number,
  endTime: number,
  toleranceSeconds: number = AUTO_FRAME_MATCH_WINDOW_SECONDS,
): VisionResult | null {
  const inside = findVisionForRange(visionResults, startTime, endTime);
  if (inside) return inside;

  const start = Math.max(0, finiteNumber(startTime, 0));
  const end = Math.max(start, finiteNumber(endTime, start));
  const tolerance = Math.max(0, finiteNumber(toleranceSeconds, AUTO_FRAME_MATCH_WINDOW_SECONDS));

  let best: VisionResult | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const result of visionResults) {
    if (!result || typeof result !== 'object') continue;
    const timestamp = finiteNumber(result.timestamp, Number.NaN);
    if (!Number.isFinite(timestamp)) continue;
    const distance = timestamp < start ? start - timestamp : timestamp > end ? timestamp - end : 0;
    if (distance > tolerance + 1e-9) continue;
    const isCloser = distance < bestDistance - 1e-9;
    const isTie = Math.abs(distance - bestDistance) <= 1e-9;
    if (best === null || isCloser || (isTie && String(result.frameId) < String(best.frameId))) {
      best = result;
      bestDistance = distance;
    }
  }
  return best;
}

/* -------------------------------------------------------------------------- */
/* Piggybacked concepts                                                       */
/* -------------------------------------------------------------------------- */

const MAX_DRAFT_CONCEPTS = 12;
const MIN_DRAFT_CONCEPTS = 6;

/** Boilerplate words that show up in mock transcripts / vision text but carry no topic. */
const CONCEPT_EXTRA_STOPWORDS: ReadonlySet<string> = new Set([
  'segment', 'segments', 'chunk', 'chunks', 'substantive', 'skeleton', 'frame', 'frames',
  'screen', 'slide', 'slides', 'diagram', 'diagrams', 'formula', 'formulas', 'chart', 'charts',
  'table', 'tables', 'example', 'examples', 'worked', 'mock', 'vision', 'placeholder', 'captured',
  'detected', 'layout', 'block', 'lines', 'line', 'image', 'images', 'jpeg', 'png', 'webp',
  'pixel', 'pixels', 'ocr', 'snippet', 'snippet', 'bullets', 'panel', 'text', 'confidence',
  'external', 'local', 'draft', 'generated', 'audio', 'buffered', 'confidence', 'video',
  'transcript', 'speaker', 'reaches', 'clicks', 'connects', 'connect', 'understand', 'idea',
  'ideas', 'point', 'points', 'rule', 'rules', 'step', 'steps', 'matters', 'thing', 'things',
  'start', 'started', 'starts', 'look', 'looks', 'notice', 'notice', 'following', 'shown',
  'show', 'shows', 'shown', 'gives', 'give', 'given', 'keeps', 'keep', 'comes', 'come',
  'makes', 'make', 'made', 'takes', 'take', 'took', 'goes', 'going', 'works', 'work', 'uses',
  'used', 'using', 'helps', 'help', 'lets', 'let', 'means', 'mean', 'called', 'call',
]);

/** Lowercased, plural-folded word key used only for frequency ranking. */
function conceptWordKey(lower: string): string {
  if (lower.length > 4 && lower.endsWith('ies')) return `${lower.slice(0, -3)}y`;
  if (lower.length > 4 && lower.endsWith('ing')) return lower.slice(0, -3);
  if (lower.length > 4 && lower.endsWith('ed')) return lower.slice(0, -2);
  if (lower.length > 4 && lower.endsWith('s') && !/(?:ss|us|is)$/.test(lower)) return lower.slice(0, -1);
  return lower;
}

function isConceptWord(lower: string): boolean {
  if (lower.length < 4 || lower.length > 24) return false;
  if (/^\d+$/.test(lower)) return false;
  if (isKeytermStopword(lower)) return false;
  if (CONCEPT_EXTRA_STOPWORDS.has(lower)) return false;
  return true;
}

/** Ranks significant words across the supplied texts by frequency, then first appearance. */
function rankSignificantWords(texts: readonly string[], limit: number): string[] {
  const counts = new Map<string, { display: string; count: number; order: number }>();
  let order = 0;
  for (const raw of texts) {
    const cleaned = stripInlineMarkdown(cleanInline(raw));
    if (!cleaned) continue;
    const words = cleaned.match(/[A-Za-z][A-Za-z0-9'-]{2,}/g) ?? [];
    for (const rawWord of words) {
      const lower = rawWord.toLowerCase().replace(/^['-]+|['-]+$/g, '');
      if (!isConceptWord(lower)) continue;
      const key = conceptWordKey(lower);
      if (!isConceptWord(key)) continue;
      const existing = counts.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        counts.set(key, { display: lower, count: 1, order });
        order += 1;
      }
    }
  }
  return Array.from(counts.values())
    .sort((a, b) => b.count - a.count || a.order - b.order)
    .map((entry) => entry.display)
    .slice(0, Math.max(0, limit));
}

/**
 * Derives deterministic, normalized lowercase concept tags (6–12 when there is
 * enough material) from metadata keyterms, chapter titles, kept moments,
 * transcript/vision text and finally the generated markdown headings.
 */
export function deriveDraftConcepts(
  input: NoteSynthesizerInput,
  markdown: string,
  keyterms: readonly string[] = buildKeyterms(input.metadata),
): string[] {
  const metadata = input.metadata ?? ({} as NoteSynthesizerInput['metadata']);
  const keptMoments = normalizeKept(input.kept);
  const visionResults = normalizeVisionResults(input.visionResults);
  const transcript = Array.isArray(input.transcript) ? input.transcript : [];

  const candidates: unknown[] = [];
  for (const term of keyterms) candidates.push(term);

  const textSignals: string[] = [];
  for (const decision of keptMoments) textSignals.push(decision.text);
  for (const decision of keptMoments) textSignals.push(decision.text);
  for (const segment of transcript) {
    if (segment && typeof segment.text === 'string' && segment.text.trim()) textSignals.push(segment.text);
  }
  for (const vision of visionResults) {
    if (vision.extractedText) textSignals.push(vision.extractedText);
    if (vision.summary) textSignals.push(vision.summary);
  }
  for (const word of rankSignificantWords(textSignals, 10)) candidates.push(word);

  for (const chapter of Array.isArray(metadata.chapters) ? metadata.chapters : []) {
    const title = cleanInline(chapter?.title);
    if (title) candidates.push(title);
  }
  const playlistTitle = cleanInline(input.playlist?.title) || cleanInline(metadata.playlistTitle);
  if (playlistTitle) candidates.push(playlistTitle);

  let concepts = normalizeConcepts(candidates, MAX_DRAFT_CONCEPTS);

  // Sparse signal: supplement from the note's own headings / key-concepts line.
  if (concepts.length < 4) {
    concepts = normalizeConcepts([...concepts, ...deriveConceptsFromMarkdown(markdown, 8)], MAX_DRAFT_CONCEPTS);
  }
  if (concepts.length < MIN_DRAFT_CONCEPTS) {
    const description = cleanInline(metadata.description);
    const extraWords = description ? rankSignificantWords([description], 6) : [];
    concepts = normalizeConcepts(
      [...concepts, ...deriveConceptsFromMarkdown(markdown, MAX_DRAFT_CONCEPTS), ...extraWords],
      MAX_DRAFT_CONCEPTS,
    );
  }
  return concepts;
}

/* -------------------------------------------------------------------------- */
/* Piggybacked quiz (active recall)                                           */
/* -------------------------------------------------------------------------- */

const QUIZ_ANSWER_MAX_CHARS = 220;

const QUIZ_QUESTION_STOPWORDS: ReadonlySet<string> = new Set([
  'how', 'would', 'you', 'explain', 'your', 'own', 'words', 'what', 'is', 'are', 'was', 'were',
  'the', 'a', 'an', 'of', 'to', 'in', 'on', 'at', 'for', 'and', 'or', 'but', 'with', 'about',
  'between', 'relationship', 'does', 'do', 'did', 'this', 'that', 'these', 'those', 'it', 'its',
  'where', 'could', 'apply', 'new', 'problem', 'first', 'step', 'which', 'worked', 'example',
  'snapshot', 'illustrate', 'why', 'back', 'over', 'session', 'fit', 'together', 'looking',
  'describe', 'key', 'idea', 'main', 'topic', 'video', 'speaker', 'moment', 'from', 'into',
  'their', 'there', 'here', 'when', 'then', 'than', 'also', 'can', 'will', 'should', 'has',
  'have', 'had', 'been', 'being', 'best', 'most', 'more', 'less', 'other', 'another', 'same',
  'such', 'very', 'really', 'actually', 'give', 'tell', 'say', 'said', 'says', 'mean', 'means',
  'important', 'importance', 'role', 'purpose', 'function', 'concept', 'term', 'point', 'idea',
  'using', 'used', 'use', 'make', 'makes', 'take', 'takes', 'get', 'gets', 'one', 'two',
]);

function quizStem(word: string): string {
  if (word.length > 5 && word.endsWith('ing')) return word.slice(0, -3);
  if (word.length > 4 && word.endsWith('ed')) return word.slice(0, -2);
  if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (word.length > 4 && /(?:s|x|z|ch|sh)es$/.test(word)) return word.slice(0, -2);
  if (word.length > 4 && word.endsWith('s') && !/(?:ss|us|is)$/.test(word)) return word.slice(0, -1);
  return word;
}

/** Topic keywords from a review question (markdown emphasis and question filler removed). */
export function questionKeywords(question: string): string[] {
  const plain = stripInlineMarkdown(cleanInline(question)).toLowerCase();
  const raw = plain.match(/[a-z0-9\u00c0-\u024f\u0900-\u097f]+/g) ?? [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const token of raw) {
    if (token.length < 3 || /^\d+$/.test(token)) continue;
    if (QUIZ_QUESTION_STOPWORDS.has(token)) continue;
    const stem = quizStem(token);
    if (stem.length < 3 || QUIZ_QUESTION_STOPWORDS.has(stem)) continue;
    if (seen.has(stem)) continue;
    seen.add(stem);
    out.push(stem);
    if (out.length >= 10) break;
  }
  return out;
}

function wordTokens(text: string): string[] {
  const raw = text.toLowerCase().match(/[a-z0-9\u00c0-\u024f\u0900-\u097f]+/g) ?? [];
  return raw.filter((token) => token.length >= 2);
}

function keywordOverlap(keywords: readonly string[], text: string): number {
  if (keywords.length === 0 || !text) return 0;
  const words = wordTokens(text);
  if (words.length === 0) return 0;
  const stems = words.map((word) => quizStem(word));
  let score = 0;
  for (const keyword of keywords) {
    for (let i = 0; i < words.length; i += 1) {
      const word = words[i] as string;
      const stem = stems[i] as string;
      const matches =
        word === keyword ||
        stem === keyword ||
        (keyword.length >= 4 && word.length >= 4 && (word.startsWith(keyword) || keyword.startsWith(word))) ||
        (keyword.length >= 4 && stem.length >= 4 && (stem.startsWith(keyword) || keyword.startsWith(stem)));
      if (matches) {
        score += 1 + Math.min(12, keyword.length) / 40;
        break;
      }
    }
  }
  return score;
}

interface QuizCandidate {
  text: string;
  startTime: number | null;
  order: number;
}

function addQuizCandidate(
  list: QuizCandidate[],
  text: unknown,
  startTime: unknown,
): void {
  const cleaned = conciseTakeaway(text, QUIZ_ANSWER_MAX_CHARS);
  if (!cleaned) return;
  const time = typeof startTime === 'number' && Number.isFinite(startTime) ? Math.max(0, startTime) : null;
  list.push({ text: cleaned, startTime: time, order: list.length });
}

function stripForCompare(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9\u00c0-\u024f\u0900-\u097f]+/g, ' ').trim();
}

/**
 * Builds one quiz draft per review question. Answers are grounded in the best
 * keyword-matching kept moment / transcript segment / vision text, falling back
 * to the nearest timeline takeaway or a concise kept line, and finally to a
 * gentle study prompt when there is no material at all.
 */
export function buildMockQuizDraft(
  reviewQuestions: readonly ReviewQuestion[],
  transcript: readonly TranscriptSegment[] = [],
  kept: readonly MomentDecision[] = [],
  visionResults: readonly VisionResult[] = [],
  timelineEntries: readonly TimelineEntry[] = [],
): QuizQuestionDraft[] {
  if (!Array.isArray(reviewQuestions)) return [];

  const candidates: QuizCandidate[] = [];
  const seenTexts = new Set<string>();
  const push = (text: unknown, startTime: unknown): void => {
    const before = candidates.length;
    addQuizCandidate(candidates, text, startTime);
    if (candidates.length > before) {
      const added = candidates[candidates.length - 1] as QuizCandidate;
      const key = stripForCompare(added.text);
      if (seenTexts.has(key)) candidates.pop();
      else seenTexts.add(key);
    }
  };

  for (const decision of Array.isArray(kept) ? kept : []) {
    if (!decision || typeof decision !== 'object') continue;
    push(decision.text, decision.startTime);
  }
  for (const segment of Array.isArray(transcript) ? transcript : []) {
    if (!segment || typeof segment !== 'object') continue;
    push(segment.text, segment.startTime);
  }
  for (const vision of Array.isArray(visionResults) ? visionResults : []) {
    if (!vision || typeof vision !== 'object') continue;
    push(vision.summary || vision.extractedText, vision.timestamp);
    if (vision.extractedText && vision.summary) push(vision.extractedText, vision.timestamp);
  }
  const timeline: Array<{ text: string; startTime: number; endTime: number }> = [];
  for (const entry of Array.isArray(timelineEntries) ? timelineEntries : []) {
    if (!entry || typeof entry !== 'object') continue;
    const text = conciseTakeaway(entry.takeaway, QUIZ_ANSWER_MAX_CHARS);
    if (!text) continue;
    const start = typeof entry.startTime === 'number' && Number.isFinite(entry.startTime) ? Math.max(0, entry.startTime) : 0;
    const end =
      typeof entry.endTime === 'number' && Number.isFinite(entry.endTime) ? Math.max(start, entry.endTime) : start;
    timeline.push({ text, startTime: start, endTime: end });
  }

  const nearestTimeline = (timestamp: number | null): string => {
    if (timeline.length === 0) return '';
    if (timestamp === null) return (timeline[0] as { text: string }).text;
    let best: { text: string; distance: number } | null = null;
    for (const entry of timeline) {
      const distance =
        timestamp < entry.startTime
          ? entry.startTime - timestamp
          : timestamp > entry.endTime
            ? timestamp - entry.endTime
            : 0;
      if (!best || distance < best.distance) best = { text: entry.text, distance };
    }
    return best?.text ?? '';
  };

  const nearestCandidate = (timestamp: number | null): string => {
    if (candidates.length === 0) return '';
    if (timestamp === null) return (candidates[0] as QuizCandidate).text;
    let best: { text: string; distance: number; order: number } | null = null;
    for (const candidate of candidates) {
      const time = candidate.startTime ?? 0;
      const distance = Math.abs(time - timestamp);
      if (
        !best ||
        distance < best.distance - 1e-9 ||
        (Math.abs(distance - best.distance) <= 1e-9 && candidate.order < best.order)
      ) {
        best = { text: candidate.text, distance, order: candidate.order };
      }
    }
    return best?.text ?? '';
  };

  return reviewQuestions
    .filter((question): question is ReviewQuestion => Boolean(question) && typeof question.question === 'string')
    .map((question) => {
      const timestamp =
        typeof question.timestamp === 'number' && Number.isFinite(question.timestamp)
          ? Math.max(0, question.timestamp)
          : null;
      const keywords = questionKeywords(question.question);
      let answer = '';

      if (keywords.length > 0 && candidates.length > 0) {
        let best: { candidate: QuizCandidate; score: number; distance: number } | null = null;
        for (const candidate of candidates) {
          const score = keywordOverlap(keywords, candidate.text);
          if (score <= 0) continue;
          const distance =
            timestamp === null || candidate.startTime === null ? 0 : Math.abs(candidate.startTime - timestamp);
          if (
            !best ||
            score > best.score + 1e-9 ||
            (Math.abs(score - best.score) <= 1e-9 && distance < best.distance - 1e-9) ||
            (Math.abs(score - best.score) <= 1e-9 &&
              Math.abs(distance - best.distance) <= 1e-9 &&
              candidate.order < best.candidate.order)
          ) {
            best = { candidate, score, distance };
          }
        }
        if (best) answer = best.candidate.text;
      }

      if (!answer) answer = nearestTimeline(timestamp);
      if (!answer) answer = nearestCandidate(timestamp);
      if (!answer) {
        const fallbackTimestamp = timestamp ?? 0;
        answer = `Review ${formatTimestamp(fallbackTimestamp)} in the transcript and explain this idea in your own words.`;
      }

      return {
        question: question.question,
        answer,
        timestampSec: timestamp,
      };
    });
}

/* -------------------------------------------------------------------------- */
/* Internal normalisation helpers                                             */
/* -------------------------------------------------------------------------- */

function safeTime(value: unknown): number {
  return Math.max(0, finiteNumber(value, 0));
}

function formatConfidence(value: unknown): string {
  return clamp(finiteNumber(value, 0), 0, 1).toFixed(2);
}

function normalizeVisionKind(kind: unknown): VisionResult['kind'] {
  return VISION_KINDS.includes(kind as VisionResult['kind']) ? (kind as VisionResult['kind']) : 'unknown';
}

function visionKindLabel(kind: unknown): string {
  switch (normalizeVisionKind(kind)) {
    case 'slide':
      return 'slide';
    case 'code':
      return 'code panel';
    case 'formula':
      return 'formula';
    case 'diagram':
      return 'diagram';
    case 'text':
      return 'text panel';
    default:
      return 'frame';
  }
}

function pluralize(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function normalizeKept(raw: unknown): MomentDecision[] {
  if (!Array.isArray(raw)) return [];
  const result: MomentDecision[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const decision = item as MomentDecision;
    const text = cleanInline(decision.text);
    if (!text) continue;
    const startTime = safeTime(decision.startTime);
    const endTime = Math.max(startTime, safeTime(decision.endTime));
    result.push({
      ...decision,
      segmentId: cleanLabel(decision.segmentId, 160),
      text,
      startTime,
      endTime,
    });
  }
  return result;
}

function normalizeVisionResults(raw: unknown): VisionResult[] {
  if (!Array.isArray(raw)) return [];
  const result: VisionResult[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const vision = item as VisionResult;
    result.push({
      frameId: cleanLabel(vision.frameId, 120).replace(/`/g, ''),
      timestamp: safeTime(vision.timestamp),
      kind: normalizeVisionKind(vision.kind),
      extractedText: cleanInline(vision.extractedText),
      summary: cleanInline(vision.summary),
      confidence: clamp(finiteNumber(vision.confidence, 0), 0, 1),
      provider: cleanLabel(vision.provider, 40) || 'unknown-vision',
    });
  }
  return result;
}

function adapterName(value: unknown): string {
  return cleanLabel(value, 40).replace(/`/g, '') || 'unknown-adapter';
}

/* -------------------------------------------------------------------------- */
/* Review questions                                                           */
/* -------------------------------------------------------------------------- */

function buildReviewQuestions(
  keyterms: readonly string[],
  shortTitle: string,
  kept: readonly MomentDecision[],
  visionResults: readonly VisionResult[],
): ReviewQuestion[] {
  const first = kept.length > 0 ? kept[0] : null;
  const middle = kept.length > 0 ? kept[Math.floor((kept.length - 1) / 2)] : null;
  const last = kept.length > 0 ? kept[kept.length - 1] : null;

  const term = (index: number, fallback: string): string => keyterms[index] ?? keyterms[0] ?? fallback;
  const primary = term(0, 'the main idea');
  const secondary = term(1, 'the supporting idea');
  const tertiary = term(2, primary);
  const quaternary = term(3, secondary);
  const momentTime = (moment: MomentDecision | null): number | null =>
    moment === null ? null : safeTime(moment.startTime);

  // Each question renders as `N. **[mm:ss]** <question>` when it carries a
  // timestamp and `N. <question>` otherwise. Timestamps live in the
  // ReviewQuestion.timestamp field, so the markdown never repeats them.
  const questions: ReviewQuestion[] = [];

  // 1. Explain the central term, anchored to the first kept moment (when present).
  questions.push({
    question: `How would you explain **${primary}** in your own words?`,
    timestamp: momentTime(first),
  });

  // 2. Connect two terms around the middle of the kept moments.
  if (keyterms.length >= 2) {
    questions.push({
      question: `What is the relationship between **${primary}** and **${secondary}**?`,
      timestamp: momentTime(middle),
    });
  }

  // 3. Anchor to a captured visual, or to a worked example when none exists.
  if (visionResults.length > 0) {
    const vision = visionResults[Math.floor((visionResults.length - 1) / 2)];
    questions.push({
      question: `What does the ${visionKindLabel(vision.kind)} in this snapshot illustrate about **${tertiary}**?`,
      timestamp: safeTime(vision.timestamp),
    });
  } else if (middle) {
    questions.push({
      question: `Which worked example or step in this moment best illustrates **${tertiary}**, and why?`,
      timestamp: momentTime(middle),
    });
  } else {
    questions.push({
      question: `Which worked example or step in the video best illustrates **${tertiary}**, and why?`,
      timestamp: null,
    });
  }

  // 4. Transfer / application question.
  questions.push({
    question: `Where could you apply **${quaternary}** to a new problem, and what would be the first step?`,
    timestamp: null,
  });

  // 5. Synthesis question when metadata yields at least four keyterms.
  if (keyterms.length >= 4) {
    const fifth = term(4, primary);
    questions.push(
      last
        ? {
            question: `Looking back over this session, how do **${tertiary}** and **${fifth}** fit together?`,
            timestamp: momentTime(last),
          }
        : {
            question: `How do **${tertiary}** and **${fifth}** fit together in **${shortTitle}**?`,
            timestamp: null,
          },
    );
  }

  return questions.slice(0, 5);
}

/* -------------------------------------------------------------------------- */
/* Draft builder                                                              */
/* -------------------------------------------------------------------------- */

/** Pure, deterministic draft builder used by MockNoteSynthesizer. Exported for tests. */
export function buildMockNoteDraft(
  input: NoteSynthesizerInput,
  synthesizerProvider: string = MOCK_NOTE_SYNTHESIZER_PROVIDER,
): GeneratedNoteDraft {
  const metadata = input.metadata ?? ({} as NoteSynthesizerInput['metadata']);
  const session = input.session ?? ({} as NoteSynthesizerInput['session']);

  const rawTitle = cleanInline(metadata.title) || cleanInline(session.title) || UNKNOWN_VIDEO_TITLE;
  const draftTitle = truncateAtWord(rawTitle, 160) || UNKNOWN_VIDEO_TITLE;
  const titleForMarkdown = stripInlineMarkdown(draftTitle) || UNKNOWN_VIDEO_TITLE;
  const shortTitle = truncateAtWord(titleForMarkdown, 60) || UNKNOWN_VIDEO_TITLE;
  const channel = cleanLabel(metadata.channel, 80) || cleanLabel(session.channel, 80) || UNKNOWN_CHANNEL_NAME;
  const channelForMarkdown = stripInlineMarkdown(channel) || UNKNOWN_CHANNEL_NAME;

  const keyterms = buildKeyterms(metadata);
  const transcriptCount = Array.isArray(input.transcript) ? input.transcript.length : 0;
  const keptMoments = normalizeKept(input.kept);
  const visionResults = normalizeVisionResults(input.visionResults);
  const skippedCount = nonNegativeInt(input.skippedCount, 0);
  const chunkCount = nonNegativeInt(input.chunkCount, 0);
  const bufferedSeconds = safeTime(input.bufferedSeconds);
  const generatedAt = cleanLabel(input.generatedAt, 40) || 'unknown time';

  const playlistRaw = cleanInline(input.playlist?.title) || cleanInline(metadata.playlistTitle);
  const playlistTitle = stripInlineMarkdown(playlistRaw).slice(0, 80);
  const playlistIndexRaw = metadata.playlistIndex ?? session.playlistIndex;
  const playlistIndex =
    typeof playlistIndexRaw === 'number' && Number.isFinite(playlistIndexRaw) && playlistIndexRaw >= 1
      ? Math.floor(playlistIndexRaw)
      : null;
  const playlistPart = playlistTitle
    ? ` · **Playlist:** ${playlistTitle}${playlistIndex !== null ? ` (video ${playlistIndex})` : ''}`
    : '';

  const adapters = input.adapters ?? ({} as NoteSynthesizerInput['adapters']);
  const adapterLine = [
    `${adapterName(adapters.transcriber)} (transcription)`,
    `${adapterName(adapters.momentFilter)} (moment filter)`,
    `${adapterName(adapters.vision)} (vision)`,
    `${adapterName(adapters.synthesizer ?? synthesizerProvider)} (synthesis)`,
  ].join(' → ');
  const translationNote = cleanLabel(input.translationNote, 300);

  /* ------------------------------ Overview ------------------------------ */
  const overviewSentences: string[] = [];
  overviewSentences.push(`This study note covers **${titleForMarkdown}** from **${channelForMarkdown}**.`);
  if (transcriptCount === 0) {
    overviewSentences.push(
      `No transcript segments were produced for this draft, so there is no buffered speech to organize yet (${pluralize(chunkCount, 'audio chunk')} submitted).`,
    );
  } else {
    overviewSentences.push(
      `The session buffered ${formatDurationWords(bufferedSeconds)} of audio across ${pluralize(chunkCount, 'chunk')} and produced ${pluralize(
        transcriptCount,
        'transcript segment',
      )}: ${keptMoments.length} substantive ${keptMoments.length === 1 ? 'moment was' : 'moments were'} kept and ${skippedCount} filler or low-value ${
        skippedCount === 1 ? 'moment was' : 'moments were'
      } skipped.`,
    );
  }
  if (keyterms.length > 0) {
    overviewSentences.push(
      `Metadata suggests ${pluralize(keyterms.length, 'key topic')}: ${keyterms.slice(0, 6).join(', ')}${keyterms.length > 6 ? ', and more' : ''}.`,
    );
  } else if (visionResults.length > 0) {
    overviewSentences.push(`${pluralize(visionResults.length, 'captured frame')} described by placeholder vision results accompany this draft.`);
  } else {
    overviewSentences.push('The video metadata did not include enough detail to infer key topics.');
  }
  const overview = overviewSentences.slice(0, 3).join(' ');

  /* --------------------------- Key takeaways ---------------------------- */
  const takeawayMoments = sampleEvenly(keptMoments, MAX_TAKEAWAY_BULLETS);
  const takeawayBullets: string[] = [];
  if (takeawayMoments.length === 0) {
    const detail = skippedCount > 0 ? ` (${pluralize(skippedCount, 'moment')} skipped as filler or low value)` : '';
    takeawayBullets.push(`- No substantive speech was retained for this draft${detail}.`);
  } else {
    for (const decision of takeawayMoments) {
      const text = conciseTakeaway(decision.text, TAKEAWAY_MAX_CHARS) || 'Key moment.';
      takeawayBullets.push(`- **[${formatTimestamp(decision.startTime)}]** ${text}`);
    }
  }

  /* ------------------------------ Timeline ------------------------------ */
  const timelineMoments = sampleEvenly(keptMoments, MAX_TIMELINE_ENTRIES);
  const timelineEntries: TimelineEntry[] = [];
  const timelineBlocks: string[] = [];
  const usedHeadings = new Set<string>();

  for (const decision of timelineMoments) {
    const start = decision.startTime;
    const end = Math.max(start, decision.endTime);
    const takeaway = conciseTakeaway(decision.text, TIMELINE_TEXT_MAX_CHARS) || 'Key moment.';
    const vision = findVisionForMoment(visionResults, start, end);
    const frameId = vision ? vision.frameId : null;

    let heading = deriveMomentHeading(decision.text, vision ? `${visionKindLabel(vision.kind)} snapshot` : 'Key moment');
    const headingKey = heading.toLowerCase();
    if (usedHeadings.has(headingKey)) {
      let part = 2;
      while (usedHeadings.has(`${headingKey} (part ${part})`)) part += 1;
      heading = `${heading} (part ${part})`;
    }
    usedHeadings.add(heading.toLowerCase());

    timelineEntries.push({
      startTime: start,
      endTime: end,
      takeaway,
      frameId,
    });

    let block = `### [${formatTimestamp(start)} – ${formatTimestamp(end)}] ${heading}\n${takeaway}`;
    if (vision) {
      block += `\n_Visual captured at ${formatTimestamp(vision.timestamp)} (Mock Vision: ${visionKindLabel(vision.kind)}, confidence ${formatConfidence(
        vision.confidence,
      )})_`;
    }
    timelineBlocks.push(block);
  }
  const timelineLines =
    timelineBlocks.length > 0
      ? timelineBlocks.flatMap((block, index) => (index === 0 ? block.split('\n') : ['', ...block.split('\n')]))
      : ['_No substantive moments were retained, so no timeline was generated._'];

  /* -------------------------- Visual snapshots -------------------------- */
  const snapshotLines: string[] = [];
  if (visionResults.length === 0) {
    snapshotLines.push('_No frames were analyzed for this draft._');
  } else {
    for (const vision of visionResults) {
      const extracted = truncateAtWord(vision.extractedText, 220) || 'No extracted text.';
      const summary = truncateAtWord(vision.summary, 240) || 'No summary provided.';
      snapshotLines.push(
        `- **[${formatTimestamp(vision.timestamp)}] ${visionKindLabel(vision.kind)}** — ${extracted}`,
        `  - ${summary} _(${cleanLabel(vision.provider, 40)} · frame \`${vision.frameId || 'unknown'}\` · confidence ${formatConfidence(
          vision.confidence,
        )})_`,
      );
    }
  }

  /* --------------------------- Review questions ------------------------- */
  const reviewQuestions = buildReviewQuestions(keyterms, shortTitle, keptMoments, visionResults);
  const questionLines = reviewQuestions.map((question, index) => {
    const stamp = question.timestamp !== null ? `**[${formatTimestamp(question.timestamp)}]** ` : '';
    return `${index + 1}. ${stamp}${question.question}`;
  });

  /* ----------------------------- Session stats -------------------------- */
  const statsLines = [
    `- **Audio chunks:** ${chunkCount}`,
    `- **Buffered audio (merged):** ${formatDurationWords(bufferedSeconds)} (${formatTimestamp(bufferedSeconds)})`,
    `- **Transcript segments:** ${transcriptCount}`,
    `- **Kept moments:** ${keptMoments.length}`,
    `- **Skipped moments:** ${skippedCount}`,
    `- **Frames analyzed:** ${visionResults.length}`,
    `- **Draft generated at:** ${generatedAt}`,
  ];

  /* ------------------------------- Compose ------------------------------ */
  const lines: string[] = [
    `# ${titleForMarkdown}`,
    '',
    `> **Channel:** ${channelForMarkdown}${playlistPart} · **Buffered:** ${formatTimestamp(bufferedSeconds)} across ${pluralize(
      chunkCount,
      'chunk',
    )} · **Segments:** ${transcriptCount}`,
    `> **Adapters:** ${adapterLine}`,
    '> **Local draft:** Generated locally by mock adapters. No external AI calls were made.',
  ];
  if (translationNote) {
    lines.push(`> **Translation note:** ${translationNote}`);
  }
  lines.push(
    '',
    '## Overview',
    '',
    overview,
    '',
    '## Key Takeaways',
    '',
    ...takeawayBullets,
    '',
    '## Timeline',
    '',
    ...timelineLines,
    '',
    '## Visual Snapshots',
    '',
    ...snapshotLines,
    '',
    '## Review Questions',
    '',
    ...questionLines,
    '',
    '## Session Stats',
    '',
    ...statsLines,
    '',
  );

  const contentMarkdown = lines.join('\n');
  const rawTranscript = Array.isArray(input.transcript) ? input.transcript : [];
  const concepts = deriveDraftConcepts(input, contentMarkdown, keyterms);
  const quiz = buildMockQuizDraft(reviewQuestions, rawTranscript, keptMoments, visionResults, timelineEntries);

  return {
    title: draftTitle,
    contentMarkdown,
    timelineEntries,
    reviewQuestions,
    concepts,
    quiz,
  };
}

export class MockNoteSynthesizer implements NoteSynthesizerAdapter {
  readonly provider: string = MOCK_NOTE_SYNTHESIZER_PROVIDER;

  async synthesize(input: NoteSynthesizerInput): Promise<GeneratedNoteDraft> {
    await Promise.resolve();
    return buildMockNoteDraft(input, this.provider);
  }
}

export function createMockNoteSynthesizer(): MockNoteSynthesizer {
  return new MockNoteSynthesizer();
}
