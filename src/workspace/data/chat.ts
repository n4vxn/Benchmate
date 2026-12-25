/**
 * Deterministic local "chat with your notes" stub for the workspace.
 *
 * There is no model, no network call and no randomness here: answers are
 * assembled from the real kept transcript entries, timeline takeaways and note
 * sections already present in each `SessionBundle`, with timestamp citations.
 */

import { buildKeyterms, sampleEvenly } from '../../adapters';
import { formatTimestamp } from '../../shared/format';
import type { TimelineEntry, VideoMetadata } from '../../shared/types';
import { stripMarkdown } from '../../shared/ui-utils';
import { parseYouTubeUrl } from '../../shared/youtube-url';
import { flattenLibrary, loadSessionBundle, loadVisibleLibrary } from './sessionLoader';
import { clipText, collapseWhitespace, stripFillerPrefix, stripInlineMarkdownLite } from './text';
import type { ChatCitation, NoteSection, SessionBundle, TranscriptEntry } from './types';

export interface ChatAnswer {
  text: string;
  citations: ChatCitation[];
}

const MAX_ANSWER_CHARS = 700;

/* -------------------------------------------------------------------------- */
/* Tokenisation + scoring                                                     */
/* -------------------------------------------------------------------------- */

/** Question words, glue words and generic study-app words that carry no topic. */
const STOPWORDS = new Set<string>([
  'a', 'an', 'the', 'and', 'or', 'but', 'if', 'then', 'than', 'so', 'because', 'as', 'of', 'to', 'in',
  'on', 'at', 'by', 'for', 'with', 'from', 'into', 'onto', 'about', 'over', 'under', 'between', 'through',
  'during', 'before', 'after', 'above', 'below', 'up', 'down', 'out', 'off', 'again', 'further', 'once',
  'here', 'there', 'when', 'where', 'why', 'how', 'what', 'which', 'who', 'whom', 'whose', 'this', 'that',
  'these', 'those', 'it', 'its', 'is', 'am', 'are', 'was', 'were', 'be', 'been', 'being', 'have', 'has',
  'had', 'having', 'do', 'does', 'did', 'doing', 'done', 'can', 'could', 'should', 'would', 'will',
  'shall', 'may', 'might', 'must', 'i', 'me', 'my', 'mine', 'we', 'us', 'our', 'ours', 'you', 'your',
  'yours', 'he', 'him', 'his', 'she', 'her', 'hers', 'they', 'them', 'their', 'theirs', 'not', 'no', 'yes',
  'all', 'any', 'some', 'more', 'most', 'much', 'many', 'few', 'several', 'each', 'every', 'both',
  'either', 'neither', 'other', 'another', 'such', 'same', 'own', 'only', 'just', 'also', 'too', 'very',
  'really', 'actually', 'basically', 'simply', 'please', 'thanks', 'thank', 'okay', 'ok', 'well', 'like',
  'get', 'got', 'give', 'gives', 'giving', 'tell', 'say', 'says', 'said', 'explain', 'explains',
  'explained', 'explaining', 'describe', 'describes', 'described', 'discuss', 'discusses', 'discussed',
  'mention', 'mentions', 'mentioned', 'cover', 'covers', 'covered', 'talk', 'talks', 'talked',
  'talking', 'mean', 'means', 'meant', 'meaning', 'according', 'help', 'show', 'shows', 'find', 'know',
  'think', 'want', 'need', 'needs', 'let', 'lets', 'make', 'makes', 'made', 'use', 'uses', 'used',
  'using', 'work', 'works', 'working', 'point', 'points', 'idea', 'ideas', 'thing', 'things', 'stuff',
  'video', 'videos', 'session', 'sessions', 'lecture', 'lectures', 'part', 'chapter', 'chapters',
  'section', 'sections', 'note', 'notes', 'transcript', 'timestamp', 'timestamps', 'time', 'times',
  'moment', 'moments', 'minute', 'minutes', 'second', 'seconds', 'watch', 'watched', 'watching', 'learn',
  'learning', 'understand', 'understanding', 'topic', 'topics', 'concept', 'concepts', 'key', 'main',
  'big', 'take', 'takes', 'term', 'terms', 'differ', 'difference', 'differences', 'different', 'versus',
  'vs', 'compare', 'comparison', 'summary', 'summarize', 'summarise', 'summarized', 'overview',
  'takeaway', 'takeaways', 'recap', 'tldr', 'gist', 'go', 'goes', 'going', 'went', 'happen', 'happens',
  'happened', 'way', 'ways', 'important', 'importance', 'quick', 'quickly', 'brief', 'briefly', 'short',
  'shortly', 'list', 'name', 'names', 'called', 'call', 'one', 'ones', 'two', 'three', 'first', 'second',
  'third', 'next', 'last', 'final', 'new', 'old', 'good', 'great', 'best', 'better', 's', 't', 'd', 'll',
  've', 're', 'm',
]);

