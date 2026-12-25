/**
 * Deterministic keyterm extraction from real video metadata.
 *
 * Title words are weighted and ordered first, then chapter titles, then the
 * description. Stopwords, punctuation, short words, pure numbers and YouTube
 * boilerplate ("tutorial", "subscribe", ...) are dropped. Duplicates are merged
 * case-insensitively and across simple plurals.
 */

import type { VideoMetadata } from '../shared/types';
import { cleanInline, stripInlineMarkdown } from './mock/mock-fixtures';

const MIN_KEYTERM_LENGTH = 3;
const MAX_KEYTERM_LENGTH = 30;
const MAX_KEYTERMS = 10;
const MAX_TITLE_KEYTERMS = 7;

/** Topic-neutral English stopwords plus common YouTube boilerplate words. */
const KEYTERM_STOPWORDS = new Set<string>([
  // articles, pronouns, determiners
  'a', 'an', 'the', 'this', 'that', 'these', 'those', 'it', 'its', 'he', 'she', 'him', 'her', 'his',
  'they', 'them', 'their', 'theirs', 'we', 'us', 'our', 'ours', 'you', 'your', 'yours', 'i', 'me',
  'my', 'mine', 'who', 'whom', 'whose', 'which', 'what', 'whatever', 'whoever', 'one', 'ones',
  'someone', 'something', 'anything', 'everything', 'nothing', 'everyone', 'anyone',
  // prepositions and conjunctions
  'and', 'or', 'but', 'nor', 'so', 'yet', 'if', 'then', 'than', 'else', 'when', 'where', 'while',
  'why', 'how', 'because', 'although', 'though', 'unless', 'until', 'since', 'whether', 'as',
  'of', 'to', 'in', 'on', 'at', 'by', 'for', 'with', 'from', 'into', 'onto', 'over', 'under',
  'about', 'above', 'below', 'between', 'through', 'throughout', 'during', 'before', 'after',
  'against', 'among', 'around', 'without', 'within', 'upon', 'along', 'across', 'behind', 'beyond',
  'off', 'out', 'up', 'down', 'per', 'via', 'vs', 'versus', 'etc',
  // auxiliary / common verbs
  'is', 'am', 'are', 'was', 'were', 'be', 'been', 'being', 'do', 'does', 'did', 'done', 'doing',
  'have', 'has', 'had', 'having', 'will', 'would', 'shall', 'should', 'can', 'could', 'may',
  'might', 'must', 'let', 'lets', 'get', 'gets', 'got', 'getting', 'make', 'makes', 'made',
  'making', 'take', 'takes', 'took', 'see', 'sees', 'saw', 'seen', 'know', 'knows', 'knew',
  'think', 'thinks', 'thought', 'want', 'wants', 'need', 'needs', 'use', 'uses', 'used', 'using',
  'work', 'works', 'working', 'try', 'tries', 'trying', 'go', 'goes', 'going', 'went', 'come',
  'comes', 'came', 'say', 'says', 'said', 'tell', 'tells', 'told', 'give', 'gives', 'gave',
  'keep', 'keeps', 'look', 'looks', 'find', 'finds', 'found', 'start', 'starts', 'starting',
  'learn', 'learns', 'learning', 'explain', 'explains', 'explained', 'explaining', 'understand',
  'understanding', 'watch', 'watching', 'check', 'checking', 'call', 'called', 'means', 'mean',
  // adverbs, adjectives, quantifiers, filler
  'not', 'no', 'yes', 'all', 'any', 'some', 'many', 'much', 'more', 'most', 'less', 'least', 'few',
  'fewer', 'several', 'each', 'every', 'both', 'either', 'neither', 'other', 'others', 'another',
  'such', 'same', 'own', 'only', 'just', 'also', 'too', 'very', 'really', 'actually', 'basically',
  'simply', 'easily', 'quickly', 'now', 'here', 'there', 'again', 'still', 'even', 'ever', 'never',
  'always', 'often', 'sometimes', 'well', 'good', 'great', 'better', 'best', 'new', 'old', 'first',
  'second', 'third', 'next', 'last', 'final', 'big', 'small', 'long', 'short', 'right', 'wrong',
  'easy', 'hard', 'simple', 'full', 'whole', 'real', 'true', 'sure', 'okay', 'ok',
  'friendly', 'cover', 'covers', 'covered', 'covering', 'step', 'steps', 'worked', 'quick', 'quickly',
  'detailed', 'practical', 'hands', 'world', 'simple', 'easily', 'clearly', 'straightforward',
  // generic YouTube / lesson framing
  'video', 'videos', 'youtube', 'channel', 'subscribe', 'subscriber', 'like', 'share', 'comment',
  'comments', 'notification', 'bell', 'patreon', 'sponsor', 'sponsored', 'link', 'links',
  'description', 'below', 'tutorial', 'tutorials', 'course', 'courses', 'lesson', 'lessons',
  'class', 'classes', 'lecture', 'lectures', 'series', 'episode', 'part', 'ep', 'chapter',
  'chapters', 'introduction', 'intro', 'overview', 'guide', 'guides', 'beginners', 'beginner',
  'basics', 'crash', 'complete', 'ultimate', 'masterclass', 'walkthrough', 'review', 'reviewed',
  'explained', 'minutes', 'minute', 'hours', 'hour', 'seconds', 'second', 'today', 'welcome',
  'thanks', 'thank', 'please', 'join', 'support', 'free', 'online', 'full', 'entire', 'everything',
]);

