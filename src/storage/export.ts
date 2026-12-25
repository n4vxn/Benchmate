/**
 * Export helpers: turn stored sessions / playlists into self-contained JSON
 * archives (audio as base64 data URLs) or readable Markdown documents.
 */

import {
  formatBytes,
  formatDurationWords,
  formatTimestamp,
  nowIso,
  safeFileSlug,
} from '../shared/format';
import type {
  AudioChunkRecord,
  AudioChunkSummary,
  ExportFormat,
  ExportPayload,
  FrameRecord,
  ISODateString,
  NoteRecord,
  PlaylistRecord,
  SessionLibraryItem,
  SessionRecord,
} from '../shared/types';
import {
  getChunksForSession,
  getFramesForSession,
  getLibraryData,
  getNotesForSession,
  getPlaylist,
  getSession,
  toAudioChunkSummary,
} from './repository';

/* -------------------------------------------------------------------------- */
/* Public types & constants                                                   */
/* -------------------------------------------------------------------------- */

export const EXPORT_FORMAT_VERSION = 1 as const;
export const JSON_MIME_TYPE = 'application/json';
export const MARKDOWN_MIME_TYPE = 'text/markdown';

/** Audio chunk as it appears in JSON exports (metadata + base64 audio). */
export interface ExportedAudioChunk extends AudioChunkSummary {
  audioBase64: string | null;
  audioDataUrl: string | null;
}

/** Everything stored for one video. */
export interface ExportedVideoBundle {
  session: SessionRecord;
  playlist: PlaylistRecord | null;
  chunks: ExportedAudioChunk[];
  frames: FrameRecord[];
  notes: NoteRecord[];
}

export interface ExportedVideoArchive extends ExportedVideoBundle {
  exportedAt: ISODateString;
  formatVersion: typeof EXPORT_FORMAT_VERSION;
}

export interface ExportedPlaylistArchive {
  exportedAt: ISODateString;
  formatVersion: typeof EXPORT_FORMAT_VERSION;
  playlist: PlaylistRecord;
  videos: ExportedVideoBundle[];
}

/* -------------------------------------------------------------------------- */
/* Base64 helpers (service-worker safe: no FileReader)                        */
/* -------------------------------------------------------------------------- */

const BASE64_CHUNK_BYTES = 0x8000;

/** Encodes a Blob as base64 via `arrayBuffer()` + chunked `btoa`. */
export async function blobToBase64(blob: Blob): Promise<string> {
  if (!blob || typeof blob.arrayBuffer !== 'function') {
    throw new Error('Cannot read audio blob');
  }
  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += BASE64_CHUNK_BYTES) {
    const end = Math.min(offset + BASE64_CHUNK_BYTES, bytes.length);
    for (let index = offset; index < end; index += 1) {
      binary += String.fromCharCode(bytes[index]);
    }
  }
  return btoa(binary);
}

function resolveAudioMimeType(record: AudioChunkRecord): string {
  const candidates: unknown[] = [record.mimeType, record.blob?.type, 'application/octet-stream'];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) return candidate.trim();
  }
  return 'application/octet-stream';
}

async function toExportedChunk(record: AudioChunkRecord, includeAudio: boolean): Promise<ExportedAudioChunk> {
  const summary = toAudioChunkSummary(record);
  const mimeType = resolveAudioMimeType(record);
  let audioBase64: string | null = null;

  if (includeAudio) {
    const blob = record.blob as Blob | undefined;
    if (blob && typeof blob.arrayBuffer === 'function') {
      try {
        audioBase64 = await blobToBase64(blob);
      } catch {
        // A missing/corrupt audio blob should not fail the whole export.
        audioBase64 = null;
      }
    }
  }

  return {
    ...summary,
    mimeType,
    audioBase64,
    audioDataUrl: audioBase64 === null ? null : `data:${mimeType};base64,${audioBase64}`,
  };
}

async function buildVideoBundle(
  session: SessionRecord,
  playlist: PlaylistRecord | null,
  includeAudio: boolean,
): Promise<ExportedVideoBundle> {
  const [chunkRecords, frames, notes] = await Promise.all([
    getChunksForSession(session.id),
    getFramesForSession(session.id),
    getNotesForSession(session.id),
  ]);
  const chunks = await Promise.all(chunkRecords.map((record) => toExportedChunk(record, includeAudio)));
  return { session, playlist, chunks, frames, notes };
}

/* -------------------------------------------------------------------------- */
/* Markdown rendering                                                         */
/* -------------------------------------------------------------------------- */

