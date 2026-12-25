/**
 * IndexedDB repository for sessions, playlists, audio chunks, frames and notes.
 *
 * Every mutating operation runs inside a single IndexedDB transaction and only
 * resolves after that transaction commits, so callers never observe partial
 * writes. All functions are safe to call from the service worker, the offscreen
 * document and the side panel (no `window` access).
 */

import { nowIso } from '../shared/format';
import { quizCardId, randomId, sessionIdForVideo } from '../shared/ids';
import { normalizeConcept, normalizeConcepts } from '../shared/graph';
import { isWebPageUrl, isYouTubePageUrl } from '../shared/youtube-url';
import {
  UNKNOWN_CHANNEL_NAME,
  UNKNOWN_VIDEO_TITLE,
  type AudioChunkRecord,
  type AudioChunkSummary,
  type CachedTranscriptSegment,
  type ChatCitationRecord,
  type ChatMessageRecord,
  type ChatScope,
  type ChunkTranscriptStatus,
  type FrameRecord,
  type FrameTriggerReason,
  type InputLanguageOverride,
  type LibraryData,
  type NoteRecord,
  type NoteStatus,
  type PlaylistLibraryGroup,
  type PlaylistRecord,
  type QuizCardRecord,
  type QuizCardStatus,
  type QuizQuestionDraft,
  type ReviewQuestion,
  type SessionDetail,
  type SessionSourceType,
  type SessionLibraryItem,
  type SessionRecord,
  type SessionStatus,
  type TimelineEntry,
  type TimeRange,
  type TranscriptMode,
  type TranslationSource,
  type VideoChapter,
  type VideoMetadata,
} from '../shared/types';
import { STORE_NAMES, openDatabase, requestToPromise, transactionDone, type StoreName } from './db';
import { addRangeToRanges, mergeWatchedRanges, sumRanges } from './merge-ranges';

export { addRangeToRanges, mergeWatchedRanges, sumRanges } from './merge-ranges';
export type { MergedRangeState, RangeInput } from './merge-ranges';

/* -------------------------------------------------------------------------- */
/* Constants & small helpers                                                  */
/* -------------------------------------------------------------------------- */

const FALLBACK_PLAYLIST_TITLE = 'YouTube playlist';
const SESSION_ID_INDEX = 'sessionId';
const SESSION_TIME_INDEX = 'sessionId_startTime';

/** Session option defaults applied to newly created sessions and legacy records. */
export const DEFAULT_SESSION_OPTIONS = {
  detectedLanguage: null as string | null,
  inputLanguageOverride: 'auto' as InputLanguageOverride,
  transcriptMode: 'codemix' as TranscriptMode,
  noteLanguage: 'en-IN',
  sourceType: 'youtube' as SessionSourceType,
  concepts: [] as string[],
} as const;

const SOURCE_TYPES: ReadonlySet<string> = new Set(['youtube', 'generic', 'audio-only']);
const QUIZ_STATUSES: ReadonlySet<string> = new Set(['new', 'got_it', 'review']);

function normalizeSourceType(value: unknown, url?: unknown): SessionSourceType {
  if (typeof value === 'string' && SOURCE_TYPES.has(value)) return value as SessionSourceType;
  if (typeof url === 'string' && url.length > 0) {
    if (isYouTubePageUrl(url)) return 'youtube';
    if (isWebPageUrl(url)) return 'generic';
  }
  return DEFAULT_SESSION_OPTIONS.sourceType;
}

function normalizeQuizStatus(value: unknown): QuizCardStatus {
  return typeof value === 'string' && QUIZ_STATUSES.has(value) ? (value as QuizCardStatus) : 'new';
}