/** Extra words that show up in the mock transcript boilerplate but say nothing about a topic. */
const GENERIC_WORDS = new Set<string>([
  'segment', 'segments', 'chunk', 'chunks', 'substantive', 'title', 'channel', 'walkthrough', 'skeleton',
  'frame', 'frames', 'screen', 'look', 'notice', 'slide', 'slides', 'diagram', 'diagrams', 'code',
  'formula', 'formulas', 'chart', 'charts', 'table', 'tables', 'example', 'examples', 'worked', 'rule',
  'thumb', 'step', 'steps', 'mock', 'generated', 'draft', 'local', 'audio', 'buffered', 'kept', 'skipped',
  'transcript', 'highlights', 'here', 'reaches', 'reached', 'clicks', 'click', 'unpack', 'connects',
  'connect', 'reliable', 'mistake', 'common', 'rushing', 'setup', 'slow', 'check', 'pause', 'pausing',
  'worth', 'coming', 'comes', 'back', 'later', 'sections', 'tool', 'tools', 'reach', 'whenever', 'shows',
  'up', 'problem', 'problems', 'apply', 'given', 'write', 'written', 'full', 'connects', 'links', 'link',
  'pattern', 'matters', 'thing', 'works', 'inputs', 'constrained', 'applied', 'definition', 'start',
  'trace', 'changes', 'change', 'ground', 'step', 'clicks', 'finally', 'mark', 'ready', 'combined',
  'natural', 'naturally', 'follows', 'reversible', 'stays', 'idea', 'practical', 'question', 'break',
  'breaks', 'relies', 'reading', 'watching',
]);

const SUMMARY_PATTERNS: readonly RegExp[] = [
  /\bsummar(?:y|ize|ise|ized|ised|izing|ising)\b/i,
  /\boverview\b/i,
  /\btakeaways?\b/i,
  /\brecap\b/i,
  /\btl;?\s?dr\b/i,
  /\bbig picture\b/i,
  /\bin a nutshell\b/i,
  /\b(?:key|main)\s+(?:points?|ideas?|takeaways?|moments?|lessons?)\b/i,
  /\bwhat(?:'s|’s|\s+is|\s+are|\s+was)\s+(?:this|it|that|the\s+(?:video|session|lecture|talk|playlist|library|course|note))\b[^.?!]{0,20}\babout\b/i,
  /\bwhat\s+(?:does|did)\s+(?:this|the)\s+(?:video|session|lecture|talk|playlist|library)\s+(?:cover|discuss|explain)\b/i,
  /\bwhat\s+did\s+i\s+(?:just\s+)?watch\b/i,
  /\bwhat\s+is\s+this\b[?.!]*$/i,
];

function isSummaryRequest(question: string): boolean {
  const text = collapseWhitespace(question);
  if (!text) return false;
  return SUMMARY_PATTERNS.some((pattern) => pattern.test(text));
}

/** Light, deterministic suffix folding so "schemas"/"schema" and "caching"/"cache" meet. */
function stemWord(word: string): string {
  if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (word.length > 5 && word.endsWith('ing')) return word.slice(0, -3);
  if (word.length > 4 && word.endsWith('ed')) return word.slice(0, -2);
  if (word.length > 4 && /(?:s|x|z|ch|sh)es$/.test(word)) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith('s') && !/(?:ss|us|is)$/.test(word)) return word.slice(0, -1);
  return word;
}