/** Collapses whitespace so stored text cannot break headings or table cells. */
function inlineText(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

function inlineCode(value: unknown): string {
  return inlineText(value).replace(/`/g, "'");
}

function plural(count: number, singular: string, pluralForm: string = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

function renderNoteMarkdown(note: NoteRecord, frameById: ReadonlyMap<string, FrameRecord>): string {
  const lines: string[] = [];
  const headingTitle = inlineText(note.title);
  lines.push(`### Note v${note.version}${headingTitle ? ` — ${headingTitle}` : ''}`);
  lines.push('');
  lines.push(`- **Status:** ${inlineText(note.status) || 'final'}`);
  lines.push(`- **Generated:** ${inlineText(note.generatedAt)}`);
  lines.push(`- **Provider:** ${inlineText(note.provider) || 'unknown'}`);
  lines.push(
    `- **Audio chunks:** ${note.chunkCount} · **Kept moments:** ${note.keptMomentCount} · **Skipped moments:** ${note.skippedMomentCount}`,
  );
  if (Array.isArray(note.frameIds) && note.frameIds.length > 0) {
    lines.push(`- **Referenced frames:** ${note.frameIds.map((id) => `\`${inlineCode(id)}\``).join(', ')}`);
  }

  const content = typeof note.contentMarkdown === 'string' ? note.contentMarkdown.trim() : '';
  lines.push('');
  lines.push(content || '_This note has no markdown content._');

  const timeline = Array.isArray(note.timelineEntries) ? note.timelineEntries : [];
  if (timeline.length > 0) {
    lines.push('');
    lines.push('#### Timeline');
    lines.push('');
    for (const entry of timeline) {
      const range = `${formatTimestamp(entry.startTime)} – ${formatTimestamp(entry.endTime)}`;
      const takeaway = inlineText(entry.takeaway) || '(no takeaway)';
      let frameLabel = '';
      if (entry.frameId) {
        const frame = frameById.get(entry.frameId);
        frameLabel = frame
          ? ` (frame @ ${formatTimestamp(frame.timestamp)})`
          : ` (frame: \`${inlineCode(entry.frameId)}\`)`;
      }
      lines.push(`- \`${range}\` ${takeaway}${frameLabel}`);
    }
  }

  const questions = Array.isArray(note.reviewQuestions) ? note.reviewQuestions : [];
  if (questions.length > 0) {
    lines.push('');
    lines.push('#### Review questions');
    lines.push('');
    questions.forEach((question, index) => {
      const at =
        typeof question.timestamp === 'number' && Number.isFinite(question.timestamp)
          ? ` (\`${formatTimestamp(question.timestamp)}\`)`
          : '';
      lines.push(`${index + 1}. ${inlineText(question.question)}${at}`);
    });
  }

  return lines.join('\n');
}

function compareNotesNewestFirst(a: NoteRecord, b: NoteRecord): number {
  const versionA = Number.isFinite(a.version) ? a.version : 0;
  const versionB = Number.isFinite(b.version) ? b.version : 0;
  if (versionA !== versionB) return versionB - versionA;
  const timeA = Date.parse(a.generatedAt);
  const timeB = Date.parse(b.generatedAt);
  return (Number.isNaN(timeB) ? 0 : timeB) - (Number.isNaN(timeA) ? 0 : timeA);
}

/**
 * Renders one video section: metadata header, chapters, captured frames and
 * every note version (newest first). When no note exists yet it still produces
 * a metadata summary plus capture stats explaining that no note was generated.
 */
