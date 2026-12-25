/**
 * Deterministic local "generate more quiz cards" helper.
 *
 * Reads persisted note/transcript material and asks new active-recall
 * questions grounded in that material, then persists them as quiz cards.
 * No network, no chrome.* APIs, no randomness.
 */

import { formatTimestamp } from '../../shared/format';
import { normalizeConcepts } from '../../shared/graph';
import type { QuizCardRecord, QuizQuestionDraft } from '../../shared/types';
import { stripMarkdown } from '../../shared/ui-utils';
import { addQuizCards, getQuizCardsForSession } from '../../storage/repository';
import { loadSessionBundle } from './sessionLoader';
import { clipText, collapseWhitespace, stripFillerPrefix, stripInlineMarkdownLite } from './text';
import type { NoteSection, SessionBundle, TranscriptEntry } from './types';

const ANSWER_MAX_CHARS = 220;

const SECTION_SKIP_TITLES: ReadonlySet<string> = new Set([
  'timeline',
  'visual snapshots',
  'review questions',
  'session stats',
]);

const TOPIC_STOPWORDS: ReadonlySet<string> = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'if', 'then', 'than', 'so', 'because', 'as', 'of', 'to',
  'in', 'on', 'at', 'by', 'for', 'with', 'from', 'into', 'onto', 'about', 'over', 'under',
  'this', 'that', 'these', 'those', 'it', 'its', 'is', 'am', 'are', 'was', 'were', 'be', 'been',
  'being', 'have', 'has', 'had', 'do', 'does', 'did', 'can', 'could', 'should', 'would', 'will',
  'shall', 'may', 'might', 'must', 'we', 'you', 'they', 'he', 'she', 'i', 'me', 'my', 'our',
  'your', 'their', 'them', 'us', 'his', 'her', 'not', 'no', 'yes', 'all', 'any', 'some', 'more',
  'most', 'much', 'many', 'few', 'several', 'each', 'every', 'both', 'other', 'another', 'such',
  'same', 'own', 'only', 'just', 'also', 'too', 'very', 'really', 'actually', 'basically',
  'simply', 'okay', 'ok', 'well', 'like', 'get', 'gets', 'got', 'give', 'gives', 'tell', 'say',
  'says', 'said', 'explain', 'explains', 'describe', 'describes', 'discuss', 'discusses',
  'mention', 'mentions', 'cover', 'covers', 'talk', 'talks', 'mean', 'means', 'use', 'uses',
  'used', 'using', 'work', 'works', 'working', 'make', 'makes', 'made', 'take', 'takes', 'took',
  'go', 'goes', 'going', 'went', 'come', 'comes', 'came', 'look', 'looks', 'see', 'sees', 'saw',
  'know', 'knows', 'think', 'thinks', 'want', 'wants', 'need', 'needs', 'keep', 'keeps', 'let',
  'lets', 'start', 'starts', 'started', 'stop', 'stops', 'first', 'second', 'third', 'next',
  'last', 'final', 'new', 'old', 'good', 'great', 'best', 'better', 'one', 'two', 'three',
  'here', 'there', 'when', 'where', 'why', 'how', 'what', 'which', 'who', 'whom', 'whose',
  'segment', 'segments', 'chunk', 'chunks', 'substantive', 'skeleton', 'frame', 'frames',
  'screen', 'slide', 'slides', 'diagram', 'formula', 'code', 'panel', 'mock', 'vision',
  'transcript', 'video', 'moment', 'moments', 'reaches', 'clicks', 'connects', 'point', 'points',
  'idea', 'ideas', 'topic', 'topics', 'thing', 'things', 'example', 'examples', 'worked',
  'rule', 'rules', 'step', 'steps', 'number', 'number', 'um', 'uh', 'erm', 'ah', 'basically',
  'anyway', 'you', 'your', 'that', 'then', 'than', 'with', 'without', 'within', 'during',
]);

function questionKey(question: unknown): string {
  if (typeof question !== 'string') return '';
  return collapseWhitespace(stripInlineMarkdownLite(question))
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .toLowerCase()
    .trim();
}

/** Plain 1–2 sentence excerpt from markdown or prose. */
function plainExcerpt(text: unknown, maxChars = ANSWER_MAX_CHARS): string {
  if (typeof text !== 'string') return '';
  let plain = collapseWhitespace(stripMarkdown(text));
  plain = collapseWhitespace(stripFillerPrefix(stripInlineMarkdownLite(plain)));
  if (!plain) return '';
  const sentences = plain.match(/[^.!?]+[.!?]+|[^.!?]+$/g) ?? [plain];
  let out = '';
  for (const raw of sentences) {
    const sentence = raw.trim();
    if (!sentence) continue;
    const candidate = out ? `${out} ${sentence}` : sentence;
    if (out && candidate.length > maxChars) break;
    out = candidate;
    if (out.length >= 140) break;
  }
  return clipText(out || plain, maxChars);
}