function termList(text: string): string[] {
  const raw = (text ?? '').toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const out: string[] = [];
  for (const token of raw) {
    if (token.length < 2) continue;
    if (/^\d+$/.test(token)) continue;
    out.push(stemWord(token));
  }
  return out;
}

/** Topic tokens from a user question: lowercased, stemmed, deduped, stopwords removed. */
function queryTokens(question: string): string[] {
  const raw = (question ?? '').toLowerCase().replace(/['’]s\b/g, '').match(/[a-z0-9]+/g) ?? [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const token of raw) {
    if (token.length < 2 || /^\d+$/.test(token)) continue;
    if (STOPWORDS.has(token)) continue;
    const stemmed = stemWord(token);
    if (stemmed.length < 2 || STOPWORDS.has(stemmed)) continue;
    if (seen.has(stemmed)) continue;
    seen.add(stemmed);
    out.push(stemmed);
  }
  return out;
}

function termsMatch(a: string, b: string): boolean {
  if (a === b) return true;
  // Cheap prefix matching for derived forms ("cache"/"caching" -> "cach", "agent"/"agentic").
  return Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a));
}

interface TermScore {
  score: number;
  matchedCount: number;
}

/** Term-overlap score of `text` against the question's topic tokens. */
function scoreTokens(text: string, tokens: readonly string[]): TermScore {
  if (tokens.length === 0) return { score: 0, matchedCount: 0 };
  const terms = termList(text);
  if (terms.length === 0) return { score: 0, matchedCount: 0 };

  const counts = new Map<string, number>();
  for (const term of terms) counts.set(term, (counts.get(term) ?? 0) + 1);

  let score = 0;
  let matchedCount = 0;
  for (const token of tokens) {
    let hits = 0;
    for (const term of counts.keys()) {
      if (termsMatch(term, token)) hits += counts.get(term) ?? 0;
    }
    if (hits > 0) {
      matchedCount += 1;
      score += 1 + 0.2 * Math.min(2, hits - 1) + (token.length >= 7 ? 0.25 : 0);
    }
  }
  if (matchedCount === 0) return { score: 0, matchedCount: 0 };
  const coverage = matchedCount / tokens.length;
  return { score: score * (0.6 + 0.4 * coverage), matchedCount };
}

/* -------------------------------------------------------------------------- */
/* Text helpers                                                               */
/* -------------------------------------------------------------------------- */