export function renderVideoMarkdown(
  session: SessionRecord,
  playlist: PlaylistRecord | null,
  frames: ReadonlyArray<FrameRecord>,
  notes: ReadonlyArray<NoteRecord>,
  chunkCount?: number,
): string {
  const lines: string[] = [];
  const title = inlineText(session.title) || 'Untitled YouTube video';
  const url = inlineText(session.url);
  const bufferedClock = formatTimestamp(session.totalBufferedSeconds);
  const rangeCount = Array.isArray(session.watchedRanges) ? session.watchedRanges.length : 0;
  const hasChunkCount = typeof chunkCount === 'number' && Number.isFinite(chunkCount) && chunkCount >= 0;
  const chunkLabel = hasChunkCount ? plural(Math.floor(chunkCount), 'audio chunk') : 'audio chunks unavailable';

  lines.push(`# ${title}`);
  lines.push('');
  lines.push(`- **Channel:** ${inlineText(session.channel) || 'Unknown channel'}`);
  if (url) lines.push(`- **URL:** <${url}>`);
  if (playlist) {
    const playlistTitle = inlineText(playlist.title) || 'YouTube playlist';
    lines.push(`- **Playlist:** ${playlistTitle} (\`${inlineCode(playlist.id)}\`)`);
    if (typeof session.playlistIndex === 'number' && Number.isFinite(session.playlistIndex)) {
      lines.push(`- **Playlist position:** ${session.playlistIndex}`);
    }
  }
  const durationClock = session.duration > 0 ? ` (${formatTimestamp(session.duration)})` : '';
  lines.push(`- **Duration:** ${formatDurationWords(session.duration)}${durationClock}`);
  lines.push(`- **Status:** ${inlineText(session.status)}`);
  lines.push(
    `- **Buffered:** ${formatDurationWords(session.totalBufferedSeconds)} (${bufferedClock}) across ${plural(rangeCount, 'range')}; ${chunkLabel}`,
  );
  lines.push(`- **Captured frames:** ${frames.length}`);
  const versionSuffix =
    notes.length > 0
      ? ` (latest v${Math.max(...notes.map((note) => (Number.isFinite(note.version) ? note.version : 0)))})`
      : '';
  lines.push(`- **Note versions:** ${notes.length}${versionSuffix}`);
  lines.push(`- **Session ID:** \`${inlineCode(session.id)}\``);
  lines.push(`- **Last updated:** ${inlineText(session.updatedAt)}`);

  const description = typeof session.description === 'string' ? session.description.trim() : '';
  if (description) {
    lines.push('');
    lines.push('## Description');
    lines.push('');
    lines.push(description);
  }

  const chapters = Array.isArray(session.chapters) ? session.chapters : [];
  if (chapters.length > 0) {
    lines.push('');
    lines.push('## Chapters');
    lines.push('');
    for (const chapter of chapters) {
      if (!chapter || !Number.isFinite(chapter.time)) continue;
      lines.push(`- \`${formatTimestamp(chapter.time)}\` ${inlineText(chapter.title)}`);
    }
  }

  lines.push('');
  lines.push('## Captured frames');
  lines.push('');
  if (frames.length === 0) {
    lines.push('_No frames were captured for this video._');
  } else {
    lines.push('| # | Video time | Trigger | Resolution | Size | Captured at | Frame ID |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- |');
    frames.forEach((frame, index) => {
      lines.push(
        `| ${index + 1} | ${formatTimestamp(frame.timestamp)} | ${inlineText(frame.triggerReason)} | ${frame.width}×${frame.height} | ${formatBytes(frame.sizeBytes)} | ${inlineText(frame.createdAt)} | \`${inlineCode(frame.id)}\` |`,
      );
    });
    lines.push('');
    lines.push('_Frame image data is embedded in the JSON export._');
  }

  lines.push('');
  lines.push('## Notes');
  lines.push('');

  if (notes.length === 0) {
    lines.push('_No note has been generated yet for this video._');
    lines.push('');
    lines.push(
      `Buffered ${formatDurationWords(session.totalBufferedSeconds)} (${bufferedClock}) of audio across ${plural(rangeCount, 'watched range')}${hasChunkCount ? ` and ${plural(Math.floor(chunkCount), 'audio chunk')}` : ''}; ${plural(frames.length, 'frame')} captured. Pause to think or use “Generate note now” to create the first note.`,
    );
    return `${lines.join('\n')}\n`;
  }

  const orderedNotes = [...notes].sort(compareNotesNewestFirst);
  const frameById = new Map<string, FrameRecord>();
  for (const frame of frames) frameById.set(frame.id, frame);
  const noteBlocks = orderedNotes.map((note) => renderNoteMarkdown(note, frameById));

  return `${lines.join('\n')}\n\n${noteBlocks.join('\n\n---\n\n')}\n`;
}

/** Playlist header (title, channel, video count) followed by each video section. */
export function renderPlaylistMarkdown(
  playlist: PlaylistRecord,
  videoSections: readonly string[],
  exportedAt: string = nowIso(),
): string {
  const header: string[] = [];
  header.push(`# ${inlineText(playlist.title) || 'YouTube playlist'}`);
  header.push('');
  header.push(`- **Channel:** ${inlineText(playlist.channel) || 'Unknown channel'}`);
  header.push(`- **Videos:** ${videoSections.length}`);
  header.push(`- **Playlist ID:** \`${inlineCode(playlist.id)}\``);
  header.push(`- **Created:** ${inlineText(playlist.createdAt)}`);
  header.push(`- **Updated:** ${inlineText(playlist.updatedAt)}`);
  header.push(`- **Exported:** ${exportedAt}`);

  if (videoSections.length === 0) {
    header.push('');
    header.push('_No videos have been captured from this playlist yet._');
    return `${header.join('\n')}\n`;
  }

  return `${[header.join('\n'), ...videoSections.map((section) => section.trim())].join('\n\n---\n\n')}\n`;
}