const URL_PATTERN = /(?:https?:\/\/|www\.)\S+/gi;
const EMAIL_PATTERN = /\S+@\S+\.\S+/g;
const TOKEN_PATTERN = /[A-Za-z0-9\u00C0-\u024F]+/g;
const HAS_LETTER = /[A-Za-z\u00C0-\u024F]/;

interface KeytermCandidate {
  key: string;
  display: string;
  titleHits: number;
  chapterHits: number;
  descHits: number;
  /** Order of first appearance while scanning title -> chapters -> description. */
  order: number;
}

function stripNoise(text: unknown): string {
  if (typeof text !== 'string') return '';
  return cleanInline(
    stripInlineMarkdown(text)
      .replace(URL_PATTERN, ' ')
      .replace(EMAIL_PATTERN, ' '),
  );
}

/** Case-insensitive dedupe key with simple plural folding ("hooks" -> "hook"). */
function dedupeKey(lower: string): string {
  if (lower.length > 4 && lower.endsWith('ies')) return `${lower.slice(0, -3)}y`;
  if (lower.length > 4 && lower.endsWith('s') && !/(?:ss|us|is)$/.test(lower)) return lower.slice(0, -1);
  return lower;
}

/** Keeps readable casing ("React", "HTTP", "derivative"); trims stray punctuation. */
function formatDisplay(token: string): string {
  return token.replace(/^['’-]+|['’-]+$/g, '');
}

/**
 * Derives 5–10 meaningful keyterms (fewer when metadata is sparse, none when it
 * is empty) from the video title, chapter titles and description.
 */
export function buildKeyterms(video: VideoMetadata): string[] {
  if (!video || typeof video !== 'object') return [];

  const candidates = new Map<string, KeytermCandidate>();
  let order = 0;

  const addToken = (rawToken: string, source: 'title' | 'chapter' | 'desc'): void => {
    const token = formatDisplay(rawToken);
    if (token.length < MIN_KEYTERM_LENGTH || token.length > MAX_KEYTERM_LENGTH) return;
    if (!HAS_LETTER.test(token)) return;
    if (/^\d/.test(token)) return; // skip ordinals / "3D" / "10x" style tokens
    const lower = token.toLowerCase();
    if (KEYTERM_STOPWORDS.has(lower)) return;
    const key = dedupeKey(lower);
    if (key.length < MIN_KEYTERM_LENGTH) return;

    let candidate = candidates.get(key);
    if (!candidate) {
      candidate = {
        key,
        display: formatDisplay(token),
        titleHits: 0,
        chapterHits: 0,
        descHits: 0,
        order,
      };
      order += 1;
      candidates.set(key, candidate);
    }
    if (source === 'title') candidate.titleHits += 1;
    else if (source === 'chapter') candidate.chapterHits += 1;
    else candidate.descHits += 1;
  };

  const addText = (text: unknown, source: 'title' | 'chapter' | 'desc'): void => {
    const cleaned = stripNoise(text);
    if (!cleaned) return;
    const tokens = cleaned.match(TOKEN_PATTERN);
    if (!tokens) return;
    for (const token of tokens) addToken(token, source);
  };

  addText(video.title, 'title');
  if (Array.isArray(video.chapters)) {
    for (const chapter of video.chapters) {
      if (chapter && typeof chapter === 'object') addText(chapter.title, 'chapter');
    }
  }
  addText(video.description, 'desc');

  if (candidates.size === 0) return [];

  const score = (c: KeytermCandidate): number =>
    c.titleHits * 6 + c.chapterHits * 3 + Math.min(c.descHits, 4);

  const sorted = Array.from(candidates.values()).sort((a, b) => {
    const aHasTitle = a.titleHits > 0 ? 1 : 0;
    const bHasTitle = b.titleHits > 0 ? 1 : 0;
    if (aHasTitle !== bHasTitle) return bHasTitle - aHasTitle;
    const diff = score(b) - score(a);
    if (diff !== 0) return diff;
    return a.order - b.order;
  });

  const result: string[] = [];
  let titleCount = 0;
  for (const candidate of sorted) {
    if (result.length >= MAX_KEYTERMS) break;
    if (candidate.titleHits > 0) {
      if (titleCount >= MAX_TITLE_KEYTERMS) continue;
      titleCount += 1;
    }
    result.push(candidate.display);
  }
  return result;
}

/** Exposed for tests: true when a value would be filtered out as a keyterm stopword. */
export function isKeytermStopword(word: string): boolean {
  return KEYTERM_STOPWORDS.has(cleanInline(word).toLowerCase());
}