function topicLabelFor(question: string): string {
  const cleaned = stripInlineMarkdownLite(question ?? '').replace(/^["'“”]+|["'“”]+$/g, '').trim();
  const withoutPunctuation = cleaned.replace(/[?!.]+$/g, '').trim();
  return clipText(withoutPunctuation || cleaned, 70) || 'that topic';
}

/** One plain-text sentence from a transcript entry or takeaway. */
function sentenceText(text: string, maxChars = 140): string {
  let clean = stripInlineMarkdownLite(text ?? '');
  clean = stripFillerPrefix(clean);
  clean = collapseWhitespace(clean);
  if (!clean) return '';
  const first = /^(.+?[.!?])(?:\s|$)/.exec(clean);
  if (first && first[1].length >= 50 && first[1].length <= maxChars) return first[1].trim();
  return clipText(clean, maxChars);
}

function sectionExcerpt(section: NoteSection, maxChars: number): string {
  const plain = collapseWhitespace(stripMarkdown(section.markdown ?? ''));
  if (!plain) return '';
  const first = /^(.+?[.!?])(?:\s|$)/.exec(plain);
  const candidate = first && first[1].length >= 40 && first[1].length <= maxChars ? first[1] : plain;
  return clipText(candidate, maxChars);
}

function listTimes(times: readonly string[]): string {
  if (times.length === 0) return '';
  if (times.length === 1) return times[0];
  if (times.length === 2) return `${times[0]} and ${times[1]}`;
  return `${times.slice(0, -1).join(', ')} and ${times[times.length - 1]}`;
}

/* -------------------------------------------------------------------------- */
/* Citations                                                                  */
/* -------------------------------------------------------------------------- */

function buildCitations(
  sessionId: string,
  sessionTitle: string,
  times: ReadonlyArray<number | null>,
  max = 3,
): ChatCitation[] {
  const citations: ChatCitation[] = [];
  const seen = new Set<string>();
  for (const raw of times) {
    const time = typeof raw === 'number' && Number.isFinite(raw) ? Math.max(0, raw) : null;
    const startTime = time === null ? null : Math.round(time * 100) / 100;
    const key = startTime === null ? 'none' : String(Math.floor(startTime));
    if (seen.has(key)) continue;
    seen.add(key);
    citations.push({
      sessionId,
      sessionTitle,
      startTime,
      label: formatTimestamp(startTime ?? 0),
    });
    if (citations.length >= max) break;
  }
  return citations;
}

/* -------------------------------------------------------------------------- */
/* Scoring a bundle's content                                                 */
/* -------------------------------------------------------------------------- */

interface TranscriptHit {
  entry: TranscriptEntry;
  score: number;
}

interface TimelineHit {
  entry: TimelineEntry;
  score: number;
}

interface SectionHit {
  section: NoteSection;
  score: number;
}

interface BundleScore {
  transcriptHits: TranscriptHit[];
  timelineHits: TimelineHit[];
  sectionHits: SectionHit[];
  total: number;
}

const GENERIC_SECTION_TITLES = new Set(['timeline', 'session stats', 'review questions']);
const EXCERPT_SKIP_TITLES = new Set(['timeline', 'session stats', 'review questions', 'visual snapshots']);

function scoreBundleContent(bundle: SessionBundle, tokens: readonly string[]): BundleScore {
  const transcriptHits: TranscriptHit[] = [];
  for (const entry of bundle.transcript ?? []) {
    if (!entry || !entry.kept) continue;
    const match = scoreTokens(entry.text ?? '', tokens);
    if (match.score <= 0) continue;
    const importance = Number.isFinite(entry.importance) ? entry.importance : 0;
    transcriptHits.push({ entry, score: match.score + importance * 0.15 });
  }
  transcriptHits.sort(
    (a, b) =>
      b.score - a.score ||
      a.entry.startTime - b.entry.startTime ||
      String(a.entry.id).localeCompare(String(b.entry.id)),
  );

  const timelineHits: TimelineHit[] = [];
  for (const entry of bundle.note?.timelineEntries ?? []) {
    if (!entry) continue;
    const match = scoreTokens(entry.takeaway ?? '', tokens);
    if (match.score <= 0) continue;
    timelineHits.push({ entry, score: match.score });
  }
  timelineHits.sort((a, b) => b.score - a.score || a.entry.startTime - b.entry.startTime);

  const sectionHits: SectionHit[] = [];
  for (const section of bundle.sections ?? []) {
    if (!section) continue;
    const title = (section.title ?? '').trim();
    if (GENERIC_SECTION_TITLES.has(title.toLowerCase())) continue;
    const titleMatch = scoreTokens(title, tokens);
    const bodyMatch = scoreTokens(stripMarkdown(section.markdown ?? ''), tokens);
    const score = titleMatch.score * 1.5 + bodyMatch.score;
    if (score <= 0) continue;
    sectionHits.push({ section, score });
  }
  sectionHits.sort((a, b) => b.score - a.score || String(a.section.id).localeCompare(String(b.section.id)));

  const total =
    transcriptHits.slice(0, 3).reduce((sum, hit) => sum + hit.score, 0) +
    timelineHits.slice(0, 3).reduce((sum, hit) => sum + hit.score, 0) * 0.6 +
    sectionHits.slice(0, 1).reduce((sum, hit) => sum + hit.score, 0) * 0.25;

  return { transcriptHits, timelineHits, sectionHits, total };
}

interface KeywordResult {
  text: string;
  citations: ChatCitation[];
  matched: boolean;
  score: number;
}

/** Builds an answer for one bundle from its best matching transcript/timeline/section content. */
function keywordAnswerForBundle(bundle: SessionBundle, tokens: readonly string[], topicLabel: string): KeywordResult {
  const { transcriptHits, timelineHits, sectionHits, total } = scoreBundleContent(bundle, tokens);
  if (total <= 0) return { text: '', citations: [], matched: false, score: 0 };

  const lines: Array<{ startTime: number; text: string }> = [];
  for (const hit of transcriptHits.slice(0, 3)) {
    const text = sentenceText(hit.entry.text, lines.length === 0 ? 160 : 120);
    const startTime = Number.isFinite(hit.entry.startTime) ? Math.max(0, hit.entry.startTime) : 0;
    if (!text) continue;
    lines.push({ startTime, text });
  }
  for (const hit of timelineHits) {
    if (lines.length >= 3) break;
    const start = Number.isFinite(hit.entry.startTime) ? Math.max(0, hit.entry.startTime) : 0;
    if (lines.some((line) => Math.abs(line.startTime - start) < 1.5)) continue;
    const text = sentenceText(hit.entry.takeaway ?? '', 130);
    if (!text) continue;
    lines.push({ startTime: start, text });
  }
  lines.sort((a, b) => a.startTime - b.startTime);

  const topSection = sectionHits[0]?.section;
  // Visual Snapshots / Review Questions are placeholder-heavy; keep them for
  // scoring and fallback answers, but prefer an explanatory section for excerpts.
  const excerptSection =
    sectionHits.find((hit) => !EXCERPT_SKIP_TITLES.has((hit.section.title ?? '').trim().toLowerCase()))?.section ??
    null;
  const citations = buildCitations(
    bundle.session.id,
    bundle.session.title,
    lines.map((line) => line.startTime),
    3,
  );

  const parts: string[] = [];
  if (lines.length > 0) {
    const labels = Array.from(new Set(lines.slice(0, 3).map((line) => formatTimestamp(line.startTime))));
    parts.push(`On "${topicLabel}", "${bundle.session.title}" covers it at ${listTimes(labels)}.`);
    if (excerptSection) {
      const excerpt = sectionExcerpt(excerptSection, 110);
      if (excerpt) parts.push(`From the "${excerptSection.title}" section: ${excerpt}`);
    }
    parts.push(lines.slice(0, 3).map((line) => `• [${formatTimestamp(line.startTime)}] ${line.text}`).join(' '));
  } else if (topSection) {
    const excerpt = sectionExcerpt(topSection, 420);
    parts.push(`From the "${topSection.title}" section of "${bundle.session.title}": ${excerpt || topicLabel}`);
  }

  const text = clipText(parts.join(' '), MAX_ANSWER_CHARS);
  return {
    text: text || `The notes for "${bundle.session.title}" mention ${topicLabel}.`,
    citations,
    matched: true,
    score: total,
  };
}

/* -------------------------------------------------------------------------- */
/* Keyterms for fallbacks                                                     */
/* -------------------------------------------------------------------------- */

function metadataFromBundle(bundle: SessionBundle): VideoMetadata {
  const { session, playlist } = bundle;
  const canonical = `https://www.youtube.com/watch?v=${session.videoId}`;
  const parsed = parseYouTubeUrl(session.url).source;
  return {
    videoId: session.videoId,
    title: session.title,
    channel: session.channel,
    url: canonical,
    duration: session.duration,
    playlistId: session.playlistId,
    playlistTitle: playlist?.title ?? null,
    playlistIndex: session.playlistIndex,
    description: session.description,
    chapters: Array.isArray(session.chapters) ? session.chapters : [],
    source: parsed !== 'unknown' ? parsed : 'watch',
  };
}

/** 3-4 topics a user could ask about, derived from metadata and kept speech. */
function bundleKeyterms(bundle: SessionBundle, max = 4): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string): void => {
    const term = collapseWhitespace(raw ?? '');
    if (!term) return;
    const key = term.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(term);
  };

  let fromMetadata: string[] = [];
  try {
    fromMetadata = buildKeyterms(metadataFromBundle(bundle));
  } catch {
    fromMetadata = [];
  }
  for (const term of fromMetadata) {
    add(term);
    if (out.length >= max) break;
  }

  if (out.length < 3) {
    const counts = new Map<string, { count: number; display: string }>();
    for (const entry of bundle.transcript ?? []) {
      if (!entry || !entry.kept) continue;
      const words = (entry.text ?? '').match(/[A-Za-z][A-Za-z-]{3,}/g) ?? [];
      for (const rawWord of words) {
        const lower = rawWord.toLowerCase();
        if (STOPWORDS.has(lower) || GENERIC_WORDS.has(lower)) continue;
        const key = stemWord(lower);
        const existing = counts.get(key);
        if (existing) existing.count += 1;
        else counts.set(key, { count: 1, display: rawWord.replace(/^-+|-+$/g, '') });
      }
    }
    const ranked = Array.from(counts.values())
      .filter((entry) => entry.display.length >= 3)
      .sort((a, b) => b.count - a.count || a.display.localeCompare(b.display));
    for (const entry of ranked) {
      add(entry.display);
      if (out.length >= max) break;
    }
  }

  return out.slice(0, max);
}