/* -------------------------------------------------------------------------- */
/* Export entry points                                                        */
/* -------------------------------------------------------------------------- */

/**
 * Exports one video (session) as a JSON archive or a Markdown document.
 * Throws `Error('Session not found')` when the session does not exist.
 */
export async function exportVideo(sessionId: string, format: ExportFormat): Promise<ExportPayload> {
  const lookupId = typeof sessionId === 'string' ? sessionId.trim() : '';
  const session = lookupId.length > 0 ? await getSession(lookupId) : null;
  if (!session) throw new Error('Session not found');

  const playlist = session.playlistId ? await getPlaylist(session.playlistId) : null;
  const slug = safeFileSlug(session.title);

  if (format === 'json') {
    const bundle = await buildVideoBundle(session, playlist, true);
    const archive: ExportedVideoArchive = {
      exportedAt: nowIso(),
      formatVersion: EXPORT_FORMAT_VERSION,
      session: bundle.session,
      playlist: bundle.playlist,
      chunks: bundle.chunks,
      frames: bundle.frames,
      notes: bundle.notes,
    };
    return {
      filename: `note-${slug}.json`,
      mimeType: JSON_MIME_TYPE,
      content: JSON.stringify(archive, null, 2),
    };
  }

  if (format === 'markdown') {
    const [chunks, frames, notes] = await Promise.all([
      getChunksForSession(session.id),
      getFramesForSession(session.id),
      getNotesForSession(session.id),
    ]);
    return {
      filename: `note-${slug}.md`,
      mimeType: MARKDOWN_MIME_TYPE,
      content: renderVideoMarkdown(session, playlist, frames, notes, chunks.length),
    };
  }

  throw new Error(`Unsupported export format: ${String(format)}`);
}

/** Strips the library-only counters so exports contain clean SessionRecords. */
function toSessionRecord(item: SessionLibraryItem): SessionRecord {
  return {
    id: item.id,
    videoId: item.videoId,
    playlistId: item.playlistId,
    playlistIndex: item.playlistIndex,
    title: item.title,
    channel: item.channel,
    url: item.url,
    duration: item.duration,
    status: item.status,
    watchedRanges: Array.isArray(item.watchedRanges) ? item.watchedRanges : [],
    totalBufferedSeconds: item.totalBufferedSeconds,
    description: item.description,
    chapters: item.chapters,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
}

/**
 * Exports a playlist and all of its videos as a JSON archive or a Markdown
 * document. Throws `Error('Playlist not found')` when the playlist is missing.
 */
export async function exportPlaylist(playlistId: string, format: ExportFormat): Promise<ExportPayload> {
  const lookupId = typeof playlistId === 'string' ? playlistId.trim() : '';
  const storedPlaylist = lookupId.length > 0 ? await getPlaylist(lookupId) : null;
  if (!storedPlaylist) throw new Error('Playlist not found');

  const library = await getLibraryData();
  const group = library.playlists.find((entry) => entry.playlist.id === storedPlaylist.id);
  const playlist = group?.playlist ?? storedPlaylist;
  const items = group?.sessions.slice() ?? [];
  const slug = safeFileSlug(playlist.title, 'youtube-playlist');

  if (format === 'json') {
    const videos = await Promise.all(
      items.map((item) => buildVideoBundle(toSessionRecord(item), playlist, true)),
    );
    const archive: ExportedPlaylistArchive = {
      exportedAt: nowIso(),
      formatVersion: EXPORT_FORMAT_VERSION,
      playlist,
      videos,
    };
    return {
      filename: `playlist-${slug}.json`,
      mimeType: JSON_MIME_TYPE,
      content: JSON.stringify(archive, null, 2),
    };
  }

  if (format === 'markdown') {
    const sections = await Promise.all(
      items.map(async (item) => {
        const session = toSessionRecord(item);
        const [frames, notes] = await Promise.all([getFramesForSession(session.id), getNotesForSession(session.id)]);
        return renderVideoMarkdown(session, playlist, frames, notes, item.chunkCount);
      }),
    );
    return {
      filename: `playlist-${slug}.md`,
      mimeType: MARKDOWN_MIME_TYPE,
      content: renderPlaylistMarkdown(playlist, sections, nowIso()),
    };
  }

  throw new Error(`Unsupported export format: ${String(format)}`);
}
