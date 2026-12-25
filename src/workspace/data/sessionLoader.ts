/**
 * Workspace session loader: turns persisted IndexedDB records into the rich
 * `SessionBundle` consumed by the full-page workspace UI.
 *
 * Everything here is local and deterministic: it uses the bundled mock adapter
 * pipeline (`createAdapters()`), never chrome.* APIs and never the network, so
 * it runs both in the extension workspace page and in vitest (node +
 * fake-indexeddb).
 */

import {
  buildKeyterms,
  createAdapters,
  sampleEvenly,
  type AdapterRegistry,
  type MomentDecision,
  type MomentFilterResult,
  type TranscriptSegment,
  type TranscriptionResult,
  type VisionResult,
} from '../../adapters';
import { formatTimestamp } from '../../shared/format';
import { normalizeConcepts } from '../../shared/graph';
import { quizCardId } from '../../shared/ids';
import { filterLibraryForDisplay } from '../../shared/session-filter';
import type {
  FrameRecord,
  LibraryData,
  NoteRecord,
  PlaylistRecord,
  QuizCardRecord,
  SessionLibraryItem,
  SessionRecord,
  SessionSourceType,
  TimelineEntry,
  VideoMetadata,
} from '../../shared/types';
import { isWebPageUrl, isYouTubePageUrl, parseYouTubeUrl } from '../../shared/youtube-url';
import {
  getChunksForSession,
  getLibraryData,
  getQuizCardsForSession,
  getSessionDetail,
} from '../../storage/repository';
import {
  clipText,
  collapseWhitespace,
  normalizeNewlines,
  slugify,
  stripFillerPrefix,
  stripInlineMarkdownLite,
} from './text';
import type {
  NoteContent,
  NoteSection,
  SessionBundle,
  SessionListItem,
  SlideCard,
  TranscriptEntry,
} from './types';

/* -------------------------------------------------------------------------- */
/* Note markdown parsing                                                      */
/* -------------------------------------------------------------------------- */