function finiteNonNegative(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function topicFromSegment(text: string): string {
  const cleaned = collapseWhitespace(stripFillerPrefix(stripInlineMarkdownLite(text ?? '')));
  if (!cleaned) return '';
  const words = cleaned.match(/[A-Za-z][A-Za-z0-9'-]{2,}/g) ?? [];
  const picked: string[] = [];
  const seen = new Set<string>();
  for (const raw of words) {
    const lower = raw.toLowerCase().replace(/^['-]+|['-]+$/g, '');
    if (lower.length < 3 || seen.has(lower)) continue;
    if (TOPIC_STOPWORDS.has(lower)) continue;
    seen.add(lower);
    picked.push(lower);
    if (picked.length >= 3) break;
  }
  return picked.join(' ');
}

function findConceptAnswer(concept: string, bundle: SessionBundle): string {
  const needle = concept.toLowerCase();
  const mentions = (text: unknown): boolean =>
    typeof text === 'string' && text.toLowerCase().includes(needle);

  for (const section of bundle.sections ?? []) {
    if (section && mentions(section.title)) {
      const answer = plainExcerpt(section.markdown);
      if (answer) return answer;
    }
  }
  for (const entry of bundle.note?.timelineEntries ?? []) {
    if (entry && mentions(entry.takeaway)) {
      const answer = plainExcerpt(entry.takeaway);
      if (answer) return answer;
    }
  }
  for (const entry of bundle.transcript ?? []) {
    if (entry && entry.kept && mentions(entry.text)) {
      const answer = plainExcerpt(entry.text);
      if (answer) return answer;
    }
  }
  for (const slide of bundle.slides ?? []) {
    if (!slide?.vision) continue;
    const source = mentions(slide.vision.summary)
      ? slide.vision.summary
      : mentions(slide.vision.extractedText)
        ? slide.vision.extractedText
        : '';
    const answer = plainExcerpt(source);
    if (answer) return answer;
  }
  if (mentions(bundle.session.description)) {
    const answer = plainExcerpt(bundle.session.description);
    if (answer) return answer;
  }
  return `“${concept}” is a key concept in "${bundle.session.title}".`;
}

function collectSectionCandidates(
  sections: readonly NoteSection[],
  known: ReadonlySet<string>,
  drafts: QuizQuestionDraft[],
  add: (question: string, answer: string, timestampSec: number | null) => void,
  limit: number,
): void {
  for (const section of sections) {
    if (drafts.length >= limit) return;
    if (!section || typeof section.title !== 'string') continue;
    const title = collapseWhitespace(stripInlineMarkdownLite(section.title));
    if (!title) continue;
    if (SECTION_SKIP_TITLES.has(title.toLowerCase())) continue;
    if (known.has(questionKey(title))) continue;
    const answer = plainExcerpt(section.markdown);
    if (!answer) continue;
    add(`Explain the key idea behind “${title}”.`, answer, null);
  }
}

function collectTimelineCandidates(
  bundle: SessionBundle,
  drafts: QuizQuestionDraft[],
  add: (question: string, answer: string, timestampSec: number | null) => void,
  limit: number,
): void {
  for (const entry of bundle.note?.timelineEntries ?? []) {
    if (drafts.length >= limit) return;
    if (!entry) continue;
    const answer = plainExcerpt(entry.takeaway);
    if (!answer) continue;
    const start = finiteNonNegative(entry.startTime) ?? 0;
    add(`What is the key takeaway at ${formatTimestamp(start)}?`, answer, start);
  }
}

function collectTranscriptCandidates(
  transcript: readonly TranscriptEntry[],
  drafts: QuizQuestionDraft[],
  add: (question: string, answer: string, timestampSec: number | null) => void,
  limit: number,
): void {
  for (const entry of transcript) {
    if (drafts.length >= limit) return;
    if (!entry || !entry.kept) continue;
    const answer = plainExcerpt(entry.text);
    if (!answer) continue;
    const start = finiteNonNegative(entry.startTime) ?? 0;
    const stamp = formatTimestamp(start);
    const topic = topicFromSegment(entry.text);
    const question = topic
      ? `What did the speaker say at ${stamp} about ${topic}?`
      : `What did the speaker say at ${stamp}?`;
    add(question, answer, start);
  }
}

function collectConceptCandidates(
  bundle: SessionBundle,
  drafts: QuizQuestionDraft[],
  add: (question: string, answer: string, timestampSec: number | null) => void,
  limit: number,
): void {
  const concepts = normalizeConcepts(bundle.session.concepts);
  for (const concept of concepts) {
    if (drafts.length >= limit) return;
    const answer = findConceptAnswer(concept, bundle);
    if (!answer) continue;
    add(`How does ${concept} connect to the main topic?`, answer, null);
  }
}

/**
 * Generates up to `count` new, deterministic active-recall questions for a
 * session from its note sections, timeline, kept transcript and concepts, and
 * persists them as `'new'` quiz cards. Returns only the newly added cards.
 */
export async function generateMoreQuiz(sessionId: string, count = 5): Promise<QuizCardRecord[]> {
  if (typeof sessionId !== 'string' || sessionId.trim() === '') return [];
  const limit =
    typeof count === 'number' && Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 5;
  if (limit === 0) return [];

  const [bundle, storedCards] = await Promise.all([
    loadSessionBundle(sessionId),
    getQuizCardsForSession(sessionId),
  ]);
  if (!bundle) return [];

  const known = new Set<string>();
  for (const card of [...storedCards, ...bundle.quiz]) {
    const key = questionKey(card.question);
    if (key) known.add(key);
  }

  const drafts: QuizQuestionDraft[] = [];
  const add = (question: string, answer: string, timestampSec: number | null): void => {
    if (drafts.length >= limit) return;
    const key = questionKey(question);
    if (!key || known.has(key)) return;
    const cleanAnswer = collapseWhitespace(answer);
    if (!cleanAnswer) return;
    known.add(key);
    drafts.push({
      question,
      answer: clipText(cleanAnswer, ANSWER_MAX_CHARS),
      timestampSec,
    });
  };

  collectSectionCandidates(bundle.sections ?? [], known, drafts, add, limit);
  collectTimelineCandidates(bundle, drafts, add, limit);
  collectTranscriptCandidates(bundle.transcript ?? [], drafts, add, limit);
  collectConceptCandidates(bundle, drafts, add, limit);

  if (drafts.length === 0) return [];
  return addQuizCards(sessionId, drafts);
}