/* -------------------------------------------------------------------------- */
/* Session chat                                                               */
/* -------------------------------------------------------------------------- */

function buildBundleSummary(bundle: SessionBundle): string {
  const sections = bundle.sections ?? [];
  const overviewSection = sections.find((section) => (section.title ?? '').trim().toLowerCase() === 'overview');
  let overview = overviewSection ? clipText(stripMarkdown(overviewSection.markdown ?? ''), 220) : '';
  const bullets = (bundle.keyTakeaways ?? [])
    .map((takeaway) => collapseWhitespace(stripInlineMarkdownLite(takeaway)))
    .filter(Boolean)
    .slice(0, 3);

  if (bullets.length === 0) {
    const plainSummary = collapseWhitespace(stripMarkdown(bundle.summaryMarkdown ?? ''));
    if (plainSummary) {
      overview = overview || clipText(plainSummary, 320);
    } else {
      const keptLines = (bundle.transcript ?? [])
        .filter((entry) => entry && entry.kept)
        .slice(0, 3)
        .map((entry) => `• [${formatTimestamp(entry.startTime)}] ${sentenceText(entry.text, 130)}`)
        .filter((line) => line.trim().length > 8);
      if (keptLines.length > 0) {
        return clipText(
          `No saved note exists for "${bundle.session.title}" yet, but the kept transcript covers: ${keptLines.join(' ')}`,
          MAX_ANSWER_CHARS,
        );
      }
    }
  }

  if (!overview && bullets.length === 0) return '';
  const parts = [`"${bundle.session.title}" in brief:`];
  if (overview) parts.push(overview);
  if (bullets.length > 0) parts.push(`Key points: ${bullets.map((bullet) => `• ${bullet}`).join(' ')}`);
  return clipText(parts.join(' '), MAX_ANSWER_CHARS);
}