/** Matches a top-level `##` ATX heading (never `###` or deeper). */
const H2_HEADING = /^\s{0,3}##(?!#)\s+(.*)$/;
const H1_HEADING = /^\s{0,3}#(?!#)\s+/;
const FENCE_LINE = /^\s{0,3}(?:```|~~~)/;
const KEY_TAKEAWAYS_TITLES = new Set(['key takeaways', 'takeaways']);

/** Cleans a heading's raw text: drops trailing hashes, emphasis and numbering. */
function cleanHeadingTitle(raw: string): string {
  let title = (raw ?? '').replace(/\s+#+\s*$/, '').trim();
  title = stripInlineMarkdownLite(title);
  title = title.replace(/^(?:section\s+)?(?:\d+(?:\.\d+)*|[IVXLC]+)[.):]\s+/i, '');
  title = title.replace(/^\d+\s*[-–—:]\s+/, '');
  title = title.replace(/^section\s+\d+\s*[:.\-–—]?\s+/i, '');
  return title.replace(/\s+/g, ' ').trim();
}

/** Returns a copy of `lines` with a leading `# H1` line removed. */
function stripLeadingH1(lines: readonly string[]): string[] {
  const copy = lines.slice();
  let index = 0;
  while (index < copy.length && copy[index].trim() === '') index += 1;
  if (index < copy.length && H1_HEADING.test(copy[index])) copy.splice(index, 1);
  return copy;
}

function makeSection(index: number, title: string, bodyLines: readonly string[]): NoteSection {
  const safeTitle = title || 'Section';
  return {
    id: `section_${index}_${slugify(safeTitle) || 'section'}`,
    title: safeTitle,
    level: 2,
    markdown: bodyLines.join('\n').trim(),
  };
}

/**
 * Parses generated note markdown into its top-level `##` sections. Nested
 * `###` blocks, lists and blockquotes stay inside their parent section's body.
 * Markdown without any `##` heading becomes a single "Notes" section (minus a
 * leading H1); empty input yields `[]`.
 */
export function parseNoteSections(markdown: string): NoteSection[] {
  const source = normalizeNewlines(markdown ?? '');
  if (source.trim() === '') return [];

  const lines = source.split('\n');
  const sections: NoteSection[] = [];
  let current: { title: string; body: string[] } | null = null;
  let inFence = false;

  for (const line of lines) {
    if (FENCE_LINE.test(line)) {
      inFence = !inFence;
      if (current) current.body.push(line);
      continue;
    }
    if (!inFence) {
      const heading = H2_HEADING.exec(line);
      if (heading) {
        if (current) sections.push(makeSection(sections.length, current.title, current.body));
        current = { title: cleanHeadingTitle(heading[1]), body: [] };
        continue;
      }
    }
    if (current) current.body.push(line);
  }
  if (current) sections.push(makeSection(sections.length, current.title, current.body));

  if (sections.length === 0) {
    const body = stripLeadingH1(lines).join('\n').trim();
    return [{ id: 'section_0_notes', title: 'Notes', level: 2, markdown: body }];
  }
  return sections;
}

/**
 * Bullet lines under `## Key Takeaways`, trimmed of the bullet marker and
 * inline emphasis, with timestamp prefixes kept (e.g. `[00:02] The term...`).
 */
export function extractKeyTakeaways(markdown: string): string[] {
  const source = normalizeNewlines(markdown ?? '');
  if (source.trim() === '') return [];

  const bullets: string[] = [];
  let inSection = false;
  let inFence = false;
  for (const line of source.split('\n')) {
    if (FENCE_LINE.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const heading = H2_HEADING.exec(line);
    if (heading) {
      inSection = KEY_TAKEAWAYS_TITLES.has(cleanHeadingTitle(heading[1]).toLowerCase());
      continue;
    }
    if (!inSection) continue;
    const bullet = /^\s{0,3}[-*+]\s+(.*)$/.exec(line);
    if (!bullet) continue;
    const text = collapseWhitespace(stripInlineMarkdownLite(bullet[1]));
    if (text) bullets.push(text);
  }
  return bullets;
}

/** Renders one section as `## Title\n\n<body without a stray H1>`. */
function renderSummarySection(section: NoteSection): string {
  const title = (section.title ?? '').trim() || 'Notes';
  const body = stripLeadingH1(normalizeNewlines(section.markdown ?? '').split('\n')).join('\n').trim();
  return body ? `## ${title}\n\n${body}` : `## ${title}`;
}

function normalizedSectionTitle(title: string): string {
  return (title ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function isTimelineSection(section: NoteSection): boolean {
  return /timeline/i.test(section.title ?? '');
}

/**
 * Short overview used by the Concise summary card. Prefers `Overview` +
 * `Key Takeaways`, falls back to the first two non-timeline sections, then to
 * the first section. Headings are kept so the UI can render the markdown.
 */
export function buildConciseSummary(sections: NoteSection[]): string {
  if (!Array.isArray(sections) || sections.length === 0) return '';
  const usable = sections.filter(
    (section): section is NoteSection =>
      Boolean(section) && (typeof section.title === 'string' || typeof section.markdown === 'string'),
  );
  if (usable.length === 0) return '';

  const find = (name: string): NoteSection | undefined =>
    usable.find((section) => normalizedSectionTitle(section.title) === name);
  const overview = find('overview');
  // KEY_TAKEAWAYS_TITLES also carries the plain "Takeaways" alias used by
  // extractKeyTakeaways; here the canonical heading is preferred.
  const takeaways = find('key takeaways') ?? find('takeaways');

  let chosen: NoteSection[];
  if (overview || takeaways) {
    chosen = [overview, takeaways].filter((section): section is NoteSection => Boolean(section));
  } else {
    const nonTimeline = usable.filter((section) => !isTimelineSection(section));
    chosen = nonTimeline.length > 0 ? nonTimeline.slice(0, 2) : usable.slice(0, 1);
  }

  return chosen
    .map(renderSummarySection)
    .filter((rendered) => rendered.trim().length > 0)
    .join('\n\n');
}

/* -------------------------------------------------------------------------- */
/* Metadata + transcript assembly                                             */
/* -------------------------------------------------------------------------- */

function metadataForSession(session: SessionRecord, playlist: PlaylistRecord | null): VideoMetadata {
  const parsed = parseYouTubeUrl(session.url);
  const fallbackYoutubeUrl = `https://www.youtube.com/watch?v=${session.videoId}`;
  // YouTube sessions keep the canonical watch URL; non-YouTube captures keep
  // their real web URL instead of a fabricated YouTube one.
  const canonicalUrl = parsed.isYouTube
    ? fallbackYoutubeUrl
    : isWebPageUrl(session.url)
      ? session.url.trim()
      : fallbackYoutubeUrl;
  const source = parsed.source !== 'unknown' ? parsed.source : parseYouTubeUrl(canonicalUrl).source;
  return {
    videoId: session.videoId,
    title: session.title,
    channel: session.channel,
    url: canonicalUrl,
    duration: session.duration,
    playlistId: session.playlistId,
    playlistTitle: playlist?.title ?? null,
    playlistIndex: session.playlistIndex,
    description: session.description,
    chapters: Array.isArray(session.chapters) ? session.chapters : [],
    source,
    sourceType: normalizeSessionSourceType(session.sourceType, session.url),
  };
}

const SESSION_SOURCE_TYPES: ReadonlySet<string> = new Set(['youtube', 'generic', 'audio-only']);

function normalizeSessionSourceType(value: unknown, url: unknown): SessionSourceType {
  if (typeof value === 'string' && SESSION_SOURCE_TYPES.has(value)) return value as SessionSourceType;
  if (typeof url === 'string' && url.length > 0) {
    if (isYouTubePageUrl(url)) return 'youtube';
    if (isWebPageUrl(url)) return 'generic';
  }
  return 'youtube';
}

function fallbackDecision(segment: TranscriptSegment, decisions: readonly MomentDecision[]): MomentDecision | undefined {
  const timeMatch = decisions.find(
    (decision) =>
      Boolean(decision) &&
      Math.abs((decision.startTime ?? Number.NaN) - segment.startTime) < 0.05 &&
      Math.abs((decision.endTime ?? Number.NaN) - segment.endTime) < 0.05,
  );
  if (timeMatch) return timeMatch;
  const text = (segment.text ?? '').trim();
  return decisions.find((decision) => Boolean(decision) && (decision.text ?? '').trim() === text);
}

/** Merges raw transcript segments with moment-filter decisions. */
function buildTranscriptEntries(
  segments: readonly TranscriptSegment[],
  decisions: readonly MomentDecision[],
): TranscriptEntry[] {
  const bySegmentId = new Map<string, MomentDecision>();
  for (const decision of decisions) {
    if (decision && typeof decision.segmentId === 'string' && !bySegmentId.has(decision.segmentId)) {
      bySegmentId.set(decision.segmentId, decision);
    }
  }

  return segments.map((segment) => {
    const decision = bySegmentId.get(segment.id) ?? fallbackDecision(segment, decisions);
    const kept = decision?.keep ?? true;
    const skipReason = decision && !decision.keep ? (decision.reason ?? '').trim() || 'Filler / low-value' : undefined;
    const fallbackImportance = kept ? 0.5 : 0.2;
    return {
      id: segment.id,
      startTime: segment.startTime,
      endTime: segment.endTime,
      text: segment.text,
      confidence: segment.confidence,
      kept,
      skipReason,
      importance:
        typeof decision?.importance === 'number' && Number.isFinite(decision.importance)
          ? decision.importance
          : fallbackImportance,
      shouldCaptureFrame: decision?.shouldCaptureFrame ?? false,
    };
  });
}

/* -------------------------------------------------------------------------- */
/* Quiz answers                                                               */
/* -------------------------------------------------------------------------- */

const ANSWER_WINDOW_SECONDS = 6;
const ANSWER_MAX_CHARS = 260;

function plainAnswerText(raw: string): string {
  return collapseWhitespace(stripFillerPrefix(stripInlineMarkdownLite(raw ?? '')));
}

/**
 * Derives a plain-text model answer for a review question from the real
 * session content: nearby kept transcript speech (±6s), else the nearest
 * timeline takeaway, else a gentle study prompt.
 */
export function answerForQuestion(
  _question: string,
  timestamp: number | null,
  transcript: TranscriptEntry[],
  timelineEntries: TimelineEntry[],
): string {
  const entries = Array.isArray(transcript) ? transcript : [];
  const timeline = Array.isArray(timelineEntries) ? timelineEntries : [];
  const hasTimestamp = typeof timestamp === 'number' && Number.isFinite(timestamp);

  if (hasTimestamp) {
    const ts = Math.max(0, timestamp as number);
    const nearby = entries
      .filter(
        (entry) =>
          Boolean(entry) &&
          entry.kept &&
          Number.isFinite(entry.startTime) &&
          Number.isFinite(entry.endTime),
      )
      .map((entry) => {
        const withinWindow =
          entry.endTime >= ts - ANSWER_WINDOW_SECONDS && entry.startTime <= ts + ANSWER_WINDOW_SECONDS;
        if (!withinWindow) return null;
        const distance = ts < entry.startTime ? entry.startTime - ts : ts > entry.endTime ? ts - entry.endTime : 0;
        return { entry, distance };
      })
      .filter((item): item is { entry: TranscriptEntry; distance: number } => item !== null)
      .sort((a, b) => a.distance - b.distance || a.entry.startTime - b.entry.startTime);

    let answer = '';
    for (const { entry } of nearby) {
      const text = plainAnswerText(entry.text);
      if (!text) continue;
      const candidate = answer ? `${answer} ${text}` : text;
      if (answer && candidate.length > ANSWER_MAX_CHARS) break;
      answer = candidate;
      if (answer.length >= ANSWER_MAX_CHARS) break;
    }
    if (answer) return clipText(answer, ANSWER_MAX_CHARS);
  }

  let bestTimeline: { text: string; distance: number } | null = null;
  for (const entry of timeline) {
    const takeaway = plainAnswerText(entry?.takeaway ?? '');
    if (!takeaway) continue;
    if (!hasTimestamp) {
      bestTimeline = { text: takeaway, distance: 0 };
      break;
    }
    const ts = Math.max(0, timestamp as number);
    const start = Number.isFinite(entry.startTime) ? entry.startTime : 0;
    const end = Number.isFinite(entry.endTime) ? Math.max(start, entry.endTime) : start;
    const distance = ts < start ? start - ts : ts > end ? ts - end : 0;
    if (!bestTimeline || distance < bestTimeline.distance) bestTimeline = { text: takeaway, distance };
  }
  if (bestTimeline) return clipText(bestTimeline.text, ANSWER_MAX_CHARS);

  const fallbackTimestamp = hasTimestamp ? (timestamp as number) : 0;
  return `Review ${formatTimestamp(fallbackTimestamp)} in the transcript and explain this idea in your own words.`;
}

/**
 * Legacy fallback for saved notes whose quiz cards were never persisted: derive
 * `'new'` quiz cards from the note's review questions with deterministic ids.
 */
function buildLegacyQuiz(sessionId: string, note: NoteContent | null, transcript: TranscriptEntry[]): QuizCardRecord[] {
  if (!note) return [];
  const timelineEntries = Array.isArray(note.timelineEntries) ? note.timelineEntries : [];
  const createdAt = typeof note.generatedAt === 'string' && note.generatedAt ? note.generatedAt : new Date().toISOString();
  const cards: QuizCardRecord[] = [];
  const seen = new Set<string>();
  for (const question of Array.isArray(note.reviewQuestions) ? note.reviewQuestions : []) {
    if (!question || typeof question.question !== 'string') continue;
    const text = collapseWhitespace(stripInlineMarkdownLite(question.question));
    if (!text) continue;
    const id = quizCardId(sessionId, text);
    if (seen.has(id)) continue;
    seen.add(id);
    const timestamp =
      typeof question.timestamp === 'number' && Number.isFinite(question.timestamp) ? question.timestamp : null;
    cards.push({
      id,
      sessionId,
      question: text,
      answer: answerForQuestion(question.question, timestamp, transcript, timelineEntries),
      timestampSec: timestamp,
      status: 'new',
      createdAt,
      updatedAt: createdAt,
    });
  }
  return cards;
}

/* -------------------------------------------------------------------------- */
/* Session bundle                                                             */
/* -------------------------------------------------------------------------- */

function emptyTranscription(provider: string): TranscriptionResult {
  return { segments: [], provider, languageCode: '' };
}

function emptyFilterResult(provider: string): MomentFilterResult {
  return { decisions: [], kept: [], skipped: [], provider };
}

function previewVisionResults(
  adapters: AdapterRegistry,
  frames: FrameRecord[],
  metadata: VideoMetadata,
): Promise<VisionResult[]> {
  if (frames.length === 0) return Promise.resolve([]);
  return adapters.vision.analyzeFrames({ frames, metadata });
}

/**
 * Loads everything the workspace needs for one session: metadata, buffered
 * chunks, transcript + moment decisions, slide vision pairing, the saved note
 * (or an ephemeral generated preview), parsed sections and quiz cards.
 * Returns `null` when the session does not exist.
 */
export async function loadSessionBundle(sessionId: string): Promise<SessionBundle | null> {
  if (typeof sessionId !== 'string' || sessionId.trim() === '') return null;

  const [detail, rawChunks, storedQuizCards] = await Promise.all([
    getSessionDetail(sessionId),
    getChunksForSession(sessionId),
    getQuizCardsForSession(sessionId),
  ]);
  if (!detail) return null;

  const { playlist, chunks, frames, notes, latestNote } = detail;
  const rawSession = detail.session;
  const session: SessionRecord = {
    ...rawSession,
    concepts: normalizeConcepts(rawSession.concepts),
    sourceType: normalizeSessionSourceType(rawSession.sourceType, rawSession.url),
  };
  const metadata = metadataForSession(session, playlist);
  const adapters = createAdapters();

  // Transcription + moment filtering. Persisted chunk transcripts (rolled while
  // the video played, possibly from Sarvam) always win: the mock adapters are
  // only used to fill gaps for chunks without a cached transcript, and never
  // make network calls. With zero chunks everything simply stays empty.
  const cachedSegments: TranscriptSegment[] = [];
  const uncachedChunks: typeof rawChunks = [];
  let cachedLanguage = '';
  for (const chunk of rawChunks) {
    const stored = chunk.transcriptSegments;
    if (chunk.transcriptStatus === 'done' && Array.isArray(stored) && stored.length > 0) {
      for (const segment of stored) {
        if (!segment || typeof segment.text !== 'string') continue;
        cachedSegments.push({
          id: segment.id,
          startTime: segment.startTime,
          endTime: segment.endTime,
          text: segment.text,
          confidence: segment.confidence,
          chunkId: segment.chunkId ?? chunk.id,
        });
      }
      if (!cachedLanguage && typeof chunk.transcriptLanguage === 'string' && chunk.transcriptLanguage.trim()) {
        cachedLanguage = chunk.transcriptLanguage.trim();
      }
    } else {
      uncachedChunks.push(chunk);
    }
  }

  let transcription: TranscriptionResult;
  let filterResult: MomentFilterResult;
  if (rawChunks.length > 0) {
    let fallbackSegments: TranscriptSegment[] = [];
    let fallbackProvider = '';
    if (uncachedChunks.length > 0) {
      const fallback = await adapters.transcriber.transcribe({
        chunks: uncachedChunks,
        keyterms: buildKeytermsSafe(metadata),
        metadata,
        session,
      });
      fallbackProvider = fallback.provider || adapters.transcriber.provider;
      fallbackSegments = Array.isArray(fallback.segments) ? fallback.segments : [];
      if (!cachedLanguage && typeof fallback.languageCode === 'string') cachedLanguage = fallback.languageCode;
    }
    const mergedSegments = [...cachedSegments, ...fallbackSegments].sort(
      (a, b) =>
        a.startTime - b.startTime ||
        a.endTime - b.endTime ||
        String(a.chunkId ?? '').localeCompare(String(b.chunkId ?? '')) ||
        String(a.id).localeCompare(String(b.id)),
    );
    const transcriptionProvider =
      uncachedChunks.length === 0
        ? 'chunk-transcripts'
        : fallbackProvider || adapters.transcriber.provider;
    transcription = {
      segments: mergedSegments,
      provider: transcriptionProvider,
      languageCode: cachedLanguage || session.detectedLanguage || '',
    };
    if (transcription.segments.length > 0) {
      filterResult = await adapters.momentFilter.filter({ segments: transcription.segments, metadata });
      if (!Array.isArray(filterResult.decisions)) filterResult = emptyFilterResult(filterResult.provider || adapters.momentFilter.provider);
      if (!Array.isArray(filterResult.kept) || !Array.isArray(filterResult.skipped)) {
        const decisions = filterResult.decisions;
        filterResult = {
          decisions,
          kept: decisions.filter((decision) => decision.keep),
          skipped: decisions.filter((decision) => !decision.keep),
          provider: filterResult.provider || adapters.momentFilter.provider,
        };
      }
    } else {
      filterResult = emptyFilterResult(adapters.momentFilter.provider);
    }
  } else {
    transcription = emptyTranscription(adapters.transcriber.provider);
    filterResult = emptyFilterResult(adapters.momentFilter.provider);
  }

  const transcriptSegments = transcription.segments;
  const transcript = buildTranscriptEntries(transcriptSegments, filterResult.decisions);
  const keptCount = transcript.filter((entry) => entry.kept).length;
  const skippedCount = transcript.length - keptCount;

  // Slides: pair every saved frame with its vision result (if any).
  const visionResults =
    frames.length > 0 ? await adapters.vision.analyzeFrames({ frames, metadata }) : [];
  const visionByFrameId = new Map<string, VisionResult>();
  for (const result of visionResults) {
    if (result && typeof result.frameId === 'string') visionByFrameId.set(result.frameId, result);
  }
  const slides: SlideCard[] = frames.map((frame) => ({
    frame,
    vision: visionByFrameId.get(frame.id) ?? null,
  }));

  // Note: saved note wins; otherwise generate an ephemeral preview.
  const savedNote = latestNote ?? null;
  let note: NoteContent | null = null;
  if (savedNote) {
    note = noteFromRecord(savedNote, session.title);
  } else if (rawChunks.length > 0) {
    const selectedFrames = sampleEvenly(frames, 8);
    const previewVision = await previewVisionResults(adapters, selectedFrames, metadata);
    const generatedAt = new Date().toISOString();
    const draft = await adapters.synthesizer.synthesize({
      metadata,
      playlist,
      session,
      transcript: transcriptSegments,
      decisions: filterResult.decisions,
      kept: filterResult.kept,
      skippedCount: filterResult.skipped.length,
      visionResults: previewVision,
      frames: selectedFrames,
      chunkCount: rawChunks.length,
      bufferedSeconds: session.totalBufferedSeconds,
      generatedAt,
      adapters: {
        transcriber: transcription.provider || adapters.transcriber.provider,
        momentFilter: filterResult.provider || adapters.momentFilter.provider,
        vision: adapters.vision.provider,
        synthesizer: adapters.synthesizer.provider,
      },
    });
    note = {
      id: null,
      title: draft.title || session.title,
      markdown: draft.contentMarkdown ?? '',
      userEditedMarkdown: null,
      timelineEntries: Array.isArray(draft.timelineEntries) ? draft.timelineEntries : [],
      reviewQuestions: Array.isArray(draft.reviewQuestions) ? draft.reviewQuestions : [],
      frameIds: selectedFrames.map((frame) => frame.id),
      generatedAt,
      source: 'preview',
      version: null,
      provider: adapters.synthesizer.provider,
    };
  }

  const sections = note ? parseNoteSections(note.markdown) : [];
  const summaryMarkdown = buildConciseSummary(sections);
  const keyTakeaways = extractKeyTakeaways(note?.markdown ?? '');
  const quiz: QuizCardRecord[] =
    storedQuizCards.length > 0
      ? storedQuizCards.map((card) => ({
          ...card,
          question: collapseWhitespace(stripInlineMarkdownLite(card.question)) || card.question,
        }))
      : buildLegacyQuiz(session.id, note, transcript);
  const isPreviewNote = note?.source === 'preview';

  let maxChunkEnd = 0;
  for (const chunk of rawChunks) {
    if (typeof chunk.endTime === 'number' && Number.isFinite(chunk.endTime) && chunk.endTime > maxChunkEnd) {
      maxChunkEnd = chunk.endTime;
    }
  }
  const totalDurationSeconds = session.duration > 0 ? session.duration : maxChunkEnd;

  return {
    session,
    playlist,
    chunks,
    chunkCount: rawChunks.length,
    bufferedSeconds: session.totalBufferedSeconds,
    savedNote,
    notes,
    note,
    isPreviewNote,
    sections,
    summaryMarkdown,
    keyTakeaways,
    quiz,
    transcript,
    transcriptSegments,
    keptCount,
    skippedCount,
    slides,
    frames,
    totalDurationSeconds,
  };
}

/** Local wrapper so a malformed metadata object can never break loading. */
function buildKeytermsSafe(metadata: VideoMetadata): string[] {
  try {
    return buildKeyterms(metadata);
  } catch {
    return [];
  }
}

function noteFromRecord(record: NoteRecord, fallbackTitle: string): NoteContent {
  const edited = typeof record.userEditedMarkdown === 'string' ? record.userEditedMarkdown : null;
  return {
    id: typeof record.id === 'string' && record.id ? record.id : null,
    title: (record.title ?? '').trim() || fallbackTitle,
    markdown: edited ?? record.contentMarkdown ?? '',
    userEditedMarkdown: edited,
    timelineEntries: Array.isArray(record.timelineEntries) ? record.timelineEntries : [],
    reviewQuestions: Array.isArray(record.reviewQuestions) ? record.reviewQuestions : [],
    frameIds: Array.isArray(record.frameIds) ? record.frameIds : [],
    generatedAt: record.generatedAt,
    source: 'saved',
    version: typeof record.version === 'number' && Number.isFinite(record.version) ? record.version : null,
    provider: record.provider ?? '',
  };
}

/* -------------------------------------------------------------------------- */
/* Library helpers                                                            */
/* -------------------------------------------------------------------------- */

/** A library session paired with the title of the playlist it lives in. */
export interface LibrarySessionEntry {
  item: SessionLibraryItem;
  playlistTitle: string | null;
}

/**
 * Flattens `getLibraryData()` into a deduped list of sessions (playlist
 * sessions first in playback order, then standalone sessions).
 */
export function flattenLibrary(data: LibraryData | null | undefined): LibrarySessionEntry[] {
  const entries: LibrarySessionEntry[] = [];
  const seen = new Set<string>();
  const add = (item: SessionLibraryItem | null | undefined, playlistTitle: string | null): void => {
    if (!item || typeof item.id !== 'string' || item.id.length === 0 || seen.has(item.id)) return;
    seen.add(item.id);
    entries.push({ item, playlistTitle });
  };

  for (const group of Array.isArray(data?.playlists) ? data.playlists : []) {
    const title = typeof group?.playlist?.title === 'string' && group.playlist.title.trim() !== ''
      ? group.playlist.title.trim()
      : null;
    for (const item of Array.isArray(group?.sessions) ? group.sessions : []) add(item, title);
  }
  for (const item of Array.isArray(data?.standalone) ? data.standalone : []) add(item, null);
  return entries;
}

function timeValue(value: unknown): number {
  if (typeof value !== 'string') return 0;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

/**
 * Library as shown in the UI: raw IndexedDB data with hidden (short / casual
 * below-threshold and note-less) sessions filtered out. Hidden sessions remain
 * stored and reappear once they cross the threshold or a note is saved.
 */
export async function loadVisibleLibrary(): Promise<LibraryData> {
  return filterLibraryForDisplay(await getLibraryData());
}

/** Most recently updated visible sessions across playlists and standalone, newest first. */
export async function loadRecentSessions(limit = 6): Promise<SessionListItem[]> {
  const data = await loadVisibleLibrary();
  const entries = flattenLibrary(data);
  const max = typeof limit === 'number' && Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : entries.length;
  if (max === 0) return [];

  return entries
    .slice()
    .sort((a, b) => timeValue(b.item.updatedAt) - timeValue(a.item.updatedAt) || a.item.id.localeCompare(b.item.id))
    .slice(0, max)
    .map(({ item, playlistTitle }) => ({
      sessionId: item.id,
      title: item.title,
      channel: item.channel,
      playlistTitle: playlistTitle ?? null,
      noteVersion: item.latestNoteVersion ?? null,
      chunkCount: item.chunkCount,
      bufferedSeconds: item.totalBufferedSeconds,
      updatedAt: item.updatedAt,
    }));
}