function normalizeTimestampSec(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

const TRANSCRIPT_MODES: ReadonlySet<string> = new Set(['codemix', 'translate', 'translit']);
const TRANSLATION_SOURCES: ReadonlySet<string> = new Set(['sarvam-105b', 'mayura', 'sarvam-translate']);
const CHUNK_TRANSCRIPT_STATUSES: ReadonlySet<string> = new Set(['pending', 'processing', 'done', 'failed']);

function normalizeTranscriptMode(value: unknown): TranscriptMode {
  return typeof value === 'string' && TRANSCRIPT_MODES.has(value)
    ? (value as TranscriptMode)
    : DEFAULT_SESSION_OPTIONS.transcriptMode;
}

function normalizeInputLanguage(value: unknown): InputLanguageOverride {
  const text = cleanText(value);
  return text ?? DEFAULT_SESSION_OPTIONS.inputLanguageOverride;
}

function normalizeNoteLanguage(value: unknown): string {
  return cleanText(value) ?? DEFAULT_SESSION_OPTIONS.noteLanguage;
}

function normalizeDetectedLanguage(value: unknown): string | null {
  return cleanText(value);
}

function normalizeTranslationSource(value: unknown): TranslationSource | null {
  return typeof value === 'string' && TRANSLATION_SOURCES.has(value) ? (value as TranslationSource) : null;
}

/** Fills in missing session option fields (old records never stored them). */
function normalizeSessionOptions(record: SessionRecord): SessionRecord {
  return {
    ...record,
    detectedLanguage: normalizeDetectedLanguage(record.detectedLanguage),
    inputLanguageOverride: normalizeInputLanguage(record.inputLanguageOverride),
    transcriptMode: normalizeTranscriptMode(record.transcriptMode),
    noteLanguage: normalizeNoteLanguage(record.noteLanguage),
    sourceType: normalizeSourceType(record.sourceType, record.url),
    concepts: normalizeConcepts(record.concepts),
  };
}

function sanitizeCachedSegments(value: unknown): CachedTranscriptSegment[] {
  if (!Array.isArray(value)) return [];
  const segments: CachedTranscriptSegment[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue;
    const candidate = raw as Partial<CachedTranscriptSegment>;
    if (typeof candidate.text !== 'string') continue;
    const start = typeof candidate.startTime === 'number' && Number.isFinite(candidate.startTime) ? candidate.startTime : 0;
    const end =
      typeof candidate.endTime === 'number' && Number.isFinite(candidate.endTime) ? candidate.endTime : start;
    const confidence =
      typeof candidate.confidence === 'number' && Number.isFinite(candidate.confidence) ? candidate.confidence : 0;
    segments.push({
      id: cleanText(candidate.id) ?? randomId('seg'),
      startTime: start,
      endTime: Math.max(start, end),
      text: candidate.text,
      confidence,
      chunkId: cleanText(candidate.chunkId),
    });
  }
  return segments;
}

const ALL_STORES: readonly StoreName[] = [
  STORE_NAMES.playlists,
  STORE_NAMES.sessions,
  STORE_NAMES.audioChunks,
  STORE_NAMES.frames,
  STORE_NAMES.notes,
  STORE_NAMES.quizCards,
  STORE_NAMES.chatMessages,
  STORE_NAMES.embeddings,
];

function cleanText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** A title that carries real information (never the UNKNOWN placeholder). */
function meaningfulTitle(value: unknown): string | null {
  const text = cleanText(value);
  return text !== null && text !== UNKNOWN_VIDEO_TITLE ? text : null;
}

/** A channel name that carries real information (never the UNKNOWN placeholder). */
function meaningfulChannel(value: unknown): string | null {
  const text = cleanText(value);
  return text !== null && text !== UNKNOWN_CHANNEL_NAME ? text : null;
}

/** Real playlist title from metadata, or null when absent / the fallback label. */
function resolvePlaylistTitle(value: unknown): string | null {
  const text = cleanText(value);
  if (text === null) return null;
  return text.toLowerCase() === FALLBACK_PLAYLIST_TITLE.toLowerCase() ? null : text;
}

function isFallbackPlaylistTitle(value: unknown): boolean {
  return resolvePlaylistTitle(value) === null;
}

function resolvePlaylistId(value: unknown): string | null {
  return cleanText(value);
}

function normalizePlaylistIndex(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  return Math.max(1, Math.floor(value));
}

/** Accepts an ISO-ish string and returns a canonical ISO timestamp, or now. */
function normalizeTimestamp(value: unknown): string {
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  return nowIso();
}

function normalizeDuration(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0;
  return value;
}

function toNonNegativeInt(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0;
  return Math.floor(value);
}

function sanitizeChapters(chapters: unknown): VideoChapter[] {
  if (!Array.isArray(chapters)) return [];
  const result: VideoChapter[] = [];
  for (const chapter of chapters) {
    if (!chapter || typeof chapter !== 'object') continue;
    const candidate = chapter as { time?: unknown; title?: unknown };
    if (typeof candidate.time !== 'number' || !Number.isFinite(candidate.time)) continue;
    const title = cleanText(candidate.title);
    if (title === null) continue;
    result.push({ time: Math.max(0, candidate.time), title });
  }
  return result;
}

function timeValue(value: unknown): number {
  if (typeof value !== 'string') return 0;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function compareTimestampsDesc(a: unknown, b: unknown): number {
  return timeValue(b) - timeValue(a);
}

function compareTimestampsAsc(a: unknown, b: unknown): number {
  return timeValue(a) - timeValue(b);
}

/* -------------------------------------------------------------------------- */
/* Transaction + typed store helpers                                          */
/* -------------------------------------------------------------------------- */

/**
 * Runs `work` inside a single transaction and resolves with its result once the
 * transaction has committed. If `work` throws, the transaction is aborted and
 * the original error is re-thrown.
 */
async function runTransaction<T>(
  storeNames: readonly StoreName[],
  mode: IDBTransactionMode,
  work: (tx: IDBTransaction) => Promise<T> | T,
): Promise<T> {
  const db = await openDatabase();
  const tx = db.transaction([...storeNames], mode);
  const done = transactionDone(tx);

  let result: T;
  try {
    result = await work(tx);
  } catch (error) {
    try {
      tx.abort();
    } catch {
      // The transaction already finished (committed/aborted); nothing to abort.
    }
    try {
      await done;
    } catch {
      // The original error is more useful than the follow-up AbortError.
    }
    throw error;
  }
  await done;
  return result;
}

async function getRecord<T>(store: IDBObjectStore, key: IDBValidKey): Promise<T | undefined> {
  // IDBObjectStore.get() is typed as IDBRequest<any>; narrow it once here.
  const request = store.get(key) as IDBRequest<unknown>;
  const result = await requestToPromise<unknown>(request);
  return result === undefined ? undefined : (result as T);
}

async function getAllRecords<T>(source: IDBObjectStore | IDBIndex, query?: IDBValidKey | IDBKeyRange): Promise<T[]> {
  const result = await requestToPromise<unknown[]>(source.getAll(query));
  return Array.isArray(result) ? (result as T[]) : [];
}

async function countRecords(source: IDBObjectStore | IDBIndex, query?: IDBValidKey | IDBKeyRange): Promise<number> {
  const count = await requestToPromise<number>(source.count(query));
  return typeof count === 'number' && Number.isFinite(count) ? count : 0;
}

/** Composite-key range covering every `[sessionId, startTime]` entry for a session. */
function sessionTimeRange(sessionId: string): IDBKeyRange {
  return IDBKeyRange.bound([sessionId, -Infinity], [sessionId, Infinity]);
}

/* -------------------------------------------------------------------------- */
/* Playlist ordering helpers                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Returns existing ids without `videoId` (and without duplicates), placing
 * `videoId` at `playlistIndex - 1` when an index is known, or appending it
 * otherwise. Existing videos are therefore repositioned when an index arrives.
 */
function placeVideoId(existingIds: readonly unknown[], videoId: string, playlistIndex: number | null): string[] {
  const ordered: string[] = [];
  const seen = new Set<string>();
  for (const id of existingIds) {
    if (typeof id !== 'string' || id === videoId || seen.has(id)) continue;
    seen.add(id);
    ordered.push(id);
  }
  if (playlistIndex === null) {
    ordered.push(videoId);
    return ordered;
  }
  const position = Math.min(Math.max(playlistIndex - 1, 0), ordered.length);
  ordered.splice(position, 0, videoId);
  return ordered;
}

function withoutVideoId(existingIds: readonly unknown[], videoId: string): string[] {
  const next: string[] = [];
  const seen = new Set<string>();
  for (const id of existingIds) {
    if (typeof id !== 'string' || id === videoId || seen.has(id)) continue;
    seen.add(id);
    next.push(id);
  }
  return next;
}

async function removeVideoFromPlaylist(
  playlists: IDBObjectStore,
  playlistId: string,
  videoId: string,
  timestamp: string,
): Promise<void> {
  const existing = await getRecord<PlaylistRecord>(playlists, playlistId);
  if (!existing) return;

  const current = Array.isArray(existing.videoIds) ? existing.videoIds : [];
  const next = withoutVideoId(current, videoId);

  if (next.length === 0) {
    // The playlist is now empty (or was already) — do not keep an empty shell.
    await requestToPromise(playlists.delete(playlistId));
    return;
  }
  if (next.length === current.length) {
    // The video was not listed in this playlist; leave the record untouched.
    return;
  }
  const updated: PlaylistRecord = { ...existing, videoIds: next, updatedAt: timestamp };
  await requestToPromise(playlists.put(updated));
}

async function upsertPlaylistWithVideo(
  playlists: IDBObjectStore,
  playlistId: string,
  video: VideoMetadata,
  videoId: string,
  playlistIndex: number | null,
  timestamp: string,
): Promise<PlaylistRecord> {
  const existing = await getRecord<PlaylistRecord>(playlists, playlistId);

  if (!existing) {
    const created: PlaylistRecord = {
      id: playlistId,
      title: resolvePlaylistTitle(video.playlistTitle) ?? FALLBACK_PLAYLIST_TITLE,
      channel: cleanText(video.channel) ?? UNKNOWN_CHANNEL_NAME,
      videoIds: [videoId],
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    await requestToPromise(playlists.put(created));
    return created;
  }

  const incomingTitle = resolvePlaylistTitle(video.playlistTitle);
  const title =
    incomingTitle !== null && isFallbackPlaylistTitle(existing.title)
      ? incomingTitle
      : (cleanText(existing.title) ?? FALLBACK_PLAYLIST_TITLE);

  const existingChannel = meaningfulChannel(existing.channel);
  const incomingChannel = meaningfulChannel(video.channel);
  const channel = existingChannel ?? incomingChannel ?? cleanText(existing.channel) ?? UNKNOWN_CHANNEL_NAME;

  const existingIds = Array.isArray(existing.videoIds) ? existing.videoIds : [];
  const videoIds = placeVideoId(existingIds, videoId, playlistIndex);

  const updated: PlaylistRecord = {
    ...existing,
    id: playlistId,
    title,
    channel,
    videoIds,
    createdAt: existing.createdAt,
    updatedAt: timestamp,
  };
  await requestToPromise(playlists.put(updated));
  return updated;
}

/* -------------------------------------------------------------------------- */
/* Session creation / metadata refresh                                        */
/* -------------------------------------------------------------------------- */

function createSessionRecord(
  video: VideoMetadata,
  videoId: string,
  playlistId: string | null,
  playlistIndex: number | null,
  timestamp: string,
): SessionRecord {
  return {
    id: sessionIdForVideo(videoId),
    videoId,
    playlistId,
    playlistIndex,
    title: cleanText(video.title) ?? UNKNOWN_VIDEO_TITLE,
    channel: cleanText(video.channel) ?? UNKNOWN_CHANNEL_NAME,
    url: cleanText(video.url) ?? `https://www.youtube.com/watch?v=${videoId}`,
    duration: normalizeDuration(video.duration),
    status: 'buffering',
    watchedRanges: [],
    totalBufferedSeconds: 0,
    description: typeof video.description === 'string' ? video.description.trim() : '',
    chapters: sanitizeChapters(video.chapters),
    createdAt: timestamp,
    updatedAt: timestamp,
    detectedLanguage: DEFAULT_SESSION_OPTIONS.detectedLanguage,
    inputLanguageOverride: DEFAULT_SESSION_OPTIONS.inputLanguageOverride,
    transcriptMode: DEFAULT_SESSION_OPTIONS.transcriptMode,
    noteLanguage: DEFAULT_SESSION_OPTIONS.noteLanguage,
    sourceType: normalizeSourceType(video.sourceType, video.url),
    concepts: [],
  };
}

/**
 * Refreshes metadata on an existing session without ever regressing a real
 * title/channel to a placeholder, and without touching capture progress
 * (`status`, `watchedRanges`, `totalBufferedSeconds`, `createdAt`).
 */
function mergeSessionMetadata(
  existing: SessionRecord,
  video: VideoMetadata,
  playlistId: string | null,
  playlistIndex: number | null,
  timestamp: string,
): SessionRecord {
  const title = meaningfulTitle(video.title) ?? cleanText(existing.title) ?? UNKNOWN_VIDEO_TITLE;
  const channel = meaningfulChannel(video.channel) ?? cleanText(existing.channel) ?? UNKNOWN_CHANNEL_NAME;
  const url = cleanText(video.url) ?? cleanText(existing.url) ?? '';
  const incomingDuration = normalizeDuration(video.duration);
  const duration = incomingDuration > 0 ? incomingDuration : normalizeDuration(existing.duration);

  const incomingDescription = cleanText(video.description);
  const description =
    incomingDescription ?? (typeof existing.description === 'string' ? existing.description : '');

  const incomingChapters = sanitizeChapters(video.chapters);
  const chapters = incomingChapters.length > 0 ? incomingChapters : sanitizeChapters(existing.chapters);

  return {
    ...existing,
    playlistId,
    playlistIndex,
    title,
    channel,
    url,
    duration,
    description,
    chapters,
    watchedRanges: Array.isArray(existing.watchedRanges) ? existing.watchedRanges : [],
    totalBufferedSeconds:
      typeof existing.totalBufferedSeconds === 'number' && Number.isFinite(existing.totalBufferedSeconds)
        ? existing.totalBufferedSeconds
        : 0,
    createdAt: existing.createdAt,
    updatedAt: timestamp,
    // Session options (transcript mode, note language, detected language, input
    // language override) survive metadata refreshes; legacy records get defaults.
    detectedLanguage: normalizeDetectedLanguage(existing.detectedLanguage),
    inputLanguageOverride: normalizeInputLanguage(existing.inputLanguageOverride),
    transcriptMode: normalizeTranscriptMode(existing.transcriptMode),
    noteLanguage: normalizeNoteLanguage(existing.noteLanguage),
    sourceType: normalizeSourceType(video.sourceType ?? existing.sourceType, url),
    concepts: normalizeConcepts(existing.concepts),
  };
}

/**
 * Ensures the deterministic session for `video.videoId` exists and reflects the
 * active watch context (playlist vs. standalone). Returns the stored session and
 * its playlist (or `null` when standalone).
 */
export async function ensureSessionForVideo(
  video: VideoMetadata,
  now?: string,
): Promise<{ session: SessionRecord; playlist: PlaylistRecord | null }> {
  const videoId = cleanText(video?.videoId);
  if (videoId === null) {
    throw new Error('ensureSessionForVideo requires a non-empty videoId');
  }

  const sessionId = sessionIdForVideo(videoId);
  const timestamp = normalizeTimestamp(now);
  const targetPlaylistId = resolvePlaylistId(video.playlistId);
  const targetPlaylistIndex = targetPlaylistId !== null ? normalizePlaylistIndex(video.playlistIndex) : null;

  return runTransaction([STORE_NAMES.sessions, STORE_NAMES.playlists], 'readwrite', async (tx) => {
    const sessions = tx.objectStore(STORE_NAMES.sessions);
    const playlists = tx.objectStore(STORE_NAMES.playlists);

    const existing = await getRecord<SessionRecord>(sessions, sessionId);
    const previousPlaylistId = existing ? resolvePlaylistId(existing.playlistId) : null;

    // The session's home follows the active watch context: detach it from the
    // previous playlist first (deleting that playlist when it becomes empty).
    if (previousPlaylistId !== null && previousPlaylistId !== targetPlaylistId) {
      await removeVideoFromPlaylist(playlists, previousPlaylistId, videoId, timestamp);
    }

    let playlist: PlaylistRecord | null = null;
    if (targetPlaylistId !== null) {
      playlist = await upsertPlaylistWithVideo(
        playlists,
        targetPlaylistId,
        video,
        videoId,
        targetPlaylistIndex,
        timestamp,
      );
    }

    const session = existing
      ? mergeSessionMetadata(existing, video, targetPlaylistId, targetPlaylistIndex, timestamp)
      : createSessionRecord(video, videoId, targetPlaylistId, targetPlaylistIndex, timestamp);

    await requestToPromise(sessions.put(session));
    return { session, playlist };
  });
}

/* -------------------------------------------------------------------------- */
/* Basic reads                                                                */
/* -------------------------------------------------------------------------- */

export async function getSession(sessionId: string): Promise<SessionRecord | null> {
  if (typeof sessionId !== 'string' || sessionId.length === 0) return null;
  return runTransaction([STORE_NAMES.sessions], 'readonly', async (tx) => {
    const record = await getRecord<SessionRecord>(tx.objectStore(STORE_NAMES.sessions), sessionId);
    return record ? normalizeSessionOptions(record) : null;
  });
}

/**
 * Updates session options (transcript mode, note language, input language
 * override, detected language). Missing fields/values keep their current
 * (normalized) value. Returns the updated record, or null when missing.
 */
export async function updateSessionOptions(
  sessionId: string,
  patch: {
    detectedLanguage?: string | null;
    inputLanguageOverride?: InputLanguageOverride;
    transcriptMode?: TranscriptMode;
    noteLanguage?: string;
  },
): Promise<SessionRecord | null> {
  if (typeof sessionId !== 'string' || sessionId.length === 0) return null;
  const safePatch = patch && typeof patch === 'object' ? patch : {};
  return runTransaction([STORE_NAMES.sessions], 'readwrite', async (tx) => {
    const sessions = tx.objectStore(STORE_NAMES.sessions);
    const existing = await getRecord<SessionRecord>(sessions, sessionId);
    if (!existing) return null;
    const current = normalizeSessionOptions(existing);
    const updated: SessionRecord = {
      ...current,
      detectedLanguage:
        'detectedLanguage' in safePatch
          ? normalizeDetectedLanguage(safePatch.detectedLanguage)
          : current.detectedLanguage,
      inputLanguageOverride:
        safePatch.inputLanguageOverride !== undefined
          ? normalizeInputLanguage(safePatch.inputLanguageOverride)
          : current.inputLanguageOverride,
      transcriptMode:
        safePatch.transcriptMode !== undefined
          ? normalizeTranscriptMode(safePatch.transcriptMode)
          : current.transcriptMode,
      noteLanguage:
        safePatch.noteLanguage !== undefined
          ? normalizeNoteLanguage(safePatch.noteLanguage)
          : current.noteLanguage,
      updatedAt: nowIso(),
    };
    await requestToPromise(sessions.put(updated));
    return updated;
  });
}

export async function getPlaylist(playlistId: string): Promise<PlaylistRecord | null> {
  if (typeof playlistId !== 'string' || playlistId.length === 0) return null;
  return runTransaction([STORE_NAMES.playlists], 'readonly', async (tx) => {
    const record = await getRecord<PlaylistRecord>(tx.objectStore(STORE_NAMES.playlists), playlistId);
    return record ?? null;
  });
}

/** All playlists, most recently updated first (ties broken by id). */
export async function getAllPlaylists(): Promise<PlaylistRecord[]> {
  return runTransaction([STORE_NAMES.playlists], 'readonly', async (tx) => {
    const playlists = await getAllRecords<PlaylistRecord>(tx.objectStore(STORE_NAMES.playlists));
    return playlists.sort((a, b) => compareTimestampsDesc(a.updatedAt, b.updatedAt) || a.id.localeCompare(b.id));
  });
}

/* -------------------------------------------------------------------------- */
/* Audio chunks                                                               */
/* -------------------------------------------------------------------------- */

/**
 * Persists a raw audio chunk. Chunk ids are deterministic, so a duplicate put
 * simply overwrites the same record (idempotent and safe to retry).
 */
export async function storeAudioChunk(record: AudioChunkRecord): Promise<void> {
  if (!record || typeof record !== 'object') {
    throw new Error('storeAudioChunk requires a chunk record');
  }
  const id = cleanText(record.id);
  if (id === null) throw new Error('storeAudioChunk requires a non-empty chunk id');
  if (cleanText(record.sessionId) === null) throw new Error(`Audio chunk "${id}" is missing a sessionId`);
  if (typeof record.startTime !== 'number' || !Number.isFinite(record.startTime)) {
    throw new Error(`Audio chunk "${id}" has a non-finite startTime`);
  }
  if (typeof record.endTime !== 'number' || !Number.isFinite(record.endTime)) {
    throw new Error(`Audio chunk "${id}" has a non-finite endTime`);
  }

  await runTransaction([STORE_NAMES.audioChunks], 'readwrite', async (tx) => {
    await requestToPromise(tx.objectStore(STORE_NAMES.audioChunks).put(record));
  });
}

/**
 * Folds a chunk's time range into the session's buffered stats.
 *
 * Runs in one readwrite transaction over audioChunks + sessions. It is safe to
 * call twice for the same chunk: the range merge is idempotent and
 * `isNewChunk` tells the caller whether this chunk id was already persisted.
 */
export async function applyChunkStats(
  sessionId: string,
  range: { startTime: number; endTime: number },
  chunkId: string,
): Promise<{ session: SessionRecord | null; chunkCount: number; isNewChunk: boolean }> {
  const normalizedSessionId = cleanText(sessionId);
  if (normalizedSessionId === null) throw new Error('applyChunkStats requires a non-empty sessionId');
  const normalizedChunkId = cleanText(chunkId);
  if (normalizedChunkId === null) throw new Error('applyChunkStats requires a non-empty chunkId');

  const startTime = typeof range?.startTime === 'number' ? range.startTime : Number.NaN;
  const endTime = typeof range?.endTime === 'number' ? range.endTime : Number.NaN;

  return runTransaction([STORE_NAMES.audioChunks, STORE_NAMES.sessions], 'readwrite', async (tx) => {
    const chunks = tx.objectStore(STORE_NAMES.audioChunks);
    const sessions = tx.objectStore(STORE_NAMES.sessions);

    const existingChunk = await getRecord<AudioChunkRecord>(chunks, normalizedChunkId);
    const isNewChunk = existingChunk === undefined;

    const session = await getRecord<SessionRecord>(sessions, normalizedSessionId);
    let updatedSession: SessionRecord | null = null;

    if (session) {
      const existingRanges = Array.isArray(session.watchedRanges) ? session.watchedRanges : [];
      const { ranges, totalBufferedSeconds } = addRangeToRanges(existingRanges, startTime, endTime);
      updatedSession = normalizeSessionOptions({
        ...session,
        status: 'buffering',
        watchedRanges: ranges,
        totalBufferedSeconds,
        updatedAt: nowIso(),
      });
      await requestToPromise(sessions.put(updatedSession));
    }

    const chunkCount = await countRecords(chunks.index(SESSION_ID_INDEX), normalizedSessionId);
    return { session: updatedSession, chunkCount, isNewChunk };
  });
}

/**
 * Rebuilds a session's buffered ranges from the persisted audio chunks.
 * Status is only changed when `opts.status` is supplied; `updatedAt` is bumped
 * unless `opts.touch === false`.
 */
export async function recomputeSessionStats(
  sessionId: string,
  opts?: { status?: SessionStatus; touch?: boolean },
): Promise<{ session: SessionRecord | null; chunkCount: number }> {
  if (cleanText(sessionId) === null) throw new Error('recomputeSessionStats requires a non-empty sessionId');
  const touch = opts?.touch !== false;

  return runTransaction([STORE_NAMES.audioChunks, STORE_NAMES.sessions], 'readwrite', async (tx) => {
    const chunks = tx.objectStore(STORE_NAMES.audioChunks);
    const sessions = tx.objectStore(STORE_NAMES.sessions);

    const session = await getRecord<SessionRecord>(sessions, sessionId);
    const records = await getAllRecords<AudioChunkRecord>(chunks.index(SESSION_ID_INDEX), sessionId);
    const chunkCount = records.length;

    if (!session) {
      return { session: null, chunkCount };
    }

    const watchedRanges: TimeRange[] = mergeWatchedRanges(
      records.map((chunk) => [chunk.startTime, chunk.endTime] as const),
    );
    const updated: SessionRecord = normalizeSessionOptions({
      ...session,
      watchedRanges,
      totalBufferedSeconds: sumRanges(watchedRanges),
      status: opts?.status ?? session.status,
      updatedAt: touch ? nowIso() : session.updatedAt,
    });
    await requestToPromise(sessions.put(updated));
    return { session: updated, chunkCount };
  });
}

/** Marks a session as paused unless it already has a generated note. */
export async function markSessionPaused(sessionId: string): Promise<SessionRecord | null> {
  if (typeof sessionId !== 'string' || sessionId.length === 0) return null;
  return runTransaction([STORE_NAMES.sessions], 'readwrite', async (tx) => {
    const sessions = tx.objectStore(STORE_NAMES.sessions);
    const existing = await getRecord<SessionRecord>(sessions, sessionId);
    if (!existing) return null;

    const updated: SessionRecord = normalizeSessionOptions({
      ...existing,
      status: existing.status === 'noted' ? 'noted' : 'paused',
      updatedAt: nowIso(),
    });
    await requestToPromise(sessions.put(updated));
    return updated;
  });
}

function compareChunks(a: AudioChunkRecord, b: AudioChunkRecord): number {
  const startA = Number.isFinite(a.startTime) ? a.startTime : 0;
  const startB = Number.isFinite(b.startTime) ? b.startTime : 0;
  if (startA !== startB) return startA - startB;
  const byCreated = compareTimestampsAsc(a.createdAt, b.createdAt);
  if (byCreated !== 0) return byCreated;
  const seqA = Number.isFinite(a.seq) ? a.seq : 0;
  const seqB = Number.isFinite(b.seq) ? b.seq : 0;
  if (seqA !== seqB) return seqA - seqB;
  return String(a.id).localeCompare(String(b.id));
}

/** All chunks for a session (including blobs), ordered by startTime, createdAt, seq. */
export async function getChunksForSession(sessionId: string): Promise<AudioChunkRecord[]> {
  if (typeof sessionId !== 'string' || sessionId.length === 0) return [];
  return runTransaction([STORE_NAMES.audioChunks], 'readonly', async (tx) => {
    const index = tx.objectStore(STORE_NAMES.audioChunks).index(SESSION_TIME_INDEX);
    const records = await getAllRecords<AudioChunkRecord>(index, sessionTimeRange(sessionId));
    return records.sort(compareChunks);
  });
}

/** Persisted runtime field. Derived-cache fields are intentionally not stored. */
export type AudioChunkCachePatch = Partial<
  Pick<
    AudioChunkRecord,
    | 'transcriptStatus'
    | 'transcriptText'
    | 'transcriptSegments'
    | 'transcriptLanguage'
    | 'transcriptionAttempts'
    | 'transcriptionError'
  >
>;

/**
 * Merges transcription-cache fields into an existing chunk without touching its
 * audio Blob. Unknown chunk ids return null. `updatedAt` is always refreshed.
 */
export async function updateChunkTranscription(
  chunkId: string,
  patch: AudioChunkCachePatch,
): Promise<AudioChunkRecord | null> {
  const id = cleanText(chunkId);
  if (id === null) return null;
  const safePatch = patch && typeof patch === 'object' ? patch : {};
  return runTransaction([STORE_NAMES.audioChunks], 'readwrite', async (tx) => {
    const chunks = tx.objectStore(STORE_NAMES.audioChunks);
    const existing = await getRecord<AudioChunkRecord>(chunks, id);
    if (!existing) return null;
    const updated: AudioChunkRecord = {
      ...existing,
      updatedAt: nowIso(),
    };
    if (safePatch.transcriptStatus !== undefined) {
      if (CHUNK_TRANSCRIPT_STATUSES.has(safePatch.transcriptStatus)) {
        updated.transcriptStatus = safePatch.transcriptStatus as ChunkTranscriptStatus;
      }
    }
    if (safePatch.transcriptText !== undefined) {
      updated.transcriptText = typeof safePatch.transcriptText === 'string' ? safePatch.transcriptText : '';
    }
    if ('transcriptSegments' in safePatch) {
      updated.transcriptSegments = safePatch.transcriptSegments
        ? sanitizeCachedSegments(safePatch.transcriptSegments)
        : undefined;
      if (updated.transcriptSegments === undefined) delete updated.transcriptSegments;
    }
    if ('transcriptLanguage' in safePatch) {
      updated.transcriptLanguage = cleanText(safePatch.transcriptLanguage);
    }
    if (safePatch.transcriptionAttempts !== undefined) {
      updated.transcriptionAttempts = toNonNegativeInt(safePatch.transcriptionAttempts);
    }
    if ('transcriptionError' in safePatch) {
      updated.transcriptionError = cleanText(safePatch.transcriptionError);
    }
    await requestToPromise(chunks.put(updated));
    return updated;
  });
}

/** Loads a single audio chunk (with Blob) by id, or null when missing. */
export async function getAudioChunk(chunkId: string): Promise<AudioChunkRecord | null> {
  if (typeof chunkId !== 'string' || chunkId.length === 0) return null;
  return runTransaction([STORE_NAMES.audioChunks], 'readonly', async (tx) => {
    const record = await getRecord<AudioChunkRecord>(tx.objectStore(STORE_NAMES.audioChunks), chunkId);
    return record ?? null;
  });
}

/** Chunks for a session, optionally filtered to one transcript status. */
export async function getChunksByStatus(
  sessionId: string,
  statuses?: ChunkTranscriptStatus | readonly ChunkTranscriptStatus[],
): Promise<AudioChunkRecord[]> {
  const chunks = await getChunksForSession(sessionId);
  if (statuses === undefined) return chunks;
  const wanted = new Set<ChunkTranscriptStatus>(Array.isArray(statuses) ? statuses : [statuses as ChunkTranscriptStatus]);
  return chunks.filter((chunk) => chunk.transcriptStatus !== undefined && wanted.has(chunk.transcriptStatus));
}

/** Preview text from the most recently transcribed chunk of a session ('' when none). */
export async function getTranscriptPreviewForSession(sessionId: string, maxChars = 200): Promise<string> {
  const chunks = await getChunksForSession(sessionId);
  for (let i = chunks.length - 1; i >= 0; i -= 1) {
    const chunk = chunks[i];
    if (chunk && chunk.transcriptStatus === 'done') {
      const text = cleanText(chunk.transcriptText);
      if (text !== null) {
        const limit = Math.max(1, Math.floor(maxChars));
        return text.length > limit ? text.slice(0, limit) : text;
      }
    }
  }
  return '';
}

/** Explicit, Blob-free projection of a stored chunk. */
export function toAudioChunkSummary(record: AudioChunkRecord): AudioChunkSummary {
  const summary: AudioChunkSummary = {
    id: record.id,
    sessionId: record.sessionId,
    runId: record.runId,
    seq: record.seq,
    startTime: record.startTime,
    endTime: record.endTime,
    mimeType: record.mimeType,
    byteSize: record.byteSize,
    createdAt: record.createdAt,
  };
  if (record.transcriptStatus !== undefined) summary.transcriptStatus = record.transcriptStatus;
  if (record.transcriptText !== undefined) summary.transcriptText = record.transcriptText;
  if (record.transcriptSegments !== undefined) summary.transcriptSegments = record.transcriptSegments;
  if (record.transcriptLanguage !== undefined) summary.transcriptLanguage = record.transcriptLanguage;
  if (record.transcriptionAttempts !== undefined) summary.transcriptionAttempts = record.transcriptionAttempts;
  if (record.transcriptionError !== undefined) summary.transcriptionError = record.transcriptionError;
  if (record.updatedAt !== undefined) summary.updatedAt = record.updatedAt;
  return summary;
}

/** Chunk metadata only (never includes the audio Blob). */
export async function getChunkSummariesForSession(sessionId: string): Promise<AudioChunkSummary[]> {
  const chunks = await getChunksForSession(sessionId);
  return chunks.map(toAudioChunkSummary);
}

export async function countChunks(sessionId: string): Promise<number> {
  if (typeof sessionId !== 'string' || sessionId.length === 0) return 0;
  return runTransaction([STORE_NAMES.audioChunks], 'readonly', async (tx) => {
    return countRecords(tx.objectStore(STORE_NAMES.audioChunks).index(SESSION_ID_INDEX), sessionId);
  });
}

/* -------------------------------------------------------------------------- */
/* Frames                                                                     */
/* -------------------------------------------------------------------------- */

export interface AddFrameInput {
  sessionId: string;
  timestamp: number;
  dataUrl: string;
  mimeType: string;
  width: number;
  height: number;
  triggerReason: FrameTriggerReason;
  sizeBytes?: number;
  id?: string;
  createdAt?: string;
}

/**
 * Estimates decoded byte size from a data URL. Base64 payloads are converted
 * with the standard 3-bytes-per-4-chars formula; other payloads fall back to
 * their character length.
 */
export function estimateDataUrlBytes(dataUrl: string): number {
  if (typeof dataUrl !== 'string' || dataUrl.length === 0) return 0;
  const comma = dataUrl.indexOf(',');
  const header = comma >= 0 ? dataUrl.slice(0, comma) : '';
  const payload = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  const isBase64 = /;base64$/i.test(header) || (comma < 0 && /^[A-Za-z0-9+/=\s]+$/.test(payload));
  if (!isBase64) return payload.length;

  const clean = payload.replace(/\s+/g, '');
  const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
}

export async function addFrame(input: AddFrameInput): Promise<FrameRecord> {
  if (!input || typeof input !== 'object') throw new Error('addFrame requires a frame input');
  const sessionId = cleanText(input.sessionId);
  if (sessionId === null) throw new Error('addFrame requires a non-empty sessionId');
  if (typeof input.dataUrl !== 'string' || input.dataUrl.length === 0) {
    throw new Error('addFrame requires a non-empty dataUrl');
  }
  if (typeof input.timestamp !== 'number' || !Number.isFinite(input.timestamp)) {
    throw new Error('addFrame requires a finite timestamp');
  }

  const record: FrameRecord = {
    id: cleanText(input.id) ?? randomId('frame'),
    sessionId,
    timestamp: Math.max(0, input.timestamp),
    dataUrl: input.dataUrl,
    mimeType: cleanText(input.mimeType) ?? 'image/jpeg',
    width: toNonNegativeInt(input.width),
    height: toNonNegativeInt(input.height),
    sizeBytes:
      typeof input.sizeBytes === 'number' && Number.isFinite(input.sizeBytes) && input.sizeBytes >= 0
        ? Math.round(input.sizeBytes)
        : estimateDataUrlBytes(input.dataUrl),
    triggerReason: input.triggerReason,
    createdAt: normalizeTimestamp(input.createdAt),
  };

  await runTransaction([STORE_NAMES.frames], 'readwrite', async (tx) => {
    await requestToPromise(tx.objectStore(STORE_NAMES.frames).put(record));
  });
  return record;
}

function compareFrames(a: FrameRecord, b: FrameRecord): number {
  const timeA = Number.isFinite(a.timestamp) ? a.timestamp : 0;
  const timeB = Number.isFinite(b.timestamp) ? b.timestamp : 0;
  if (timeA !== timeB) return timeA - timeB;
  const byCreated = compareTimestampsAsc(a.createdAt, b.createdAt);
  if (byCreated !== 0) return byCreated;
  return String(a.id).localeCompare(String(b.id));
}

/** Frames for a session, ordered by video timestamp then creation time. */
export async function getFramesForSession(sessionId: string): Promise<FrameRecord[]> {
  if (typeof sessionId !== 'string' || sessionId.length === 0) return [];
  return runTransaction([STORE_NAMES.frames], 'readonly', async (tx) => {
    const index = tx.objectStore(STORE_NAMES.frames).index(SESSION_ID_INDEX);
    const frames = await getAllRecords<FrameRecord>(index, sessionId);
    return frames.sort(compareFrames);
  });
}

/* -------------------------------------------------------------------------- */
/* Notes                                                                      */
/* -------------------------------------------------------------------------- */

export interface SaveNoteInput {
  sessionId: string;
  title: string;
  contentMarkdown: string;
  timelineEntries: TimelineEntry[];
  reviewQuestions: ReviewQuestion[];
  status: NoteStatus;
  provider: string;
  chunkCount: number;
  keptMomentCount: number;
  skippedMomentCount: number;
  frameIds: string[];
  generatedAt?: string;
  /** Target language of the note content. Defaults to the session's noteLanguage or 'en-IN'. */
  language?: string;
  translationSource?: TranslationSource | null;
  /** Timestamp for this note version. Defaults to generatedAt. */
  versionTimestamp?: string;
  /** Concept tags returned alongside the note; merged into the session's concepts. */
  concepts?: string[];
  /** Quiz items returned alongside the note; upserted into the quizCards store. */
  quiz?: QuizQuestionDraft[];
}

export function noteIdFor(sessionId: string, version: number): string {
  return `note_${sessionId}_v${version}`;
}

function normalizeTimelineEntry(entry: TimelineEntry): TimelineEntry {
  const startTime = typeof entry?.startTime === 'number' && Number.isFinite(entry.startTime) ? entry.startTime : 0;
  const endTime = typeof entry?.endTime === 'number' && Number.isFinite(entry.endTime) ? entry.endTime : startTime;
  return {
    startTime,
    endTime,
    takeaway: typeof entry?.takeaway === 'string' ? entry.takeaway : '',
    frameId: cleanText(entry?.frameId),
  };
}

function normalizeReviewQuestion(question: ReviewQuestion): ReviewQuestion {
  return {
    question: typeof question?.question === 'string' ? question.question : '',
    timestamp:
      typeof question?.timestamp === 'number' && Number.isFinite(question.timestamp)
        ? question.timestamp
        : null,
  };
}

/**
 * Saves a new note version (`max version + 1`) and marks the session as
 * `noted` in the same transaction. Throws `Error('Session not found')` when the
 * session does not exist so notes can never become orphans.
 */
export async function saveNote(input: SaveNoteInput): Promise<NoteRecord> {
  if (!input || typeof input !== 'object') throw new Error('saveNote requires a note input');
  const sessionId = cleanText(input.sessionId);
  if (sessionId === null) throw new Error('saveNote requires a non-empty sessionId');

  const generatedAt = normalizeTimestamp(input.generatedAt);
  const versionTimestamp =
    typeof input.versionTimestamp === 'string' && input.versionTimestamp.trim().length > 0
      ? normalizeTimestamp(input.versionTimestamp)
      : generatedAt;
  const savedAt = nowIso();

  return runTransaction([STORE_NAMES.notes, STORE_NAMES.sessions, STORE_NAMES.quizCards], 'readwrite', async (tx) => {
    const notes = tx.objectStore(STORE_NAMES.notes);
    const sessions = tx.objectStore(STORE_NAMES.sessions);

    const session = await getRecord<SessionRecord>(sessions, sessionId);
    if (!session) throw new Error('Session not found');

    const existingNotes = await getAllRecords<NoteRecord>(notes.index(SESSION_ID_INDEX), sessionId);
    let maxVersion = 0;
    for (const existing of existingNotes) {
      if (typeof existing.version === 'number' && Number.isFinite(existing.version)) {
        maxVersion = Math.max(maxVersion, Math.floor(existing.version));
      }
    }
    const version = maxVersion + 1;

    const frameIds: string[] = [];
    const seenFrameIds = new Set<string>();
    if (Array.isArray(input.frameIds)) {
      for (const frameId of input.frameIds) {
        if (typeof frameId !== 'string' || frameId.length === 0 || seenFrameIds.has(frameId)) continue;
        seenFrameIds.add(frameId);
        frameIds.push(frameId);
      }
    }

    const note: NoteRecord = {
      id: noteIdFor(sessionId, version),
      sessionId,
      version,
      status: input.status === 'draft' ? 'draft' : 'final',
      contentMarkdown: typeof input.contentMarkdown === 'string' ? input.contentMarkdown : '',
      timelineEntries: Array.isArray(input.timelineEntries)
        ? input.timelineEntries.map(normalizeTimelineEntry)
        : [],
      reviewQuestions: Array.isArray(input.reviewQuestions)
        ? input.reviewQuestions.map(normalizeReviewQuestion)
        : [],
      generatedAt,
      provider: typeof input.provider === 'string' ? input.provider : '',
      title: typeof input.title === 'string' ? input.title : '',
      chunkCount: toNonNegativeInt(input.chunkCount),
      keptMomentCount: toNonNegativeInt(input.keptMomentCount),
      skippedMomentCount: toNonNegativeInt(input.skippedMomentCount),
      frameIds,
      language: cleanText(input.language) ?? normalizeNoteLanguage(session.noteLanguage),
      translationSource: normalizeTranslationSource(input.translationSource),
      versionTimestamp,
    };

    await requestToPromise(notes.put(note));

    // Piggybacked quiz items: upsert by deterministic question id, preserving
    // any study status the user already assigned to the same question.
    const incomingQuiz = normalizeQuizDrafts(input.quiz);
    if (incomingQuiz.length > 0) {
      const quizStore = tx.objectStore(STORE_NAMES.quizCards);
      const existingCards = await getAllRecords<QuizCardRecord>(
        quizStore.index(SESSION_ID_INDEX),
        sessionId,
      );
      const existingById = new Map(existingCards.map((card) => [card.id, card]));
      for (const entry of incomingQuiz) {
        const id = quizCardId(sessionId, entry.question);
        const existing = existingById.get(id);
        const record: QuizCardRecord = {
          id,
          sessionId,
          question: entry.question,
          answer: entry.answer ?? '',
          timestampSec: entry.timestampSec ?? null,
          status: existing ? normalizeQuizStatus(existing.status) : 'new',
          createdAt: existing?.createdAt ?? savedAt,
          updatedAt: savedAt,
        };
        await requestToPromise(quizStore.put(record));
      }
    }

    // Merge returned concepts with any existing/manual concepts (stable order).
    const incomingConcepts = normalizeConcepts(input.concepts);
    const concepts =
      incomingConcepts.length > 0
        ? normalizeConcepts([...(session.concepts ?? []), ...incomingConcepts])
        : normalizeConcepts(session.concepts);
    const updatedSession: SessionRecord = {
      ...normalizeSessionOptions(session),
      status: 'noted',
      concepts,
      updatedAt: savedAt,
    };
    await requestToPromise(sessions.put(updatedSession));
    return note;
  });
}

function normalizeQuizDrafts(raw: unknown): QuizQuestionDraft[] {
  if (!Array.isArray(raw)) return [];
  const out: QuizQuestionDraft[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const candidate = item as { question?: unknown; answer?: unknown; timestampSec?: unknown };
    const question = cleanText(candidate.question);
    if (!question) continue;
    const key = question.toLowerCase().replace(/\s+/g, ' ');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      question,
      answer: typeof candidate.answer === 'string' ? candidate.answer.trim() : '',
      timestampSec: normalizeTimestampSec(candidate.timestampSec),
    });
    if (out.length >= 40) break;
  }
  return out;
}

function compareNotesNewestFirst(a: NoteRecord, b: NoteRecord): number {
  const versionA = Number.isFinite(a.version) ? a.version : 0;
  const versionB = Number.isFinite(b.version) ? b.version : 0;
  if (versionA !== versionB) return versionB - versionA;
  const byGenerated = compareTimestampsDesc(a.generatedAt, b.generatedAt);
  if (byGenerated !== 0) return byGenerated;
  return String(b.id).localeCompare(String(a.id));
}

/** Every note version for a session, newest version first. */
export async function getNotesForSession(sessionId: string): Promise<NoteRecord[]> {
  if (typeof sessionId !== 'string' || sessionId.length === 0) return [];
  return runTransaction([STORE_NAMES.notes], 'readonly', async (tx) => {
    const index = tx.objectStore(STORE_NAMES.notes).index(SESSION_ID_INDEX);
    const notes = await getAllRecords<NoteRecord>(index, sessionId);
    return notes.sort(compareNotesNewestFirst);
  });
}

export async function getLatestNote(sessionId: string): Promise<NoteRecord | null> {
  const notes = await getNotesForSession(sessionId);
  return notes[0] ?? null;
}

/* -------------------------------------------------------------------------- */
/* Library & detail views                                                     */
/* -------------------------------------------------------------------------- */

function compareItemsByUpdatedDesc(a: SessionLibraryItem, b: SessionLibraryItem): number {
  return compareTimestampsDesc(a.updatedAt, b.updatedAt) || a.id.localeCompare(b.id);
}

/**
 * Library tree for the side panel. Each session appears exactly once:
 * 1. inside its playlist (in `videoIds` order, then any leftover sessions that
 *    point at that playlist but are missing from `videoIds`), or
 * 2. under `standalone` (sessions with `playlistId === null`, plus any session
 *    whose playlist record no longer exists so data never disappears).
 */
export async function getLibraryData(): Promise<LibraryData> {
  return runTransaction(ALL_STORES, 'readonly', async (tx) => {
    const playlistsStore = tx.objectStore(STORE_NAMES.playlists);
    const sessionsStore = tx.objectStore(STORE_NAMES.sessions);
    const chunksIndex = tx.objectStore(STORE_NAMES.audioChunks).index(SESSION_ID_INDEX);
    const framesIndex = tx.objectStore(STORE_NAMES.frames).index(SESSION_ID_INDEX);
    const notesIndex = tx.objectStore(STORE_NAMES.notes).index(SESSION_ID_INDEX);

    const playlists = await getAllRecords<PlaylistRecord>(playlistsStore);
    const sessions = await getAllRecords<SessionRecord>(sessionsStore);

    const items = new Map<string, SessionLibraryItem>();
    await Promise.all(
      sessions.map(async (session) => {
        const [chunkCount, frameCount, notes] = await Promise.all([
          countRecords(chunksIndex, session.id),
          countRecords(framesIndex, session.id),
          getAllRecords<NoteRecord>(notesIndex, session.id),
        ]);

        let latestNoteVersion: number | null = null;
        for (const note of notes) {
          if (typeof note.version === 'number' && Number.isFinite(note.version)) {
            const version = Math.floor(note.version);
            if (latestNoteVersion === null || version > latestNoteVersion) latestNoteVersion = version;
          }
        }

        const item: SessionLibraryItem = {
          ...normalizeSessionOptions(session),
          watchedRanges: Array.isArray(session.watchedRanges) ? session.watchedRanges : [],
          totalBufferedSeconds:
            typeof session.totalBufferedSeconds === 'number' && Number.isFinite(session.totalBufferedSeconds)
              ? session.totalBufferedSeconds
              : 0,
          chunkCount,
          frameCount,
          noteCount: notes.length,
          latestNoteVersion,
        };
        items.set(session.id, item);
      }),
    );

    playlists.sort((a, b) => compareTimestampsDesc(a.updatedAt, b.updatedAt) || a.id.localeCompare(b.id));

    const used = new Set<string>();
    const groups: PlaylistLibraryGroup[] = playlists.map((playlist) => {
      const ordered: SessionLibraryItem[] = [];
      const videoIds = Array.isArray(playlist.videoIds) ? playlist.videoIds : [];
      for (const videoId of videoIds) {
        if (typeof videoId !== 'string' || videoId.length === 0) continue;
        const item = items.get(sessionIdForVideo(videoId));
        // Tolerate orphan ids and stale references: a session only appears in
        // the playlist that is currently its home.
        if (!item || used.has(item.id) || item.playlistId !== playlist.id) continue;
        used.add(item.id);
        ordered.push(item);
      }
      return { playlist, sessions: ordered };
    });

    const groupsById = new Map<string, PlaylistLibraryGroup>();
    for (const group of groups) groupsById.set(group.playlist.id, group);

    // Leftover sessions that point at an existing playlist but were not found
    // through its `videoIds` list.
    const leftoversByPlaylist = new Map<string, SessionLibraryItem[]>();
    for (const item of items.values()) {
      if (used.has(item.id)) continue;
      const playlistId = resolvePlaylistId(item.playlistId);
      if (playlistId === null) continue;
      const bucket = leftoversByPlaylist.get(playlistId);
      if (bucket) bucket.push(item);
      else leftoversByPlaylist.set(playlistId, [item]);
    }
    for (const [playlistId, leftovers] of leftoversByPlaylist) {
      const group = groupsById.get(playlistId);
      if (!group) continue; // Dangling playlistId: surfaced under standalone below.
      leftovers.sort(compareItemsByUpdatedDesc);
      for (const item of leftovers) {
        used.add(item.id);
        group.sessions.push(item);
      }
    }

    const standalone: SessionLibraryItem[] = [];
    for (const item of items.values()) {
      if (used.has(item.id)) continue;
      used.add(item.id);
      standalone.push(item);
    }
    standalone.sort(compareItemsByUpdatedDesc);

    return { playlists: groups, standalone, generatedAt: nowIso() };
  });
}

/** Full detail view for a session. Audio blobs are never included. */
export async function getSessionDetail(sessionId: string): Promise<SessionDetail | null> {
  if (typeof sessionId !== 'string' || sessionId.length === 0) return null;

  return runTransaction(ALL_STORES, 'readonly', async (tx) => {
    const sessions = tx.objectStore(STORE_NAMES.sessions);
    const session = await getRecord<SessionRecord>(sessions, sessionId);
    if (!session) return null;

    const playlistId = resolvePlaylistId(session.playlistId);
    const chunksIndex = tx.objectStore(STORE_NAMES.audioChunks).index(SESSION_TIME_INDEX);
    const framesIndex = tx.objectStore(STORE_NAMES.frames).index(SESSION_ID_INDEX);
    const notesIndex = tx.objectStore(STORE_NAMES.notes).index(SESSION_ID_INDEX);

    const [playlist, chunkRecords, frames, notes] = await Promise.all([
      playlistId !== null
        ? getRecord<PlaylistRecord>(tx.objectStore(STORE_NAMES.playlists), playlistId)
        : Promise.resolve<PlaylistRecord | undefined>(undefined),
      getAllRecords<AudioChunkRecord>(chunksIndex, sessionTimeRange(sessionId)),
      getAllRecords<FrameRecord>(framesIndex, sessionId),
      getAllRecords<NoteRecord>(notesIndex, sessionId),
    ]);

    const sortedNotes = notes.sort(compareNotesNewestFirst);
    const chunks: AudioChunkSummary[] = chunkRecords.sort(compareChunks).map(toAudioChunkSummary);

    return {
      session: normalizeSessionOptions(session),
      playlist: playlist ?? null,
      chunks,
      frames: frames.sort(compareFrames),
      notes: sortedNotes,
      latestNote: sortedNotes[0] ?? null,
    };
  });
}

/* -------------------------------------------------------------------------- */
/* Maintenance                                                                */
/* -------------------------------------------------------------------------- */

/**
 * Empties every object store in a single readwrite transaction. The shared
 * connection stays open and usable afterwards.
 */
export async function clearAllData(): Promise<void> {
  await runTransaction(ALL_STORES, 'readwrite', async (tx) => {
    await Promise.all(
      ALL_STORES.map((name) => requestToPromise<undefined>(tx.objectStore(name).clear())),
    );
  });
}


/* -------------------------------------------------------------------------- */
/* CRUD: sessions, playlists, notes, quiz cards, chat messages                */
/* -------------------------------------------------------------------------- */

/** Renames a session's title (the user-facing video/note title). */
export async function renameSession(sessionId: string, title: string): Promise<SessionRecord | null> {
  if (typeof sessionId !== 'string' || sessionId.length === 0) return null;
  const nextTitle = cleanText(title);
  if (nextTitle === null) return null;
  return runTransaction([STORE_NAMES.sessions], 'readwrite', async (tx) => {
    const sessions = tx.objectStore(STORE_NAMES.sessions);
    const existing = await getRecord<SessionRecord>(sessions, sessionId);
    if (!existing) return null;
    const updated: SessionRecord = { ...normalizeSessionOptions(existing), title: nextTitle.slice(0, 300), updatedAt: nowIso() };
    await requestToPromise(sessions.put(updated));
    return updated;
  });
}

/**
 * Deletes a session and everything scoped to it (chunks, frames, notes, quiz
 * cards). It is also removed from its playlist's videoIds; an emptied playlist
 * record is deleted too. Returns false when the session did not exist.
 */
export async function deleteSession(sessionId: string): Promise<boolean> {
  if (typeof sessionId !== 'string' || sessionId.length === 0) return false;
  return runTransaction(
    [STORE_NAMES.sessions, STORE_NAMES.audioChunks, STORE_NAMES.frames, STORE_NAMES.notes, STORE_NAMES.quizCards, STORE_NAMES.playlists],
    'readwrite',
    async (tx) => {
      const sessions = tx.objectStore(STORE_NAMES.sessions);
      const existing = await getRecord<SessionRecord>(sessions, sessionId);
      if (!existing) return false;
      const timestamp = nowIso();

      const deleteByIndex = async (storeName: StoreName, indexName: string): Promise<void> => {
        const store = tx.objectStore(storeName);
        const keys = await requestToPromise<IDBValidKey[]>(store.index(indexName).getAllKeys(sessionId));
        for (const key of keys) await requestToPromise<undefined>(store.delete(key));
      };
      await deleteByIndex(STORE_NAMES.audioChunks, SESSION_ID_INDEX);
      await deleteByIndex(STORE_NAMES.frames, SESSION_ID_INDEX);
      await deleteByIndex(STORE_NAMES.notes, SESSION_ID_INDEX);
      await deleteByIndex(STORE_NAMES.quizCards, SESSION_ID_INDEX);
      await requestToPromise<undefined>(sessions.delete(sessionId));

      const playlists = tx.objectStore(STORE_NAMES.playlists);
      const playlistId = resolvePlaylistId(existing.playlistId);
      if (playlistId !== null) {
        const playlist = await getRecord<PlaylistRecord>(playlists, playlistId);
        if (playlist) {
          const videoIds = (Array.isArray(playlist.videoIds) ? playlist.videoIds : []).filter(
            (id) => id !== existing.videoId,
          );
          if (videoIds.length === 0) {
            await requestToPromise<undefined>(playlists.delete(playlistId));
          } else if (videoIds.length !== playlist.videoIds.length) {
            await requestToPromise(playlists.put({ ...playlist, videoIds, updatedAt: timestamp }));
          }
        }
      }
      return true;
    },
  );
}

/** Replaces a session's concept tags with a normalized, deduped list. */
export async function setSessionConcepts(sessionId: string, concepts: readonly string[]): Promise<SessionRecord | null> {
  if (typeof sessionId !== 'string' || sessionId.length === 0) return null;
  const next = normalizeConcepts(concepts);
  return runTransaction([STORE_NAMES.sessions], 'readwrite', async (tx) => {
    const sessions = tx.objectStore(STORE_NAMES.sessions);
    const existing = await getRecord<SessionRecord>(sessions, sessionId);
    if (!existing) return null;
    const updated: SessionRecord = { ...normalizeSessionOptions(existing), concepts: next, updatedAt: nowIso() };
    await requestToPromise(sessions.put(updated));
    return updated;
  });
}

/** Adds one manually-entered concept tag (idempotent). */
export async function addSessionConcept(sessionId: string, concept: string): Promise<SessionRecord | null> {
  if (typeof sessionId !== 'string' || sessionId.length === 0) return null;
  const normalized = normalizeConcept(concept);
  if (!normalized) return getSession(sessionId);
  return runTransaction([STORE_NAMES.sessions], 'readwrite', async (tx) => {
    const sessions = tx.objectStore(STORE_NAMES.sessions);
    const existing = await getRecord<SessionRecord>(sessions, sessionId);
    if (!existing) return null;
    const concepts = normalizeConcepts([...(existing.concepts ?? []), normalized]);
    const updated: SessionRecord = { ...normalizeSessionOptions(existing), concepts, updatedAt: nowIso() };
    await requestToPromise(sessions.put(updated));
    return updated;
  });
}

/** Removes one concept tag from a session (no-op when absent). */
export async function removeSessionConcept(sessionId: string, concept: string): Promise<SessionRecord | null> {
  if (typeof sessionId !== 'string' || sessionId.length === 0) return null;
  const normalized = normalizeConcept(concept);
  if (!normalized) return getSession(sessionId);
  return runTransaction([STORE_NAMES.sessions], 'readwrite', async (tx) => {
    const sessions = tx.objectStore(STORE_NAMES.sessions);
    const existing = await getRecord<SessionRecord>(sessions, sessionId);
    if (!existing) return null;
    const concepts = normalizeConcepts(existing.concepts).filter((item) => item !== normalized);
    const updated: SessionRecord = { ...normalizeSessionOptions(existing), concepts, updatedAt: nowIso() };
    await requestToPromise(sessions.put(updated));
    return updated;
  });
}

/** Renames a playlist (grouping label only; sessions are untouched). */
export async function renamePlaylist(playlistId: string, title: string): Promise<PlaylistRecord | null> {
  if (typeof playlistId !== 'string' || playlistId.length === 0) return null;
  const nextTitle = cleanText(title);
  if (nextTitle === null) return null;
  return runTransaction([STORE_NAMES.playlists], 'readwrite', async (tx) => {
    const playlists = tx.objectStore(STORE_NAMES.playlists);
    const existing = await getRecord<PlaylistRecord>(playlists, playlistId);
    if (!existing) return null;
    const updated: PlaylistRecord = { ...existing, title: nextTitle.slice(0, 200), updatedAt: nowIso() };
    await requestToPromise(playlists.put(updated));
    return updated;
  });
}

/**
 * Deletes a playlist container. Its sessions are kept and become standalone
 * (playlistId/playlistIndex cleared) so no captured notes are lost.
 */
export async function deletePlaylist(playlistId: string): Promise<boolean> {
  if (typeof playlistId !== 'string' || playlistId.length === 0) return false;
  return runTransaction([STORE_NAMES.playlists, STORE_NAMES.sessions], 'readwrite', async (tx) => {
    const playlists = tx.objectStore(STORE_NAMES.playlists);
    const existing = await getRecord<PlaylistRecord>(playlists, playlistId);
    if (!existing) return false;
    const sessionsStore = tx.objectStore(STORE_NAMES.sessions);
    const sessions = await getAllRecords<SessionRecord>(sessionsStore.index('playlistId'), playlistId);
    const timestamp = nowIso();
    for (const session of sessions) {
      const updated: SessionRecord = {
        ...normalizeSessionOptions(session),
        playlistId: null,
        playlistIndex: null,
        updatedAt: timestamp,
      };
      await requestToPromise(sessionsStore.put(updated));
    }
    await requestToPromise<undefined>(playlists.delete(playlistId));
    return true;
  });
}

/**
 * Updates an existing note version: title and/or a user-edited markdown
 * override (`userEditedMarkdown`). Pass `userEditedMarkdown: null` to clear the
 * override and fall back to the generated `contentMarkdown`.
 */
export async function updateNoteContent(
  noteId: string,
  patch: { userEditedMarkdown?: string | null; title?: string },
): Promise<NoteRecord | null> {
  if (typeof noteId !== 'string' || noteId.length === 0) return null;
  return runTransaction([STORE_NAMES.notes], 'readwrite', async (tx) => {
    const notes = tx.objectStore(STORE_NAMES.notes);
    const existing = await getRecord<NoteRecord>(notes, noteId);
    if (!existing) return null;
    const updated: NoteRecord = { ...existing };
    if (patch && 'userEditedMarkdown' in patch) {
      if (typeof patch.userEditedMarkdown === 'string') updated.userEditedMarkdown = patch.userEditedMarkdown;
      else delete updated.userEditedMarkdown;
    }
    if (patch && typeof patch.title === 'string' && patch.title.trim().length > 0) {
      updated.title = patch.title.trim().slice(0, 300);
    }
    await requestToPromise(notes.put(updated));
    return updated;
  });
}

/** Deletes one saved note version. Returns false when it did not exist. */
export async function deleteNoteVersion(noteId: string): Promise<boolean> {
  if (typeof noteId !== 'string' || noteId.length === 0) return false;
  return runTransaction([STORE_NAMES.notes], 'readwrite', async (tx) => {
    const notes = tx.objectStore(STORE_NAMES.notes);
    const existing = await getRecord<NoteRecord>(notes, noteId);
    if (!existing) return false;
    await requestToPromise<undefined>(notes.delete(noteId));
    return true;
  });
}

/* ------------------------------- Quiz cards ------------------------------- */

function normalizeQuizRecord(raw: Partial<QuizCardRecord>): QuizCardRecord | null {
  const id = cleanText(raw.id);
  const sessionId = cleanText(raw.sessionId);
  const question = cleanText(raw.question);
  if (!id || !sessionId || !question) return null;
  const timestamp = nowIso();
  return {
    id,
    sessionId,
    question,
    answer: typeof raw.answer === 'string' ? raw.answer : '',
    timestampSec: normalizeTimestampSec(raw.timestampSec),
    status: normalizeQuizStatus(raw.status),
    createdAt: typeof raw.createdAt === 'string' && raw.createdAt ? raw.createdAt : timestamp,
    updatedAt: typeof raw.updatedAt === 'string' && raw.updatedAt ? raw.updatedAt : timestamp,
  };
}

/** Every quiz card for a session, oldest first (stable id tie-break). */
export async function getQuizCardsForSession(sessionId: string): Promise<QuizCardRecord[]> {
  if (typeof sessionId !== 'string' || sessionId.length === 0) return [];
  return runTransaction([STORE_NAMES.quizCards], 'readonly', async (tx) => {
    const cards = await getAllRecords<QuizCardRecord>(tx.objectStore(STORE_NAMES.quizCards).index(SESSION_ID_INDEX), sessionId);
    return cards
      .map((card) => normalizeQuizRecord(card))
      .filter((card): card is QuizCardRecord => card !== null)
      .sort(
        (a, b) =>
          a.createdAt.localeCompare(b.createdAt) ||
          (a.timestampSec ?? Number.POSITIVE_INFINITY) - (b.timestampSec ?? Number.POSITIVE_INFINITY) ||
          a.id.localeCompare(b.id),
      );
  });
}

/** Adds (or refreshes) quiz cards for a session without removing existing ones. */
export async function addQuizCards(sessionId: string, drafts: readonly QuizQuestionDraft[]): Promise<QuizCardRecord[]> {
  if (typeof sessionId !== 'string' || sessionId.length === 0) return [];
  const incoming = normalizeQuizDrafts(drafts);
  if (incoming.length === 0) return [];
  return runTransaction([STORE_NAMES.sessions, STORE_NAMES.quizCards], 'readwrite', async (tx) => {
    const session = await getRecord<SessionRecord>(tx.objectStore(STORE_NAMES.sessions), sessionId);
    if (!session) return [];
    const quizStore = tx.objectStore(STORE_NAMES.quizCards);
    const existing = await getAllRecords<QuizCardRecord>(quizStore.index(SESSION_ID_INDEX), sessionId);
    const existingById = new Map(existing.map((card) => [card.id, card]));
    const timestamp = nowIso();
    const saved: QuizCardRecord[] = [];
    for (const entry of incoming) {
      const id = quizCardId(sessionId, entry.question);
      if (existingById.has(id)) continue; // never clobber an existing card/status
      const record: QuizCardRecord = {
        id,
        sessionId,
        question: entry.question,
        answer: entry.answer ?? '',
        timestampSec: entry.timestampSec ?? null,
        status: 'new',
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      await requestToPromise(quizStore.put(record));
      saved.push(record);
    }
    return saved;
  });
}

/** Updates one quiz card (question/answer/status/timestamp). */
export async function updateQuizCard(
  id: string,
  patch: { question?: string; answer?: string; status?: QuizCardStatus; timestampSec?: number | null },
): Promise<QuizCardRecord | null> {
  if (typeof id !== 'string' || id.length === 0) return null;
  return runTransaction([STORE_NAMES.quizCards], 'readwrite', async (tx) => {
    const store = tx.objectStore(STORE_NAMES.quizCards);
    const existing = await getRecord<QuizCardRecord>(store, id);
    if (!existing) return null;
    const updated: QuizCardRecord = {
      ...existing,
      question: typeof patch?.question === 'string' && patch.question.trim() ? patch.question.trim() : existing.question,
      answer: typeof patch?.answer === 'string' ? patch.answer : existing.answer,
      status: patch?.status ? normalizeQuizStatus(patch.status) : normalizeQuizStatus(existing.status),
      timestampSec:
        patch && 'timestampSec' in patch ? normalizeTimestampSec(patch.timestampSec) : existing.timestampSec ?? null,
      updatedAt: nowIso(),
    };
    await requestToPromise(store.put(updated));
    return updated;
  });
}

/** Sets the study status ('new' | 'got_it' | 'review') on one quiz card. */
export async function updateQuizCardStatus(id: string, status: QuizCardStatus): Promise<QuizCardRecord | null> {
  return updateQuizCard(id, { status });
}

/** Deletes one quiz card. Returns false when it did not exist. */
export async function deleteQuizCard(id: string): Promise<boolean> {
  if (typeof id !== 'string' || id.length === 0) return false;
  return runTransaction([STORE_NAMES.quizCards], 'readwrite', async (tx) => {
    const store = tx.objectStore(STORE_NAMES.quizCards);
    const existing = await getRecord<QuizCardRecord>(store, id);
    if (!existing) return false;
    await requestToPromise<undefined>(store.delete(id));
    return true;
  });
}

/* ----------------------------- Chat messages ----------------------------- */

function normalizeChatRecord(raw: Partial<ChatMessageRecord>): ChatMessageRecord | null {
  const id = cleanText(raw.id);
  const content = typeof raw.content === 'string' ? raw.content : '';
  if (!id || content.length === 0) return null;
  const scope: ChatScope = raw.scope === 'session' ? 'session' : 'global';
  const citations = Array.isArray(raw.citations)
    ? raw.citations
        .filter((citation): citation is ChatCitationRecord => Boolean(citation) && typeof citation.sessionId === 'string')
        .map((citation) => ({
          sessionId: citation.sessionId,
          sessionTitle: typeof citation.sessionTitle === 'string' ? citation.sessionTitle : '',
          startTime: typeof citation.startTime === 'number' && Number.isFinite(citation.startTime) ? citation.startTime : null,
          label: typeof citation.label === 'string' ? citation.label : '',
        }))
    : [];
  return {
    id,
    scope,
    sessionId: scope === 'session' ? (cleanText(raw.sessionId) ?? null) : null,
    role: raw.role === 'assistant' ? 'assistant' : 'user',
    content,
    citations,
    createdAt: typeof raw.createdAt === 'string' && raw.createdAt ? raw.createdAt : nowIso(),
  };
}

/** Chat messages for a session (or the global scope), oldest first. */
export async function getChatMessages(scope: ChatScope, sessionId?: string | null, limit = 200): Promise<ChatMessageRecord[]> {
  const normalizedScope: ChatScope = scope === 'session' ? 'session' : 'global';
  const targetSession = normalizedScope === 'session' ? cleanText(sessionId) : null;
  if (normalizedScope === 'session' && targetSession === null) return [];
  return runTransaction([STORE_NAMES.chatMessages], 'readonly', async (tx) => {
    const records = await getAllRecords<ChatMessageRecord>(
      tx.objectStore(STORE_NAMES.chatMessages).index('scope'),
      normalizedScope,
    );
    const filtered = records
      .map((record) => normalizeChatRecord(record))
      .filter(
        (record): record is ChatMessageRecord =>
          record !== null && record.scope === normalizedScope && (normalizedScope === 'global' || record.sessionId === targetSession),
      )
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    const max = typeof limit === 'number' && Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 200;
    return filtered.slice(-max);
  });
}

let chatMessageSequence = 0;

/** Time-ordered chat id so messages created in the same millisecond still sort by insertion order. */
export function nextChatMessageId(nowMs: number = Date.now()): string {
  chatMessageSequence = (chatMessageSequence + 1) % 0xffffff;
  return `chat_${nowMs.toString(36).padStart(9, '0')}_${chatMessageSequence.toString(36).padStart(5, '0')}_${randomId('m')}`;
}

export interface AddChatMessageInput {
  scope: ChatScope;
  sessionId?: string | null;
  role: 'user' | 'assistant';
  content: string;
  citations?: readonly ChatCitationRecord[];
}

/** Persists one chat message and returns the stored record. */
export async function addChatMessage(input: AddChatMessageInput): Promise<ChatMessageRecord> {
  const content = typeof input?.content === 'string' ? input.content.trim() : '';
  if (!content) throw new Error('addChatMessage requires non-empty content');
  const scope: ChatScope = input.scope === 'session' ? 'session' : 'global';
  const sessionId = scope === 'session' ? cleanText(input.sessionId) : null;
  if (scope === 'session' && sessionId === null) throw new Error('addChatMessage requires a sessionId for session scope');
  const citations = Array.isArray(input.citations)
    ? input.citations.map((citation) => ({
        sessionId: citation.sessionId,
        sessionTitle: citation.sessionTitle ?? '',
        startTime: typeof citation.startTime === 'number' && Number.isFinite(citation.startTime) ? citation.startTime : null,
        label: citation.label ?? '',
      }))
    : [];
  const record: ChatMessageRecord = {
    id: nextChatMessageId(),
    scope,
    sessionId,
    role: input.role === 'assistant' ? 'assistant' : 'user',
    content,
    citations,
    createdAt: nowIso(),
  };
  await runTransaction([STORE_NAMES.chatMessages], 'readwrite', async (tx) => {
    await requestToPromise(tx.objectStore(STORE_NAMES.chatMessages).put(record));
  });
  return record;
}

/** Deletes one chat message. Returns false when it did not exist. */
export async function deleteChatMessage(id: string): Promise<boolean> {
  if (typeof id !== 'string' || id.length === 0) return false;
  return runTransaction([STORE_NAMES.chatMessages], 'readwrite', async (tx) => {
    const store = tx.objectStore(STORE_NAMES.chatMessages);
    const existing = await getRecord<ChatMessageRecord>(store, id);
    if (!existing) return false;
    await requestToPromise<undefined>(store.delete(id));
    return true;
  });
}

/** Clears chat messages for a session scope (sessionId required) or the global scope. Returns deleted count. */
export async function clearChatMessages(scope: ChatScope, sessionId?: string | null): Promise<number> {
  const normalizedScope: ChatScope = scope === 'session' ? 'session' : 'global';
  const targetSession = normalizedScope === 'session' ? cleanText(sessionId) : null;
  if (normalizedScope === 'session' && targetSession === null) return 0;
  return runTransaction([STORE_NAMES.chatMessages], 'readwrite', async (tx) => {
    const store = tx.objectStore(STORE_NAMES.chatMessages);
    const records = await getAllRecords<ChatMessageRecord>(store.index('scope'), normalizedScope);
    let removed = 0;
    for (const record of records) {
      if (normalizedScope === 'session' && record.sessionId !== targetSession) continue;
      await requestToPromise<undefined>(store.delete(record.id));
      removed += 1;
    }
    return removed;
  });
}