function bundleSummaryCitations(bundle: SessionBundle): ChatCitation[] {
  const timeline = bundle.note?.timelineEntries ?? [];
  const times: number[] = [];
  if (timeline.length > 0) {
    for (const entry of sampleEvenly(timeline, 3)) {
      if (entry && Number.isFinite(entry.startTime)) times.push(entry.startTime);
    }
  } else {
    for (const entry of (bundle.transcript ?? []).filter((item) => item && item.kept).slice(0, 3)) {
      if (Number.isFinite(entry.startTime)) times.push(entry.startTime);
    }
  }
  return buildCitations(bundle.session.id, bundle.session.title, times, 3);
}

/**
 * Answers a question against one session using only local, deterministic
 * retrieval over its kept transcript, timeline and note sections.
 */
export function answerSessionQuestion(bundle: SessionBundle, question: string): ChatAnswer {
  if (!bundle || !bundle.session || typeof bundle.session.id !== 'string' || bundle.session.id.length === 0) {
    return { text: 'This session has not loaded yet, so there is nothing to answer from.', citations: [] };
  }

  const rawQuestion = collapseWhitespace(question ?? '');

  if (isSummaryRequest(rawQuestion)) {
    const summary = buildBundleSummary(bundle);
    if (summary) {
      return { text: clipText(summary, MAX_ANSWER_CHARS), citations: bundleSummaryCitations(bundle) };
    }
    return {
      text: clipText(
        `"${bundle.session.title}" does not have a saved note or any kept transcript yet, so there is nothing to summarize. Let the video play for a few seconds and generate a note first.`,
        MAX_ANSWER_CHARS,
      ),
      citations: [],
    };
  }

  const tokens = queryTokens(rawQuestion);
  const topicLabel = topicLabelFor(rawQuestion);

  if (tokens.length > 0) {
    const result = keywordAnswerForBundle(bundle, tokens, topicLabel);
    if (result.matched && result.text) return { text: result.text, citations: result.citations };
  }

  const keyterms = bundleKeyterms(bundle, 4);
  if (rawQuestion === '') {
    const examples = keyterms.length > 0 ? ` Try asking about ${keyterms.join(', ')}.` : '';
    return {
      text: clipText(`Ask a question about "${bundle.session.title}".${examples}`, MAX_ANSWER_CHARS),
      citations: [],
    };
  }

  const suggestions = keyterms.length > 0 ? ` Try asking about one of these topics: ${keyterms.join(', ')}.` : '';
  return {
    text: clipText(
      `I couldn't find anything about "${topicLabel}" in this session's transcript or notes yet.${suggestions}`,
      MAX_ANSWER_CHARS,
    ),
    citations: [],
  };
}

/* -------------------------------------------------------------------------- */
/* Library chat                                                               */
/* -------------------------------------------------------------------------- */

function sessionTimeValue(value: unknown): number {
  if (typeof value !== 'string') return 0;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function librarySummaryAnswer(bundlesNewestFirst: readonly SessionBundle[]): ChatAnswer {
  const lines: string[] = [];
  for (const bundle of bundlesNewestFirst.slice(0, 3)) {
    const takeaways = (bundle.keyTakeaways ?? [])
      .map((takeaway) => collapseWhitespace(stripInlineMarkdownLite(takeaway)))
      .filter(Boolean);
    let gist = takeaways[0] ?? '';
    if (!gist) {
      const overview = (bundle.sections ?? []).find(
        (section) => (section.title ?? '').trim().toLowerCase() === 'overview',
      );
      gist = overview ? clipText(stripMarkdown(overview.markdown ?? ''), 120) : '';
    }
    if (!gist) {
      const kept = (bundle.transcript ?? []).filter((entry) => entry && entry.kept);
      gist = kept.length > 0
        ? sentenceText(kept[0].text, 120)
        : `no saved takeaways yet (${bundle.chunkCount} buffered chunks)`;
    }
    lines.push(`• "${bundle.session.title}" (${bundle.session.channel}) — ${clipText(gist, 130)}`);
  }

  const count = bundlesNewestFirst.length;
  const more = count > 3 ? ` Plus ${count - 3} more in your library.` : '';
  const text = clipText(
    `Across your library, here is a quick tour of ${count} ${count === 1 ? 'session' : 'sessions'}: ${lines.join(' ')}${more}`,
    MAX_ANSWER_CHARS,
  );

  const citations: ChatCitation[] = [];
  for (const bundle of bundlesNewestFirst.slice(0, 3)) {
    const first = (bundle.note?.timelineEntries ?? [])[0];
    const start = first && Number.isFinite(first.startTime) ? Math.max(0, first.startTime) : null;
    citations.push({
      sessionId: bundle.session.id,
      sessionTitle: bundle.session.title,
      startTime: start,
      label: formatTimestamp(start ?? 0),
    });
  }
  return { text, citations: citations.slice(0, 3) };
}

/**
 * Answers a question across every session with content in the library. Picks
 * the best matching session (and mentions runners-up), or summarizes the whole
 * library for overview-style questions. Never touches the network.
 */
export async function answerLibraryQuestion(question: string): Promise<ChatAnswer> {
  const rawQuestion = collapseWhitespace(question ?? '');

  let entries: ReturnType<typeof flattenLibrary>;
  try {
    entries = flattenLibrary(await loadVisibleLibrary());
  } catch {
    return {
      text: 'Your library is empty right now (or its storage could not be read). Nothing has been indexed yet.',
      citations: [],
    };
  }

  if (entries.length === 0) {
    return {
      text: 'Your library is empty. Watch a YouTube or web lecture with Benchmate — or load the demo library — and then ask me about your sessions.',
      citations: [],
    };
  }

  const loadable = entries.filter((entry) => entry.item.noteCount > 0 || entry.item.chunkCount > 0);
  const loaded = await Promise.all(
    loadable.map(async (entry) => {
      try {
        return await loadSessionBundle(entry.item.id);
      } catch {
        return null;
      }
    }),
  );
  const bundles = loaded.filter(
    (bundle): bundle is SessionBundle => bundle !== null && (bundle.note !== null || bundle.transcript.length > 0),
  );

  if (bundles.length === 0) {
    return {
      text: `Your library has ${entries.length} ${entries.length === 1 ? 'session' : 'sessions'}, but none have notes or buffered audio yet. Let a video play for a few seconds and generate a note first.`,
      citations: [],
    };
  }

  const newestFirst = bundles
    .slice()
    .sort(
      (a, b) =>
        sessionTimeValue(b.session.updatedAt) - sessionTimeValue(a.session.updatedAt) ||
        a.session.id.localeCompare(b.session.id),
    );

  if (isSummaryRequest(rawQuestion)) {
    return librarySummaryAnswer(newestFirst);
  }

  const tokens = queryTokens(rawQuestion);
  const topicLabel = topicLabelFor(rawQuestion);

  if (tokens.length > 0) {
    const scored = bundles
      .map((bundle) => ({ bundle, result: keywordAnswerForBundle(bundle, tokens, topicLabel) }))
      .filter((entry) => entry.result.matched && entry.result.score > 0)
      .sort(
        (a, b) =>
          b.result.score - a.result.score ||
          sessionTimeValue(b.bundle.session.updatedAt) - sessionTimeValue(a.bundle.session.updatedAt) ||
          a.bundle.session.id.localeCompare(b.bundle.session.id),
      );

    if (scored.length > 0) {
      const best = scored[0];
      let text = best.result.text;
      const citations = best.result.citations.slice();
      const others = scored.slice(1, 3);
      if (others.length > 0) {
        const names = others.map((other) => `"${other.bundle.session.title}"`).join(' and ');
        text = clipText(`${text} Also mentioned in ${names}.`, MAX_ANSWER_CHARS);
        for (const other of others) {
          if (citations.length >= 3) break;
          const citation = other.result.citations[0];
          if (!citation) continue;
          if (citations.some((existing) => existing.sessionId === citation.sessionId)) continue;
          citations.push(citation);
        }
      }
      return { text: text || best.result.text, citations: citations.slice(0, 3) };
    }
  }

  if (rawQuestion === '') {
    const topics: string[] = [];
    const seen = new Set<string>();
    for (const bundle of newestFirst) {
      for (const term of bundleKeyterms(bundle, 3)) {
        const key = term.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        topics.push(term);
        if (topics.length >= 4) break;
      }
      if (topics.length >= 4) break;
    }
    const examples = topics.length > 0 ? ` Try asking about ${topics.join(', ')}.` : '';
    return {
      text: clipText(`Ask a question about your library — across ${bundles.length} ${bundles.length === 1 ? 'session' : 'sessions'} with notes.${examples}`, MAX_ANSWER_CHARS),
      citations: [],
    };
  }

  const topics: string[] = [];
  const seen = new Set<string>();
  for (const bundle of newestFirst) {
    for (const term of bundleKeyterms(bundle, 3)) {
      const key = term.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      topics.push(term);
      if (topics.length >= 4) break;
    }
    if (topics.length >= 4) break;
  }
  const suggestions = topics.length > 0 ? ` Topics in your library include: ${topics.join(', ')}.` : '';
  return {
    text: clipText(
      `I couldn't find anything about "${topicLabel}" in your library's transcripts or notes yet.${suggestions}`,
      MAX_ANSWER_CHARS,
    ),
    citations: [],
  };
}
